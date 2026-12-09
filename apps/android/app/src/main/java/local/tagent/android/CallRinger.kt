package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import local.tagent.android.core.CallState
import local.tagent.android.core.Calls
import local.tagent.android.core.Notice

/**
 * The call that rings now ("Calls (strong alerts)" in docs/design/android-calls.md): one at a time, for at most [Calls.RING_MS]. It starts when the live
 * connection brings a notice of the mode `call` (or App settings' "Test call"; a call older than [Calls.STALE_MS] is shown as missed at once), and ends when the person opens it or dismisses it, when a later notice of
 * the same item comes in, when another call replaces it, or when the time is over (then a normal "Missed alert" takes its place). All state lives on the
 * main thread; the rules are in core/Calls.kt ([CallState]). The ringtone and the vibration ([CallSound]) start with the call and stop whenever it ends.
 * The call screen ([IncomingCallActivity]) follows [listener].
 */
object CallRinger {
    private val main = Handler(Looper.getMainLooper())
    private val state = CallState()
    private var bases: List<String> = emptyList()
    private var timeout: Runnable? = null

    /** Called on the main thread when the ringing call changes: the call, or null when it ended. Set by the call screen while it is shown. */
    var listener: ((Notice?) -> Unit)? = null

    /** The call that rings now, for the call screen. Read on the main thread. */
    val current: Notice? get() = state.current

    /** The engine's addresses of the ringing call (to decide what its target opens). Read on the main thread. */
    val addresses: List<String> get() = bases

    /** A call comes in (any thread): rings, replacing the one that rang, and starts the one-minute timer. [engineBases] are the engine's addresses. */
    fun ring(context: Context, notice: Notice, engineBases: List<String>) {
        val app = context.applicationContext
        main.post {
            val notifier = Notifier(app)
            if (!notifier.allowed()) return@post
            // A call that waited for the connection (the phone was away) does not ring any more: the person finds it as a missed alert.
            if (Calls.stale(notice.at, System.currentTimeMillis())) {
                notifier.show(Calls.missed(notice), engineBases, missed = true)
                return@post
            }
            state.ring(notice, SystemClock.elapsedRealtime())
            bases = engineBases
            timeout?.let { main.removeCallbacks(it) }
            val over = Runnable { missed(app) }
            timeout = over
            main.postDelayed(over, Calls.RING_MS)
            notifier.showCall(notice, engineBases)
            // The app rings itself (the Calls channel is silent): the ringtone and the vibration as the ringer and Do Not Disturb allow.
            CallSound.start(app, CallSound.alertNow(app))
            listener?.invoke(notice)
        }
    }

    /** A notice came in (any thread): when it is about the item that rings, the ringing stops (the item has a new status). */
    fun noticeCame(context: Context, incoming: Notice) {
        val app = context.applicationContext
        main.post { if (state.stoppedBy(incoming)) end(app) }
    }

    /** The person opened the call or dismissed it (any thread): the ringing stops and nothing is left behind. */
    fun dismiss(context: Context) {
        val app = context.applicationContext
        main.post { end(app) }
    }

    // The time is over: the call becomes a "Missed alert" of the same item (same key, same target), so the person still finds it.
    private fun missed(app: Context) {
        CallSound.stop()
        val call = state.end() ?: return
        timeout = null
        val notifier = Notifier(app)
        notifier.cancelCall()
        notifier.show(Calls.missed(call), bases, missed = true)
        listener?.invoke(null)
    }

    private fun end(app: Context) {
        timeout?.let { main.removeCallbacks(it) }
        timeout = null
        // Cancelled even when nothing rings here: after Android restarted the app's process, the call notification of the process before may still
        // show (until its system timeout), and Decline, Answer or the call screen must still remove it. The ringing stops always too.
        CallSound.stop()
        Notifier(app).cancelCall()
        if (state.end() == null) return
        listener?.invoke(null)
    }
}

/** "Decline" on the call notification: stops the ringing. A broadcast, not an activity: nothing opens. */
class CallDeclineReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_DECLINE = "local.tagent.android.DECLINE_CALL"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_DECLINE) return
        CallRinger.dismiss(context)
    }
}
