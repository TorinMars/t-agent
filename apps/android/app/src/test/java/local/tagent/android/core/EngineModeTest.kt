package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EngineModeTest {
    private val minute = 60_000L
    private val start = 1_000 * minute

    private val wait = 5 * minute // the poll's wait in these tests (the longest the app asks)

    private fun report(answeredMs: Long, agoS: Long?, twinS: Long? = null) = EngineMode.Report(answeredMs, agoS, twinS, 60)

    @Test
    fun theHintAppearsAfterTwoMinutesOfNoConnectionOrWhenTheEngineItselfReportsOldResults() {
        assertNull("only a run in engine mode", EngineMode.hint(false, start + 99 * minute, null, start, start, wait, start))
        assertNull("all is well", EngineMode.hint(true, start + minute, report(start, 20), start, null, wait, start))
        assertNull("can't reach for 1 min 59 s", EngineMode.hint(true, start + 119_000, report(start, 20), start, start, wait, start))
        assertEquals(EngineMode.Hint(EngineMode.Reason.UNREACHABLE, start), EngineMode.hint(true, start + 2 * minute, report(start, 20), start, start, wait, start))
        assertEquals("the unreachable cause is named first", EngineMode.Reason.UNREACHABLE, EngineMode.hint(true, start + 9 * minute, report(start, 600), start, start, wait, start)!!.reason)
    }

    @Test
    fun resultsThatTheEngineSaidWereFreshAreFreshHoweverLongAgoThePhoneLastAsked() {
        // The poll waits up to 5 minutes: the last answer said "tested 100 s ago" and came 4 minutes ago. The old rule counted 4 min + 100 s >= 5 min and showed the hint.
        val answer = report(start, 100)
        assertNull("4 min after a fresh answer, a 5 min poll wait", EngineMode.hint(true, start + 4 * minute, answer, start, null, wait, start))
        assertNull("6 min after it: still inside the wait and 2 minutes", EngineMode.hint(true, start + 6 * minute, answer, start, null, wait, start))
        assertEquals("no answer for longer than the wait + 2 min is the unreachable path, not stale", EngineMode.Hint(EngineMode.Reason.UNREACHABLE, start),
            EngineMode.hint(true, start + 7 * minute + 1, answer, start, null, wait, start))
        assertEquals("a short wait means a shorter silence is already too long", EngineMode.Reason.UNREACHABLE, EngineMode.hint(true, start + 4 * minute, answer, start, null, minute, start)!!.reason)
    }

    @Test
    fun theStaleHintNeedsTheLatestAnswerToReportAnOldRound() {
        assertNull("the engine reports exactly 5 min", EngineMode.hint(true, start + minute, report(start, 300), start, null, wait, start))
        assertEquals("reports 5 min 1 s: stale, since the round", EngineMode.Hint(EngineMode.Reason.STALE, start - 301_000), EngineMode.hint(true, start + minute, report(start, 301), start, null, wait, start))
        assertNull("no answer yet and the run is 4 min old", EngineMode.hint(true, start + 4 * minute, null, start, null, wait, start))
        assertEquals("an answer with no round at all, 6 min into the run", EngineMode.Hint(EngineMode.Reason.STALE, start), EngineMode.hint(true, start + 6 * minute, report(start + 6 * minute, null), start, null, wait, start))
        assertNull("an answer with no round yet, 1 min into the run", EngineMode.hint(true, start + minute, report(start + minute, null), start, null, wait, start))
    }

    @Test
    fun theSilenceOfASleepingPhoneIsNotUnreachable() {
        assertNull("screen off for 3 h: no age hint", EngineMode.hint(true, start + 180 * minute, report(start, 20), start, null, wait, null))
        assertEquals("a real failed connection still shows with the screen off", EngineMode.Reason.UNREACHABLE, EngineMode.hint(true, start + 180 * minute, report(start, 20), start, start + 177 * minute, wait, null)!!.reason)
        val on = start + 180 * minute
        assertNull("just after the screen came on, the poll gets its full wait", EngineMode.hint(true, on + 6 * minute, report(start, 20), start, null, wait, on))
        assertEquals("after the wait and the slack the silence counts again", EngineMode.Reason.UNREACHABLE, EngineMode.hint(true, on + 7 * minute + 1, report(start, 20), start, null, wait, on)!!.reason)
    }

    @Test
    fun aTwinRestartedForAProfileChangeGetsThreeMinutesBeforeTheHint() {
        assertNull("the engine reports a twin that started 10 s ago and a round 8 min old", EngineMode.hint(true, start + minute, report(start, 480, twinS = 10), start, null, wait, start))
        assertNull("2 min 50 s after the twin start (10 s at the answer, answer 2 min 40 s ago)", EngineMode.hint(true, start + 160_000, report(start, 480, twinS = 10), start, null, wait, start))
        assertEquals("3 min after the twin start: the old round counts again", EngineMode.Reason.STALE, EngineMode.hint(true, start + 170_000, report(start, 480, twinS = 10), start, null, wait, start)!!.reason)
        assertEquals("a twin that has run for an hour is not in grace", EngineMode.Reason.STALE, EngineMode.hint(true, start + minute, report(start, 480, twinS = 3600), start, null, wait, start)!!.reason)
    }

    @Test
    fun theFastestMemberOfAGroupTestIsChosenWithoutAnyDataOfTheEngine() {
        val body = """{"A":300,"B":90,"C":0,"DIRECT":5,"D":120}"""
        assertEquals("B", DialFailures.fastest(body, emptySet()))
        assertEquals("D", DialFailures.fastest(body, setOf("B")))
        assertNull(DialFailures.fastest(body, setOf("A", "B", "D")))
        assertNull(DialFailures.fastest("""{"message":"Timeout"}""", emptySet()))
        assertNull(DialFailures.fastest(null, emptySet()))
    }
}
