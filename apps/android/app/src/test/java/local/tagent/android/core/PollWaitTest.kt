package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
                wait.ended(ask, cutS * 1000L, PollWait.Outcome.FAILED, now, PollFailure.RESET)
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
        // 120 fails at 100 s twice in a row (one failure is no evidence), then the wait steps down.
        assertEquals(listOf(55, 55, 55, 90, 90, 90, 120, 120, 90, 90, 90, 90), asked.take(12))
        assertEquals("120 is tried twice, then never again during the hold", 2, asked.count { it == 120 })
        assertEquals(90, wait.waitS)
        assertEquals(90, wait.ceilingS)
        assertEquals(100, wait.cutAtS)
        assertEquals(PollWait.Reason.CUT, wait.reason)
        assertTrue("the hour of polls stayed inside the hold", now < PollWait.HOLD_AFTER_CUT_MS)
        // After the hold the next held poll tries one step above again (90 s was held many times meanwhile); it fails twice there, is cut again and held again.
        val (later, _) = run(wait, 10, cutS = 100, start = now + PollWait.HOLD_AFTER_CUT_MS)
        assertEquals(listOf(90, 120, 120, 90, 90, 90, 90, 90, 90, 90), later)
    }

    /** Two failures of [kind] after [firstS] and [secondS] seconds at [asked]: the second one's answer to "was it a cut". */
    private fun twoFailures(wait: PollWait, asked: Int, firstS: Int, secondS: Int, kind: PollFailure = PollFailure.RESET): Boolean {
        wait.ended(asked, firstS * 1000L, PollWait.Outcome.FAILED, 0, kind)
        return wait.ended(asked, secondS * 1000L, PollWait.Outcome.FAILED, 1000, kind)
    }

    @Test
    fun oneFailureIsNoCut() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        assertFalse(wait.ended(180, 41_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
        assertEquals(180, wait.waitS)
        assertNull(wait.ceilingS)
        assertNull(wait.cutAtS)
        // The user's phone: failed at 41 s with a timeout: not a cut, and neither is a second one.
        val floor = PollWait(PollWait.Memory(55, null, 0, null))
        assertFalse(floor.ended(55, 41_000, PollWait.Outcome.FAILED, 0, PollFailure.READ_TIMEOUT))
        assertEquals(55, floor.waitS)
    }

    @Test
    fun twoFailuresAtTheSameWaitAndAboutTheSameTimeAreACutAtTheRealTime() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        assertTrue(twoFailures(wait, 180, 100, 103))
        assertEquals("the earlier of the two, not the wait asked", 100, wait.cutAtS)
        assertEquals(90, wait.waitS)
        assertEquals(90, wait.ceilingS)
        assertEquals(PollWait.Reason.CUT, wait.reason)
        // A gateway timeout counts the same way.
        val gateway = PollWait(PollWait.Memory(300, null, 0, null))
        assertTrue(twoFailures(gateway, 300, 62, 60, PollFailure.http(504)))
        assertEquals(60, gateway.cutAtS)
        assertEquals(25, gateway.waitS)
    }

    @Test
    fun theCutIsNotRecordedAtTheWaitAskedWhenTheFailuresCameEarlier() {
        // The old rule recorded min(elapsed, asked): failures at 33 s were "cut at 55 s" with a wait of 55 s asked, or 25 s at the floor.
        val wait = PollWait(PollWait.Memory(55, null, 0, null))
        assertTrue(twoFailures(wait, 55, 33, 34))
        assertEquals(33, wait.cutAtS)
        assertEquals(25, wait.waitS)
    }

    @Test
    fun twoFailuresAtDifferentTimesAreNoCut() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        assertFalse(twoFailures(wait, 180, 41, 100))
        assertEquals(180, wait.waitS)
        assertNull(wait.ceilingS)
        // The second one starts the evidence again: a third close to it is a cut.
        assertTrue(wait.ended(180, 101_000, PollWait.Outcome.FAILED, 2000, PollFailure.RESET))
        assertEquals(100, wait.cutAtS)
    }

    @Test
    fun twoFailuresAtDifferentWaitsAreNoCut() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        assertFalse(wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
        assertFalse(wait.ended(90, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET)) // the engine's cap, or another wait
        assertEquals(180, wait.waitS)
    }

    @Test
    fun aGatewayErrorNeverCountsHoweverOftenItComes() {
        for (status in listOf(502, 503, 521, 522, 523, 524)) {
            val wait = PollWait(PollWait.Memory(120, null, 0, null))
            repeat(5) { assertFalse("status $status", wait.ended(120, 60_000, PollWait.Outcome.FAILED, 0, PollFailure.http(status))) }
            assertEquals(120, wait.waitS)
            assertNull(wait.ceilingS)
        }
        // Other statuses are not idle cuts either; 504 and a reset are.
        val other = PollWait(PollWait.Memory(120, null, 0, null))
        repeat(3) { assertFalse(other.ended(120, 60_000, PollWait.Outcome.FAILED, 0, PollFailure.http(500))) }
        assertTrue(PollFailure.http(504).canBeIdleCut)
        assertTrue(PollFailure.RESET.canBeIdleCut)
        for (no in listOf(PollFailure.http(502), PollFailure.READ_TIMEOUT, PollFailure.CONNECT, PollFailure.BAD_ANSWER, PollFailure.UNKNOWN, PollFailure.http(429))) assertFalse(no.toString(), no.canBeIdleCut)
    }

    @Test
    fun aReadTimeoutAtTheWaitPlusGraceNeverCounts() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        val atGrace = PollWait.readTimeoutMs(180).toLong()
        repeat(3) { assertFalse(wait.ended(180, atGrace, PollWait.Outcome.FAILED, 0, PollFailure.READ_TIMEOUT)) }
        // Not even a reset that comes within 5 s of the read time-out: the engine never answered.
        repeat(3) { assertFalse(wait.ended(180, atGrace - 3_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET)) }
        assertEquals(180, wait.waitS)
        assertNull(wait.ceilingS)
        // A reset 6 s before the read time-out is still evidence.
        assertTrue(twoFailures(PollWait(PollWait.Memory(180, null, 0, null)), 180, 180 + PollWait.GRACE_S - 6, 180 + PollWait.GRACE_S - 6))
    }

    @Test
    fun aFailureThatComesFastTeachesNothingAndBreaksTheEvidence() {
        val wait = PollWait(PollWait.Memory(180, null, 0, null))
        wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET)
        wait.ended(180, 3_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET)
        assertFalse("the quick one in between started the evidence again", wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
        // A failure of unknown kind counts for nothing.
        assertFalse(wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0))
        assertEquals(180, wait.waitS)
    }

    @Test
    fun aSuccessOrANetworkChangeInBetweenResetsTheEvidence() {
        for (between in listOf(PollWait.Outcome.EMPTY, PollWait.Outcome.NOTICES, PollWait.Outcome.NETWORK_CHANGED)) {
            val wait = PollWait(PollWait.Memory(180, null, 0, null))
            wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET)
            wait.ended(180, 180_000, between, 0)
            assertFalse(between.toString(), wait.ended(180, 100_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
            assertEquals(180, wait.waitS)
        }
    }

    @Test
    fun theUsersPhoneClimbsBackAfterTheUpgrade() {
        // Stored under the old rule: the floor with a ceiling and a cut at 25 s, held for 6 h.
        val stored = PollWait.Memory(25, 25, 6 * hour, 25)
        val fresh = stored.withoutCeiling()
        assertEquals(PollWait.Memory(PollWait.START_S, null, 0, null), fresh)
        val wait = PollWait(fresh)
        assertEquals(PollWait.Reason.START, wait.reason)
        // Held polls grow it to 300 s again, inside the hold the old rule would still have been in.
        val (asked, _) = run(wait, 20, cutS = null, start = hour)
        assertEquals(PollWait.MAX_S, asked.last())
        assertEquals(PollWait.MAX_S, wait.waitS)
        // A wait above the start is kept, and so is a record without a ceiling.
        assertEquals(PollWait.Memory(120, null, 0, null), PollWait.Memory(120, 120, 99, 130).withoutCeiling())
        val plain = PollWait.Memory(180, null, 0, null)
        assertEquals(plain, plain.withoutCeiling())
    }

    @Test
    fun theStoredCeilingsAreDroppedOnceOnly() {
        val store = MemoryStore()
        store.putString("wait:vpn+wifi", PollWait.Memory(25, 25, 6 * hour, 25).encode())
        store.putString("wait:cellular", PollWait.Memory(90, 90, 6 * hour, 100).encode())
        store.putString("wait:wifi", PollWait.Memory(240, null, 0, null).encode())
        store.putString("wait:other", "nonsense")
        store.putString("counters", "kept")
        val keys = listOf("wait:vpn+wifi", "wait:cellular", "wait:wifi", "wait:other", "counters")
        assertTrue(PollWait.upgradeStored(store, keys, "wait:"))
        assertEquals(PollWait.Memory(PollWait.START_S, null, 0, null), PollWait.Memory.decode(store.getString("wait:vpn+wifi")))
        assertEquals("a wait above the start is kept", PollWait.Memory(90, null, 0, null), PollWait.Memory.decode(store.getString("wait:cellular")))
        assertEquals(PollWait.Memory(240, null, 0, null), PollWait.Memory.decode(store.getString("wait:wifi")))
        assertEquals("nonsense", store.getString("wait:other"))
        assertEquals("kept", store.getString("counters"))
        assertEquals(PollWait.RULES, store.getString(PollWait.RULES_KEY))
        // A real cut found after the upgrade is kept at the next start.
        store.putString("wait:wifi", PollWait.Memory(90, 90, 6 * hour, 100).encode())
        assertFalse(PollWait.upgradeStored(store, keys, "wait:"))
        assertEquals(PollWait.Memory(90, 90, 6 * hour, 100), PollWait.Memory.decode(store.getString("wait:wifi")))
    }

    @Test
    fun theFailureOfACallIsToldFromTheException() {
        assertEquals(PollFailure.READ_TIMEOUT, PollFailure.of(java.net.SocketTimeoutException("Read timed out")))
        assertEquals(PollFailure.CONNECT, PollFailure.of(java.net.SocketTimeoutException("failed to connect to /1.2.3.4 (port 443) after 6000ms")))
        assertEquals(PollFailure.CONNECT, PollFailure.of(java.net.ConnectException("Connection refused")))
        assertEquals(PollFailure.CONNECT, PollFailure.of(java.net.UnknownHostException("no host")))
        assertEquals(PollFailure.RESET, PollFailure.of(java.net.SocketException("Connection reset")))
        assertEquals(PollFailure.RESET, PollFailure.of(java.io.EOFException("unexpected end of stream")))
        assertEquals(PollFailure.UNKNOWN, PollFailure.of(IllegalStateException("x")))
        assertEquals("502", PollFailure.http(502).label)
        assertEquals("timeout", PollFailure.READ_TIMEOUT.label)
        assertEquals("reset", PollFailure.RESET.label)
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

    @Test
    fun notConnectedAsksForAnImmediateAnswerAndConnectedAsksTheLearntWait() {
        assertEquals(0, PollWait.askedWhen(connected = false, learntS = 300))
        assertEquals(0, PollWait.askedWhen(connected = false, learntS = 55))
        assertEquals(300, PollWait.askedWhen(connected = true, learntS = 300))
        assertEquals(55, PollWait.askedWhen(connected = true, learntS = 55))
    }

    @Test
    fun theImmediatePollDoesNotChangeWhatWasLearnt() {
        val wait = PollWait()
        run(wait, 12, cutS = null)
        val before = wait.memory
        val askedBefore = wait.askS(0)
        // An empty answer at once, a failure and a network change of the immediate poll: nothing moves (no growth, no cut, no engine cap).
        repeat(10) {
            assertFalse(wait.ended(PollWait.IMMEDIATE_S, 30, PollWait.Outcome.EMPTY, 0))
            assertFalse(wait.ended(PollWait.IMMEDIATE_S, 25_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
            assertFalse(wait.ended(PollWait.IMMEDIATE_S, 25_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
            wait.ended(PollWait.IMMEDIATE_S, 30, PollWait.Outcome.NETWORK_CHANGED, 0)
        }
        assertEquals(before, wait.memory)
        assertEquals(askedBefore, wait.askS(0))
        assertNull(wait.engineCapS)
    }

    @Test
    fun theImmediatePollDoesNotTurnTwoFailuresIntoACut() {
        val wait = PollWait()
        // A held failure, then an immediate one, then a held failure at the same time: the immediate one must not be counted or reset the evidence.
        assertFalse(wait.ended(55, 30_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
        assertFalse(wait.ended(PollWait.IMMEDIATE_S, 30, PollWait.Outcome.EMPTY, 0))
        assertTrue(wait.ended(55, 30_000, PollWait.Outcome.FAILED, 0, PollFailure.RESET))
    }
}
