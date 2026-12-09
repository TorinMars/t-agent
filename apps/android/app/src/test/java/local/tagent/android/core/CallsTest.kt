package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallsTest {
    private fun call(seq: Long = 1, key: String? = "local:12", title: String = "Deploy", kind: String = "item") =
        Notice(seq, "2026-12-09T10:00:00.000Z", kind, title, "Approve the command", null, "waiting_user", key, "/?openAttention=local:12", false, "call")

    private fun message(seq: Long, key: String?, status: String = "review") =
        Notice(seq, "2026-12-09T10:01:00.000Z", "item", "Deploy", "Done", null, status, key, "/?openAttention=local:12", false, "message")

    @Test
    fun onlyTheModeCallIsACall() {
        assertTrue(Calls.isCall(call()))
        assertFalse(Calls.isCall(message(2, "local:12")))
        assertFalse(Calls.isCall(call().copy(mode = "CALL")))
    }

    @Test
    fun aCallRingsOneMinute() {
        assertEquals(60_000L, Calls.RING_MS)
        val state = CallState()
        assertNull("nothing rings", state.remaining(0))
        assertFalse(state.isOver(1_000_000))
        assertNull(state.ring(call(), now = 1_000))
        assertEquals(60_000L, state.remaining(1_000))
        assertEquals(1_000L, state.remaining(60_000))
        assertFalse("not yet, a moment before", state.isOver(60_999))
        assertTrue("over at exactly one minute", state.isOver(61_000))
        assertTrue(state.isOver(500_000))
        assertTrue("the system's own timeout comes after the app's", Calls.SYSTEM_TIMEOUT_MS > Calls.RING_MS)
    }

    @Test
    fun aSecondCallReplacesTheFirstAndStartsTheTimeAgain() {
        val state = CallState()
        val first = call(seq = 1, key = "local:1")
        val second = call(seq = 2, key = "local:2")
        assertNull(state.ring(first, now = 0))
        assertEquals("the call that was replaced", first, state.ring(second, now = 40_000))
        assertEquals(second, state.current)
        assertFalse("the minute counts from the new call", state.isOver(90_000))
        assertTrue(state.isOver(100_000))
    }

    @Test
    fun aNewNoticeOfTheSameItemStopsTheRinging() {
        val state = CallState()
        state.ring(call(seq = 5, key = "local:12"), now = 0)
        assertTrue("a new status of the item", state.stoppedBy(message(6, "local:12", status = "done")))
        assertTrue("another call of the item too", state.stoppedBy(call(seq = 7, key = "local:12")))
        assertFalse("another item", state.stoppedBy(message(6, "local:99")))
        assertFalse("a message without a key", state.stoppedBy(message(6, null)))
        assertFalse("the call's own notice does not stop itself", state.stoppedBy(call(seq = 5, key = "local:12")))
    }

    @Test
    fun aCallWithoutAKeyIsNeverStoppedByAnotherNotice() {
        val state = CallState()
        state.ring(call(seq = 5, key = null, kind = "test"), now = 0)
        assertFalse(state.stoppedBy(message(6, null)))
        assertFalse(state.stoppedBy(message(6, "local:12")))
        assertFalse("nothing rings", CallState().stoppedBy(message(6, "local:12")))
    }

    @Test
    fun endingGivesBackTheCallOnce() {
        val state = CallState()
        val ringing = call()
        state.ring(ringing, now = 0)
        assertEquals(ringing, state.end())
        assertNull(state.current)
        assertNull(state.end())
        assertNull(state.remaining(10))
    }

    @Test
    fun aMissedCallIsTheSameItemAsAMessageOnNeedsYou() {
        val missed = Calls.missed(call(seq = 4, key = "local:12"))
        assertEquals("message", missed.mode)
        assertEquals("local:12", missed.key)
        assertEquals("/?openAttention=local:12", missed.target)
        assertEquals("Deploy", missed.title)
        assertEquals(NoticeChannel.NEEDS_YOU, Calls.MISSED_CHANNEL)
        assertEquals("it replaces the item's other notification", Notices.idFor(call(key = "local:12")), Notices.idFor(missed))
    }

    @Test
    fun aCallThatReachesThePhoneLateDoesNotRing() {
        val made = java.time.Instant.parse("2026-12-09T10:00:00.000Z").toEpochMilli()
        assertEquals(5 * 60_000L, Calls.STALE_MS)
        assertFalse("at once", Calls.stale("2026-12-09T10:00:00.000Z", made))
        assertFalse("a phone clock a little behind", Calls.stale("2026-12-09T10:00:00.000Z", made - 30_000))
        assertFalse("just within the limit", Calls.stale("2026-12-09T10:00:00.000Z", made + Calls.STALE_MS))
        assertTrue("a moment after", Calls.stale("2026-12-09T10:00:00.000Z", made + Calls.STALE_MS + 1))
        assertTrue("hours later, after the connection was away", Calls.stale("2026-12-09T10:00:00.000Z", made + 3 * 60 * 60_000L))
        assertFalse("an unreadable time rings", Calls.stale("", made + 3 * 60 * 60_000L))
        assertFalse(Calls.stale("yesterday", made))
    }

    @Test
    fun theLockedCallScreenShowsNoText() {
        assertFalse(Calls.textVisible(deviceLocked = true))
        assertTrue(Calls.textVisible(deviceLocked = false))
    }

    @Test
    fun fullScreenNeedsTheGrantOnlyOnAndroid14AndLater() {
        assertTrue(Calls.needsFullScreenGrant(34, canUseFullScreenIntent = false))
        assertTrue(Calls.needsFullScreenGrant(35, canUseFullScreenIntent = false))
        assertFalse(Calls.needsFullScreenGrant(34, canUseFullScreenIntent = true))
        assertFalse(Calls.needsFullScreenGrant(33, canUseFullScreenIntent = false))
        assertFalse(Calls.needsFullScreenGrant(26, canUseFullScreenIntent = false))
    }

    @Test
    fun theCallIdIsNotOneOfTheNoticeIds() {
        assertEquals(4, Notices.ID_CALL)
        assertTrue(Notices.ID_CALL < 100)
        assertTrue(Notices.ID_CALL !in listOf(Notices.ID_CONNECTION, Notices.ID_GROUP, Notices.ID_SIGNED_OUT))
        assertTrue("the vibration is long buzzes", Calls.VIBRATION.size >= 3 && Calls.VIBRATION.drop(1).any { it >= 1000 })
    }
}
