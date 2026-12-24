package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.security.SecureRandom
import local.tagent.android.core.MeshCarry
import local.tagent.android.core.MeshNets
import local.tagent.android.core.MeshRegistration
import local.tagent.android.core.MeshStatus
import local.tagent.android.core.MeshWire

/**
 * The private network's helper beside the T-Agent VPN ("Together with the T-Agent VPN" in docs/design/private-network.md): the program of [MeshVpnService]
 * (`libtagentmesh.so`) without a tun device, a member with its own network stack and a local proxy that the VPN core sends the mesh addresses to. It is owned by
 * [MihomoVpnService] and used on its commands thread only; the rules are core/MeshBeside.kt. [onLost]: the helper ended by itself (a thread of its own);
 * [onNetwork]: the phone's Wi-Fi or wired networks changed (the main thread).
 */
class MeshBeside(private val context: Context, private val onLost: (pid: Int) -> Unit, private val onNetwork: () -> Unit) {
    /** What the VPN core is given while the helper runs; null while it does not. */
    var carry: MeshCarry? = null
        private set
    @Volatile var pid = 0
        private set
    private var registration: MeshRegistration? = null
    private var callback: ConnectivityManager.NetworkCallback? = null
    private val random = SecureRandom()

    val running: Boolean get() = pid > 0

    private fun dir(): File = File(context.filesDir, "mesh").also { it.mkdirs() }
    private fun controlPath() = File(dir(), "b.sock").absolutePath

    private fun secret(bytes: Int): String = ByteArray(bytes).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }

    /**
     * Starts the helper with a proxy port, name and password of this start; [protect] is the socket of [ProtectServer], which must run already, and [started]
     * tells it the helper's pid. Returns what the core is given, or null when the helper does not answer. [cancelled]: the VPN is being stopped.
     */
    fun start(reg: MeshRegistration, privateKey: String, protect: File, started: (Int) -> Unit, cancelled: () -> Boolean): MeshCarry? {
        stop()
        killStale()
        val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val next = MeshNets.carry(reg, port, secret(8), secret(24), localNets())
        // The configuration holds the private key and the proxy's password: private to the app, deleted as soon as the helper answers.
        val config = File(dir(), "beside.json")
        config.writeText("")
        config.setReadable(false, false)
        config.setReadable(true, true)
        config.writeText(MeshWire.besideConfig(reg, privateKey, controlPath(), protect.absolutePath, next))
        File(controlPath()).delete()
        val log = File(dir(), "beside.log")
        if (log.length() > 256 * 1024) log.delete()
        val child = NativeLauncher.start(MeshVpnService.helper(context).absolutePath, arrayOf("-config", config.absolutePath), dir().absolutePath, -1, log.absolutePath)
        if (child <= 0) {
            config.delete()
            return null
        }
        pid = child
        MeshStore(context).besidePid = child
        started(child)
        val deadline = System.currentTimeMillis() + CONTROL_WAIT_MS
        var answered = false
        while (System.currentTimeMillis() < deadline && !cancelled() && NativeLauncher.poll(child) < 0) {
            answered = status() != null
            if (answered) break
            try { Thread.sleep(100) } catch (e: InterruptedException) { break }
        }
        config.delete()
        if (!answered) {
            stop()
            return null
        }
        Thread({
            NativeLauncher.waitFor(child)
            if (pid == child) onLost(child)
        }, "mesh-beside-wait").apply { isDaemon = true }.start()
        registration = reg
        carry = next
        watchNetworks()
        return next
    }

    /** Whether the gateway networks that are the phone's own changed; [carry] is then the new one, for the core's next configuration. */
    fun refreshNets(): Boolean {
        val reg = registration ?: return false
        val old = carry ?: return false
        val next = MeshNets.carry(reg, old.port, old.user, old.password, localNets())
        if (next == old) return false
        carry = next
        return true
    }

    fun status(): MeshStatus? = MeshStatus.parse(MeshControl.ask(controlPath(), """{"cmd":"status"}"""))

    /** Turns the persistent keepalive on (25 s) or off (0). */
    fun keepalive(seconds: Int): Boolean = MeshControl.ask(controlPath(), """{"cmd":"keepalive","seconds":$seconds}""")?.contains("\"ok\":true") == true

    fun stop() {
        unwatchNetworks()
        val child = pid
        pid = 0
        carry = null
        registration = null
        if (child > 0) {
            NativeLauncher.stop(child)
            MeshStore(context).besidePid = 0
            File(controlPath()).delete()
        }
    }

    /** A helper left by a process that died. */
    private fun killStale() {
        val store = MeshStore(context)
        val old = store.besidePid
        if (old <= 0) return
        try {
            if (File("/proc/$old/cmdline").readText().contains(MeshVpnService.HELPER_NAME)) android.os.Process.killProcess(old)
        } catch (e: Exception) {
            // gone already
        }
        store.besidePid = 0
    }

    /** The IPv4 addresses (with prefix) of the phone's Wi-Fi and wired networks, no VPN. A mobile carrier's private numbers are not a home network. */
    @Suppress("DEPRECATION")
    private fun localNets(): List<String> {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return emptyList()
        return try {
            manager.allNetworks.filter { network ->
                val caps = manager.getNetworkCapabilities(network) ?: return@filter false
                !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                    (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
            }.flatMap { network ->
                manager.getLinkProperties(network)?.linkAddresses.orEmpty()
                    .filter { it.address is java.net.Inet4Address }
                    .map { "${it.address.hostAddress}/${it.prefixLength}" }
            }.sorted()
        } catch (e: RuntimeException) {
            emptyList()
        }
    }

    private fun watchNetworks() {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return
        val watcher = object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = onNetwork()
            override fun onLost(network: Network) = onNetwork()
        }
        try {
            manager.registerNetworkCallback(NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(), watcher, android.os.Handler(android.os.Looper.getMainLooper()))
            callback = watcher
        } catch (e: RuntimeException) {
            // too many registered: the networks of the start stay
        }
    }

    private fun unwatchNetworks() {
        val watcher = callback ?: return
        callback = null
        try { context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(watcher) } catch (e: RuntimeException) { /* not registered */ }
    }

    private companion object {
        const val CONTROL_WAIT_MS = 10_000L
    }
}
