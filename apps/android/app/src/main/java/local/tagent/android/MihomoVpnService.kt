package local.tagent.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import local.tagent.android.core.Capture
import local.tagent.android.core.Json
import local.tagent.android.core.LogTail
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.SelfRoute
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnConfig
import local.tagent.android.core.VpnConfigException
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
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
 * - ACTION_START starts (a no-op while it runs), ACTION_STOP stops, ACTION_RESTART sets it up again (the apps or the profile changed). The system's own start for
 *   "Always-on VPN" arrives as the action `android.net.VpnService` and starts it too, with the last saved profile.
 * - Everything runs one after another on one thread; a thread watches the core and stops the VPN when the core ends, another reads the core's traffic stream for
 *   the notification and the VPN screen.
 */
class MihomoVpnService : VpnService() {
    companion object {
        const val ACTION_START = "local.tagent.android.vpn.START"
        const val ACTION_STOP = "local.tagent.android.vpn.STOP"
        const val ACTION_RESTART = "local.tagent.android.vpn.RESTART"
        private const val CHANNEL = "vpn"
        private const val NOTIFICATION_ID = 4711
        /** How long the core has to answer `GET /version` after it starts. */
        private const val CONTROLLER_WAIT_MS = 10_000L
        /** The longer wait while the core says it is downloading its geo databases (a first start; it answers only once they are in place). */
        private const val DOWNLOAD_WAIT_MS = 120_000L
        private const val MAX_LOG_BYTES = 2L * 1024 * 1024

        /** The core in the app's native library folder: there on arm64 phones only (the one ABI the APK carries it for). */
        fun core(context: Context): File = File(context.applicationInfo.nativeLibraryDir, CORE_NAME)
        private const val CORE_NAME = "libtagentcore.so"

        /** Capture widens the tunnel only where Android tells the app who owns a connection (ConnectivityManager.getConnectionOwnerUid, Android 10). */
        fun captureSupported(): Boolean = Build.VERSION.SDK_INT >= 29

        fun start(context: Context): Boolean = send(context, ACTION_START, foreground = true)

        fun stop(context: Context): Boolean = send(context, ACTION_STOP, foreground = false)

        /** Sets the tunnel up again with the current apps, profile and mode (a no-op while the VPN is off). */
        fun restart(context: Context) {
            if (VpnRuntime.running) send(context, ACTION_RESTART, foreground = false)
        }

        /** False when Android refused to start the service (the app is in the background and not allowed to); the caller opens the VPN screen instead. */
        private fun send(context: Context, action: String, foreground: Boolean): Boolean {
            val intent = Intent(context, MihomoVpnService::class.java).setAction(action)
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
    private val random = SecureRandom()
    private var tun: ParcelFileDescriptor? = null
    @Volatile private var pid = 0
    @Volatile private var epoch = 0
    @Volatile private var trafficCall: HttpURLConnection? = null
    @Volatile private var shownText: String? = null
    private var uidServer: UidServer? = null
    private var protectServer: ProtectServer? = null
    private val logLock = Any()

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                epoch++ // a start that is still waiting for the core gives up at once
                commands.execute { stopAll(null) }
            }
            ACTION_RESTART -> {
                if (!foreground(getString(R.string.vpn_notification_starting))) return START_NOT_STICKY
                epoch++
                commands.execute { stopCore(); startCore() }
            }
            else -> { // ACTION_START, and the system's start of an always-on VPN
                if (!foreground(getString(R.string.vpn_notification_starting))) return START_NOT_STICKY
                commands.execute { if (pid > 0 && VpnRuntime.running) showNotification() else { stopCore(); startCore() } }
            }
        }
        return START_NOT_STICKY
    }

    override fun onRevoke() {
        // Another VPN app took over (or the person turned this one off in Android's settings).
        epoch++
        commands.execute { stopAll(null) }
    }

    override fun onDestroy() {
        epoch++
        stopCore()
        commands.shutdown()
        if (VpnRuntime.status != VpnRuntime.Status.OFF) VpnRuntime.set(VpnRuntime.Status.OFF, VpnRuntime.problem)
        super.onDestroy()
    }

    // ---- Start ----

    private fun startCore() {
        epoch++
        val mine = epoch
        val store = VpnStore(this)
        killStale(store)
        VpnRuntime.set(VpnRuntime.Status.STARTING)
        val binary = core(this)
        if (!binary.isFile) return fail(getString(R.string.vpn_error_no_core))
        val profile = store.profile ?: return fail(getString(R.string.vpn_error_no_profile))
        val capture = VpnRuntime.captureOn && captureSupported()
        val captureSettings = CaptureStore(this).settings
        val widened = if (capture) VpnApps.captureScope(store.apps, captureSettings.packages) { installed(it) } else null
        val chosen = widened?.scope ?: VpnApps.scope(store.apps) { installed(it) }
        // T-Agent itself is kept outside where this phone did not let its core's connections out ("T-Agent outside on this phone" in docs/design/android-vpn.md).
        val selfOutside = SelfRoute.remembered(store.selfOutsideVersion, BuildConfig.VERSION_CODE.toLong())
        val scope = if (selfOutside) SelfRoute.outside(chosen, packageName) else chosen
        val selfInside = SelfRoute.inside(scope, packageName)
        if (scope.empty) return fail(getString(R.string.vpn_error_no_apps))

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
        val device = try { builder.establish() } catch (e: Exception) { null } ?: return fail(getString(R.string.vpn_error_not_allowed))
        tun = device

        val port = freePort()
        val secret = ByteArray(32).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val text = try {
            VpnConfig.build(profile, VpnConfig.Options(controllerPort = port, secret = secret, tunFd = device.fd, mode = store.mode))
        } catch (e: VpnConfigException) {
            return fail(getString(R.string.vpn_error_bad_profile))
        }
        // The config holds the proxies' passwords and the controller's secret: written private to the app, and only for the core to read.
        store.config.writeText("")
        store.config.setReadable(false, false)
        store.config.setReadable(true, true)
        store.config.writeText(text)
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
        appLog(store, "info", if (selfInside) "T-Agent itself is inside the tunnel; its core's sockets are protected" else if (selfOutside) "T-Agent itself is kept outside the tunnel on this phone (remembered for this version of the app)" else "T-Agent itself is outside the tunnel (the choice of apps)")
        widened?.routing?.let { routing ->
            val uids = routing.packages.mapNotNull { name -> try { packageManager.getApplicationInfo(name, 0).uid } catch (e: PackageManager.NameNotFoundException) { null } }
            args += listOf("-routing", Json.write(mapOf("mode" to routing.mode, "uids" to uids.distinct().sorted())))
        }
        val started = NativeLauncher.start(binary.absolutePath, args.toTypedArray(), store.home.absolutePath, device.fd, store.log.absolutePath)
        if (started <= 0) return fail(getString(R.string.vpn_error_start, -started))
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
        // Capture is kept on across a restart of the core (the apps, the profile or capture itself changed): the core gets the saved settings again.
        VpnRuntime.captureProblem = null
        if (capture) {
            val answer = CaptureClient.call(this, "configure", Capture.configurePayload(captureSettings.copy(enabled = true)) { name ->
                try { packageManager.getApplicationInfo(name, 0).uid } catch (e: PackageManager.NameNotFoundException) { null }
            })
            VpnRuntime.captureProblem = Capture.error(answer)
        }
        VpnRuntime.set(VpnRuntime.Status.ON, null, port, secret)
        showNotification()
        watch(started, mine, selfInside)
        readTraffic(mine)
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

    /** Adds the app's own line to the core's log (the VPN screen shows that log), in the core's format. */
    private fun appLog(store: VpnStore, level: String, message: String) {
        synchronized(logLock) {
            try {
                FileOutputStream(store.log, true).use { it.write(LogTail.appLine(level, message, OffsetDateTime.now().toString()).toByteArray(Charsets.UTF_8)) }
            } catch (e: Exception) {
                // no log: the VPN works without it
            }
        }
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

    // ---- Supervision and stop ----

    /** Ends the VPN when the core ends by itself, or starts it again with T-Agent outside when the core said its connections do not get out. */
    private fun watch(watched: Int, mine: Int, selfInside: Boolean) {
        Thread({
            while (epoch == mine && pid == watched) {
                val code = NativeLauncher.poll(watched)
                if (code >= 0) {
                    val store = VpnStore(this)
                    commands.execute {
                        if (epoch == mine && pid == watched) {
                            val tail = lastLogLine(store)
                            pid = 0
                            store.corePid = 0
                            if (SelfRoute.fallBack(selfInside, code, "")) fallBack(store)
                            else stopAll(getString(R.string.vpn_error_core_stopped, code) + tail)
                        }
                    }
                    return@Thread
                }
                Thread.sleep(1000)
            }
        }, "vpn-watch").apply { isDaemon = true }.start()
    }

    /**
     * Reads the core's `GET /traffic` stream (a JSON line a second) for as long as this run lasts: the speed goes into [VpnRuntime] (the VPN screen) and the
     * notification. A broken stream is opened again after a pause.
     */
    private fun readTraffic(mine: Int) {
        Thread({
            while (epoch == mine && VpnRuntime.status == VpnRuntime.Status.ON) {
                try {
                    val call = (URL(MihomoApi.base(VpnRuntime.port) + MihomoApi.trafficPath()).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 3000
                        readTimeout = 5000
                        useCaches = false
                        setRequestProperty("Authorization", "Bearer " + VpnRuntime.secret)
                    }
                    trafficCall = call
                    if (call.responseCode == 200) {
                        call.inputStream.bufferedReader().use { reader ->
                            while (epoch == mine) {
                                val line = reader.readLine() ?: break
                                val traffic = MihomoApi.parseTraffic(line) ?: continue
                                VpnRuntime.traffic = traffic
                                if (epoch == mine) showNotification()
                            }
                        }
                    }
                    call.disconnect()
                } catch (e: Exception) {
                    // the core is stopping, or the stream broke: tried again below while this run lasts
                } finally {
                    trafficCall = null
                }
                if (epoch == mine) Thread.sleep(2000)
            }
        }, "vpn-traffic").apply { isDaemon = true }.start()
    }

    private fun stopCore() {
        val running = pid
        pid = 0
        try { trafficCall?.disconnect() } catch (e: Exception) { /* closed already */ }
        if (running > 0) NativeLauncher.stop(running)
        VpnStore(this).corePid = 0
        uidServer?.stop()
        uidServer = null
        protectServer?.stop()
        protectServer = null
        try { tun?.close() } catch (e: Exception) { /* closed already */ }
        tun = null
    }

    private fun stopAll(problem: String?) {
        epoch++
        VpnRuntime.set(VpnRuntime.Status.STOPPING)
        stopCore()
        VpnRuntime.set(VpnRuntime.Status.OFF, problem)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun fail(message: String) {
        epoch++
        stopCore()
        VpnRuntime.set(VpnRuntime.Status.OFF, message)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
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

    /** Puts the service in the foreground with `text`; false (and the VPN off with the reason) when Android does not allow it. */
    private fun foreground(text: String): Boolean = try {
        shownText = text
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(text), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED else 0)
        true
    } catch (e: RuntimeException) {
        // Android 14 allows the type systemExempted to an app with the VPN consent only; without it, or from the background, the start is refused.
        VpnRuntime.set(VpnRuntime.Status.OFF, getString(R.string.vpn_error_not_allowed))
        stopSelf()
        false
    }

    /** The notification of a running VPN: the speed now ("↑ 12 KB/s ↓ 1.2 MB/s"), or that it is starting. */
    private fun showNotification() {
        val traffic = VpnRuntime.traffic
        val text = when {
            VpnRuntime.status != VpnRuntime.Status.ON -> getString(R.string.vpn_notification_starting)
            traffic == null -> getString(R.string.vpn_notification_on)
            else -> getString(R.string.vpn_notification_speed, MihomoApi.perSecond(traffic.up), MihomoApi.perSecond(traffic.down))
        }
        if (text == shownText) return
        shownText = text
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        try { manager.notify(NOTIFICATION_ID, notification(text)) } catch (e: RuntimeException) { /* notifications are off */ }
    }

    private fun notification(text: String): Notification {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            val channel = NotificationChannel(CHANNEL, getString(R.string.vpn_channel), NotificationManager.IMPORTANCE_LOW)
            channel.description = getString(R.string.vpn_channel_detail)
            channel.setShowBadge(false)
            manager.createNotificationChannel(channel)
        }
        val open = PendingIntent.getActivity(this, 0, Intent(this, VpnActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val off = PendingIntent.getService(this, 1, Intent(this, MihomoVpnService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(getString(R.string.vpn_title))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(0, getString(R.string.vpn_turn_off), off)
            .build()
    }
}
