package local.tagent.android

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.core.content.ContextCompat
import local.tagent.android.core.AddressCycle
import local.tagent.android.core.Backoff
import local.tagent.android.core.CalmConnection
import local.tagent.android.core.Calls
import local.tagent.android.core.DeviceName
import local.tagent.android.core.EngineEvents
import local.tagent.android.core.EngineStore
import local.tagent.android.core.KickGate
import local.tagent.android.core.LinkBreak
import local.tagent.android.core.LinkTrail
import local.tagent.android.core.NoticeLimits
import local.tagent.android.core.NoticeSeq
import local.tagent.android.core.Notices
import local.tagent.android.core.LastFailure
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.PollAnswer
import local.tagent.android.core.PollEnd
import local.tagent.android.core.PollEnds
import local.tagent.android.core.VpnLogEvents
import local.tagent.android.core.PollFailure
import local.tagent.android.core.PollOutcome
import local.tagent.android.core.UnreachableReason
import local.tagent.android.core.PollWait
import local.tagent.android.core.PowerWait
import local.tagent.android.core.StateNotices
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * The live connection of the notifications ("Notifications" in docs/design/android-app.md). A foreground service of the type remoteMessaging that
 * keeps one long poll open to the engine (GET /api/android-notices?after=<seq>&wait=<s>, with the login cookie of the web view) and shows each notice
 * it brings (Notifier.kt). The wait is learnt per kind of network ([PollWait], "The adaptive wait" in docs/design/android-app.md): 55 s at first, up to
 * 300 s while held polls come back on time, and below a cut of a NAT or proxy; a change of the phone's default network ends the open poll at once. It runs while the app is signed in and notifications are on; MainActivity and BootReceiver start it through [sync].
 * No wake lock: the open request keeps the connection, and Android's own rules decide when the phone sleeps (battery limits are explained in App settings).
 * The pure rules (back-off, parsing, which seq to ask, the order of the addresses) are in core/Notices.kt. Its ongoing notification is the row it shares with
 * the VPN ([OngoingNotice]).
 */
class NotificationService : Service() {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    companion object {
        private val main = Handler(Looper.getMainLooper())
        /** The learnt waits, one record per kind of network ([PollWait.Memory]): per phone, they describe this phone's networks. */
        private const val WAITS_FILE = "tagent_power"
        private const val WAIT_KEY_PREFIX = "wait:"

        /** The state of the connection for App settings; OFF while the service does not run. */
        @Volatile
        var state: NotifyConnection = NotifyConnection.OFF
            private set

        /**
         * Why the last poll failed and when, for the line under "Can't reach <engine>" in App settings; kept in memory only, cleared when the connection
         * works ([publish]). Only a kind and a status number: no address, cookie or token ([UnreachableReason]).
         */
        @Volatile
        var lastFailure: LastFailure? = null
            private set

        /** Called on the main thread when [state] changes (App settings shows it live). */
        var listener: ((NotifyConnection) -> Unit)? = null

        /** More listeners, called on the main thread with [listener] (the floating ball's status on the edge, BallStatusWatch). */
        private val watchers = CopyOnWriteArrayList<(NotifyConnection) -> Unit>()

        fun listen(watcher: (NotifyConnection) -> Unit) { watchers.add(watcher) }

        fun unlisten(watcher: (NotifyConnection) -> Unit) { watchers.remove(watcher) }

        /** The breaks of the connection in this process: what the floating line shows while it is away, and the record of each break. */
        private val trail = LinkTrail()

        /** What the floating line and the ring show for the connection now ("Short breaks stay calm"); App settings and the row tell [state]. */
        fun calm(): CalmConnection = trail.calm(SystemClock.elapsedRealtime())

        /** A break that ended goes into the phone's log; never throws ([VpnLog.record]). */
        private fun log(context: Context, ended: LinkBreak?) {
            if (ended != null) VpnLog.record(context, VpnLogEvents.linkBreak(ended))
        }

        /** Takes in why a poll failed. While the screen shows "Can't reach", it is told at once (only its own listener: the state has not changed). */
        private fun noteFailure(reason: UnreachableReason) {
            lastFailure = LastFailure(reason, System.currentTimeMillis())
            if (state == NotifyConnection.UNREACHABLE) main.post { listener?.invoke(state) }
        }

        private fun publish(context: Context, next: NotifyConnection) {
            // Also for a state that did not change: a connected answer ends a break whose first address failed while the state stayed connected.
            log(context, trail.state(next, SystemClock.elapsedRealtime()))
            if (next == NotifyConnection.CONNECTED || next == NotifyConnection.OFF) lastFailure = null
            if (next == NotifyConnection.UNREACHABLE) { if (state != NotifyConnection.UNREACHABLE) VpnRuntime.engineCantReachSinceMs = System.currentTimeMillis() }
            else VpnRuntime.engineCantReachSinceMs = null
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
                publish(app, NotifyConnection.OFF)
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
    private lateinit var waits: PrefsStore
    private var wait = PollWait()
    private var waitKey: String? = null
    @Volatile private var networkKey = "other"
    @Volatile private var network: Network? = null
    @Volatile private var networkChanged = false
    private var tooOldShown = false
    /** The phone has a default network ([watchNetwork]). */
    @Volatile private var online = true
    /** A release ends the failure pause early ([kick]). */
    private val kicks = Semaphore(0)
    private val screenKicks = KickGate()
    private val networkKicks = KickGate()
    /** The screen turning on while the connection is away: try at once (the broadcast PowerCounters already receives; nothing wakes the phone). */
    private val screenCameOn: () -> Unit = { if (trail.broken) kick(screenKicks) }
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = EngineStore(PrefsStore(this))
        notifier = Notifier(this)
        notifier.createChannels()
        PowerCounters.init(this)
        PowerCounters.onScreenOn(screenCameOn)
        waits = PrefsStore(this, WAITS_FILE)
        // Once: the ceilings the old rule made from one failure are dropped, so the wait climbs back ([PollWait.upgradeStored]).
        PollWait.upgradeStored(waits, waits.keys(), WAIT_KEY_PREFIX)
        watchNetwork()
    }

    /**
     * Follows the phone's default network: its kind is the key of the learnt wait, and a change (Wi-Fi to mobile data, the VPN coming up or going)
     * ends the open poll at once, so the next one starts on the new network instead of waiting for the old connection to time out.
     */
    private fun watchNetwork() {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(available: Network) {
                val before = network
                network = available
                online = true
                if (before != null && before != available) {
                    trail.network(VpnLogEvents.netType(networkKey), changed = true)
                    networkChanged = true
                    call?.cancel()
                }
                // A network that is there (again): a failure pause ends.
                if (trail.broken) kick(networkKicks)
            }

            override fun onLost(lost: Network) {
                if (lost == network) online = false
            }

            override fun onCapabilitiesChanged(changed: Network, caps: NetworkCapabilities) {
                networkKey = PollWait.networkKey(
                    vpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
                    wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
                    cellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
                    ethernet = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
                )
                trail.network(VpnLogEvents.netType(networkKey), changed = false)
            }
        }
        try {
            manager.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        } catch (e: RuntimeException) {
            // Without it the wait is learnt as "other", and a network change ends the poll when its connection breaks.
        }
    }

    /** The wait learnt for the network now: loaded when the kind of network changed (the one before is saved). */
    private fun waitForNetwork(): PollWait {
        val key = networkKey
        if (key != waitKey) {
            waitKey?.let { waits.putString(WAIT_KEY_PREFIX + it, wait.memory.encode()) }
            wait = PollWait(PollWait.Memory.decode(waits.getString(WAIT_KEY_PREFIX + key)))
            waitKey = key
        }
        return wait
    }

    /** Takes in how a poll ended; the memory of the network is written only when it changed. */
    private fun learn(asked: Int, elapsedMs: Long, outcome: PollWait.Outcome, end: PollEnd, failure: PollFailure? = null) {
        if (asked == PollWait.IMMEDIATE_S) {
            // The immediate poll (see [PollWait.askedWhen]) teaches nothing and is not a "Poll end"; only a failure of it is kept for the Battery section.
            if (outcome == PollWait.Outcome.FAILED) PowerCounters.pollFailed(elapsedMs, asked, (failure ?: PollFailure.UNKNOWN).label, false)
            return
        }
        val before = wait.memory
        val cut = wait.ended(asked, elapsedMs, outcome, System.currentTimeMillis(), failure)
        if (wait.memory != before) waitKey?.let { waits.putString(WAIT_KEY_PREFIX + it, wait.memory.encode()) }
        PowerCounters.poll(elapsedMs, cut = cut, networkChanged = outcome == PollWait.Outcome.NETWORK_CHANGED)
        PowerCounters.pollEnded(end, elapsedMs)
        if (outcome == PollWait.Outcome.FAILED) PowerCounters.pollFailed(elapsedMs, asked, (failure ?: PollFailure.UNKNOWN).label, cut)
        PowerCounters.wait = PowerWait(wait.askS(System.currentTimeMillis()), waitKey ?: "other", wait.reason, wait.cutAtS, wait.engineCapS)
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
        // The app is in the foreground now: the private network can come back also where an earlier start was refused, or after the process ended.
        MeshRestorer.restore(this, MeshRestore.Reason.APP)
        if (worker == null) {
            stopped = false
            trail.started(SystemClock.elapsedRealtime(), System.currentTimeMillis(), netAtBreak(), PowerCounters.screenOn())
            publish(this, NotifyConnection.CONNECTING)
            PowerCounters.serviceStarted()
            worker = Thread({ loop() }, "tagent-notices").also { it.start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopped = true
        call?.cancel()
        worker?.interrupt()
        worker = null
        networkCallback?.let { callback -> try { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback) } catch (e: RuntimeException) { /* gone already */ } }
        networkCallback = null
        PowerCounters.offScreenOn(screenCameOn)
        PowerCounters.wait = null
        PowerCounters.save()
        publish(this, NotifyConnection.OFF)
        // Android keeps the shared row while the VPN still uses it: it shows the VPN alone now (or goes when neither runs).
        OngoingNotice.refresh(this)
        super.onDestroy()
    }

    // ---- The loop (its own thread) ----

    /** A new state of the connection: published (App settings) and shown in the shared row, which is posted only when what it shows changed. */
    private fun setState(next: NotifyConnection) {
        // A loop that is still finishing after the service stopped must not bring the state (and the row) back.
        if (stopped) return
        // "Too old" reaches the person as a notice of its own, once, since the row may be hidden; it is cleared once a poll works (a failure meanwhile
        // keeps it, so it does not alert again).
        val tooOld = next == NotifyConnection.ENGINE_TOO_OLD || (tooOldShown && next != NotifyConnection.CONNECTED)
        when (StateNotices.change(tooOldShown, tooOld)) {
            StateNotices.Change.SHOW -> notifier.showEngineTooOld(store.engine?.name ?: getString(R.string.app_name))
            StateNotices.Change.CLEAR -> notifier.clearEngineTooOld()
            StateNotices.Change.NONE -> Unit
        }
        tooOldShown = tooOld
        // A connection that comes back may have missed the event of a copy (the engine keeps events in memory only).
        if (next == NotifyConnection.CONNECTED && state != NotifyConnection.CONNECTED) store.notifyBase?.let { ClipboardSync.receive(this, it); PhoneConfigSync.sync(this, it, force = true) }
        publish(this, next)
        OngoingNotice.refresh(this)
        // The break that just ended is sent now, not at the end of the next held poll.
        if (next == NotifyConnection.CONNECTED) VpnLog.upload(this)
    }

    /** The network type for a break that begins now; null while it is not known yet (the callback fills it in). */
    private fun netAtBreak(): String? = if (!online) "none" else if (network == null) null else VpnLogEvents.netType(networkKey)

    /** A failed try: for App settings ([noteFailure]) and for the break's record. [pollMs]: how long the try ran. */
    private fun failedTry(reason: UnreachableReason, pollMs: Long?) {
        noteFailure(reason)
        trail.failed(reason, SystemClock.elapsedRealtime(), System.currentTimeMillis(), netAtBreak(), PowerCounters.screenOn(), pollMs)
    }

    /** Ends the failure pause, at most once in 5 seconds for each cause. */
    private fun kick(gate: KickGate) {
        if (gate.pass(SystemClock.elapsedRealtime())) kicks.release()
    }

    /** Waits; false when the service was stopped meanwhile. */
    private fun pause(milliseconds: Long, wakeable: Boolean = false): Boolean {
        if (milliseconds <= 0) return !stopped
        return try {
            // Like a sleep, the wait does not wake the phone; a failure's pause also ends when the screen or a network comes back ([kick]).
            if (wakeable) kicks.tryAcquire(milliseconds, TimeUnit.MILLISECONDS) else Thread.sleep(milliseconds)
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
                kicks.drainPermits()
                failedTry(UnreachableReason.NO_LOGIN, null)
                if (cycle.failed()) {
                    failures += 1
                    setState(NotifyConnection.UNREACHABLE)
                    if (!pause(Backoff.delaySeconds(failures) * 1000L, wakeable = true)) return
                }
                continue
            }

            val saved = store.notifySeq
            val learning = waitForNetwork()
            // Not connected yet (a start, or after a failure): ask once for an answer at once, so the state turns to connected without waiting for a held poll.
            // The same in a break whose first address failed while the state stayed connected: its end is then known when it happens.
            val immediate = state != NotifyConnection.CONNECTED || trail.broken
            val asked = PollWait.askedWhen(!immediate, learning.askS(System.currentTimeMillis()))
            networkChanged = false
            kicks.drainPermits() // a wake that came before this try is spent by it
            val started = SystemClock.elapsedRealtime()
            val poll = HttpCall(
                "GET", Notices.pollUrl(base, NoticeSeq.after(saved), asked), cookie, agent,
                mapOf("X-T-Agent-Device" to device), readTimeoutMs = PollWait.readTimeoutMs(asked),
            )
            call = poll
            if (stopped) return // a stop between the loop's check and this line found no call to cancel
            val answer = poll.execute()
            call = null
            if (stopped) return
            val elapsed = SystemClock.elapsedRealtime() - started
            // A poll that ended is a wake-up the phone has anyway: the VPN log is sent then, and an old profile is fetched.
            try { VpnWake.wake(this) } catch (e: RuntimeException) { /* the notices go on */ }
            // The phone's network changed and the poll was ended for it: ask again at once on the new network (not a failure, and not a cut).
            if (networkChanged) {
                networkChanged = false
                learn(asked, elapsed, PollWait.Outcome.NETWORK_CHANGED, PollEnd.NETWORK)
                VpnLog.record(this, VpnLogEvents.net(System.currentTimeMillis(), VpnLogEvents.netType(networkKey))) // the VPN log: the type only, no name and no address
                continue
            }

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
                        failedTry(UnreachableReason.BAD_ANSWER, elapsed)
                        learn(asked, elapsed, PollWait.Outcome.FAILED, PollEnd.FAILED, PollFailure.BAD_ANSWER)
                    } else {
                        val empty = parsed is PollAnswer.Notices && parsed.notices.isEmpty() && parsed.events.isEmpty()
                        learn(asked, elapsed, if (empty) PollWait.Outcome.EMPTY else PollWait.Outcome.NOTICES, PollEnds.of(saved, parsed, asked, elapsed))
                        failures = 0
                        cycle.succeeded()
                        store.notifyBase = base
                        setState(NotifyConnection.CONNECTED)
                        val shown = handle(saved, parsed, engine.urls, base)
                        // An engine that answers at once with nothing (it ignores `wait`) is not asked again in a tight loop.
                        // The immediate poll is empty at once by design: the held poll that follows it needs no pause (it is the only one of its period).
                        if (!shown && !immediate && !pause(Backoff.pauseAfterEmpty(elapsed))) return
                    }
                }
                PollOutcome.SIGNED_OUT -> {
                    signedOut()
                    return
                }
                PollOutcome.NOT_FOUND -> {
                    val infoCall = HttpCall("GET", base.trimEnd('/') + "/api/system/android-app", cookie, agent).also { call = it }
                    if (stopped) return
                    val info = infoCall.execute()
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
                        PollOutcome.Resolution.RETRY -> {
                            failed = true
                            failedTry(info?.let { UnreachableReason.http(it.status) } ?: infoCall.reason ?: UnreachableReason.OTHER, elapsed)
                        }
                    }
                }
                PollOutcome.RETRY -> {
                    failed = true
                    failedTry(answer?.let { UnreachableReason.http(it.status) } ?: poll.reason ?: UnreachableReason.OTHER, elapsed)
                    // Two failures in a row at about the same time, of a kind an idle time-out makes (a reset, a 504), are a cut; a 502, a read time-out and
                    // the rest are an outage and teach nothing ([PollWait]).
                    learn(asked, elapsed, PollWait.Outcome.FAILED, PollEnd.FAILED, answer?.let { PollFailure.http(it.status) } ?: poll.failure ?: PollFailure.UNKNOWN)
                }
            }
            if (failed && cycle.failed()) {
                failures += 1
                setState(NotifyConnection.UNREACHABLE)
                if (!pause(Backoff.delaySeconds(failures) * 1000L, wakeable = true)) return
            }
        }
    }

    /**
     * Shows what is new in an answer, runs its new events ([EngineEventRunner]: the fetches run on their own threads) and saves the seq. True when
     * something was shown or run.
     */
    private fun handle(saved: Long?, answer: PollAnswer, bases: List<String>, base: String): Boolean {
        var shown = false
        if (answer is PollAnswer.Notices) {
            AppLocale.learn(this, answer.language) // the person's language of the page, as the engine keeps it
            val events = EngineEvents.fresh(saved, answer.events)
            if (events.isNotEmpty()) {
                try {
                    EngineEventRunner.handle(this, base, events)
                } catch (e: RuntimeException) {
                    // An event that cannot be run must not stop the notices: the screens still fetch when they open.
                }
                shown = true
            }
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
        publish(this, NotifyConnection.OFF)
        main.post { stopSelf() }
    }
}
