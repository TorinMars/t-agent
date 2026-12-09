package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertsTest {
    private val silent = AndroidValues.RINGER_SILENT
    private val vibrate = AndroidValues.RINGER_VIBRATE
    private val normal = AndroidValues.RINGER_NORMAL
    private val all = AndroidValues.FILTER_ALL

    // ---- Whether a call rings and buzzes ----

    @Test
    fun aCallFollowsTheRingerLikeAPhoneCall() {
        assertEquals(CallAlert(sound = true, vibrate = true), CallAlerts.decide(normal, all, false, 4))
        assertEquals(CallAlert(sound = false, vibrate = true), CallAlerts.decide(vibrate, all, false, 4))
        assertEquals(CallAlert(sound = false, vibrate = false), CallAlerts.decide(silent, all, false, 4))
        assertEquals("an unknown ringer mode rings", CallAlert(sound = true, vibrate = true), CallAlerts.decide(7, all, false, 4))
        assertEquals("an unknown filter is not Do Not Disturb", CallAlert(sound = true, vibrate = true), CallAlerts.decide(normal, AndroidValues.FILTER_UNKNOWN, false, 4))
    }

    @Test
    fun doNotDisturbSilencesACallUnlessThePersonLetCallsThrough() {
        val quiet = CallAlert(sound = false, vibrate = false)
        for (ringer in listOf(silent, vibrate, normal)) {
            assertEquals(quiet, CallAlerts.decide(ringer, AndroidValues.FILTER_PRIORITY, false, 4))
            assertEquals("alarms only", quiet, CallAlerts.decide(ringer, AndroidValues.FILTER_ALARMS, true, 4))
            assertEquals("total silence", quiet, CallAlerts.decide(ringer, AndroidValues.FILTER_NONE, true, 4))
        }
        // Let through in priority mode: the ringer decides.
        assertEquals(CallAlert(sound = true, vibrate = true), CallAlerts.decide(normal, AndroidValues.FILTER_PRIORITY, true, 4))
        assertEquals(CallAlert(sound = false, vibrate = true), CallAlerts.decide(vibrate, AndroidValues.FILTER_PRIORITY, true, 4))
        assertEquals(CallAlert(sound = false, vibrate = false), CallAlerts.decide(silent, AndroidValues.FILTER_PRIORITY, true, 4))
    }

    @Test
    fun aBlockedCallsChannelNeverRings() {
        assertEquals(CallAlert(sound = false, vibrate = false), CallAlerts.decide(normal, all, true, AndroidValues.IMPORTANCE_NONE))
        assertEquals("a channel not created yet counts as allowed", CallAlert(sound = true, vibrate = true), CallAlerts.decide(normal, all, false, null))
        assertEquals("a lowered channel still rings (the app rings, not the channel)", CallAlert(sound = true, vibrate = true), CallAlerts.decide(normal, all, false, AndroidValues.IMPORTANCE_LOW))
    }

    @Test
    fun theCallsChannelIsNewAndTheOldOneIsRetired() {
        assertEquals("calls", Calls.RETIRED_CHANNEL_ID)
        assertEquals("calls_v2", NoticeChannel.CALLS.id)
        assertFalse(NoticeChannel.values().any { it.id == Calls.RETIRED_CHANNEL_ID })
        // The waveform repeats from its first buzz.
        assertEquals(1, Calls.VIBRATION_REPEAT)
        assertTrue(Calls.VIBRATION[Calls.VIBRATION_REPEAT] > 0)
    }

    // ---- Why notices stay quiet ----

    private fun channel(channel: NoticeChannel, importance: Int? = 3, sound: Boolean = true, bypass: Boolean = false) = ChannelState(channel, importance, sound, bypass)

    private val notices = listOf(NoticeChannel.MESSAGES, NoticeChannel.NEEDS_YOU, NoticeChannel.UPDATES)

    private fun phone(
        appEnabled: Boolean = true,
        channels: List<ChannelState> = (notices + NoticeChannel.CALLS).map { channel(it, 4) },
        filter: Int = all,
        ringer: Int = normal,
        notificationVolume: Int = 5,
        ringVolume: Int = 5,
    ) = PhoneSound(appEnabled, channels, filter, ringer, notificationVolume, ringVolume)

    private fun noticeKinds(state: PhoneSound) = QuietReasons.forNotices(state).map { it.kind }

    private fun callKinds(state: PhoneSound) = QuietReasons.forCalls(state).map { it.kind }

    @Test
    fun aPhoneThatAlertsHasNoReason() {
        assertEquals(emptyList<QuietReason>(), QuietReasons.forNotices(phone()))
        assertEquals(emptyList<QuietReason>(), QuietReasons.forCalls(phone()))
        assertEquals(emptyList<QuietReason>(), QuietReasons.forNotices(phone(filter = AndroidValues.FILTER_UNKNOWN)))
    }

    @Test
    fun blockedNotificationsAreTheOnlyReason() {
        val state = phone(appEnabled = false, channels = notices.map { channel(it, 0, false) }, filter = 3, ringer = silent)
        assertEquals(listOf(QuietReason(QuietKind.APP_BLOCKED)), QuietReasons.forNotices(state))
        assertEquals(listOf(QuietReason(QuietKind.APP_BLOCKED)), QuietReasons.forCalls(state))
        assertEquals(QuietFix.APP_NOTIFICATIONS, QuietReasons.forNotices(state).single().fix)
    }

    @Test
    fun eachNoticeChannelGetsItsWorstReason() {
        val state = phone(channels = listOf(channel(NoticeChannel.UPDATES, 3, sound = false), channel(NoticeChannel.NEEDS_YOU, 2, sound = false), channel(NoticeChannel.MESSAGES, 0)))
        assertEquals(
            listOf(
                QuietReason(QuietKind.CHANNEL_BLOCKED, listOf(NoticeChannel.MESSAGES)),
                QuietReason(QuietKind.CHANNEL_LOW, listOf(NoticeChannel.NEEDS_YOU)),
                QuietReason(QuietKind.CHANNEL_NO_SOUND, listOf(NoticeChannel.UPDATES)),
            ),
            QuietReasons.forNotices(state),
        )
        assertEquals(listOf(QuietFix.CHANNEL, QuietFix.CHANNEL, QuietFix.CHANNEL), QuietReasons.forNotices(state).map { it.fix })
    }

    @Test
    fun oneKindNamesEveryNoticeChannelInOrderAndOpensTheAppPage() {
        val state = phone(channels = listOf(NoticeChannel.UPDATES, NoticeChannel.NEEDS_YOU, NoticeChannel.MESSAGES).map { channel(it, 4, sound = false) })
        val reason = QuietReasons.forNotices(state).single()
        assertEquals(QuietKind.CHANNEL_NO_SOUND, reason.kind)
        assertEquals("the test's channel first", notices, reason.channels)
        assertEquals(QuietFix.APP_NOTIFICATIONS, reason.fix)
    }

    @Test
    fun theCallsChannelIsNotANoticeChannel() {
        val state = phone(channels = notices.map { channel(it) } + channel(NoticeChannel.CALLS, 4, sound = false))
        assertEquals("the Calls channel is silent on purpose", emptyList<QuietReason>(), QuietReasons.forNotices(state))
        assertEquals(emptyList<QuietReason>(), QuietReasons.forCalls(state))
    }

    @Test
    fun theNoticesFollowThePhonesOwnState() {
        assertEquals(listOf(QuietKind.DO_NOT_DISTURB), noticeKinds(phone(filter = AndroidValues.FILTER_PRIORITY)))
        assertEquals(listOf(QuietKind.DO_NOT_DISTURB), noticeKinds(phone(filter = AndroidValues.FILTER_ALARMS)))
        assertEquals(listOf(QuietKind.RINGER_SILENT), noticeKinds(phone(ringer = silent, notificationVolume = 0)))
        assertEquals(listOf(QuietKind.RINGER_VIBRATE), noticeKinds(phone(ringer = vibrate, notificationVolume = 0)))
        assertEquals(listOf(QuietKind.VOLUME_OFF), noticeKinds(phone(notificationVolume = 0)))
        assertEquals("the ring volume is about calls", emptyList<QuietKind>(), noticeKinds(phone(ringVolume = 0)))
        assertEquals(QuietFix.DO_NOT_DISTURB, QuietReasons.forNotices(phone(filter = 2)).single().fix)
        assertEquals(QuietFix.SOUND, QuietReasons.forNotices(phone(notificationVolume = 0)).single().fix)
    }

    @Test
    fun doNotDisturbIsLeftOutWhenEveryNoticeChannelThatShowsGetsThrough() {
        val through = notices.map { channel(it, bypass = true) }
        assertEquals(emptyList<QuietKind>(), noticeKinds(phone(channels = through, filter = 2)))
        val oneHeld = through.mapIndexed { i, c -> if (i == 2) c.copy(bypassesDnd = false) else c }
        assertEquals(listOf(QuietKind.DO_NOT_DISTURB), noticeKinds(phone(channels = oneHeld, filter = 2)))
        val oneBlocked = through.mapIndexed { i, c -> if (i == 2) c.copy(importance = 0) else c }
        assertEquals(listOf(QuietKind.CHANNEL_BLOCKED), noticeKinds(phone(channels = oneBlocked, filter = 2)))
        assertEquals("no channel known yet: it may matter", listOf(QuietKind.DO_NOT_DISTURB), noticeKinds(phone(channels = emptyList(), filter = 2)))
    }

    @Test
    fun aChannelThatDoesNotExistYetIsLeftOut() {
        assertEquals(emptyList<QuietReason>(), QuietReasons.forNotices(phone(channels = listOf(channel(NoticeChannel.MESSAGES, null, false)))))
    }

    @Test
    fun theNoticeReasonsComeInOrderOfImportance() {
        val state = phone(channels = listOf(channel(NoticeChannel.MESSAGES, 4, sound = false), channel(NoticeChannel.UPDATES, 0)), filter = 2, ringer = silent)
        assertEquals(listOf(QuietKind.CHANNEL_BLOCKED, QuietKind.DO_NOT_DISTURB, QuietKind.RINGER_SILENT, QuietKind.CHANNEL_NO_SOUND), noticeKinds(state))
    }

    // ---- Why a call stays quiet ----

    @Test
    fun aCallNamesTheRingerTheRingVolumeAndDoNotDisturb() {
        assertEquals(listOf(QuietKind.RINGER_SILENT), callKinds(phone(ringer = silent)))
        assertEquals(listOf(QuietKind.RINGER_VIBRATE), callKinds(phone(ringer = vibrate)))
        assertEquals(listOf(QuietKind.RING_VOLUME_OFF), callKinds(phone(ringVolume = 0)))
        assertEquals("the notification volume is about notices", emptyList<QuietKind>(), callKinds(phone(notificationVolume = 0)))
        assertEquals(listOf(QuietKind.DO_NOT_DISTURB, QuietKind.RINGER_VIBRATE), callKinds(phone(filter = 2, ringer = vibrate)))
        assertEquals(QuietFix.SOUND, QuietReasons.forCalls(phone(ringVolume = 0)).single().fix)
        assertEquals(QuietFix.DO_NOT_DISTURB, QuietReasons.forCalls(phone(filter = 3)).single().fix)
    }

    @Test
    fun aCallLetThroughDoNotDisturbNamesOnlyTheRinger() {
        val through = notices.map { channel(it) } + channel(NoticeChannel.CALLS, 4, sound = false, bypass = true)
        assertEquals(emptyList<QuietKind>(), callKinds(phone(channels = through, filter = 2)))
        assertEquals("alarms only is never let through", listOf(QuietKind.DO_NOT_DISTURB), callKinds(phone(channels = through, filter = 4)))
    }

    @Test
    fun aBlockedCallsChannelIsTheOnlyCallReason() {
        val blocked = notices.map { channel(it) } + channel(NoticeChannel.CALLS, 0)
        val reasons = QuietReasons.forCalls(phone(channels = blocked, filter = 2, ringer = silent))
        assertEquals(listOf(QuietReason(QuietKind.CHANNEL_BLOCKED, listOf(NoticeChannel.CALLS))), reasons)
        assertEquals(QuietFix.CHANNEL, reasons.single().fix)
    }

    @Test
    fun theCallReasonsAgreeWithTheRinging() {
        for (filter in 0..4) for (ringer in 0..2) for (bypass in listOf(false, true)) {
            val channels = listOf(channel(NoticeChannel.CALLS, 4, sound = false, bypass = bypass))
            val alert = CallAlerts.decide(ringer, filter, bypass, 4)
            val kinds = callKinds(phone(channels = channels, filter = filter, ringer = ringer))
            assertEquals("filter $filter ringer $ringer bypass $bypass", !alert.sound, kinds.any { it == QuietKind.DO_NOT_DISTURB || it == QuietKind.RINGER_SILENT || it == QuietKind.RINGER_VIBRATE })
        }
    }

    @Test
    fun theKindsAreInOrderOfImportance() {
        assertEquals(
            listOf(
                QuietKind.APP_BLOCKED, QuietKind.CHANNEL_BLOCKED, QuietKind.DO_NOT_DISTURB, QuietKind.CHANNEL_LOW, QuietKind.RINGER_SILENT,
                QuietKind.CHANNEL_NO_SOUND, QuietKind.VOLUME_OFF, QuietKind.RING_VOLUME_OFF, QuietKind.RINGER_VIBRATE,
            ),
            QuietKind.values().toList(),
        )
    }
}
