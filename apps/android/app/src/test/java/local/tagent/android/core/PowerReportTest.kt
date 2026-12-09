package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PowerReportTest {
    private val hour = 3_600_000L

    @Test
    fun theRecordRoundTripsAndRefusesNonsense() {
        val counts = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14)
        assertEquals(counts, PowerCounts.decode(counts.encode()))
        assertEquals(PowerCounts(), PowerCounts.decode(PowerCounts().encode()))
        for (bad in listOf(null, "", "1,2", "1,2,3,4,5,6,7,8,9,10,11,12,13,x", "1,2,3,4,5,6,7,8,9,10,11,12,13,-1", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15")) {
            assertNull(bad, PowerCounts.decode(bad))
        }
    }

    @Test
    fun countsMadeBeforeTheRecordWasReadAreAdded() {
        val saved = PowerCounts(sinceMs = 100, polls = 10, skipEvents = 5)
        val early = PowerCounts(sinceMs = 999, polls = 1, skipEvents = 2, screenOffMs = 7)
        assertEquals(PowerCounts(sinceMs = 100, polls = 11, skipEvents = 7, screenOffMs = 7), saved.plus(early))
    }

    @Test
    fun durations() {
        assertEquals("40 s", PowerReport.duration(40_000))
        assertEquals("12 min", PowerReport.duration(12 * 60_000L + 5_000))
        assertEquals("3 h 12 min", PowerReport.duration(3 * hour + 12 * 60_000L))
        assertEquals("0 s", PowerReport.duration(-5))
    }

    @Test
    fun theLinesSayWhatRanFirstAndHoldNoAddress() {
        val counts = PowerCounts(sinceMs = 0, polls = 24, pollHeldMs = 24 * 150_000L, pollCuts = 1, networkChanges = 2, rowPosts = 3, rowSkipped = 4,
            coreStarts = 1, coreEnded = 0, skipEvents = 300, skipScans = 12, skipContentOn = 6, pagePauses = 2, screenOffMs = hour)
        val features = PowerFeatures(notifications = true, vpn = true, skipAds = true, ball = false, rowHidden = true)
        val wait = PowerWait(90, "vpn+cellular", PollWait.Reason.CUT, 100, null)
        val lines = PowerReport.lines(counts, features, wait, nowMs = 2 * hour, screenOffNowMs = 30 * 60_000L, skipAdsEventsNow = "window changes")
        assertEquals("Notifications on · VPN on · Skip ads on · Floating ball off · Ongoing notification hidden", lines[0])
        assertEquals("Counting for 2 h 0 min", lines[1])
        assertEquals("Polls: 24, 12.0 an hour, held 150 s on average; cut 1, network changes 2", lines[2])
        assertEquals("Poll wait: 90 s on vpn+cellular (cut at 100 s, held below it for 6 h)", lines[3])
        assertEquals("Ongoing notification posts: 3, 4 left out while hidden", lines[4])
        assertEquals("VPN core starts: 1, ended by itself: 0", lines[5])
        assertEquals("Skip ads: 300 events, 12 scans, 6 scan windows; asks for window changes now", lines[6])
        assertEquals("Page timers paused in the background: 2", lines[7])
        assertEquals("Screen off: 1 h 30 min", lines[8])
        assertTrue(lines.none { it.contains("http") || it.contains("://") })
    }

    @Test
    fun theWaitLineForEachReason() {
        assertEquals("Poll wait: the connection is off", PowerReport.waitLine(null))
        assertEquals("Poll wait: 55 s on wifi (starting value)", PowerReport.waitLine(PowerWait(55, "wifi", PollWait.Reason.START, null, null)))
        assertEquals("Poll wait: 300 s on wifi (grown while polls came back on time)", PowerReport.waitLine(PowerWait(300, "wifi", PollWait.Reason.GROWN, null, null)))
        assertEquals("Poll wait: 30 s on cellular (the engine answers after 30 s)", PowerReport.waitLine(PowerWait(30, "cellular", PollWait.Reason.ENGINE_CAP, null, 30)))
    }
}
