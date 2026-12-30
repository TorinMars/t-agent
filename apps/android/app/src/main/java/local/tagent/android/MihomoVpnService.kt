package local.tagent.android

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.VpnService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import androidx.core.app.ServiceCompat
import local.tagent.android.core.Capture
import local.tagent.android.core.Json
import local.tagent.android.core.LogTail
import local.tagent.android.core.MeshHandover
import local.tagent.android.core.MeshHold
import local.tagent.android.core.MeshKeepalive
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshReport
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshWay
import local.tagent.android.core.OtherVpn
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.Notices
import local.tagent.android.core.PowerCounts
import local.tagent.android.core.SelfRoute
import local.tagent.android.core.Subscriptions
import local.tagent.android.core.StateNotices
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnConfig
import local.tagent.android.core.VpnLogEvents
import local.tagent.android.core.VpnConfigException
import local.tagent.android.core.VpnReload
import local.tagent.android.core.VpnRestore
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.ServerSocket
import java.security.SecureRandom
import java.time.OffsetDateTime
import java.util.concurrent.Executors

/**
 * The VPN ("The service" in docs/design/android-vpn.md): a foreground service that sets up the tunnel with the VpnService Builder, writes the config of
 * [VpnConfig] and starts the core (tagent-core: mihomo, unmodified, plus the HTTP/HTTPS capture) as its own process with the tunnel's descriptor ([NativeLauncher]).
 * The core carries the traffic; this class only sets up, supervises and stops it, takes the core's own sockets out of the tunnel ([ProtectServer]) and
 * answers the core's questions about which app owns a connection ([UidServer]).
 * - Which apps are inside is the choice of [VpnApps], widened while capture is on ([VpnApps.captureScope]); T-Agent itself is one of them like any other app.
 *   The core has the app's UID, so it hands every network socket to [ProtectServer] before it connects and never loops back into the tunnel. Where that
 *   does not work on a phone (the core says so), the VPN is started once more with T-Agent outside, which is remembered for this phone ([SelfRoute]).
 * - ACTION_START starts (a no-op while it runs), ACTION_STOP stops, ACTION_RESTART sets it up again (the apps or the profile changed), ACTION_RELOAD takes a
 *   changed profile into the running core without a restart ([reloadProfile], [VpnReload]). The system's own start for
 *   "Always-on VPN" arrives as the action `android.net.VpnService` and starts it too, with the last saved profile.
 * - Everything runs one after another on one thread; a thread sleeps in [NativeLauncher.waitFor] until the core ends and then stops the VPN (no polling).
 *   Nothing reads the core's traffic in the background: the VPN screen reads it itself while it is shown.
 * - It comes back by itself while the person wants it on ([VpnStore.wantedOn], docs/design/android-vpn-coming-back.md): [VpnRestorer] starts it after a
 *   restart of the phone and an update of the app, and it is sticky while wanted, so Android starts it again (a null intent) after it ended the process.
 * - While the private network is on, it goes beside this VPN ("Together with the T-Agent VPN" in docs/design/private-network.md): this service starts, feeds
 *   and stops its helper ([MeshBeside]) with the core, and hands the private network back to its own VPN when this one ends.
 * - Its notification is the app's one ongoing row, shared with the live connection of the notifications ([OngoingNotice]); it shows no speed and changes only
 *   with a state. When the VPN stops with an error, an ordinary notice says so ([Notifier.showVpnStopped]), so nothing lives only in the row the person may hide.
 */
class MihomoVpnService : VpnService() {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    companion object {
        private val logLock = Any()

        /** Adds the app's own line to the core's log (the VPN screen shows that log), in the core's format. */
        fun appLog(store: VpnStore, level: String, message: String) {
            synchronized(logLock) {
                try {
                    FileOutputStream(store.log, true).use { it.write(LogTail.appLine(level, message, OffsetDateTime.now().toString()).toByteArray(Charsets.UTF_8)) }
                } catch (e: Exception) {
                    // no log: the VPN works without it
                }
            }
        }

        const val ACTION_START = "local.tagent.android.vpn.START"
        const val ACTION_STOP = "local.tagent.android.vpn.STOP"
        const val ACTION_RESTART = "local.tagent.android.vpn.RESTART"
        const val ACTION_RELOAD = "local.tagent.android.vpn.RELOAD"
        /** On ACTION_RELOAD: when the reload cannot be made, restart at once (the person asked on the VPN screen) instead of by the rule of [VpnApplier]. */
        const val EXTRA_RESTART_IF_FAILS = "local.tagent.android.vpn.RESTART_IF_FAILS"
        /** The private network beside this VPN: [EXTRA_MESH] is on, off or status. */
        const val ACTION_MESH = "local.tagent.android.vpn.MESH"
        private const val EXTRA_MESH = "local.tagent.android.vpn.MESH_DO"
        private const val EXTRA_MESH_REQUEST = "local.tagent.android.vpn.MESH_REQUEST"
        private const val EXTRA_MESH_WAKE = "local.tagent.android.vpn.MESH_WAKE"
        private const val EXTRA_MESH_RESTORE = "local.tagent.android.vpn.MESH_RESTORE"
        private const val EXTRA_MESH_REASON = "local.tagent.android.vpn.MESH_REASON"
        /** After Android took the VPN away, how long to wait before looking which VPN is on. */
        private const val REVOKED_LOOK_MS = 2_000L
        /** How long the core has for a reload: its providers may be fetched while it applies them. */
        private const val RELOAD_TIMEOUT_MS = 90_000
        /** On ACTION_START: the [VpnRestore.Reason] of a start that brings the VPN back without the person. */
        const val EXTRA_RESTORE = "local.tagent.android.vpn.RESTORE"
        /** How long the core has to answer `GET /version` after it starts. */
        private const val CONTROLLER_WAIT_MS = 10_000L
        /** The longer wait while the core says it is downloading its geo databases (a first start; it answers only once they are in place). */
        private const val DOWNLOAD_WAIT_MS = 120_000L
        private const val MAX_LOG_BYTES = 2L * 1024 * 1024

        /** Whether the notice "The VPN stopped" is shown now (this process): shown once per stop with an error, cleared when the VPN is on again or turned off. */
        @Volatile private var stoppedNoticeShown = false

        /** The core in the app's native library folder: there on arm64 phones only (the one ABI the APK carries it for). */
        fun core(context: Context): File = File(context.applicationInfo.nativeLibraryDir, CORE_NAME)
        private const val CORE_NAME = "libtagentcore.so"

        /** Capture widens the tunnel only where Android tells the app who owns a connection (ConnectivityManager.getConnectionOwnerUid, Android 10). */
        fun captureSupported(): Boolean = Build.VERSION.SDK_INT >= 29

        /** Starts the VPN: the person's start, or a restore's when [restore] is given ([VpnRestorer]). */
        fun start(context: Context, restore: VpnRestore.Reason? = null): Boolean = send(context, ACTION_START, foreground = true, restore)

        fun stop(context: Context): Boolean = send(context, ACTION_STOP, foreground = false)

        private fun mesh(context: Context, what: String, extras: Intent.() -> Unit = {}): Boolean = try {
            context.startService(Intent(context, MihomoVpnService::class.java).setAction(ACTION_MESH).putExtra(EXTRA_MESH, what).apply(extras))
            true
        } catch (e: IllegalStateException) {
            false
        } catch (e: SecurityException) {
            false
        }

        /** The private network on beside this VPN ([request]: the wake it answers; [wake]: with the keepalive; [restore]: without the person). */
        fun meshOn(context: Context, request: String?, wake: Boolean, restore: Boolean = false): Boolean = mesh(context, "on") {
            putExtra(EXTRA_MESH_REQUEST, request)
            putExtra(EXTRA_MESH_WAKE, wake)
            putExtra(EXTRA_MESH_RESTORE, restore)
        }

        fun meshOff(context: Context, reason: String): Boolean = mesh(context, "off") { putExtra(EXTRA_MESH_REASON, reason) }

        /** Reads the helper's status now (the private network's screen was opened). */
        fun meshStatus(context: Context) {
            mesh(context, "status")
        }

        /** Sets the tunnel up again with the current apps, profile and mode (a no-op while the VPN is off). */
        fun restart(context: Context) {
            if (VpnRuntime.running) send(context, ACTION_RESTART, foreground = false)
        }

        /**
         * Takes the profile as it is now into the running core without a restart (a no-op while the VPN is off). When that cannot be done, the profile is applied
         * by a restart: by the rule of [VpnApplier] (with the screen off at once, otherwise it waits), or at once when [restartIfFails].
         */
        fun reload(context: Context, restartIfFails: Boolean = false) {
            if (!VpnRuntime.running) return
            val intent = Intent(context, MihomoVpnService::class.java).setAction(ACTION_RELOAD).putExtra(EXTRA_RESTART_IF_FAILS, restartIfFails)
            try {
                context.startService(intent)
            } catch (e: IllegalStateException) {
                VpnApplier.reloadFailed(context, restartIfFails)
            } catch (e: SecurityException) {
                VpnApplier.reloadFailed(context, restartIfFails)
            }
        }

        /**
         * False when Android refused to start the service (the app is in the background and not allowed to; ForegroundServiceStartNotAllowedException is an
         * IllegalStateException); the caller opens the VPN screen instead, or a restore asks with its notification.
         */
        private fun send(context: Context, action: String, foreground: Boolean, restore: VpnRestore.Reason? = null): Boolean {
            val intent = Intent(context, MihomoVpnService::class.java).setAction(action)
            if (restore != null) intent.putExtra(EXTRA_RESTORE, restore.name)
            return try {
                if (foreground) context.startForegroundService(intent) else context.startService(intent)
                true
            } catch (e: IllegalStateException) {
                false
            } catch (e: SecurityException) {
                false
            }
        }
    }

    private val commands = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    /** The private network's helper beside this VPN; only on the commands thread. */
    private val beside by lazy {
        MeshBeside(this, onLost = { lost -> queue { meshLost(lost) } }, onNetwork = { queue { meshNetworks() } })
    }
    /** The wake that the next "up" answers, and whether that start was made without the person. */
    private var meshRequest: String? = null
    private var meshRestoring = false
    private val random = SecureRandom()
    /** The phone's DNS servers for the profile's `system` ([local.tagent.android.core.SystemDns]); what the running core has, and its profile. Commands thread. */
    private val underlying by lazy { UnderlyingDns(this) }
    private var coreDns: List<String> = emptyList()
    private var coreProfile: String? = null
    private var tun: ParcelFileDescriptor? = null
    @Volatile private var pid = 0
    @Volatile private var epoch = 0
    private var uidServer: UidServer? = null
    private var protectServer: ProtectServer? = null
    /** Why the start that runs now was made without the person (a restore), or null; only on the commands thread. */
    private var restoring: VpnRestore.Reason? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val store = VpnStore(this)
        when (intent?.action) {
            ACTION_STOP -> {
                store.wantedOn = VpnRestore.next(store.wantedOn, VpnRestore.Event.TURNED_OFF)
                epoch++ // a start that is still waiting for the core gives up at once
                stoppedNotice(null) // the person turned it off: an earlier "stopped" notice is over
                restoreOver()
                commands.execute { stopAll(null) }
            }
            ACTION_RELOAD -> {
                // The service runs already (the intent is sent only while the VPN does): no foreground start, no new epoch; it goes after any start or stop in the queue.
                val restartIfFails = intent?.getBooleanExtra(EXTRA_RESTART_IF_FAILS, false) ?: false
                commands.execute { reloadProfile(restartIfFails) }
            }
            ACTION_MESH -> {
                val what = intent?.getStringExtra(EXTRA_MESH)
                val request = intent?.getStringExtra(EXTRA_MESH_REQUEST)
                val wake = intent?.getBooleanExtra(EXTRA_MESH_WAKE, false) ?: false
                val restore = intent?.getBooleanExtra(EXTRA_MESH_RESTORE, false) ?: false
                val reason = intent?.getStringExtra(EXTRA_MESH_REASON) ?: MeshReason.PERSON
                commands.execute {
                    when (what) {
                        "on" -> meshOn(request, wake, restore)
                        "off" -> meshOff(reason)
                        "status" -> meshRead()
                    }
                }
                if (!VpnRuntime.running) return START_NOT_STICKY
            }
            ACTION_RESTART -> {
                if (!foreground()) return START_NOT_STICKY
                epoch++
                commands.execute { restoring = null; stopCore(); startCore() }
            }
            else -> { // ACTION_START, the system's start of an always-on VPN, and the system's restart of this sticky service (a null intent)
                val restore = if (intent == null) VpnRestore.Reason.RESTART else intent.getStringExtra(EXTRA_RESTORE)?.let { name -> VpnRestore.Reason.values().firstOrNull { it.name == name } }
                if (intent == null && !restartAllowed(store)) return START_NOT_STICKY
                val event = when {
                    restore != null -> VpnRestore.Event.RESTORED
                    intent?.action == VpnService.SERVICE_INTERFACE -> VpnRestore.Event.SYSTEM_START
                    else -> VpnRestore.Event.TURNED_ON
                }
                store.wantedOn = VpnRestore.next(store.wantedOn, event)
                if (restore == null) {
                    restoreOver()
                }
                if (!foreground(restore)) return START_NOT_STICKY
                commands.execute {
                    if (!VpnRestore.startNeeded(pid > 0, VpnRuntime.running)) showNotification() else { restoring = restore; stopCore(); startCore() }
                }
            }
        }
        // Sticky while the person wants it on: Android starts the service again (a null intent) after it ended the process (docs/design/android-vpn-coming-back.md).
        return if (VpnRestore.sticky(store.wantedOn)) START_STICKY else START_NOT_STICKY
    }

    /**
     * Android restarted this sticky service after it ended the process: the same rules as a restore (the wish, the consent, the profile, the core), and at
     * most [VpnRestore.MAX_RESTARTS] times in [VpnRestore.RESTART_WINDOW_MS], so a process that keeps ending cannot keep starting the VPN. False: the
     * service stops (and asks with the notification when the person's tap is needed).
     */
    private fun restartAllowed(store: VpnStore): Boolean {
        val decision = VpnRestorer.decide(this, store)
        val now = System.currentTimeMillis()
        val ask = when {
            decision.action == VpnRestore.Action.NOTHING -> null
            decision.action == VpnRestore.Action.ASK -> decision.missing ?: VpnRestore.Missing.CONSENT
            !VpnRestore.allowRestart(store.restartTimes, now) -> VpnRestore.Missing.TOO_OFTEN
            else -> {
                store.restartTimes = VpnRestore.restartsAfter(store.restartTimes, now)
                return true
            }
        }
        if (ask != null) VpnRestorer.ask(this, ask)
        stopSelf()
        return false
    }

    /** The person started or stopped the VPN, or Android revoked it: a notification and a network wait of an earlier restore are over. */
    private fun restoreOver() {
        VpnRestorer.clearAsk(this)
        VpnRestorer.cancelNetworkWait()
    }

    override fun onCreate() {
        super.onCreate()
        PowerCounters.init(this)
        VpnWake.watchScreen(this)
    }

    override fun onRevoke() {
        // Another VPN app took over (or the person turned this one off in Android's settings): Android's choice wins, the VPN does not come back by itself.
        val store = VpnStore(this)
        store.wantedOn = VpnRestore.next(store.wantedOn, VpnRestore.Event.REVOKED)
        restoreOver()
        epoch++
        commands.execute { stopAll(null, revoked = true) }
    }

    override fun onDestroy() {
        epoch++
        main.removeCallbacksAndMessages(null)
        stopCore()
        if (MeshRuntime.beside) MeshRuntime.set(MeshRuntime.Status.OFF)
        commands.shutdown()
        if (VpnRuntime.status != VpnRuntime.Status.OFF) VpnRuntime.set(VpnRuntime.Status.OFF, VpnRuntime.problem)
        OngoingNotice.refresh(this)
        super.onDestroy()
    }

    // ---- Start ----

    private fun startCore() {
        epoch++
        val mine = epoch
        val store = VpnStore(this)
        killStale(store)
        store.dropEngineLeftovers()
        // This start reads the profile and the apps as they are now: a change that waited for it is taken ("Applying a change" in docs/design/android-vpn.md).
        VpnRuntime.setPendingApply(null)
        VpnRuntime.set(VpnRuntime.Status.STARTING)
        showNotification() // a restart while on shows "starting" again
        val binary = core(this)
        if (!binary.isFile) return fail(getString(R.string.vpn_error_no_core))
        // The profile of this start is the engine's newest: a quiet change of it is not sent as an event ("Applying a change" in docs/design/android-vpn.md).
        val pickup = try { ProfilePickupRunner.beginStart(this) } catch (e: Throwable) { null }
        val capture = VpnRuntime.captureOn && captureSupported()
        val captureSettings = CaptureStore(this).settings
        val widened = if (capture) VpnApps.captureScope(store.apps, captureSettings.packages) { installed(it) } else null
        val chosen = widened?.scope ?: VpnApps.scope(store.apps) { installed(it) }
        // T-Agent itself is kept outside where this phone did not let its core's connections out ("T-Agent outside on this phone" in docs/design/android-vpn.md).
        val selfOutside = SelfRoute.remembered(store.selfOutsideVersion, BuildConfig.VERSION_CODE.toLong())
        val scope = if (selfOutside) SelfRoute.outside(chosen, packageName) else chosen
        val selfInside = SelfRoute.inside(scope, packageName)
        if (scope.empty) return fail(getString(R.string.vpn_error_no_apps))
        ProfilePickupRunner.finishStart(pickup)
        if (epoch != mine) return
        val profile = store.profile ?: return fail(getString(R.string.vpn_error_no_profile))
        val switched = followSubscription(store)

        val builder = Builder()
            .setSession("T-Agent VPN")
            .setMtu(VpnConfig.MTU)
            .setMetered(false)
            .addAddress("172.19.0.1", 30)
            .addAddress("fdfe:dcba:9876::1", 126)
            .addRoute("0.0.0.0", 0)
            .addRoute("::", 0)
            .addDnsServer(VpnConfig.DNS_ADDRESS)
            .setConfigureIntent(PendingIntent.getActivity(this, 0, Intent(this, VpnActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        for (name in scope.allowed) tryApp { builder.addAllowedApplication(name) }
        for (name in scope.disallowed) tryApp { builder.addDisallowedApplication(name) }
        // The private network's switch is on: it goes beside this VPN. Its own VPN hands over first, without reporting a stop.
        val meshStore = MeshStore(this)
        val carries = MeshHandover.carriesAtStart(meshStore.wasUp || MeshRuntime.running, meshStore.registration != null, MeshVpnService.helper(this).isFile)
        MeshVpnService.handOver()
        if (carries) MeshRuntime.set(MeshRuntime.Status.STARTING, way = MeshWay.VPN)
        val device = try { builder.establish() } catch (e: Exception) { null } ?: return fail(getString(R.string.vpn_error_not_allowed))
        tun = device

        val port = freePort()
        val secret = ByteArray(32).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        if (store.log.length() > MAX_LOG_BYTES) store.log.delete()
        // Where this run's part of the log begins (the log goes on across runs): the fallback reads only this run's lines.
        val logStart = store.log.length()

        VpnRuntime.set(VpnRuntime.Status.STARTING, null, port, secret)
        // The core's own sockets leave the tunnel through this socket ("The protect socket" in docs/design/android-vpn.md). Without it a core inside the tunnel
        // (the app is one of the apps it carries) would loop into itself, so the VPN does not start without it.
        val protectPath = File(store.dir, "protect.sock")
        protectServer = try {
            ProtectServer(this, protectPath) { level, message -> appLog(store, level, message) }.also { it.start() }
        } catch (e: Exception) {
            null
        } ?: return fail(getString(R.string.vpn_error_protect))
        // The helper first: the core's configuration names its proxy. Without it the VPN starts all the same.
        MihomoApi.hidden = null
        if (carries && !startBeside()) meshFailed()
        if (epoch != mine) return
        coreDns = underlying.servers() ?: emptyList()
        val text = try {
            VpnConfig.build(
                profile,
                VpnConfig.Options(
                    controllerPort = port, secret = secret, tunFd = device.fd, mode = store.mode, detailedLog = store.detailedLog, testLessOften = store.testLessOften,
                    mesh = beside.carry, onMeshName = { MihomoApi.hidden = it }, systemDns = coreDns,
                ),
            )
        } catch (e: VpnConfigException) {
            return fail(getString(R.string.vpn_error_bad_profile))
        }
        // The config holds the proxies' passwords and the controller's secret: written private to the app, and only for the core to read.
        store.config.writeText("")
        store.config.setReadable(false, false)
        store.config.setReadable(true, true)
        store.config.writeText(text)
        // The capture's sockets: the core serves its commands, the app answers which app owns a connection. Without the second, capture by app finds nothing.
        val captureDir = CaptureClient.dir(this)
        uidServer = if (Build.VERSION.SDK_INT >= 29) {
            try {
                UidServer(getSystemService(ConnectivityManager::class.java), CaptureClient.uidPath(this)).also { it.start() }
            } catch (e: Exception) {
                null
            }
        } else null
        val args = mutableListOf("-d", store.home.absolutePath, "-f", store.config.absolutePath, "-protect", protectPath.absolutePath, "-control", CaptureClient.controlPath(this).absolutePath, "-capture-dir", captureDir.absolutePath)
        if (uidServer != null) args += listOf("-uid", CaptureClient.uidPath(this).absolutePath)
        // Inside the tunnel the core ends with CoreProtect.EXIT_NOT_OUTSIDE when its protected connections get no answer.
        if (selfInside) args += "-self-inside"
        if (!store.recordRoutes) args += "-no-routes"
        appLog(store, "info", if (selfInside) "T-Agent itself is inside the tunnel; its core's sockets are protected" else if (selfOutside) "T-Agent itself is kept outside the tunnel on this phone (remembered for this version of the app)" else "T-Agent itself is outside the tunnel (the choice of apps)")
        widened?.routing?.let { routing ->
            val uids = routing.packages.mapNotNull { name -> try { packageManager.getApplicationInfo(name, 0).uid } catch (e: PackageManager.NameNotFoundException) { null } }
            args += listOf("-routing", Json.write(mapOf("mode" to routing.mode, "uids" to uids.distinct().sorted())))
        }
        val started = NativeLauncher.start(binary.absolutePath, args.toTypedArray(), store.home.absolutePath, device.fd, store.log.absolutePath)
        if (started <= 0) return fail(getString(R.string.vpn_error_start, -started))
        PowerCounters.coreStarted()
        protectServer?.corePid = started
        pid = started
        store.corePid = started

        // Connected only once the controller answers. A first start may download the geo databases before it does, which the log says; then it gets longer.
        val begin = System.currentTimeMillis()
        var ready = false
        while (!ready && epoch == mine) {
            val code = NativeLauncher.poll(started)
            if (code >= 0) {
                pid = 0
                store.corePid = 0
                if (SelfRoute.fallBack(selfInside, code, "")) return fallBack(store)
                return fail(getString(R.string.vpn_error_core_stopped, code) + lastLogLine(store))
            }
            ready = VpnController.get(MihomoApi.versionPath(), 1500)?.status == 200
            if (ready) break
            val waited = System.currentTimeMillis() - begin
            val limit = if (LogTail.downloading(logEnd(store))) DOWNLOAD_WAIT_MS else CONTROLLER_WAIT_MS
            if (waited >= limit) {
                if (SelfRoute.fallBack(selfInside, null, logSince(store, logStart))) return fallBack(store)
                return fail(getString(R.string.vpn_error_no_answer) + lastLogLine(store))
            }
            Thread.sleep(250)
        }
        if (epoch != mine) return
        if (switched) restorePicks(store)
        store.coreSubscription = store.profileSubscription
        // url-test and fallback groups start free: a pin an older version made stays in the core's cache otherwise.
        for (name in MihomoApi.automaticGroups(groups().orEmpty())) VpnController.call("DELETE", MihomoApi.selectPath(name))
        VpnLog.record(this, VpnLogEvents.start(System.currentTimeMillis()))
        // Capture is kept on across a restart of the core (the apps, the profile or capture itself changed): the core gets the saved settings again.
        VpnRuntime.captureProblem = null
        if (capture) {
            val answer = CaptureClient.call(this, "configure", Capture.configurePayload(captureSettings.copy(enabled = true)) { name ->
                try { packageManager.getApplicationInfo(name, 0).uid } catch (e: PackageManager.NameNotFoundException) { null }
            })
            VpnRuntime.captureProblem = Words.captureError(this, answer)
        }
        VpnRuntime.set(VpnRuntime.Status.ON, null, port, secret)
        coreProfile = profile
        underlying.watch { queue { refreshDns() } }
        if (beside.running) meshUp()
        VpnLog.upload(this, force = true)
        stoppedNotice(null)
        VpnRestorer.clearAsk(this)
        restoring?.let { PowerCounters.count(it.counter) }
        restoring = null
        showNotification()
        watch(started, mine, selfInside)
    }

    /**
     * The core's protected connections got no answer while T-Agent itself was inside the tunnel ([SelfRoute.fallBack]): remembered for this phone and this
     * version of the app, and the VPN starts again with T-Agent outside. That start has T-Agent outside, so it never comes back here: no loop.
     */
    private fun fallBack(store: VpnStore) {
        store.selfOutsideVersion = BuildConfig.VERSION_CODE.toLong()
        appLog(store, "warning", getString(R.string.vpn_self_outside_phone) + " Starting the VPN again with T-Agent outside the tunnel.")
        stopCore()
        startCore()
    }

    private fun tryApp(add: () -> Unit) {
        try { add() } catch (e: PackageManager.NameNotFoundException) { /* an app that is not on this phone is skipped */ }
    }

    private fun installed(name: String): Boolean = try {
        packageManager.getApplicationInfo(name, 0)
        true
    } catch (e: PackageManager.NameNotFoundException) {
        false
    }

    private fun freePort(): Int = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1")).use { it.localPort }

    /** The last few KB of the core's log. */
    private fun logEnd(store: VpnStore, bytes: Long = 4096): String = try {
        RandomAccessFile(store.log, "r").use { file ->
            val size = file.length()
            val from = maxOf(0L, size - bytes)
            file.seek(from)
            val buffer = ByteArray((size - from).toInt())
            file.readFully(buffer)
            String(buffer, Charsets.UTF_8)
        }
    } catch (e: Exception) {
        ""
    }

    /** The log from `start` on (this run's part), at most its last 64 KB. */
    private fun logSince(store: VpnStore, start: Long): String = try {
        RandomAccessFile(store.log, "r").use { file ->
            val from = maxOf(start, file.length() - 65536L, 0L)
            file.seek(from)
            val buffer = ByteArray((file.length() - from).toInt().coerceAtLeast(0))
            file.readFully(buffer)
            String(buffer, Charsets.UTF_8)
        }
    } catch (e: Exception) {
        ""
    }

    private fun lastLogLine(store: VpnStore): String = LogTail.lines(logEnd(store), 1, partialStart = true).lastOrNull()?.let { " $it" } ?: ""

    // ---- Reload ----

    /**
     * A new profile reached the phone while the VPN runs ("Applying a change" in docs/design/android-vpn.md): the config it gives now is compared with the one
     * the core runs ([VpnReload.plan]); when only the proxies, groups, rules, providers (and the mode and log level) differ, mihomo takes the new config in place
     * (`PUT /configs`, with the tun off in it: the core opened the tunnel itself and a reload must not open a second one on the descriptor), and the choice
     * of each group is put back. The tunnel, the controller, the protect socket and the open connections are not touched. On the commands thread.
     * Anything else, or any error, ends in the restart rule of [VpnApplier.reloadFailed]: the running core is left as it was (mihomo parses a config before it
     * applies any part of it, and a refused one changes nothing).
     */
    private fun reloadProfile(restartIfFails: Boolean) {
        val store = VpnStore(this)
        val reason = try { reloadNow(store) } catch (e: Exception) { "an error (${e.javaClass.simpleName})" }
        if (reason == null) {
            VpnApplier.reloaded()
        } else {
            appLog(store, "info", "The profile is applied by a restart, not in place: $reason")
            VpnApplier.reloadFailed(this, restartIfFails)
        }
    }

    /**
     * Before the core takes the profile: when it is of another subscription than the one the core last ran, the old one's provider files go. The caller then sets the choices ([restorePicks]) and notes the subscription.
     */
    private fun followSubscription(store: VpnStore): Boolean {
        if (store.profileSubscription == store.coreSubscription) return false
        store.home.listFiles()?.filterNot { Subscriptions.keptInHome(it.name) }?.forEach { it.deleteRecursively() }
        return true
    }

    /** The choices the person had in this subscription's select groups, set in the running core. */
    private fun restorePicks(store: VpnStore) {
        val groups = groups() ?: return
        for ((group, proxy) in Subscriptions.picksAfterSwitch(store.subscriptionPicks[store.profileSubscription] ?: emptyMap(), groups)) {
            VpnController.call("PUT", MihomoApi.selectPath(group), MihomoApi.selectBody(proxy))
        }
    }

    /** Null when the new profile is in the running core (or was there already); otherwise why a reload was not made. */
    private fun reloadNow(store: VpnStore): String? {
        val device = tun
        if (VpnRuntime.status != VpnRuntime.Status.ON || pid <= 0 || device == null) return "the VPN is not running"
        val profile = store.profile ?: return "no profile"
        val running = try { store.config.readText() } catch (e: Exception) { null }
        // The options of the core that runs: its controller and its descriptor, and the person's settings as they are now.
        // With the DNS servers the core has: a change of those is [refreshDns]'s, not the profile's.
        fun options(reload: Boolean) = runningOptions(store, device, coreDns, reload)
        val text = try { VpnConfig.build(profile, options(false)) } catch (e: VpnConfigException) { return "the profile cannot be used" }
        if (beside.carry == null) MihomoApi.hidden = null
        val plan = VpnReload.plan(running, text)
        val switching = store.profileSubscription != store.coreSubscription
        when (plan.kind) {
            VpnReload.Kind.NOTHING -> {
                coreProfile = profile
                store.coreSubscription = store.profileSubscription
                return null
            }
            VpnReload.Kind.RESTART -> return if (plan.changed == null) "the running config cannot be compared" else "these parts changed: " + plan.other.sorted().joinToString(", ")
            VpnReload.Kind.RELOAD -> Unit
        }
        val payload = VpnConfig.build(profile, options(true))
        val before = groups()
        // Another subscription: the old one's choices are kept for when it comes back.
        if (switching && before != null) store.subscriptionPicks = store.subscriptionPicks + (store.coreSubscription to Subscriptions.picksOf(before))
        followSubscription(store)
        putConfig(store, payload, text)?.let { return it }
        coreProfile = profile
        PowerCounters.count(PowerCounts.VPN_PROFILE_RELOADS)
        // mihomo restored the choices of its cache; the proxy a group was on stays the one in use when it is still a member.
        val after = groups()
        var kept = 0
        if (switching) {
            restorePicks(store)
            store.coreSubscription = store.profileSubscription
        } else if (before != null && after != null) {
            kept = keepSelections(before, after)
        }
        appLog(store, "info", "The profile was applied to the running core without a restart (changed: ${plan.changed?.sorted()?.joinToString(", ")}; $kept choices of groups put back)")
        VpnRuntime.notifyChanged()
        return null
    }

    private fun runningOptions(store: VpnStore, device: ParcelFileDescriptor, dns: List<String>, reload: Boolean) = VpnConfig.Options(
        controllerPort = VpnRuntime.port, secret = VpnRuntime.secret, tunFd = device.fd, mode = store.mode, detailedLog = store.detailedLog, testLessOften = store.testLessOften, reload = reload,
        mesh = beside.carry, onMeshName = { MihomoApi.hidden = it }, systemDns = dns,
    )

    /** `PUT /configs` with [payload]; then [text] is the config that runs. Null, or why the core did not take it. */
    private fun putConfig(store: VpnStore, payload: String, text: String): String? {
        val answer = VpnController.call("PUT", MihomoApi.reloadPath(), MihomoApi.reloadBody(payload), timeoutMs = RELOAD_TIMEOUT_MS) ?: return "the core did not answer"
        if (answer.status !in 200..299) return "the core refused it (status ${answer.status})"
        // The core runs the new config: the file says so.
        store.config.writeText("")
        store.config.setReadable(false, false)
        store.config.setReadable(true, true)
        store.config.writeText(text)
        return null
    }

    /** Puts back the choices a reload moved ([VpnReload.selectionsToKeep]); how many. */
    private fun keepSelections(before: List<MihomoApi.Group>, after: List<MihomoApi.Group>): Int =
        VpnReload.selectionsToKeep(before, after).count { (group, proxy) ->
            VpnController.call("PUT", MihomoApi.selectPath(group), MihomoApi.selectBody(proxy))?.status in 200..299
        }

    /**
     * The phone's network changed: the running core gets the new DNS servers in place, when its profile asks for `system` and they differ. It takes the profile
     * the core runs, so a change of the profile that still waits stays waiting. A core that does not take it is left as it is until the next change: no restart.
     */
    private fun refreshDns() {
        val device = tun
        val profile = coreProfile ?: return
        if (VpnRuntime.status != VpnRuntime.Status.ON || pid <= 0 || device == null) return
        val servers = underlying.servers() ?: return
        if (servers == coreDns) return
        if (!VpnConfig.usesSystemDns(profile)) {
            coreDns = servers
            return
        }
        val store = VpnStore(this)
        val problem = try {
            val text = VpnConfig.build(profile, runningOptions(store, device, servers, reload = false))
            val before = groups()
            putConfig(store, VpnConfig.build(profile, runningOptions(store, device, servers, reload = true)), text).also { problem ->
                val after = if (problem == null) groups() else null
                if (before != null && after != null) keepSelections(before, after)
            }
        } catch (e: Exception) {
            "an error (${e.javaClass.simpleName})"
        }
        if (problem == null) {
            coreDns = servers
            appLog(store, "info", "The phone's DNS servers changed: given to the running core without a restart")
            VpnRuntime.notifyChanged()
        } else {
            appLog(store, "warning", "The phone's new DNS servers were not applied: $problem")
        }
    }

    private fun groups(): List<MihomoApi.Group>? =
        VpnController.get(MihomoApi.proxiesPath(), 8000)?.takeIf { it.status == 200 }?.let { MihomoApi.parseGroups(it.body) }

    // ---- The private network beside this VPN ----

    private fun queue(block: () -> Unit) {
        try { commands.execute(block) } catch (e: java.util.concurrent.RejectedExecutionException) { /* the service is gone */ }
    }

    private fun startBeside(): Boolean {
        val store = MeshStore(this)
        val registration = store.registration ?: return false
        val server = protectServer ?: return false
        val mine = epoch
        val carry = beside.start(registration, store.keys().first, File(VpnStore(this).dir, "protect.sock"), { server.helperPid = it }) { epoch != mine } ?: return false
        appLog(VpnStore(this), "info", "The private network goes beside the VPN: ${carry.nets.joinToString(", ")} through it" +
            if (carry.direct.isEmpty()) "" else "; ${carry.direct.joinToString(", ")} is this phone's own network and is reached directly")
        return true
    }

    /** The helper is up and the core has its rules. */
    private fun meshUp() {
        MeshRuntime.set(MeshRuntime.Status.UP, way = MeshWay.VPN)
        MeshRuntime.touch()
        MeshRuntime.restored = meshRestoring
        MeshRestorer.up(this)
        meshKeepalive()
        meshRead()
        MeshController.report(this, MeshReport.UP, if (meshRestoring) MeshReason.RESTORED else null, meshRequest)
        meshRequest = null
        meshRestoring = false
        VpnRuntime.notifyChanged()
    }

    private fun meshFailed() {
        beside.stop()
        MeshRestorer.done()
        MeshRuntime.set(MeshRuntime.Status.OFF, MeshReason.HELPER_FAILED, MeshWay.VPN)
        MeshController.report(this, MeshReport.ERROR, MeshReason.HELPER_FAILED, meshRequest)
        meshRequest = null
        meshRestoring = false
        VpnRuntime.notifyChanged()
    }

    private fun meshOn(request: String?, wake: Boolean, restore: Boolean) {
        if (VpnRuntime.status != VpnRuntime.Status.ON || pid <= 0) {
            // The VPN ended meanwhile: the private network's own VPN.
            if (!VpnRuntime.running) {
                MeshRestorer.done()
                if (!MeshVpnService.start(this, if (wake || restore) MeshSource.REMOTE else MeshSource.PERSON, request, false, restore)) {
                    MeshController.report(this, MeshReport.ERROR, MeshReason.START_REFUSED, request)
                }
                stopSelf()
            }
            MeshRestorer.done()
            return
        }
        if (wake) MeshRuntime.wokenSec = System.currentTimeMillis() / 1000
        meshRequest = request
        meshRestoring = restore
        if (beside.running) {
            meshUp()
            return
        }
        MeshRuntime.set(MeshRuntime.Status.STARTING, way = MeshWay.VPN)
        if (!startBeside()) return meshFailed()
        // When the core takes the new config in place this goes on here; a restart of the core ends in meshUp() of startCore.
        if (applyMesh()) meshUp()
    }

    private fun meshOff(reason: String) {
        val was = beside.running || MeshRuntime.beside
        if (!was) return
        main.removeCallbacks(keepaliveCheck)
        beside.stop()
        MeshRuntime.set(MeshRuntime.Status.OFF, way = MeshWay.VPN)
        if (VpnRuntime.status == VpnRuntime.Status.ON && pid > 0) applyMesh()
        if (reason != MeshReason.REMOVED) MeshController.report(this, MeshReport.STOPPED, reason)
        VpnRuntime.notifyChanged()
    }

    /** The helper ended by itself: its rules go, the switch shows why, and the next start of either tries again. */
    private fun meshLost(lost: Int) {
        if (beside.pid != lost) return
        meshFailed()
        if (VpnRuntime.status == VpnRuntime.Status.ON && pid > 0) applyMesh()
    }

    /** The phone moved to another network: a gateway network that is now its own is reached directly. */
    private fun meshNetworks() {
        if (VpnRuntime.status == VpnRuntime.Status.ON && pid > 0 && beside.refreshNets()) applyMesh()
    }

    /**
     * Gives the running core the private network's part of the config as it is now: a reload in place, which keeps the open connections, or a restart of the
     * core when that cannot be done. True when the reload did it (after a restart, startCore has done the rest).
     */
    private fun applyMesh(): Boolean {
        val store = VpnStore(this)
        val problem = try { reloadNow(store) } catch (e: Exception) { "an error (${e.javaClass.simpleName})" }
        if (problem == null) {
            VpnApplier.reloaded()
            return true
        }
        appLog(store, "info", "The private network is applied by a restart, not in place: $problem")
        epoch++
        restoring = null
        stopCore()
        startCore()
        return false
    }

    private val keepaliveCheck = Runnable { queue { meshKeepalive() } }

    /**
     * After a wake: the keepalive while the wake and the traffic are recent, and the end of a network that is up only because of a wake ([MeshHold]). One
     * check every [MeshIdle.CHECK_MS] only while one of the two holds.
     */
    private fun meshKeepalive() {
        main.removeCallbacks(keepaliveCheck)
        if (!beside.running) return
        val store = MeshStore(this)
        if (MeshRuntime.wokenSec <= 0 && !store.wokenOnly) return
        meshRead() // the last packet counts as use
        val now = System.currentTimeMillis() / 1000
        if (MeshHold.ends(store.wokenOnly, now, MeshRuntime.lastActivitySec, store.idleMinutes)) {
            // As the idle stop of the private network's own VPN: no restore, the switch off.
            MeshRestorer.stopped(this, MeshReason.IDLE)
            meshOff(MeshReason.IDLE)
            return
        }
        if (MeshRuntime.wokenSec > 0) {
            val seconds = MeshKeepalive.seconds(now, MeshRuntime.wokenSec, MeshRuntime.lastActivitySec, store.idleMinutes)
            beside.keepalive(seconds)
            if (seconds == 0) MeshRuntime.wokenSec = 0
        }
        if (MeshRuntime.wokenSec > 0 || store.wokenOnly) main.postDelayed(keepaliveCheck, MeshIdle.CHECK_MS)
    }

    private fun meshRead() {
        val status = if (beside.running) beside.status() else null
        if (status != null) MeshRuntime.update(status.lastHandshakeSec, status.rxBytes, status.txBytes, status.lastTrafficSec)
    }

    /**
     * This VPN ended: the private network goes back to its own VPN when that can start without the person, else it asks ([MeshHandover]). After Android took
     * the slot away nothing is started.
     */
    private fun meshAfterVpn(revoked: Boolean) {
        meshRequest = null
        meshRestoring = false
        if (MeshRuntime.ownVpn) return // it never came beside this VPN
        val store = MeshStore(this)
        val on = store.wasUp
        if (MeshRuntime.beside) MeshRuntime.set(MeshRuntime.Status.OFF, way = MeshWay.VPN)
        val registered = store.registration != null
        val helper = MeshVpnService.helper(this).isFile
        if (revoked) {
            val app = applicationContext
            Handler(Looper.getMainLooper()).postDelayed({
                val next = MeshHandover.afterVpnEnds(on, registered, helper, true, MeshController.otherVpn(app)) { false }
                if (next.action == MeshHandover.Action.ASK && !MeshRuntime.running && MeshStore(app).wasUp) {
                    MeshRestorer.ask(app, next.problem ?: MeshRestore.VPN_ENDED, MeshRestore.Reason.APP)
                }
            }, REVOKED_LOOK_MS)
            return
        }
        // Only one VPN is on at a time and it was this one, so no other is on.
        val next = MeshHandover.afterVpnEnds(on, registered, helper, false, OtherVpn.NONE) { MeshController.consentGranted(this) }
        when (next.action) {
            MeshHandover.Action.NOTHING -> Unit
            MeshHandover.Action.ASK -> MeshRestorer.ask(this, next.problem ?: MeshRestore.VPN_ENDED, MeshRestore.Reason.APP)
            MeshHandover.Action.SYSTEM -> {
                MeshRuntime.set(MeshRuntime.Status.STARTING)
                if (!MeshVpnService.start(this, MeshSource.PERSON, null, false)) {
                    MeshRestorer.ask(this, MeshReason.START_REFUSED, MeshRestore.Reason.APP)
                }
            }
        }
    }

    // ---- Supervision and stop ----

    /**
     * Ends the VPN when the core ends by itself, or starts it again with T-Agent outside when the core said its connections do not get out. The thread sleeps
     * in [NativeLauncher.waitFor] until the core ends (no wake-up while it runs); a stop of ours ends the core first and clears [pid], so it does nothing then.
     */
    private fun watch(watched: Int, mine: Int, selfInside: Boolean) {
        Thread({
            val code = NativeLauncher.waitFor(watched)
            if (epoch != mine || pid != watched) return@Thread
            val store = VpnStore(this)
            commands.execute {
                if (epoch == mine && pid == watched) {
                    val tail = lastLogLine(store)
                    pid = 0
                    store.corePid = 0
                    PowerCounters.coreEndedByItself()
                    if (SelfRoute.fallBack(selfInside, code, "")) fallBack(store)
                    else stopAll(getString(R.string.vpn_error_core_stopped, code) + tail)
                }
            }
        }, "vpn-watch").apply { isDaemon = true }.start()
    }

    /**
     * The notice "The VPN stopped" ([Notifier.showVpnStopped]): shown once when the VPN stops with a [problem], cleared when it is on again or turned off
     * ([StateNotices]). It stands in for the row's state, which the person may have hidden.
     */
    private fun stoppedNotice(problem: String?) {
        val now = problem != null
        when (StateNotices.change(stoppedNoticeShown, now)) {
            StateNotices.Change.SHOW -> Notifier(this).showVpnStopped(problem!!)
            // Cleared at every start and stop as well: a notice left by an earlier run of the app (its process ended) goes too. A cancel costs nothing.
            StateNotices.Change.CLEAR, StateNotices.Change.NONE -> if (now) Notifier(this).showVpnStopped(problem!!) else Notifier(this).clearVpnStopped()
        }
        stoppedNoticeShown = now
    }

    private fun stopCore() {
        main.removeCallbacks(keepaliveCheck)
        underlying.stop()
        coreProfile = null
        beside.stop()
        val running = pid
        pid = 0
        // The last connections of the route log are only in the core's memory.
        if (running > 0) try { RouteStore.pull(this, all = true, timeoutMs = 1_000) } catch (e: Throwable) { /* the log is optional */ }
        if (running > 0) NativeLauncher.stop(running)
        VpnStore(this).corePid = 0
        uidServer?.stop()
        uidServer = null
        protectServer?.stop()
        protectServer = null
        try { tun?.close() } catch (e: Exception) { /* closed already */ }
        tun = null
    }

    private fun stopAll(problem: String?, revoked: Boolean = false) {
        epoch++
        logStop(if (problem != null) "error" else "off")
        VpnRuntime.set(VpnRuntime.Status.STOPPING)
        stopCore()
        VpnRuntime.set(VpnRuntime.Status.OFF, problem)
        if (problem != null) stoppedNotice(problem)
        meshAfterVpn(revoked)
        leaveRow()
    }

    /** The VPN log ([VpnLog]): the run that ends now, with how long it ran, and the events sent while the network is still there. */
    private fun logStop(reason: String) {
        if (VpnRuntime.status == VpnRuntime.Status.OFF) return
        val now = System.currentTimeMillis()
        val runS = if (VpnRuntime.status == VpnRuntime.Status.ON && VpnRuntime.startedMs > 0) ((now - VpnRuntime.startedMs) / 1000).coerceAtLeast(0L) else 0L
        VpnLog.record(this, VpnLogEvents.stop(now, reason, runS))
        VpnLog.upload(this, force = true)
    }

    /** A start failed: the wish stays ([VpnRestore.Event.STOPPED_WITH_ERROR]); a restore that failed without a network tries once more when one appears. */
    private fun fail(message: String) {
        epoch++
        val restore = restoring
        restoring = null
        logStop("start-failed")
        stopCore()
        VpnRuntime.set(VpnRuntime.Status.OFF, message)
        stoppedNotice(message)
        meshAfterVpn(revoked = false)
        leaveRow()
        VpnRestorer.failed(this, restore)
    }

    /**
     * Leaves the shared row and stops. Android does not remove the row while the live connection still uses its id ("The ongoing notification" in
     * docs/design/android-app.md): it is posted again at once with the connection alone (or removed when nothing runs).
     */
    private fun leaveRow() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        OngoingNotice.refresh(this)
        stopSelf()
    }

    /** A core left from an earlier run of the app (the app was killed, its child went on): ended before a new one starts. */
    private fun killStale(store: VpnStore) {
        val old = store.corePid
        if (old <= 0) return
        try {
            val name = File("/proc/$old/cmdline").readText()
            if (name.contains(CORE_NAME)) android.os.Process.killProcess(old)
        } catch (e: Exception) {
            // gone already
        }
        store.corePid = 0
    }

    // ---- Notification ----

    /**
     * Puts the service in the foreground with the shared row (the VPN at least as starting, the connection as it is: [OngoingNotice], the id both services
     * use); false (and the VPN off with the reason) when Android does not allow it. Without the notifications permission the start still works: Android
     * then lists the service in its task manager instead of showing the row.
     */
    private fun foreground(restore: VpnRestore.Reason? = null): Boolean = try {
        ServiceCompat.startForeground(this, Notices.ID_ONGOING, OngoingNotice.forStart(this, vpn = true), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED else 0)
        true
    } catch (e: RuntimeException) {
        // Android 14 allows the type systemExempted to an app with the VPN consent only; without it, or from the background, the start is refused.
        VpnRuntime.set(VpnRuntime.Status.OFF, getString(R.string.vpn_error_not_allowed))
        OngoingNotice.refresh(this)
        stopSelf()
        // A restore cannot ask the person on the spot: the notification "Tap to turn the VPN back on" does.
        if (restore != null) VpnRestorer.ask(this, VpnRestore.Missing.REFUSED)
        false
    }

    /** Shows the VPN's state in the shared row: on or starting (no speed); posted only when the row changes and the person has not hidden it. */
    private fun showNotification() = OngoingNotice.refresh(this)
}
