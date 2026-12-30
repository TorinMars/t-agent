package local.tagent.android.core

// The saved state of T-Music's queue ("The queue's state" in docs/design/android-music.md): the songs, the current one, where in it, shuffle with its order,
// and repeat, whether playback was on and when it was saved. Written when playback starts or pauses, on a change of song and when the service stops (never on a
// timer), read when the service starts; the player is then put at that place, and plays only when the app restarted while music was on ([MusicResumeRule]).
// Per device on purpose: it names songs (MediaStore ids) that exist only on this phone. Pure: MusicPlayback.kt keeps the file.

data class MusicSavedState(
    val ids: List<Long>,
    val current: Int,
    val positionMs: Long,
    val shuffle: Boolean,
    /** The shuffle order (a permutation of the indices of [ids]), or null to make a new one. */
    val order: IntArray?,
    val repeat: RepeatMode,
    /** Playback was meant to be on (a short interruption such as a call or voice input leaves it on). */
    val playing: Boolean = false,
    /** When the state was written (wall clock, milliseconds); 0 when the file does not say. */
    val savedAtMs: Long = 0,
    /** Headphones or a headset (wired, USB, Bluetooth) were connected, so the sound was not on the phone's speaker. */
    val privateOutput: Boolean = false,
) {
    override fun equals(other: Any?): Boolean = other is MusicSavedState && ids == other.ids && current == other.current &&
        positionMs == other.positionMs && shuffle == other.shuffle && repeat == other.repeat &&
        order.contentEquals(other.order) && playing == other.playing && savedAtMs == other.savedAtMs && privateOutput == other.privateOutput

    override fun hashCode(): Int = ids.hashCode() * 31 + current

    companion object {
        val EMPTY = MusicSavedState(emptyList(), -1, 0, false, null, RepeatMode.OFF)
    }
}

object MusicStateFile {
    const val VERSION = 1

    /** The most songs a saved queue keeps (a queue of a whole large library stays a small file). */
    const val MAX_SONGS = 20_000

    fun of(queue: MusicQueue, positionMs: Long, playing: Boolean = false, savedAtMs: Long = 0, privateOutput: Boolean = false): MusicSavedState =
        MusicSavedState(
            queue.items.toList(), queue.current, positionMs.coerceAtLeast(0), queue.shuffle, queue.order, queue.repeat, playing && !queue.isEmpty, savedAtMs,
            privateOutput,
        )

    fun encode(state: MusicSavedState): String {
        val ids = state.ids.take(MAX_SONGS)
        val order = state.order?.takeIf { ids.size == state.ids.size }
        return Json.write(
            linkedMapOf(
                "v" to VERSION,
                "ids" to ids,
                "current" to state.current.coerceAtMost(ids.size - 1),
                "position_ms" to state.positionMs,
                "shuffle" to state.shuffle,
                "order" to order?.toList(),
                "repeat" to state.repeat.name.lowercase(),
                "playing" to state.playing,
                "saved_at" to state.savedAtMs,
                "private_output" to state.privateOutput,
            ),
        )
    }

    /** The saved state, or [MusicSavedState.EMPTY] for a missing, damaged or foreign file: a bad file never stops the player from starting. */
    fun decode(text: String?): MusicSavedState {
        if (text.isNullOrBlank()) return MusicSavedState.EMPTY
        return try {
            val root = Json.parse(text) as? Map<*, *> ?: return MusicSavedState.EMPTY
            if ((root["v"] as? Double)?.toInt() != VERSION) return MusicSavedState.EMPTY
            val rawIds = root["ids"] as? List<*> ?: return MusicSavedState.EMPTY
            val ids = rawIds.map { (it as? Double)?.takeIf { value -> value >= 0 && value == Math.floor(value) }?.toLong() ?: return MusicSavedState.EMPTY }
            if (ids.size > MAX_SONGS) return MusicSavedState.EMPTY
            val current = (root["current"] as? Double)?.toInt() ?: -1
            val position = (root["position_ms"] as? Double)?.toLong()?.coerceAtLeast(0) ?: 0
            val shuffle = root["shuffle"] as? Boolean ?: false
            val order = (root["order"] as? List<*>)?.map { (it as? Double)?.toInt() ?: -1 }?.toIntArray()?.takeIf { MusicQueue.isPermutation(it, ids.size) }
            val repeat = when (root["repeat"]) {
                "all" -> RepeatMode.ALL
                "one" -> RepeatMode.ONE
                else -> RepeatMode.OFF
            }
            if (ids.isEmpty()) return MusicSavedState.EMPTY.copy(shuffle = shuffle, repeat = repeat)
            // A file of an older version has none of these: not playing, the speaker.
            val playing = root["playing"] as? Boolean ?: false
            val savedAt = (root["saved_at"] as? Double)?.toLong()?.coerceAtLeast(0) ?: 0
            val privateOutput = root["private_output"] as? Boolean ?: false
            MusicSavedState(ids, current.coerceIn(0, ids.size - 1), position, shuffle, order, repeat, playing, savedAt, privateOutput)
        } catch (e: JsonException) {
            MusicSavedState.EMPTY
        }
    }

    /**
     * The saved state against the songs on the phone now: songs that are gone leave the queue (the shuffle order follows), and when the current song is gone
     * the next one in the play order becomes current at its start.
     */
    fun against(state: MusicSavedState, exists: (Long) -> Boolean): MusicSavedState {
        if (state.ids.all(exists)) return state
        val keep = state.ids.indices.filter { exists(state.ids[it]) }
        if (keep.isEmpty()) return MusicSavedState.EMPTY.copy(shuffle = state.shuffle, repeat = state.repeat)
        val newIndex = IntArray(state.ids.size) { -1 }
        keep.forEachIndexed { at, old -> newIndex[old] = at }
        val playOrder = if (state.shuffle && state.order != null) state.order.toList() else state.ids.indices.toList()
        val order = state.order?.toList()?.mapNotNull { newIndex[it].takeIf { index -> index >= 0 } }?.toIntArray()
        var current = if (state.current in state.ids.indices) newIndex[state.current] else -1
        var position = state.positionMs
        if (current < 0) {
            position = 0
            val at = playOrder.indexOf(state.current)
            current = (playOrder.drop(at + 1) + playOrder.take(maxOf(at, 0))).map { newIndex[it] }.firstOrNull { it >= 0 } ?: 0
        }
        return MusicSavedState(keep.map { state.ids[it] }, current, position, state.shuffle, order, state.repeat, state.playing, state.savedAtMs, state.privateOutput)
    }
}

/** Whether music that was on when the app's process ended starts again ("Coming back after a restart" in docs/design/android-music.md). */
object MusicResumeRule {
    /** An older save is left paused: the person has moved on. */
    const val MAX_AGE_MS = 15 * 60_000L

    /**
     * [nowMs] the wall clock, [sinceBootMs] the time since the phone started: a state saved before the last start of the phone never resumes, and neither does
     * one from the future (the clock was changed). Music that was in headphones never starts on the speaker: it needs [privateOutputNow], headphones or a
     * headset connected now.
     */
    fun shouldResume(state: MusicSavedState, nowMs: Long, sinceBootMs: Long, privateOutputNow: Boolean): Boolean {
        if (!state.playing || state.current !in state.ids.indices) return false
        if (state.privateOutput && !privateOutputNow) return false
        val age = nowMs - state.savedAtMs
        return age in 0..MAX_AGE_MS && age <= sinceBootMs
    }
}
