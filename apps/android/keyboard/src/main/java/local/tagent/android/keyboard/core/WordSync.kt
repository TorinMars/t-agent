package local.tagent.android.keyboard.core

// One round of word sync ("Learned words" in docs/design/input.md, the store in docs/design/input-t-agent.md). The Mac has the same rules
// (WordSync.swift). No android.* import; the caller gives the network and the dictionary.

/** A device as T-Agent lists it. */
data class WordDevice(val id: String, val name: String, val platform: String, val updated: String?, val hash: String?, val words: Int)

data class WordListing(val epoch: Int, val devices: List<WordDevice>, val removed: List<String>)

/** Why T-Agent did not do it: the code of its answer, or SIGNED_OUT, OFFLINE, INSECURE or FAILED. */
class WordFault(val code: String) : Exception(code)

interface WordRemote {
    fun list(): WordListing

    /** Registers this device; the answer is the epoch. */
    fun register(device: String, name: String): Int

    fun get(device: String): String
    fun put(device: String, epoch: Int, words: String)
    fun remove(device: String)
    fun removeAll()
}

/** What this device remembers of the sync: its id, the epoch of the store it joined, the other snapshots it has merged and the last round. */
data class SyncState(val device: String, val epoch: Int? = null, val seen: Map<String, String> = emptyMap(), val last: Long = 0)

enum class SyncOff { DELETED, REMOVED }

sealed class SyncOutcome {
    object Done : SyncOutcome()

    /** The words on T-Agent were deleted, or this device removed: sync turns itself off. */
    data class Off(val why: SyncOff) : SyncOutcome()

    data class Failed(val code: String) : SyncOutcome()
}

object WordSync {
    const val TYPED = 100
    const val INTERVAL_MS = 6 * 60 * 60 * 1000L

    /** Whether a round is due without the person asking. */
    fun due(now: Long, last: Long, typed: Int) = typed >= TYPED || now - last >= INTERVAL_MS

    /**
     * [merge] takes the other devices' words into the dictionary and answers this device's snapshot; [hash] is the SHA-256 (hex) of a text.
     * Returns the new state with the outcome.
     */
    fun round(
        state: SyncState, name: String, remote: WordRemote, now: Long, hash: (String) -> String, merge: (List<Word>) -> String,
    ): Pair<SyncState, SyncOutcome> {
        return try {
            val listing = remote.list()
            var epoch = state.epoch
            var seen = state.seen
            if (epoch != null && listing.epoch > epoch) return state to SyncOutcome.Off(SyncOff.DELETED)
            // Another store (the main engine changed): join it again.
            if (epoch != null && listing.epoch < epoch) epoch = null
            if (epoch != null && state.device in listing.removed) return state to SyncOutcome.Off(SyncOff.REMOVED)
            var mine = listing.devices.firstOrNull { it.id == state.device }
            if (epoch == null || mine == null) {
                epoch = remote.register(state.device, name)
                seen = emptyMap()
                mine = null
            }
            val others = listing.devices.filter { it.id != state.device && it.hash != null }
            val incoming = ArrayList<Word>()
            val merged = HashMap<String, String>()
            for (other in others) {
                if (seen[other.id] == other.hash) {
                    merged[other.id] = other.hash!!
                    continue
                }
                val words = try {
                    WordBook.parse(remote.get(other.id))
                } catch (e: WordFileError) {
                    // A newer version's file: looked at again next time.
                    continue
                }
                incoming.addAll(words)
                merged[other.id] = other.hash!!
            }
            val snapshot = merge(incoming)
            if (mine?.hash != hash(snapshot)) remote.put(state.device, epoch, snapshot)
            SyncState(state.device, epoch, merged, now) to SyncOutcome.Done
        } catch (e: WordFault) {
            state to when (e.code) {
                "INPUT_WORDS_DELETED" -> SyncOutcome.Off(SyncOff.DELETED)
                "INPUT_WORDS_DEVICE_REMOVED" -> SyncOutcome.Off(SyncOff.REMOVED)
                else -> SyncOutcome.Failed(e.code)
            }
        }
    }
}
