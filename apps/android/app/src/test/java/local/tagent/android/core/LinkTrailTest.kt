package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkTrailTest {
    private val wall = 1_766_224_800_000L // 2025-12-20T10:00:00Z

    /** A trail that has been connected since 0. */
    private fun connected(): LinkTrail = LinkTrail().also {
        it.started(0, wall, "wifi", true)
        it.state(NotifyConnection.CONNECTING, 0)
        it.state(NotifyConnection.CONNECTED, 100)
    }

    private fun LinkTrail.breakAt(nowMs: Long, reason: UnreachableReason = UnreachableReason.READ_TIMEOUT, screenOn: Boolean = false, net: String? = "wifi") {
        failed(reason, nowMs, wall + nowMs, net, screenOn, 315_000)
        state(NotifyConnection.UNREACHABLE, nowMs)
    }

    @Test
    fun aShortBreakKeepsWhatTheLineShowed() {
        val trail = connected()
        trail.breakAt(20_000)
        assertEquals(CalmConnection(NotifyConnection.CONNECTED, 10_000), trail.calm(20_000))
        assertEquals(CalmConnection(NotifyConnection.CONNECTED, 1), trail.calm(29_999))
        val record = trail.state(NotifyConnection.CONNECTED, 29_999)!!
        assertFalse(record.orange)
        assertEquals(9, record.durationS)
        assertEquals(CalmConnection(NotifyConnection.CONNECTED, null), trail.calm(30_000))
    }

    @Test
    fun aLongBreakTurnsOrangeAtTenSecondsAlsoAfterSleep() {
        val trail = connected()
        trail.breakAt(20_000)
        assertEquals(CalmConnection(NotifyConnection.UNREACHABLE, null), trail.calm(30_000))
        // Asleep for an hour in the middle: the first look tells the truth.
        assertEquals(CalmConnection(NotifyConnection.UNREACHABLE, null), trail.calm(3_600_000))
        val record = trail.state(NotifyConnection.CONNECTED, 3_620_000)!!
        assertTrue(record.orange)
        assertEquals(3_600, record.durationS)
    }

    @Test
    fun repeatedFailuresDoNotRestartTheTenSecondsAndEachNewBreakStartsItsOwn() {
        val trail = connected()
        trail.breakAt(20_000)
        trail.breakAt(27_000, UnreachableReason.http(502))
        assertEquals(CalmConnection(NotifyConnection.UNREACHABLE, null), trail.calm(30_000))
        trail.state(NotifyConnection.CONNECTED, 31_000)
        trail.breakAt(40_000)
        assertEquals(CalmConnection(NotifyConnection.CONNECTED, 10_000), trail.calm(40_000))
    }

    @Test
    fun aStartOfTheServiceHasNothingBeforeIt() {
        val trail = LinkTrail()
        trail.started(0, wall, null, true)
        trail.state(NotifyConnection.CONNECTING, 0)
        assertEquals(CalmConnection(null, 10_000), trail.calm(0))
        assertEquals(CalmConnection(NotifyConnection.CONNECTING, null), trail.calm(10_000))
    }

    @Test
    fun aServiceThatHasNotStartedIsGivenTenSecondsFromTheFirstLook() {
        val trail = LinkTrail()
        assertEquals(CalmConnection(null, 10_000), trail.calm(5_000))
        assertEquals(CalmConnection(NotifyConnection.OFF, null), trail.calm(15_000))
        // A stop forgets what was before and the time that passed.
        val again = connected()
        again.state(NotifyConnection.OFF, 1_000)
        again.started(3_600_000, wall, "wifi", true)
        again.state(NotifyConnection.CONNECTING, 3_600_000)
        assertEquals(CalmConnection(null, 10_000), again.calm(3_600_000))
    }

    @Test
    fun whatNeedsThePersonIsNeverHeldBackAlsoDuringABreak() {
        for (red in listOf(NotifyConnection.MAIN_ENGINE_ONLY, NotifyConnection.ENGINE_TOO_OLD)) {
            val trail = connected()
            trail.breakAt(20_000)
            val record = trail.state(red, 21_000)!!
            assertEquals("needs", record.end)
            assertFalse(record.orange)
            assertEquals(CalmConnection(red, null), trail.calm(21_000))
        }
    }

    @Test
    fun theRecordSaysWhenHowLongWhyAndWhere() {
        val trail = connected()
        trail.breakAt(20_000)
        trail.network("cell", changed = true)
        trail.failed(UnreachableReason.http(502), 22_000, wall + 22_000, "cell", true, 40)
        val record = trail.state(NotifyConnection.CONNECTED, 34_500)
        assertEquals(LinkBreak(wall + 20_000, 14, "read_timeout", "http_502", 2, 315, "wifi", true, false, orange = true, start = false, end = "back"), record)
        assertNull("one record a break", trail.state(NotifyConnection.CONNECTED, 35_000))
    }

    @Test
    fun aStartIsRecordedAsSuchAndAStopEndsABreak() {
        val start = LinkTrail()
        start.started(0, wall, null, false)
        start.state(NotifyConnection.CONNECTING, 0)
        start.network("wifi", changed = false)
        assertEquals(LinkBreak(wall, 0, null, null, 0, null, "wifi", false, false, orange = false, start = true, end = "back"), start.state(NotifyConnection.CONNECTED, 400))
        val trail = connected()
        trail.breakAt(20_000, UnreachableReason.REFUSED)
        assertEquals("stopped", trail.state(NotifyConnection.OFF, 21_000)!!.end)
        // A poll that fails after the stop belongs to no break.
        trail.failed(UnreachableReason.RESET, 21_500, wall, "wifi", true, 10)
        assertFalse(trail.broken)
    }

    @Test
    fun aFailureWhileTheStateStaysConnectedIsABreakThatDoesNotTurnOrange() {
        val trail = connected()
        trail.failed(UnreachableReason.CONNECT_TIMEOUT, 20_000, wall, "wifi", true, 15_000)
        assertTrue(trail.broken)
        assertEquals(CalmConnection(NotifyConnection.CONNECTED, null), trail.calm(50_000))
        assertFalse(trail.state(NotifyConnection.CONNECTED, 50_000)!!.orange)
    }

    @Test
    fun manyShortBreaksAreCutToTwelveAnHourAndCounted() {
        val trail = connected()
        var recorded = 0
        for (index in 0 until 30) {
            val at = 20_000L + index * 1_000L * 60
            trail.breakAt(at)
            if (trail.state(NotifyConnection.CONNECTED, at + 1_000) != null) recorded++
        }
        // The start of the helper is the hour's first record.
        assertEquals(RecordLimit.CALM_PER_HOUR - 1, recorded)
        // A break that turned orange has its own count, and carries how many were left out.
        trail.breakAt(2_000_000)
        assertEquals(19, trail.state(NotifyConnection.CONNECTED, 2_020_000)!!.skipped)
        trail.breakAt(4_000_000)
        assertEquals(0, trail.state(NotifyConnection.CONNECTED, 4_001_000)!!.skipped)
    }

    @Test
    fun anEarlyWakeIsAllowedOnceInFiveSeconds() {
        val gate = KickGate()
        assertTrue(gate.pass(1_000))
        assertFalse(gate.pass(5_999))
        assertTrue(gate.pass(6_000))
        assertFalse(gate.pass(6_001))
    }

    @Test
    fun theLogLineHoldsOnlyKindsNumbersAndWords() {
        val line = VpnLogEvents.line(VpnLogEvents.linkBreak(LinkBreak(wall, 14, "read_timeout", "http_502", 2, 315, "wifi", false, false, true, false, "back")))
        assertEquals(
            """{"t":"2025-12-20T10:00:00Z","kind":"break","dur_s":14,"first":"read_timeout","last":"http_502","tries":2,"poll_s":315,"net":"wifi","net_changed":false,"screen":false,"orange":true,"start":false,"end":"back"}""",
            line,
        )
        assertTrue(line.toByteArray().size < 300)
    }
}
