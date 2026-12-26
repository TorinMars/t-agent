package local.tagent.android

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.net.VpnService
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import java.io.File
import java.util.concurrent.Executors
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshRegistration
import local.tagent.android.core.MeshReport
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshStatus
import local.tagent.android.core.MeshWire

/**
 * The private network's tunnel on the phone ("The phone as a member" in docs/design/private-network.md): a VpnService that carries only the mesh subnet and the gateway
 * networks (split routing: never the default route, no DNS), and starts the helper program `tagent-mesh-tun` (apps/mesh, `libtagentmesh.so`) as a process of its own with
 * the tun descriptor left open for it, the same way as the VPN core ([NativeLauncher], "The fd launcher" in docs/design/android-vpn.md). The helper holds WireGuard, with a
 * persistent keepalive only while this service runs; the service ends the tunnel after the idle time, when Android revokes it (another VPN took over) and when told to.
 *
 * It comes back by itself after an update, a restart and the end of the process when it was up ([MeshRestorer]).
 *
 * It is not a foreground service: Android keeps a running VPN service alive itself, and a wake request comes while the live connection (a foreground service) runs. Nothing
 * here runs on a timer while the tunnel is off; while it is on, one check every [MeshIdle.CHECK_MS] reads the helper's status.
 */
class MeshVpnService : VpnService() {
    companion object {
        const val ACTION_START = "local.tagent.android.mesh.START"
        const val ACTION_STOP = "local.tagent.android.mesh.STOP"
        const val ACTION_STATUS = "local.tagent.android.mesh.STATUS"
        private const val EXTRA_SOURCE = "source"
        private const val EXTRA_REQUEST = "request"
        private const val EXTRA_REPLACING = "replacing"
        private const val EXTRA_REASON = "reason"
        private const val EXTRA_RESTORE = "restore"
        const val HELPER_NAME = "libtagentmesh.so"
        @Volatile private var current: MeshVpnService? = null

        /**
         * The T-Agent VPN takes the slot: a tunnel that is up or starting ends without reporting a stop, and the switch stays on ("Together with the T-Agent
         * VPN"). Waits until it is gone; not for the main thread.
         */
        fun handOver() {
            current?.release()
        }
        private const val CONTROL_WAIT_MS = 10_000L

        fun helper(context: Context): File = File(context.applicationInfo.nativeLibraryDir, HELPER_NAME)

        /** False when Android refused to start the service (the app is in the background and may not). */
        fun start(context: Context, source: MeshSource, request: String?, replacing: Boolean, restore: Boolean = false): Boolean = try {
            context.startService(
                Intent(context, MeshVpnService::class.java).setAction(ACTION_START).putExtra(EXTRA_SOURCE, source.name).putExtra(EXTRA_REQUEST, request)
                    .putExtra(EXTRA_REPLACING, replacing).putExtra(EXTRA_RESTORE, restore),
            )
            true
        } catch (e: IllegalStateException) {
            false
        } catch (e: SecurityException) {
            false
        }

        fun stop(context: Context, reason: String = MeshReason.PERSON) {
            try {
                context.startService(Intent(context, MeshVpnService::class.java).setAction(ACTION_STOP).putExtra(EXTRA_REASON, reason))
            } catch (e: IllegalStateException) {
                // The service is not running and cannot be started: there is nothing to stop.
            }
        }

        /** Asks a running tunnel to read the helper's status now (the screen was opened). */
        fun refresh(context: Context) {
            if (!MeshRuntime.up) return
            if (MeshRuntime.beside) return MihomoVpnService.meshStatus(context)
            try { context.startService(Intent(context, MeshVpnService::class.java).setAction(ACTION_STATUS)) } catch (e: IllegalStateException) { /* in the background */ }
        }
    }

    private val commands = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var tun: ParcelFileDescriptor? = null
    @Volatile private var pid = 0
    @Volatile private var epoch = 0
    private var requestOfStart: String? = null
    /** The start that runs now was made without the person (a restore); only on the commands thread. */
    private var restoring = false

    override fun onCreate() {
        super.onCreate()
        current = this
    }

    private fun release() {
        epoch++
        val done = try {
            commands.submit {
                main.removeCallbacksAndMessages(null)
                killHelper()
                closeTun()
                restoring = false
                requestOfStart = null
                MeshStore(this).replacedVpn = false
                stopSelf()
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            return
        }
        try { done.get(15, java.util.concurrent.TimeUnit.SECONDS) } catch (e: Exception) { /* the VPN takes the slot either way */ }
    }

    private fun dir(): File = File(filesDir, "mesh").also { it.mkdirs() }
    private fun controlPath() = File(dir(), "c.sock").absolutePath

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                val reason = intent.getStringExtra(EXTRA_REASON) ?: MeshReason.PERSON
                MeshRestorer.stopped(this, reason) // at once: the process may end before the stop below runs
                epoch++
                commands.execute { stopTunnel(reason, report = reason != MeshReason.REMOVED) }
                return START_NOT_STICKY
            }
            ACTION_STATUS -> {
                commands.execute { if (pid > 0) readStatus() }
                return if (pid > 0) START_STICKY else START_NOT_STICKY
            }
            ACTION_START -> {
                val request = intent.getStringExtra(EXTRA_REQUEST)
                val replacing = intent.getBooleanExtra(EXTRA_REPLACING, false)
                val restore = intent.getBooleanExtra(EXTRA_RESTORE, false)
                val wake = intent.getStringExtra(EXTRA_SOURCE) == MeshSource.REMOTE.name && !restore
                commands.execute {
                    if (VpnRuntime.running) {
                        // The T-Agent VPN is on: the private network goes beside it, without a VPN of its own.
                        MeshRestorer.done()
                        MihomoVpnService.meshOn(this, request, wake, restore)
                        stopSelf()
                    } else if (MeshRuntime.up && pid > 0) {
                        MeshRuntime.touch()
                        MeshRestorer.done()
                        if (!restore) MeshController.report(this, MeshReport.UP, null, request)
                    } else {
                        startTunnel(request, replacing, restore)
                    }
                }
            }
            // Android restarted this sticky service after it ended the process: a restore with the same rules.
            null -> {
                var starting = false
                MeshRestorer.restore(this, MeshRestore.Reason.RESTART) { replacing ->
                    starting = true
                    commands.execute { startTunnel(null, replacing, true) }
                    true
                }
                // Another restore (the live connection's) may have asked for the tunnel first: its start command follows.
                if (!starting && (VpnRuntime.running || !MeshRestorer.comingBack(this))) {
                    stopSelf()
                    return START_NOT_STICKY
                }
            }
            else -> {
                stopSelf()
                return START_NOT_STICKY
            }
        }
        // Android starts the service again (a null intent) after it ended the process; a stop of the service itself (stopSelf) is never restarted.
        return START_STICKY
    }

    // The system took the VPN slot back (another VPN app turned on, or the person turned this one off in Android's settings): end cleanly, do not come back.
    override fun onRevoke() {
        epoch++
        // The app's own VPN took the slot: a hand-over, not a stop.
        if (VpnRuntime.running) {
            commands.execute { main.removeCallbacksAndMessages(null); killHelper(); closeTun(); stopSelf() }
            return
        }
        MeshRestorer.stopped(this, MeshReason.REVOKED)
        commands.execute {
            // Whoever took the slot is the VPN the person wants on: no "turn it back on" notice.
            MeshStore(this).replacedVpn = false
            stopTunnel(MeshReason.REVOKED, report = true)
        }
    }

    override fun onDestroy() {
        epoch++
        main.removeCallbacksAndMessages(null)
        killHelper()
        closeTun()
        commands.shutdown()
        MeshRestorer.done()
        if (current === this) current = null
        if (MeshRuntime.ownVpn) MeshRuntime.set(MeshRuntime.Status.OFF)
        super.onDestroy()
    }

    // ---- Start ----

    private fun startTunnel(request: String?, replacing: Boolean, restore: Boolean) {
        val store = MeshStore(this)
        epoch++
        val mine = epoch
        requestOfStart = request
        restoring = restore
        killStale(store)
        val reg = store.registration
        val binary = helper(this)
        if (reg == null) return failStart(MeshReport.NOT_REGISTERED, null)
        if (!binary.isFile) return failStart(MeshReport.ERROR, MeshReason.NO_HELPER)
        MeshRuntime.set(MeshRuntime.Status.STARTING)
        store.replacedVpn = replacing
        val builder = Builder()
            .setSession("T-Agent private network")
            .setMtu(reg.mtu)
            .setMetered(false)
            .addAddress(reg.address, 32)
            // The action keeps it apart from the T-Agent VPN's own configure intent, which opens the same screen (extras do not).
            .setConfigureIntent(PendingIntent.getActivity(this, 0, Intent(this, VpnActivity::class.java).setAction(VpnActivity.EXTRA_MESH).putExtra(VpnActivity.EXTRA_MESH, true), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        for (route in reg.vpnRoutes()) {
            val (address, bits) = MeshRegistration.cidr(route) ?: continue
            builder.addRoute(address, bits)
        }
        val device = try { builder.establish() } catch (e: Exception) { null } ?: return failStart(MeshReport.ERROR, MeshReason.ESTABLISH_FAILED)
        tun = device
        if (epoch != mine) return closeTun()

        // The configuration holds the private key: private to the app, deleted as soon as the helper answers.
        val config = File(dir(), "helper.json")
        config.writeText("")
        config.setReadable(false, false)
        config.setReadable(true, true)
        config.writeText(MeshWire.helperConfig(reg, store.keys().first, controlPath()))
        File(controlPath()).delete()
        val log = File(dir(), "helper.log")
        if (log.length() > 256 * 1024) log.delete()
        val started = NativeLauncher.start(binary.absolutePath, arrayOf("-config", config.absolutePath, "-tunfd", device.fd.toString()), dir().absolutePath, device.fd, log.absolutePath)
        if (started <= 0) {
            config.delete()
            return failStart(MeshReport.ERROR, MeshReason.HELPER_FAILED)
        }
        pid = started
        store.helperPid = started
        val watched = started
        Thread({
            NativeLauncher.waitFor(watched)
            if (pid == watched) commands.execute { if (pid == watched) { stopTunnel(MeshReason.HELPER_FAILED, report = true, failure = true) } }
        }, "mesh-helper-wait").start()

        // The helper is up when its control socket answers.
        val deadline = System.currentTimeMillis() + CONTROL_WAIT_MS
        var status: MeshStatus? = null
        while (System.currentTimeMillis() < deadline && epoch == mine && pid == started && File("/proc/$started").exists()) {
            status = MeshStatus.parse(MeshControl.ask(controlPath(), """{"cmd":"status"}"""))
            if (status != null) break
            try { Thread.sleep(150) } catch (e: InterruptedException) { break }
        }
        config.delete()
        if (epoch != mine || pid != started) return // stopped meanwhile (the stop reported)
        if (status == null) return stopTunnel(MeshReason.HELPER_FAILED, report = true, failure = true)
        MeshRuntime.touch() // a restore counts as use for the idle time
        MeshRuntime.restored = restoring
        MeshRestorer.up(this)
        MeshRuntime.set(MeshRuntime.Status.UP)
        MeshRuntime.update(status.lastHandshakeSec, status.rxBytes, status.txBytes, status.lastTrafficSec)
        MeshController.report(this, MeshReport.UP, if (restoring) MeshReason.RESTORED else null, request)
        restoring = false
        requestOfStart = null
        scheduleCheck()
    }

    private fun failStart(report: MeshReport, reason: String?) {
        MeshStore(this).replacedVpn = false
        closeTun()
        MeshRuntime.set(MeshRuntime.Status.OFF, reason)
        MeshController.report(this, report, reason, requestOfStart)
        requestOfStart = null
        startOver(reason)
        stopSelf()
    }

    /** A start ended without a tunnel. One made without the person asks for a tap when it failed ([failure], a code of MeshReason). */
    private fun startOver(failure: String?) {
        val asks = restoring && failure != null
        restoring = false
        MeshRestorer.done()
        if (asks && failure != null) MeshRestorer.ask(this, failure, MeshRestore.Reason.APP)
    }

    // ---- While it runs ----

    private fun scheduleCheck() {
        val mine = epoch
        main.postDelayed({ if (epoch == mine && pid > 0) commands.execute { if (epoch == mine) check() } }, MeshIdle.CHECK_MS)
    }

    private fun readStatus(): MeshStatus? {
        val status = MeshStatus.parse(MeshControl.ask(controlPath(), """{"cmd":"status"}""")) ?: return null
        MeshRuntime.update(status.lastHandshakeSec, status.rxBytes, status.txBytes, status.lastTrafficSec)
        return status
    }

    private fun check() {
        readStatus()
        val minutes = MeshStore(this).idleMinutes
        if (MeshIdle.shouldStop(System.currentTimeMillis() / 1000, MeshRuntime.lastActivitySec, minutes)) {
            stopTunnel(MeshReason.IDLE, report = true)
        } else {
            scheduleCheck()
        }
    }

    // ---- Stop ----

    private fun killHelper() {
        val running = pid
        pid = 0
        if (running > 0) NativeLauncher.stop(running)
        MeshStore(this).helperPid = 0
        File(controlPath()).delete()
    }

    private fun closeTun() {
        try { tun?.close() } catch (e: Exception) { /* closed already */ }
        tun = null
    }

    /** A helper left by a process that died: ended before a new one starts, so two never hold the tunnel's address. */
    private fun killStale(store: MeshStore) {
        val old = store.helperPid
        if (old <= 0) return
        try {
            if (File("/proc/$old/cmdline").readText().contains(HELPER_NAME)) android.os.Process.killProcess(old)
        } catch (e: Exception) {
            // gone already
        }
        store.helperPid = 0
    }

    private fun stopTunnel(reason: String, report: Boolean, failure: Boolean = false) {
        epoch++
        main.removeCallbacksAndMessages(null)
        val wasRunning = MeshRuntime.running
        MeshRuntime.set(MeshRuntime.Status.STOPPING)
        MeshRestorer.stopped(this, reason) // an error leaves "was up" as it was: the next restore tries again
        killHelper()
        closeTun()
        val store = MeshStore(this)
        MeshRuntime.set(MeshRuntime.Status.OFF, if (failure) reason else null)
        if (report && wasRunning) MeshController.report(this, if (failure) MeshReport.ERROR else MeshReport.STOPPED, reason, requestOfStart)
        requestOfStart = null
        startOver(if (failure) reason else null)
        // The tunnel replaced another VPN: the person is asked to turn it back on (a notice that opens Android's VPN settings).
        if (store.replacedVpn) {
            store.replacedVpn = false
            if (reason != MeshReason.REVOKED) Notifier(this).showVpnBack()
        }
        stopSelf()
    }
}

/** One question to the helper's control socket (a unix socket in the app's folder): a JSON line out, a JSON line back; null when it does not answer. */
object MeshControl {
    fun ask(path: String, request: String, timeoutMs: Int = 3000): String? {
        val socket = LocalSocket()
        return try {
            socket.connect(LocalSocketAddress(path, LocalSocketAddress.Namespace.FILESYSTEM))
            socket.soTimeout = timeoutMs
            socket.outputStream.write((request + "\n").toByteArray())
            socket.outputStream.flush()
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(2048)
            while (out.size() < 16 * 1024) {
                val got = socket.inputStream.read(buffer)
                if (got <= 0) break
                out.write(buffer, 0, got)
                if (out.toByteArray().contains('\n'.code.toByte())) break
            }
            out.toString("UTF-8").trim().ifEmpty { null }
        } catch (e: Exception) {
            null
        } finally {
            try { socket.close() } catch (e: Exception) { /* closed */ }
        }
    }
}
