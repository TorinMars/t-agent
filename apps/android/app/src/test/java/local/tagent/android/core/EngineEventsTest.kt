package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineEventsTest {
    private fun event(seq: Long, topic: String, data: Map<String, Any?> = emptyMap()) = EngineEvent(seq, topic, data)

    // ---- Parsing (Notices.parse) ----

    @Test
    fun anAnswerWithEventsHasThemBesideTheNotices() {
        val answer = Notices.parse(
            """{"seq":9,"notices":[{"seq":7,"kind":"direct","title":"Build","text":"Done"}],
               "events":[{"seq":8,"at":"2026-12-10T10:00:00.000Z","topic":"vpn-profile"},{"seq":9,"at":"2026-12-10T10:00:01.000Z","topic":"app-update","data":{"version":"2.236.0"}}]}""",
        ) as PollAnswer.Notices
        assertEquals(9L, answer.seq)
        assertEquals(listOf(7L), answer.notices.map { it.seq })
        assertEquals(listOf(event(8, "vpn-profile"), event(9, "app-update", mapOf("version" to "2.236.0"))), answer.events)
    }

    @Test
    fun anAnswerWithoutEventsIsTheOldAnswer() {
        assertEquals(PollAnswer.Notices(4, emptyList()), Notices.parse("""{"seq":4,"notices":[]}"""))
        assertEquals(PollAnswer.Notices(4, emptyList(), emptyList()), Notices.parse("""{"seq":4,"notices":[],"events":[]}"""))
        // Events that are not a list, or entries that are not events, are left out; the answer stays valid.
        assertEquals(PollAnswer.Notices(4, emptyList()), Notices.parse("""{"seq":4,"notices":[],"events":"x"}"""))
        val odd = Notices.parse("""{"seq":4,"notices":[],"events":[1,{"topic":"vpn-apps"},{"seq":"3","topic":"vpn-apps"},{"seq":3},{"seq":3,"topic":""},{"seq":4,"topic":"vpn-apps"}]}""") as PollAnswer.Notices
        assertEquals(listOf(event(4, "vpn-apps")), odd.events)
    }

    @Test
    fun anUnknownTopicAndAnUnknownNoticeKindAreSkippedNotFatal() {
        val answer = Notices.parse(
            """{"seq":12,"notices":[{"seq":10,"kind":"poster","title":"New","text":"From a later engine"},{"seq":11,"kind":"test","title":"Test","text":"Hi"}],
               "events":[{"seq":12,"topic":"core-test","data":{"nodes":3}},{"seq":9,"topic":"skip-rules"}]}""",
        ) as PollAnswer.Notices
        assertEquals("a notice of an unknown kind is skipped", listOf(11L), answer.notices.map { it.seq })
        // The parser keeps every well-formed event; fresh() drops the topics this app does not know.
        assertEquals(listOf("core-test", "skip-rules"), answer.events.map { it.topic })
        assertEquals(listOf(event(9, "skip-rules")), EngineEvents.fresh(8, answer.events))
        // The seq still moves past the unknown event, so it is not asked for again.
        assertEquals(12L, NoticeSeq.next(8, answer))
    }

    @Test
    fun theSeqCoversTheEvents() {
        assertEquals(15L, NoticeSeq.next(3, PollAnswer.Notices(9, emptyList(), listOf(event(15, "vpn-apps")))))
        assertEquals(9L, NoticeSeq.next(9, PollAnswer.Notices(9, emptyList(), listOf(event(4, "vpn-apps")))))
    }

    @Test
    fun thePollAsksForEvents() {
        assertEquals("https://t01.example.com/api/android-notices?wait=25&events=1&quiet=1", Notices.pollUrl("https://t01.example.com/", null))
        assertEquals("http://10.0.0.2:3000/api/android-notices?after=0&wait=300&events=1&quiet=1", Notices.pollUrl("http://10.0.0.2:3000", 0, 300))
    }

    // ---- Which events are new ----

    @Test
    fun freshEventsAreNewKnownAndTheLatestOfEachTopic() {
        val events = listOf(event(5, "vpn-apps"), event(7, "vpn-profile"), event(6, "vpn-apps"), event(3, "skip-rules"), event(8, "later-topic"))
        assertEquals(listOf(event(6, "vpn-apps"), event(7, "vpn-profile")), EngineEvents.fresh(4, events))
        assertEquals("a first poll takes none", emptyList<EngineEvent>(), EngineEvents.fresh(null, events))
        assertEquals(emptyList<EngineEvent>(), EngineEvents.fresh(8, events))
    }

    // ---- What each topic does ----

    @Test
    fun everyTopicHasItsAction() {
        assertEquals(EventAction.FETCH_PROFILE, EngineEvents.actionFor("vpn-profile"))
        assertEquals(EventAction.FETCH_APPS, EngineEvents.actionFor("vpn-apps"))
        assertEquals(EventAction.FETCH_SKIP_RULES, EngineEvents.actionFor("skip-rules"))
        assertEquals(EventAction.CHECK_UPDATE, EngineEvents.actionFor("app-update"))
        // Topics of the node choices and file mirror that an engine may still send: this phone ignores them.
        assertNull(EngineEvents.actionFor("vpn-nodes"))
        assertNull(EngineEvents.actionFor("vpn-files"))
        assertEquals(EventAction.MESH_WAKE, EngineEvents.actionFor("mesh-wake"))
        assertNull(EngineEvents.actionFor("core-test"))
        assertEquals(listOf("vpn-profile", "vpn-apps", "skip-rules", "app-update", "mesh-wake", "clipboard", "phone-config"), EngineEvents.ACTIONS.keys.toList())
        assertEquals("one action per topic", EventAction.values().toSet(), EngineEvents.ACTIONS.values.toSet())
    }

    @Test
    fun anUpdateEventIsCheckedOnlyForANewerVersion() {
        val newer: (String, String) -> Boolean = { a, b -> VersionCompare.isNewer(a, b) }
        assertTrue(EngineEvents.updateWorthChecking(event(1, "app-update", mapOf("version" to "2.236.0")), "2.235.0", newer))
        assertFalse(EngineEvents.updateWorthChecking(event(1, "app-update", mapOf("version" to "2.235.0")), "2.235.0", newer))
        assertFalse(EngineEvents.updateWorthChecking(event(1, "app-update", mapOf("version" to "2.234.9")), "2.235.0", newer))
        assertTrue("no version: the engine knows better", EngineEvents.updateWorthChecking(event(1, "app-update"), "2.235.0", newer))
    }

    // ---- Applying a new profile or app list to a running VPN ----

    @Test
    fun aRunningVpnRestartsAtOnceOnlyWithTheScreenOff() {
        assertEquals(VpnApply.Decision.RESTART, VpnApply.onNewData(vpnRunning = true, screenOn = false))
        assertEquals(VpnApply.Decision.WAIT, VpnApply.onNewData(vpnRunning = true, screenOn = true))
        assertEquals("a VPN that is off uses it at its next start", VpnApply.Decision.NOTHING, VpnApply.onNewData(vpnRunning = false, screenOn = true))
        assertEquals(VpnApply.Decision.NOTHING, VpnApply.onNewData(vpnRunning = false, screenOn = false))
    }

    @Test
    fun aNewProfileIsReloadedAtOnceScreenOnOrOffButTheAppListStillWaits() {
        assertEquals(VpnApply.Decision.RELOAD, VpnApply.onNewData(vpnRunning = true, screenOn = true, what = VpnApply.Pending.PROFILE))
        assertEquals(VpnApply.Decision.RELOAD, VpnApply.onNewData(vpnRunning = true, screenOn = false, what = VpnApply.Pending.PROFILE))
        assertEquals("a VPN that is off has nothing to reload", VpnApply.Decision.NOTHING, VpnApply.onNewData(vpnRunning = false, screenOn = false, what = VpnApply.Pending.PROFILE))
        assertEquals("the Builder takes the app list: a restart", VpnApply.Decision.WAIT, VpnApply.onNewData(vpnRunning = true, screenOn = true, what = VpnApply.Pending.APPS))
        assertEquals(VpnApply.Decision.RESTART, VpnApply.onNewData(vpnRunning = true, screenOn = false, what = VpnApply.Pending.APPS))
    }

    @Test
    fun aReloadThatFailedFollowsTheRuleOfARestart() {
        assertEquals(VpnApply.Decision.RESTART, VpnApply.onReloadFailed(vpnRunning = true, screenOn = false))
        assertEquals(VpnApply.Decision.WAIT, VpnApply.onReloadFailed(vpnRunning = true, screenOn = true))
        assertEquals(VpnApply.Decision.NOTHING, VpnApply.onReloadFailed(vpnRunning = false, screenOn = true))
    }

    @Test
    fun aReloadFinishesWhatWaitedForTheProfileOnly() {
        assertNull(VpnApply.afterReload(null))
        assertNull(VpnApply.afterReload(VpnApply.Pending.PROFILE))
        assertEquals(VpnApply.Pending.APPS, VpnApply.afterReload(VpnApply.Pending.APPS))
        assertEquals(VpnApply.Pending.APPS, VpnApply.afterReload(VpnApply.Pending.BOTH))
    }

    @Test
    fun aPendingChangeIsAppliedWhenTheScreenGoesOffOrByApplyNow() {
        assertEquals(VpnApply.Decision.RESTART, VpnApply.onScreenOff(VpnApply.Pending.PROFILE, vpnRunning = true))
        assertEquals("nothing pending", VpnApply.Decision.NOTHING, VpnApply.onScreenOff(null, vpnRunning = true))
        assertEquals("the VPN was turned off meanwhile", VpnApply.Decision.NOTHING, VpnApply.onScreenOff(VpnApply.Pending.APPS, vpnRunning = false))
        assertEquals(VpnApply.Decision.RESTART, VpnApply.onApplyNow(VpnApply.Pending.BOTH, vpnRunning = true))
        assertEquals(VpnApply.Decision.NOTHING, VpnApply.onApplyNow(null, vpnRunning = true))
    }

    @Test
    fun whatIsPendingAddsUp() {
        assertEquals(VpnApply.Pending.PROFILE, VpnApply.merge(null, VpnApply.Pending.PROFILE))
        assertEquals(VpnApply.Pending.APPS, VpnApply.merge(VpnApply.Pending.APPS, VpnApply.Pending.APPS))
        assertEquals(VpnApply.Pending.BOTH, VpnApply.merge(VpnApply.Pending.PROFILE, VpnApply.Pending.APPS))
        assertEquals(VpnApply.Pending.BOTH, VpnApply.merge(VpnApply.Pending.BOTH, VpnApply.Pending.PROFILE))
    }
}
