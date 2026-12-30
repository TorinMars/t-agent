package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Test

class WordSyncTest {
    private class Store : WordRemote {
        var epoch = 0
        val devices = LinkedHashMap<String, WordDevice>()
        val snapshots = HashMap<String, String>()
        val removed = ArrayList<String>()
        var puts = 0
        var gets = 0

        override fun list() = WordListing(epoch, devices.values.toList(), removed.toList())
        override fun register(device: String, name: String): Int {
            removed.remove(device)
            devices[device] = WordDevice(device, name, "android", null, devices[device]?.hash, 0)
            return epoch
        }
        override fun get(device: String): String {
            gets++
            return snapshots.getValue(device)
        }
        override fun put(device: String, epoch: Int, words: String) {
            puts++
            if (epoch != this.epoch) throw WordFault("INPUT_WORDS_DELETED")
            snapshots[device] = words
            devices[device] = devices.getValue(device).copy(hash = words.hashCode().toString())
        }
        override fun remove(device: String) {
            devices.remove(device)
            snapshots.remove(device)
            removed.add(device)
        }
        override fun removeAll() {
            epoch++
            devices.clear()
            snapshots.clear()
            removed.clear()
        }
    }

    private class Device(val store: Store, id: String, var ledger: LinkedHashMap<String, Word> = LinkedHashMap()) {
        var state = SyncState(id)
        fun round(now: Long = 1): SyncOutcome {
            val (next, outcome) = WordSync.round(state, state.device, store, now, { it.hashCode().toString() }) { incoming ->
                WordBook.merge(ledger, incoming)
                WordBook.format(ledger.values)
            }
            state = next
            return outcome
        }
    }

    @Test
    fun twoDevicesEndUpWithEachOthersWordsAndSettle() {
        val store = Store()
        val a = Device(store, "a", WordBook.index(listOf(Word("a", "alpha", 2, 5, 0))))
        val b = Device(store, "b", WordBook.index(listOf(Word("b", "beta", 1, 5, 0))))
        assertEquals(SyncOutcome.Done, a.round())
        assertEquals(SyncOutcome.Done, b.round())
        assertEquals(SyncOutcome.Done, a.round())
        assertEquals(a.ledger.values.toSet(), b.ledger.values.toSet())
        assertEquals(2, a.ledger.size)
        b.round()
        val puts = store.puts
        val gets = store.gets
        a.round()
        b.round()
        assertEquals("nothing new, nothing sent", puts, store.puts)
        assertEquals("nothing new, nothing fetched", gets, store.gets)
    }

    @Test
    fun aDeletionTravels() {
        val store = Store()
        val a = Device(store, "a", WordBook.index(listOf(Word("a", "alpha", 2, 5, 0))))
        val b = Device(store, "b")
        a.round()
        b.round()
        a.ledger["a\talpha"] = a.ledger.getValue("a\talpha").copy(removed = 10)
        a.round()
        b.round()
        assertEquals(false, b.ledger.getValue("a\talpha").alive)
    }

    @Test
    fun aRemovedDeviceAndADeleteAllTurnSyncOff() {
        val store = Store()
        val a = Device(store, "a")
        a.round()
        store.remove("a")
        assertEquals(SyncOutcome.Off(SyncOff.REMOVED), a.round())
        a.state = SyncState("a")
        assertEquals(SyncOutcome.Done, a.round())
        store.removeAll()
        assertEquals(SyncOutcome.Off(SyncOff.DELETED), a.round())
        assertEquals("nothing came back", 0, store.snapshots.size)
    }

    @Test
    fun aRoundIsDueAfterTypingOrTime() {
        assertEquals(true, WordSync.due(WordSync.INTERVAL_MS, 0, 0))
        assertEquals(true, WordSync.due(1, 0, WordSync.TYPED))
        assertEquals(false, WordSync.due(1, 0, WordSync.TYPED - 1))
    }
}
