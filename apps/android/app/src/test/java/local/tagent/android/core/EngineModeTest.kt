package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EngineModeTest {
    private val minute = 60_000L
    private val start = 1_000 * minute

    @Test
    fun theHintAppearsAfterTwoMinutesOfNoConnectionOrFiveMinutesWithoutAResult() {
        assertNull("only a run in engine mode", EngineMode.hint(false, start + 99 * minute, null, start, start))
        assertNull("all is well", EngineMode.hint(true, start + minute, start, start, null))
        assertNull("can't reach for 1 min 59 s", EngineMode.hint(true, start + 119_000, start + 119_000, start, start))
        assertEquals(EngineMode.Hint(EngineMode.Reason.UNREACHABLE, start), EngineMode.hint(true, start + 2 * minute, start + 2 * minute, start, start))
        assertNull("results 4 min old", EngineMode.hint(true, start + 4 * minute, start, start, null))
        assertEquals("results 5 min old", EngineMode.Hint(EngineMode.Reason.STALE, start), EngineMode.hint(true, start + 5 * minute, start, start, null))
        assertEquals("never heard: the run's start counts as current", EngineMode.Hint(EngineMode.Reason.STALE, start), EngineMode.hint(true, start + 5 * minute, null, start, null))
        assertNull(EngineMode.hint(true, start + 4 * minute, null, start, null))
        assertEquals("the unreachable cause is named first", EngineMode.Reason.UNREACHABLE, EngineMode.hint(true, start + 9 * minute, start, start, start)!!.reason)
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
