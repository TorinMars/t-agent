package local.tagent.android.core

// Whether a call rings and buzzes, and why the phone may stay quiet ("The app rings the call" and "Why the phone stays quiet" in
// docs/design/android-calls.md). The Android side is CallSound.kt (the ringing) and QuietCheck.kt (what Android reports). No android.* import: covered
// by AlertsTest. The numbers are the values of Android's own constants, which the platform fixes.

object AndroidValues {
    // android.app.NotificationManager.IMPORTANCE_*
    const val IMPORTANCE_NONE = 0
    const val IMPORTANCE_LOW = 2
    const val IMPORTANCE_DEFAULT = 3

    // android.app.NotificationManager.INTERRUPTION_FILTER_*: the state of Do Not Disturb.
    const val FILTER_UNKNOWN = 0
    const val FILTER_ALL = 1
    const val FILTER_PRIORITY = 2
    const val FILTER_NONE = 3
    const val FILTER_ALARMS = 4

    // android.media.AudioManager.RINGER_MODE_*
    const val RINGER_SILENT = 0
    const val RINGER_VIBRATE = 1
    const val RINGER_NORMAL = 2
}

/** What a call does on this phone now: the ringtone, the vibration, both or neither. */
data class CallAlert(val sound: Boolean, val vibrate: Boolean)

object CallAlerts {
    /**
     * A call follows the phone's ringer like a real incoming call (the user's decision, 2026-12-10): normal rings and vibrates, vibrate only vibrates,
     * silent does neither. Do Not Disturb as Android reports it comes first: "priority only" silences the call unless the person let the "Calls"
     * channel through ([callsBypassDnd]); "alarms only" and "total silence" always do. A blocked "Calls" channel ([callsImportance] 0) never rings;
     * a channel that does not exist yet (null) counts as allowed.
     */
    fun decide(ringerMode: Int, interruptionFilter: Int, callsBypassDnd: Boolean, callsImportance: Int?): CallAlert {
        if (callsImportance != null && callsImportance <= AndroidValues.IMPORTANCE_NONE) return CallAlert(sound = false, vibrate = false)
        if (dndSilences(interruptionFilter, callsBypassDnd)) return CallAlert(sound = false, vibrate = false)
        return when (ringerMode) {
            AndroidValues.RINGER_SILENT -> CallAlert(sound = false, vibrate = false)
            AndroidValues.RINGER_VIBRATE -> CallAlert(sound = false, vibrate = true)
            else -> CallAlert(sound = true, vibrate = true)
        }
    }

    /** True when Do Not Disturb keeps a call quiet. */
    fun dndSilences(interruptionFilter: Int, callsBypassDnd: Boolean): Boolean = when (interruptionFilter) {
        AndroidValues.FILTER_UNKNOWN, AndroidValues.FILTER_ALL -> false
        AndroidValues.FILTER_PRIORITY -> !callsBypassDnd
        else -> true
    }
}

/** Why the phone may stay quiet; the order is the order of importance (what silences the most first). */
enum class QuietKind {
    /** The app's notifications are off in Android (or the permission of Android 13 was refused): nothing shows, nothing rings. */
    APP_BLOCKED,

    /** A channel is turned off: its notices do not show (a call does not ring either). */
    CHANNEL_BLOCKED,

    /** Do Not Disturb is on: notices may show without sound; a call does not ring. */
    DO_NOT_DISTURB,

    /** A notice channel's importance is below default: its notices show without sound or vibration. */
    CHANNEL_LOW,

    /** The ringer is silent: no sound and no vibration. */
    RINGER_SILENT,

    /** A notice channel has no sound. */
    CHANNEL_NO_SOUND,

    /** The ringer is normal but the notification volume is 0 (notices). */
    VOLUME_OFF,

    /** The ringer is normal but the ring volume is 0 (calls). */
    RING_VOLUME_OFF,

    /** The ringer is on vibrate: vibration without sound. */
    RINGER_VIBRATE,
}

/** The system page that fixes a reason. */
enum class QuietFix {
    /** Android's notification settings of the app. */
    APP_NOTIFICATIONS,

    /** Android's settings of one channel ([QuietReason.channels] holds exactly one). */
    CHANNEL,

    /** Android's Do Not Disturb settings. */
    DO_NOT_DISTURB,

    /** Android's sound settings (the ringer and the volumes). */
    SOUND,
}

/** One reason, with the channels it is about (empty for a reason of the whole phone). */
data class QuietReason(val kind: QuietKind, val channels: List<NoticeChannel> = emptyList()) {
    val fix: QuietFix
        get() = when (kind) {
            QuietKind.APP_BLOCKED -> QuietFix.APP_NOTIFICATIONS
            QuietKind.DO_NOT_DISTURB -> QuietFix.DO_NOT_DISTURB
            QuietKind.RINGER_SILENT, QuietKind.VOLUME_OFF, QuietKind.RING_VOLUME_OFF, QuietKind.RINGER_VIBRATE -> QuietFix.SOUND
            // One channel: its own page; several: the app's page, which lists them.
            else -> if (channels.size == 1) QuietFix.CHANNEL else QuietFix.APP_NOTIFICATIONS
        }
}

/** What Android reports about one channel; [importance] is null when the channel does not exist (yet). */
data class ChannelState(val channel: NoticeChannel, val importance: Int?, val hasSound: Boolean, val bypassesDnd: Boolean = false)

/** What Android reports about the phone and the app, as the plain values of its APIs. */
data class PhoneSound(
    /** NotificationManagerCompat.areNotificationsEnabled. */
    val appEnabled: Boolean,
    /** The app's channels (any order; a channel that is not listed or has no importance is left out). */
    val channels: List<ChannelState>,
    /** NotificationManager.getCurrentInterruptionFilter. */
    val interruptionFilter: Int,
    /** AudioManager.getRingerMode. */
    val ringerMode: Int,
    /** AudioManager.getStreamVolume(STREAM_NOTIFICATION). */
    val notificationVolume: Int,
    /** AudioManager.getStreamVolume(STREAM_RING). */
    val ringVolume: Int,
)

object QuietReasons {
    /** The notice channels in the order they are named: the one of the test first. */
    val NOTICE_CHANNELS = listOf(NoticeChannel.MESSAGES, NoticeChannel.NEEDS_YOU, NoticeChannel.UPDATES)

    /**
     * Why notices may stay quiet, most important first. A kind of channel reason names every notice channel it applies to, each channel gets only its
     * worst reason. Blocked notifications explain everything, so they are the only reason then. The notice channels keep Android's default vibration
     * (none, but a buzz on a phone on vibrate), so vibration is not a reason.
     */
    fun forNotices(state: PhoneSound): List<QuietReason> {
        if (!state.appEnabled) return listOf(QuietReason(QuietKind.APP_BLOCKED))
        val known = NOTICE_CHANNELS.mapNotNull { channel -> state.channels.firstOrNull { it.channel == channel && it.importance != null } }
        val byKind = LinkedHashMap<QuietKind, MutableList<NoticeChannel>>()
        for (channel in known) {
            val importance = channel.importance ?: continue
            val kind = when {
                importance <= AndroidValues.IMPORTANCE_NONE -> QuietKind.CHANNEL_BLOCKED
                importance < AndroidValues.IMPORTANCE_DEFAULT -> QuietKind.CHANNEL_LOW
                !channel.hasSound -> QuietKind.CHANNEL_NO_SOUND
                else -> null
            } ?: continue
            byKind.getOrPut(kind) { ArrayList() }.add(channel.channel)
        }
        val reasons = byKind.map { (kind, channels) -> QuietReason(kind, channels) }.toMutableList()
        // Do Not Disturb matters unless every notice channel that shows lets it through (none known: it may matter).
        val showing = known.filter { (it.importance ?: 0) > AndroidValues.IMPORTANCE_NONE }
        val anyHeld = if (known.isEmpty()) true else showing.any { !it.bypassesDnd }
        if (anyHeld && state.interruptionFilter != AndroidValues.FILTER_UNKNOWN && state.interruptionFilter != AndroidValues.FILTER_ALL) {
            reasons.add(QuietReason(QuietKind.DO_NOT_DISTURB))
        }
        when (state.ringerMode) {
            AndroidValues.RINGER_SILENT -> reasons.add(QuietReason(QuietKind.RINGER_SILENT))
            AndroidValues.RINGER_VIBRATE -> reasons.add(QuietReason(QuietKind.RINGER_VIBRATE))
            else -> if (state.notificationVolume <= 0) reasons.add(QuietReason(QuietKind.VOLUME_OFF))
        }
        return reasons.sortedBy { it.kind.ordinal }
    }

    /**
     * Why a call may not ring or vibrate, most important first, from the same rule the ringing follows ([CallAlerts.decide]): blocked notifications or
     * a blocked "Calls" channel (then the only reason), Do Not Disturb, then the ringer (silent, vibrate) or a ring volume of 0.
     */
    fun forCalls(state: PhoneSound): List<QuietReason> {
        if (!state.appEnabled) return listOf(QuietReason(QuietKind.APP_BLOCKED))
        val calls = state.channels.firstOrNull { it.channel == NoticeChannel.CALLS && it.importance != null }
        if (calls != null && (calls.importance ?: 0) <= AndroidValues.IMPORTANCE_NONE) return listOf(QuietReason(QuietKind.CHANNEL_BLOCKED, listOf(NoticeChannel.CALLS)))
        val reasons = ArrayList<QuietReason>()
        if (CallAlerts.dndSilences(state.interruptionFilter, calls?.bypassesDnd ?: false)) reasons.add(QuietReason(QuietKind.DO_NOT_DISTURB))
        when (state.ringerMode) {
            AndroidValues.RINGER_SILENT -> reasons.add(QuietReason(QuietKind.RINGER_SILENT))
            AndroidValues.RINGER_VIBRATE -> reasons.add(QuietReason(QuietKind.RINGER_VIBRATE))
            else -> if (state.ringVolume <= 0) reasons.add(QuietReason(QuietKind.RING_VOLUME_OFF))
        }
        return reasons
    }
}
