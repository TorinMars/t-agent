package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PollEndTest {
    private fun notice(seq: Long) = Notice(seq, "2026-12-07T10:00:00.000Z", "item", "Fix login", "Approve", null, "waiting_user", "local:$seq", null, false)
    private fun event(seq: Long, topic: String = "vpn-apps") = EngineEvent(seq, topic)
    private fun answer(seq: Long, notices: List<Notice> = emptyList(), events: List<EngineEvent> = emptyList(), skipped: Int = 0) =
        PollAnswer.Notices(seq, notices, events, skipped = skipped)

    private fun end(saved: Long?, answer: PollAnswer, asked: Int = 300, elapsedS: Int = 300) = PollEnds.of(saved, answer, asked, elapsedS * 1000L)

    @Test
    fun anEmptyAnswerAtTheEndOfTheWaitWasHeld() {
        assertEquals(PollEnd.HELD, end(9, answer(9)))
        assertEquals("within 5 s of the wait still counts as held", PollEnd.HELD, end(9, answer(9), elapsedS = 295))
        assertEquals(PollEnd.HELD, end(9, answer(9), asked = 55, elapsedS = 55))
    }

    @Test
    fun anEmptyAnswerWellBeforeTheWaitIsEarlyAndEmpty() {
        assertEquals(PollEnd.EARLY, end(9, answer(9), elapsedS = 294))
        assertEquals(PollEnd.EARLY, end(9, answer(9), elapsedS = 0))
        assertEquals("a first poll (nothing saved) is an answer at once", PollEnd.EARLY, end(null, answer(9), elapsedS = 0))
    }

    @Test
    fun noticesAndEventsAreToldApart() {
        assertEquals(PollEnd.NOTICES, end(5, answer(6, listOf(notice(6))), elapsedS = 3))
        assertEquals(PollEnd.EVENTS, end(5, answer(6, events = listOf(event(6))), elapsedS = 3))
        assertEquals(PollEnd.BOTH, end(5, answer(7, listOf(notice(6)), listOf(event(7))), elapsedS = 3))
        assertEquals("a notice that came at the end of the wait is still a notice", PollEnd.NOTICES, end(5, answer(6, listOf(notice(6)))))
    }

    @Test
    fun anAnswerWithNothingTheAppUsesIsToldApartFromAnEmptyOne() {
        // Notices the app has already (seq not above what it saved).
        assertEquals(PollEnd.UNUSED, end(9, answer(9, listOf(notice(9))), elapsedS = 3))
        // An event of a topic the app does not know, and one it has already.
        assertEquals(PollEnd.UNUSED, end(9, answer(10, events = listOf(event(10, "a-later-topic"))), elapsedS = 3))
        assertEquals(PollEnd.UNUSED, end(9, answer(9, events = listOf(event(9))), elapsedS = 3))
        // Entries that could not be read.
        assertEquals(PollEnd.UNUSED, end(9, answer(9, skipped = 1), elapsedS = 3))
        // Only the seq moved.
        assertEquals(PollEnd.UNUSED, end(9, answer(12), elapsedS = 3))
        // A first poll takes no events.
        assertEquals(PollEnd.UNUSED, end(null, answer(5, events = listOf(event(5))), elapsedS = 0))
    }

    @Test
    fun resetAndInvalidAnswers() {
        assertEquals(PollEnd.RESET, end(9, PollAnswer.Reset(2), elapsedS = 1))
        assertEquals(PollEnd.FAILED, end(9, PollAnswer.Invalid, elapsedS = 1))
    }

    @Test
    fun theKeysAreDistinctAndFitTheRecord() {
        val names = PollEnd.values().map { it.countName } + PollEnds.EARLY_FAST + PollEnds.SERVICE_STARTS
        assertEquals(names.size, names.toSet().size)
        val counts = PowerCounts(extra = names.associateWith { 1L })
        assertEquals(counts, PowerCounts.decode(counts.encode()))
    }

    @Test
    fun theParserCountsWhatItLeftOut() {
        val parsed = Notices.parse(
            """{"seq":4,"notices":[{"seq":1,"kind":"nope","title":"x","text":"y"},{"seq":2,"kind":"item","title":"Fix","text":"Go"}],"events":[{"seq":3,"topic":"vpn-apps"},{"nope":1}]}""",
        ) as PollAnswer.Notices
        assertEquals(1, parsed.notices.size)
        assertEquals(1, parsed.events.size)
        assertEquals(2, parsed.skipped)
        assertEquals(0, (Notices.parse("""{"seq":4,"notices":[]}""") as PollAnswer.Notices).skipped)
        assertTrue(parsed.notices.isNotEmpty())
    }
}
