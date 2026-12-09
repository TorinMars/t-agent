package local.tagent.android.core

// The pure rules of the call-style alerts ("Calls (strong alerts)" in docs/design/android-calls.md): a notice of the mode `call` rings like an incoming call, for at most
// one minute, one call at a time; a later notice of the same item stops it; a call nobody handled becomes a "Missed alert". The Android side is
// CallRinger.kt (the timer and the state), Notifier.kt (the notification), IncomingCallActivity.kt (the call screen). No android.* import: covered by CallsTest.

object Calls {
    /** A call rings this long; then it becomes a normal "Missed alert" notification. */
    const val RING_MS = 60_000L

    /**
     * The system removes the call notification by itself a little after the app should have ended it, so a call can never ring for good when the app is
     * killed meanwhile (the app's own timer, at [RING_MS], comes first and makes the missed notice).
     */
    const val SYSTEM_TIMEOUT_MS = RING_MS + 5_000L

    /**
     * A call that reaches the phone this long after the engine made it (the connection was away: the engine keeps notices up to a day) does not ring any
     * more; it is shown at once as a "Missed alert", so an old alert never rings the phone hours later. Generous, for clocks that are a little apart.
     */
    const val STALE_MS = 5 * 60_000L

    /** True when the call's time [at] (ISO 8601, the engine's clock) is more than [STALE_MS] before [nowMs]; an unreadable time is not stale. */
    fun stale(at: String, nowMs: Long): Boolean = try {
        nowMs - java.time.Instant.parse(at).toEpochMilli() > STALE_MS
    } catch (e: java.time.format.DateTimeParseException) {
        false
    }

    /**
     * The vibration of a call, played by the app (CallSound) and repeated from [VIBRATION_REPEAT] until the call ends: wait, then long buzzes with
     * pauses (milliseconds, off and on in turn).
     */
    val VIBRATION: LongArray = longArrayOf(0, 1000, 800, 1000, 800, 1000, 800)

    /** The index of [VIBRATION] the waveform repeats from: the first buzz. */
    const val VIBRATION_REPEAT = 1

    /**
     * The id of the first "Calls" channel (2.228 to 2.230): it had the ringtone and the vibration, which rang on some phones and not on others (Xiaomi's
     * HyperOS). The app rings the call itself now, so the channel is replaced by a silent one ([NoticeChannel.CALLS]) and deleted; the person's own
     * choices for it are reset once.
     */
    const val RETIRED_CHANNEL_ID = "calls"

    fun isCall(notice: Notice): Boolean = notice.mode == Notices.MODE_CALL

    /** The channel of the "Missed alert": always "Needs you", whatever the call was about. */
    val MISSED_CHANNEL: NoticeChannel = NoticeChannel.NEEDS_YOU

    /** The call screen shows the text of the notice only on an unlocked phone; a locked phone shows "T-Agent needs you" and the title. */
    fun textVisible(deviceLocked: Boolean): Boolean = !deviceLocked

    /** Android 14 and later may refuse a full-screen call until the person allows it in Android's settings (`canUseFullScreenIntent` is false). */
    fun needsFullScreenGrant(sdk: Int, canUseFullScreenIntent: Boolean): Boolean = sdk >= 34 && !canUseFullScreenIntent

    /** The notice a missed call is shown as: the same item, key and target, as a message (it keeps its place when a later notice of the item replaces it). */
    fun missed(call: Notice): Notice = call.copy(mode = Notices.MODE_MESSAGE)
}

/**
 * The call that rings now. One at a time: [ring] replaces the one before. The clock is passed in (milliseconds), so the rules are testable without a timer.
 */
class CallState(private val ringMs: Long = Calls.RING_MS) {
    var current: Notice? = null
        private set
    private var startedAt = 0L

    /** A call starts ringing at [now]; returns the call it replaced, if one was ringing. */
    fun ring(notice: Notice, now: Long): Notice? {
        val replaced = current
        current = notice
        startedAt = now
        return replaced
    }

    /** True when [incoming] (a notice that came in) is about the same item as the call that rings, and is another notice: the item has a new status. */
    fun stoppedBy(incoming: Notice): Boolean {
        val ringing = current ?: return false
        val key = ringing.key ?: return false
        return key == incoming.key && ringing.seq != incoming.seq
    }

    /** How long until the call is over (milliseconds), 0 or less when it already is; null when nothing rings. */
    fun remaining(now: Long): Long? = if (current == null) null else ringMs - (now - startedAt)

    /** The ring time is over: nobody handled the call. */
    fun isOver(now: Long): Boolean = remaining(now)?.let { it <= 0 } ?: false

    /** The call ends (answered, dismissed, replaced by its item's next notice, or over); returns it, or null when nothing rang. */
    fun end(): Notice? {
        val ended = current
        current = null
        return ended
    }
}
