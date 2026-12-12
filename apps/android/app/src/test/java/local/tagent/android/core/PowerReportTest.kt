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
        assertEquals("Poll ends: 0 held to the wait, 0 with notices, 0 with events, 0 with both, 0 with nothing the app uses, 0 early and empty, 0 reset, 0 network changes, 0 failures; service starts 0", lines[3])
        assertEquals("Poll wait: 90 s on vpn+cellular (cut at 100 s, held below it for 6 h)", lines[4])
        assertEquals("Poll failures: none", lines[5])
        assertEquals("Ongoing notification posts: 3, 4 left out while hidden", lines[6])
        assertEquals("VPN core starts: 1, ended by itself: 0; profile reloads without a restart: 0", lines[7])
        assertEquals("Skip ads: 300 events, 12 scans, 6 scan windows; asks for window changes now", lines[8])
        assertEquals("Page timers paused in the background: 2", lines[9])
        assertEquals("Screen off: 1 h 30 min", lines[10])
        assertEquals("Engine events: none", lines[11])
        assertEquals("VPN node tests: 0 choices of the engine applied, 0 test rounds of this phone", lines[12])
        assertEquals("VPN files from the engine: 0, 0.0 MB over wifi, 0.0 MB over cellular", lines[13])
        assertEquals("VPN restored: 0 (boot 0, update 0, restart 0)", lines[14])
        assertTrue(lines.none { it.contains("http") || it.contains("://") })
    }

    @Test
    fun theEventsOfTheEngineAreCountedPerTopicAndKeptInTheRecord() {
        assertEquals("Engine events: none", PowerReport.eventsLine(emptyMap()))
        assertEquals("Engine events: 3 (skip-rules 1, vpn-profile 2)", PowerReport.eventsLine(mapOf("vpn-profile" to 2L, "skip-rules" to 1L, "vpn-apps" to 0L)))
        val counts = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, mapOf("vpn-profile" to 2L, "app-update" to 1L))
        assertEquals(counts, PowerCounts.decode(counts.encode()))
        assertEquals("1,2,3,4,5,6,7,8,9,10,11,12,13,14,app-update:1|vpn-profile:2", counts.encode())
        assertEquals("a record of the version before events still reads", PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14), PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14"))
        for (bad in listOf("1,2,3,4,5,6,7,8,9,10,11,12,13,14,vpn:x", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,Bad Topic:1", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,a:1:2", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,a:-1")) {
            assertNull(bad, PowerCounts.decode(bad))
        }
        val added = PowerCounts(events = mapOf("vpn-apps" to 1L)).plus(PowerCounts(events = mapOf("vpn-apps" to 2L, "skip-rules" to 1L)))
        assertEquals(mapOf("vpn-apps" to 3L, "skip-rules" to 1L), added.events)
    }

    @Test
    fun theNodeTestCountsAreA16thFieldThatOlderRecordsDoNotNeed() {
        val extra = mapOf(PowerCounts.NODES_APPLIED to 3L, PowerCounts.OWN_TEST_ROUNDS to 1L)
        val withBoth = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, mapOf("vpn-nodes" to 3L), extra)
        assertEquals("1,2,3,4,5,6,7,8,9,10,11,12,13,14,vpn-nodes:3,nodes-applied:3|own-test-rounds:1", withBoth.encode())
        assertEquals(withBoth, PowerCounts.decode(withBoth.encode()))
        val noEvents = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, extra = extra)
        assertEquals("the events keep their place, empty", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,,nodes-applied:3|own-test-rounds:1", noEvents.encode())
        assertEquals(noEvents, PowerCounts.decode(noEvents.encode()))
        assertEquals("1,2,3,4,5,6,7,8,9,10,11,12,13,14", PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14).encode())
        assertNull(PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,a:1,b:2"))
        assertNull(PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,a:x"))
        assertEquals(mapOf(PowerCounts.NODES_APPLIED to 4L), PowerCounts(extra = mapOf(PowerCounts.NODES_APPLIED to 1L)).plus(PowerCounts(extra = mapOf(PowerCounts.NODES_APPLIED to 3L))).extra)
        assertEquals("VPN node tests: 3 choices of the engine applied, 1 test round of this phone", PowerReport.nodesLine(extra))
        assertEquals("VPN node tests: 1 choice of the engine applied, 0 test rounds of this phone", PowerReport.nodesLine(mapOf(PowerCounts.NODES_APPLIED to 1L)))
        assertEquals(
            "VPN files from the engine: 4, 2.5 MB over wifi, 0.1 MB over cellular, 1.0 MB over other",
            PowerReport.filesLine(mapOf(PowerCounts.FILES_MIRRORED to 4L, "file-bytes-wifi" to 2_621_440L, "file-bytes-cellular" to 104_858L, "file-bytes-other" to 1_048_576L)),
        )
        val restored = mapOf(VpnRestore.Reason.BOOT.counter to 2L, VpnRestore.Reason.UPDATE.counter to 1L, VpnRestore.Reason.RESTART.counter to 1L)
        assertEquals("VPN restored: 4 (boot 2, update 1, restart 1)", PowerReport.restoredLine(restored))
        assertEquals("the counter names fit the record", restored, PowerCounts(extra = restored).let { PowerCounts.decode(it.encode())?.extra })
    }

    @Test
    fun theLastPollFailuresAreA17thFieldThatOlderRecordsDoNotNeed() {
        val failures = listOf(PollFailureRecord(41, 25, "timeout"), PollFailureRecord(33, 55, "502"))
        val counts = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, failures = failures, extra = mapOf(PowerCounts.POLL_FAILS_NOT_CUT to 7L))
        assertEquals("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,poll-fails-not-cut:7,41/25/timeout|33/55/502", counts.encode())
        assertEquals(counts, PowerCounts.decode(counts.encode()))
        val noExtra = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, failures = failures)
        assertEquals("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,41/25/timeout|33/55/502", noExtra.encode())
        assertEquals(noExtra, PowerCounts.decode(noExtra.encode()))
        // Records of the earlier versions still read, with no failures.
        assertEquals(PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14), PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14"))
        assertEquals(emptyList<PollFailureRecord>(), PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,a:1,nodes-applied:3")?.failures)
        assertEquals(emptyList<PollFailureRecord>(), PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,")?.failures)
        for (bad in listOf("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,41/25", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,41/x/reset", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,41/25/Bad Kind", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,-1/25/reset", "1,2,3,4,5,6,7,8,9,10,11,12,13,14,,,41/25/reset,9")) {
            assertNull(bad, PowerCounts.decode(bad))
        }
        // Only the last five stay, newest last; counts made before the record was read come after the saved ones.
        val many = (1..4).map { PollFailureRecord(it, 25, "reset") }
        val added = PowerCounts(failures = many).plus(PowerCounts(failures = (5..7).map { PollFailureRecord(it, 25, "reset") }))
        assertEquals((3..7).map { PollFailureRecord(it, 25, "reset") }, added.failures)
    }

    @Test
    fun theFailuresLineNamesTheLastFailuresNewestFirstAndHoldsNoAddress() {
        assertEquals("Poll failures: none", PowerReport.failuresLine(emptyList(), 0))
        val last = listOf(PollFailureRecord(30, 55, "reset"), PollFailureRecord(33, 55, "502"), PollFailureRecord(41, 25, "timeout"))
        assertEquals("Poll failures: 41 s/25 s timeout, 33 s/55 s 502, 30 s/55 s reset (7 not taken as cuts)", PowerReport.failuresLine(last, 7))
        assertEquals("Poll failures: (3 not taken as cuts)", PowerReport.failuresLine(emptyList(), 3))
        val counts = PowerCounts(sinceMs = 0, polls = 2, failures = last, extra = mapOf(PowerCounts.POLL_FAILS_NOT_CUT to 7L))
        val lines = PowerReport.lines(counts, PowerFeatures(true, false, false, false, false), null, nowMs = hour, screenOffNowMs = 0, skipAdsEventsNow = null)
        assertEquals("Poll failures: 41 s/25 s timeout, 33 s/55 s 502, 30 s/55 s reset (7 not taken as cuts)", lines[5])
        assertTrue(lines.none { it.contains("http") || it.contains("://") })
        for (label in listOf(PollFailure.http(502), PollFailure.READ_TIMEOUT, PollFailure.RESET, PollFailure.CONNECT, PollFailure.BAD_ANSWER, PollFailure.UNKNOWN)) {
            assertEquals(label.label, PollFailureRecord.decode(PollFailureRecord(1, 2, label.label).encode())?.kind)
        }
    }

    @Test
    fun theProfileReloadsAreShownBesideTheCoreStartsAndOlderRecordsReadZero() {
        val features = PowerFeatures(true, true, false, false, false)
        val line = { counts: PowerCounts -> PowerReport.lines(counts, features, null, nowMs = hour, screenOffNowMs = 0, skipAdsEventsNow = null)[7] }
        assertEquals("the name is part of the record, keep it", "vpn-profile-reloads", PowerCounts.VPN_PROFILE_RELOADS)
        assertEquals("VPN core starts: 27, ended by itself: 0; profile reloads without a restart: 5",
            line(PowerCounts(coreStarts = 27, extra = mapOf(PowerCounts.VPN_PROFILE_RELOADS to 5L))))
        val old = PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,a:1,nodes-applied:3") ?: error("old record")
        assertEquals("VPN core starts: 8, ended by itself: 9; profile reloads without a restart: 0", line(old))
        val record = PowerCounts(coreStarts = 2, extra = mapOf(PowerCounts.VPN_PROFILE_RELOADS to 5L))
        assertEquals(5L, PowerCounts.decode(record.encode())?.extra?.get(PowerCounts.VPN_PROFILE_RELOADS))
        assertEquals("a reset starts from zero", "VPN core starts: 0, ended by itself: 0; profile reloads without a restart: 0", line(PowerCounts(sinceMs = 0)))
    }

    @Test
    fun theWaitLineForEachReason() {
        assertEquals("Poll wait: the connection is off", PowerReport.waitLine(null))
        assertEquals("Poll wait: 55 s on wifi (starting value)", PowerReport.waitLine(PowerWait(55, "wifi", PollWait.Reason.START, null, null)))
        assertEquals("Poll wait: 300 s on wifi (grown while polls came back on time)", PowerReport.waitLine(PowerWait(300, "wifi", PollWait.Reason.GROWN, null, null)))
        assertEquals("Poll wait: 30 s on cellular (the engine answers after 30 s)", PowerReport.waitLine(PowerWait(30, "cellular", PollWait.Reason.ENGINE_CAP, null, 30)))
    }

    @Test
    fun thePollEndsAreNamedCountsOfTheRecordThatOlderRecordsDoNotNeed() {
        // They are the 16th field's named counts: no new field, and a record from before this line reads with none.
        val old = PowerCounts.decode("1,2,3,4,5,6,7,8,9,10,11,12,13,14,,nodes-applied:3")!!
        assertEquals(
            "Poll ends: 0 held to the wait, 0 with notices, 0 with events, 0 with both, 0 with nothing the app uses, 0 early and empty, 0 reset, 0 network changes, 0 failures; service starts 0",
            PowerReport.pollEndsLine(old.extra),
        )
        val extra = PollEnd.values().associate { it.countName to (it.ordinal + 1).toLong() } + mapOf(PollEnds.EARLY_FAST to 4L, PollEnds.SERVICE_STARTS to 12L)
        val counts = PowerCounts(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, extra = extra)
        assertEquals(counts, PowerCounts.decode(counts.encode()))
        assertEquals("every name fits the record", extra, PowerCounts.decode(counts.encode())?.extra)
        assertEquals(
            "Poll ends: 1 held to the wait, 2 with notices, 3 with events, 4 with both, 5 with nothing the app uses, 6 early and empty (4 under 5 s), 7 reset, " +
                "8 network changes, 9 failures; service starts 12",
            PowerReport.pollEndsLine(extra),
        )
        val lines = PowerReport.lines(counts, PowerFeatures(true, false, false, false, false), null, nowMs = hour, screenOffNowMs = 0, skipAdsEventsNow = null)
        assertEquals(PowerReport.pollEndsLine(extra), lines[3])
        assertTrue("no address, token or engine name", lines.none { it.contains("http") || it.contains("://") })
        // Counts made before the record was read are added.
        assertEquals(5L, PowerCounts(extra = mapOf(PollEnd.HELD.countName to 2L)).plus(PowerCounts(extra = mapOf(PollEnd.HELD.countName to 3L))).extra[PollEnd.HELD.countName])
    }
}
