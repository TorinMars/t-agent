package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PollWaitTest {
    private val hour = 60 * 60 * 1000L

    /** Runs polls on a network that cuts every connection idle for [cutS] seconds (null: never), and returns the waits asked, in order. */
    private fun run(wait: PollWait, polls: Int, cutS: Int?, start: Long = 0L, engineCapS: Int = 600): Pair<List<Int>, Long> {
        var now = start
        val asked = ArrayList<Int>()
        repeat(polls) {
            val ask = wait.askS(now)
            asked.add(ask)
            val held = minOf(ask, engineCapS)
            if (cutS != null && cutS < held) {
                now += cutS * 1000L
                wait.ended(ask, cutS * 1000L, PollWait.Outcome.FAILED, now)
            } else {
                now += held * 1000L
                wait.ended(ask, held * 1000L, PollWait.Outcome.EMPTY, now)
            }
            now += 100
        }
        return asked to now
    }

    @Test
    fun startsAt55AndGrowsStepByStepTo300() {
        val wait = PollWait()
        assertEquals(55, wait.askS(0))
        assertEquals(PollWait.Reason.START, wait.reason)
        val (asked, _) = run(wait, 20, cutS = null)
        assertEquals(listOf(55, 55, 55, 90, 90, 90, 120, 120, 120, 180, 180, 180, 240, 240, 240, 300, 300, 300, 300, 300), asked)
        assertEquals(PollWait.Reason.GROWN, wait.reason)
        assertEquals(PollWait.MAX_S, wait.waitS)
    }

    @Test
    fun aCutAt100SecondsStepsDownAndHoldsWithoutFlapping() {
        // A proxy (or Cloudflare) that ends a connection idle for 100 s.
        val wait = PollWait()
        val (asked, now) = run(wait, 60, cutS = 100)
        assertEquals(listOf(55, 55, 55, 90, 90, 90, 120, 90, 90, 90, 90), asked.take(11))
        assertEquals("120 is tried once, then never again during the hold", 1, asked.count { it == 120 })
        assertEquals(90, wait.waitS)
        assertEquals(90, wait.ceilingS)
        assertEquals(100, wait.cutAtS)
        assertEquals(PollWait.Reason.CUT, wait.reason)
        assertTrue("the hour of polls stayed inside the hold", now < PollWait.HOLD_AFTER_CUT_MS)
        // After the hold the next held poll tries one step above again (90 s was held many times meanwhile); it is cut again and held again.
        val (later, _) = run(wait, 10, cutS = 100, start = now + PollWait.HOLD_AFTER_CUT_MS)
        assertEquals(listOf(90, 120, 90, 90, 90, 90, 90, 90, 90, 90), later)
    }

    @Test
    fun aSilentDropEndedByTheReadTimeoutStepsBelowTheWaitAsked() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        // The answer never arrived: the read time-out (wait + grace) ended it.
        wait.ended(180, PollWait.readTimeoutMs(180).toLong(), PollWait.Outcome.FAILED, 1000)
        assertEquals(120, wait.waitS)
        assertEquals(180, wait.cutAtS)
    }

    @Test
    fun aCutVeryEarlyFallsToTheOldFloor() {
        val wait = PollWait()
        wait.ended(55, 30_000, PollWait.Outcome.FAILED, 0)
        assertEquals(PollWait.MIN_S, wait.waitS)
        assertEquals(PollWait.MIN_S, wait.askS(0))
    }

    @Test
    fun quickFailuresNoticesAndNetworkChangesTeachNothing() {
        val wait = PollWait(PollWait.Memory(120, null, 0, null))
        wait.ended(120, 3_000, PollWait.Outcome.FAILED, 0) // the network was down: an ordinary failure
        wait.ended(120, 40_000, PollWait.Outcome.NOTICES, 0)
        wait.ended(120, 80_000, PollWait.Outcome.NETWORK_CHANGED, 0)
        assertEquals(120, wait.waitS)
        assertNull(wait.ceilingS)
    }

    @Test
    fun aNoticeInTheMiddleDoesNotResetTheCountOfHeldPolls() {
        val wait = PollWait()
        wait.ended(55, 55_000, PollWait.Outcome.EMPTY, 0)
        wait.ended(55, 10_000, PollWait.Outcome.NOTICES, 0)
        wait.ended(55, 55_000, PollWait.Outcome.EMPTY, 0)
        wait.ended(55, 54_000, PollWait.Outcome.EMPTY, 0) // within EARLY_S of the deadline: held
        assertEquals(90, wait.waitS)
    }

    @Test
    fun anOlderEngineThatCapsAt30IsAskedAtItsCapAndProbedAgainHourly() {
        val wait = PollWait()
        val (asked, now) = run(wait, 5, cutS = null, engineCapS = 30)
        assertEquals(listOf(55, 30, 30, 30, 30), asked)
        assertEquals(30, wait.engineCapS)
        assertEquals(PollWait.Reason.ENGINE_CAP, wait.reason)
        assertEquals("the learnt wait did not grow on the engine's short answers", 55, wait.waitS)
        // An hour later the full wait is asked once: the engine (updated meanwhile) holds it.
        val (later, _) = run(wait, 4, cutS = null, start = now + hour)
        assertEquals(listOf(55, 55, 55, 90), later)
    }

    @Test
    fun anEngineThatIgnoresTheWaitChangesNothing() {
        val wait = PollWait()
        wait.ended(55, 50, PollWait.Outcome.EMPTY, 0)
        assertNull(wait.engineCapS)
        assertEquals(55, wait.askS(0))
    }

    @Test
    fun theMemoryRoundTripsAndRefusesNonsense() {
        val memory = PollWait.Memory(90, 90, 123456789L, 100)
        assertEquals(memory, PollWait.Memory.decode(memory.encode()))
        assertEquals(PollWait.Memory(240, null, 0, null), PollWait.Memory.decode(PollWait.Memory(240, null, 0, null).encode()))
        for (bad in listOf(null, "", "x", "91,,0,", "90,91,0,", "90,,x,", "90,,0", "9999,,0,")) assertNull(bad, PollWait.Memory.decode(bad))
        val restored = PollWait(memory)
        assertEquals(90, restored.askS(0))
        assertEquals(PollWait.Reason.CUT, restored.reason)
        // Inside the hold it does not grow above the ceiling.
        run(restored, 6, cutS = null, start = 0)
        assertEquals(90, restored.waitS)
    }

    @Test
    fun theReadTimeoutFollowsTheWait() {
        assertEquals(70_000, PollWait.readTimeoutMs(55))
        assertEquals(315_000, PollWait.readTimeoutMs(300))
    }

    @Test
    fun networkKeys() {
        assertEquals("wifi", PollWait.networkKey(vpn = false, wifi = true, cellular = false, ethernet = false))
        assertEquals("cellular", PollWait.networkKey(vpn = false, wifi = false, cellular = true, ethernet = false))
        assertEquals("vpn+cellular", PollWait.networkKey(vpn = true, wifi = false, cellular = true, ethernet = false))
        assertEquals("vpn+other", PollWait.networkKey(vpn = true, wifi = false, cellular = false, ethernet = false))
        assertEquals("ethernet", PollWait.networkKey(vpn = false, wifi = false, cellular = false, ethernet = true))
    }
}
