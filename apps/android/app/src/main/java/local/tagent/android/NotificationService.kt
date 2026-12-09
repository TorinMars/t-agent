package local.tagent.android

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.core.content.ContextCompat
import local.tagent.android.core.AddressCycle
import local.tagent.android.core.Backoff
import local.tagent.android.core.Calls
import local.tagent.android.core.DeviceName
import local.tagent.android.core.EngineStore
import local.tagent.android.core.NoticeLimits
import local.tagent.android.core.NoticeSeq
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.PollAnswer
import local.tagent.android.core.PollOutcome
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The live connection of the notifications ("Notifications" in docs/design/android-app.md). A foreground service of the type remoteMessaging that
 * keeps one long poll open to the engine (GET /api/android-notices?after=<seq>&wait=25, with the login cookie of the web view) and shows each notice
 * it brings (Notifier.kt). It runs while the app is signed in and notifications are on; MainActivity and BootReceiver start it through [sync].
 * No wake lock: the open request keeps the connection, and Android's own rules decide when the phone sleeps (battery limits are explained in App settings).
 * The pure rules (back-off, parsing, which seq to ask, the order of the addresses) are in core/Notices.kt. Its ongoing notification is the row it shares with
 * the VPN ([OngoingNotice]).
 */
class NotificationService : Service() {
    companion object {
        private val main = Handler(Looper.getMainLooper())

        /** The state of the connection for App settings; OFF while the service does not run. */
        @Volatile
        var state: NotifyConnection = NotifyConnection.OFF
            private set

        /** Called on the main thread when [state] changes (App settings shows it live). */
        var listener: ((NotifyConnection) -> Unit)? = null

        /** More listeners, called on the main thread with [listener] (the floating ball's status dot, BallStatusWatch). */
        private val watchers = CopyOnWriteArrayList<(NotifyConnection) -> Unit>()

        fun listen(watcher: (NotifyConnection) -> Unit) { watchers.add(watcher) }

        fun unlisten(watcher: (NotifyConnection) -> Unit) { watchers.remove(watcher) }

        private fun publish(next: NotifyConnection) {
            if (state == next) return
            state = next
            main.post {
                listener?.invoke(next)
                watchers.forEach { it(next) }
            }
        }

        /**
         * Starts the service when the app is signed in, notifications are on and the engine has not said the login is gone; stops it otherwise. Safe
         * to call from anywhere and as often as needed. Android may refuse a start from the background (Android 12 and later): the next start of the
         * app, or the next boot, tries again.
         */
        fun sync(context: Context) {
            val app = context.applicationContext
            val store = EngineStore(PrefsStore(app))
            val intent = Intent(app, NotificationService::class.java)
            if (NotifyPolicy.shouldRun(store.engine != null, store.notificationsEnabled, store.notifyNeedsSignIn)) {
                try {
                    ContextCompat.startForegroundService(app, intent)
                } catch (e: IllegalStateException) {
                    // Not allowed to start from the background now.
                } catch (e: SecurityException) {
                    // The system refused the foreground service.
                }
            } else {
                app.stopService(intent)
                publish(NotifyConnection.OFF)
            }
        }
    }

    private lateinit var store: EngineStore
    private lateinit var notifier: Notifier
    private var worker: Thread? = null
    @Volatile private var stopped = false
    @Volatile private var call: HttpCall? = null
    private val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
    private val device = DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = EngineStore(PrefsStore(this))
        notifier = Notifier(this)
        notifier.createChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A service started with startForegroundService must show its notification at once, even when it is about to stop. The row is the one the VPN
        // shares (OngoingNotice, the same id): the connection at least as "connecting", the VPN as it is.
        val first = OngoingNotice.forStart(this, connection = true)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notices.ID_ONGOING, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        } else {
            startForeground(Notices.ID_ONGOING, first)
        }
        if (!NotifyPolicy.shouldRun(store.engine != null, store.notificationsEnabled, store.notifyNeedsSignIn)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (worker == null) {
            stopped = false
            publish(NotifyConnection.CONNECTING)
            worker = Thread({ loop() }, "tagent-notices").also { it.start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopped = true
        call?.cancel()
        worker?.interrupt()
        worker = null
        publish(NotifyConnection.OFF)
        // Android keeps the shared row while the VPN still uses it: it shows the VPN alone now (or goes when neither runs).
        OngoingNotice.refresh(this)
        super.onDestroy()
    }

    // ---- The loop (its own thread) ----

    /** A new state of the connection: published (App settings) and shown in the shared row, which is posted only when what it shows changed. */
    private fun setState(next: NotifyConnection) {
        // A loop that is still finishing after the service stopped must not bring the state (and the row) back.
        if (stopped) return
        publish(next)
        OngoingNotice.refresh(this)
    }

    /** Waits; false when the service was stopped meanwhile. */
    private fun pause(milliseconds: Long): Boolean {
        if (milliseconds <= 0) return !stopped
        return try {
            Thread.sleep(milliseconds)
            !stopped
        } catch (e: InterruptedException) {
            false
        }
    }

    private fun cookieOf(base: String): String? = try {
        CookieManager.getInstance().getCookie(base)
    } catch (e: Exception) {
        null
    }

    private fun loop() {
        var failures = 0
        var knownUrls: List<String>? = null
        var cycle = AddressCycle(emptyList(), null)
        while (!stopped) {
            val engine = store.engine
            if (engine == null || !store.notificationsEnabled) {
                finish()
                return
            }
            if (knownUrls != engine.urls) {
                knownUrls = engine.urls
                cycle = AddressCycle(engine.urls, store.notifyBase)
            }
            val base = cycle.current()
            if (base == null) {
                finish()
                return
            }
            // The login lives in the web view's cookies, one jar per address. With none for any address there is no login left to use.
            val cookie = cookieOf(base)
            if (cookie.isNullOrEmpty()) {
                if (engine.urls.none { !cookieOf(it).isNullOrEmpty() }) {
                    signedOut()
                    return
                }
                if (cycle.failed()) {
                    failures += 1
                    setState(NotifyConnection.UNREACHABLE)
                    if (!pause(Backoff.delaySeconds(failures) * 1000L)) return
                }
                continue
            }

            val saved = store.notifySeq
            val started = SystemClock.elapsedRealtime()
            val poll = HttpCall(
                "GET", Notices.pollUrl(base, NoticeSeq.after(saved)), cookie, agent,
                mapOf("X-T-Agent-Device" to device), readTimeoutMs = 35_000,
            )
            call = poll
            val answer = poll.execute()
            call = null
            if (stopped) return

            // An engine that is not the main one refuses the app ("Signed in to another engine" in docs/design/android-app.md): say so once and ask
            // again in 5 minutes (the mark may move back). An answer that works clears it.
            val refusedBy = MainEngineFlag.note(this, answer)
            if (refusedBy != null) {
                failures = 0
                cycle.succeeded()
                if (state != NotifyConnection.MAIN_ENGINE_ONLY) notifier.showMainEngineOnly(refusedBy)
                setState(NotifyConnection.MAIN_ENGINE_ONLY)
                if (!pause(5 * 60 * 1000L)) return
                continue
            }
            if (answer?.status == 200) notifier.clearMainEngineOnly()

            var failed = false
            when (PollOutcome.of(answer?.status)) {
                PollOutcome.ANSWER -> {
                    val parsed = Notices.parse(answer?.body)
                    if (parsed == PollAnswer.Invalid) {
                        failed = true
                    } else {
                        failures = 0
                        cycle.succeeded()
                        store.notifyBase = base
                        setState(NotifyConnection.CONNECTED)
                        val shown = handle(saved, parsed, engine.urls)
                        // An engine that answers at once with nothing (it ignores `wait`) is not asked again in a tight loop.
                        if (!shown && !pause(Backoff.pauseAfterEmpty(SystemClock.elapsedRealtime() - started))) return
                    }
                }
                PollOutcome.SIGNED_OUT -> {
                    signedOut()
                    return
                }
                PollOutcome.NOT_FOUND -> {
                    val info = HttpCall("GET", base.trimEnd('/') + "/api/system/android-app", cookie, agent).also { call = it }.execute()
                    call = null
                    when (PollOutcome.afterNotFound(info?.status)) {
                        PollOutcome.Resolution.SIGNED_OUT -> {
                            signedOut()
                            return
                        }
                        PollOutcome.Resolution.ENGINE_TOO_OLD -> {
                            setState(NotifyConnection.ENGINE_TOO_OLD)
                            // Check again in a while: the engine may be updated.
                            if (!pause(5 * 60 * 1000L)) return
                        }
                        PollOutcome.Resolution.RETRY -> failed = true
                    }
                }
                PollOutcome.RETRY -> failed = true
            }
            if (failed && cycle.failed()) {
                failures += 1
                setState(NotifyConnection.UNREACHABLE)
                if (!pause(Backoff.delaySeconds(failures) * 1000L)) return
            }
        }
    }

    /** Shows what is new in an answer and saves the seq. True when something was shown. */
    private fun handle(saved: Long?, answer: PollAnswer, bases: List<String>): Boolean {
        var shown = false
        if (answer is PollAnswer.Notices) {
            for (notice in NoticeLimits.toShow(NoticeSeq.fresh(saved, answer.notices))) {
                try {
                    // A new notice of the item that rings stops the ringing; a call rings, anything else is a notification.
                    CallRinger.noticeCame(this, notice)
                    if (Calls.isCall(notice)) CallRinger.ring(this, notice, bases) else notifier.show(notice, bases)
                    shown = true
                } catch (e: RuntimeException) {
                    // One notice that cannot be shown must not stop the others.
                }
            }
        }
        store.notifySeq = NoticeSeq.next(saved, answer)
        return shown
    }

    /** The login is gone: remember it, say so once, and stop until the person signs in again. */
    private fun signedOut() {
        store.notifyNeedsSignIn = true
        notifier.showSignInAgain()
        finish()
    }

    private fun finish() {
        stopped = true
        publish(NotifyConnection.OFF)
        main.post { stopSelf() }
    }
}
