package local.tagent.android

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.webkit.CookieManager
import androidx.core.content.ContextCompat
import local.tagent.android.core.AdbForward
import local.tagent.android.core.AdbKind
import local.tagent.android.core.AdbLocalConn
import local.tagent.android.core.AdbLocalEvents
import local.tagent.android.core.AdbPorts
import local.tagent.android.core.AdbRemote
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Notices
import local.tagent.android.core.Urls
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.LinkedBlockingQueue
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocketFactory

/**
 * Remote ADB ("The phone's side" in docs/design/android-remote-adb.md). While the person's switch is on this foreground service
 * - finds the ports of the phone's adb daemon (Wireless debugging) with NsdManager, and keeps them current;
 * - keeps one WebSocket open to the main engine (`/api/android-app/adb/ws`, with the login cookie of the web view like the app's other calls), reconnecting
 *   with a growing wait; the engine opens a stream for each TCP connection of adb and [AdbForward] copies its bytes to 127.0.0.1:<the daemon's port>;
 * - looks for the daemon's TCP-mode port (`adb tcpip`, 127.0.0.1:<port>, which works without Wi-Fi) at the start, on a change of network and on a slow
 *   interval, and dials connect streams to it when it is open ("Without Wi-Fi" in docs/design/android-remote-adb.md);
 * - turns itself off when the auto-off time comes.
 * Its notification is the app's one ongoing row (OngoingNotice), as the connection of the notifications and the VPN share it. No wake lock: the connection is
 * a normal socket, and the engine and the phone ping each other, so a silent connection is dropped and made again. Nothing a stream carries is logged.
 */
class AdbForwardService : Service() {
    companion object {
        const val ACTION_STOP = "local.tagent.android.ADB_STOP"
        private const val CONNECT_TYPE = "_adb-tls-connect._tcp"
        private const val PAIR_TYPE = "_adb-tls-pairing._tcp"
        private const val PING_MS = 25_000L
        private const val SILENT_MS = 75_000L
        private const val PATH = "/api/android-app/adb/ws"

        /** The person turned the switch on or off (the screen). */
        fun setOn(context: Context, wanted: Boolean) {
            val app = context.applicationContext
            AdbRuntime.remember(app, wanted)
            if (wanted) start(app) else stop(app)
        }

        /** Brings the service in line with the saved switch: at the start of the app and after a boot. A switch whose time has passed is turned off. */
        fun sync(context: Context) {
            val app = context.applicationContext
            if (!AdbRuntime.wanted(app)) return
            if (AdbRuntime.expired(app)) { setOn(app, false); return }
            start(app)
        }

        private fun start(app: Context) {
            AdbRuntime.setOn(true)
            try {
                ContextCompat.startForegroundService(app, Intent(app, AdbForwardService::class.java))
            } catch (e: IllegalStateException) {
                // Not allowed to start from the background now: the next start of the app tries again.
            } catch (e: SecurityException) {
                // The system refused the foreground service.
            }
        }

        private fun stop(app: Context) {
            app.stopService(Intent(app, AdbForwardService::class.java))
            AdbRuntime.setOn(false)
            OngoingNotice.refresh(app)
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val ports = AdbPorts()
    private lateinit var store: EngineStore
    private var worker: Thread? = null
    @Volatile private var stopped = false
    @Volatile private var ws: local.tagent.android.core.WsClient? = null
    @Volatile private var forward: AdbForward? = null
    @Volatile private var sentPorts = AdbPorts.Snapshot(null, null)
    @Volatile private var tcpPort = AdbRemote.DEFAULT_TCP_PORT
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetwork: Network? = null
    private val discovery = HashMap<AdbKind, NsdManager.DiscoveryListener>()
    private val resolveQueue = ArrayDeque<Pair<AdbKind, NsdServiceInfo>>()
    private var resolving = false
    private val device = local.tagent.android.core.DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = EngineStore(PrefsStore(this))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A service started with startForegroundService must show its notification at once, even when it is about to stop.
        val first = OngoingNotice.forStart(this, adb = true)
        if (Build.VERSION.SDK_INT >= 34) startForeground(Notices.ID_ONGOING, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING) else startForeground(Notices.ID_ONGOING, first)
        if (intent?.action == ACTION_STOP || !AdbRuntime.wanted(this) || AdbRuntime.expired(this)) {
            AdbRuntime.remember(this, false)
            AdbRuntime.setOn(false)
            stopSelf()
            return START_NOT_STICKY
        }
        AdbRuntime.setOn(true)
        if (worker == null) {
            stopped = false
            discover()
            watchNetwork()
            scheduleTcpCheck()
            worker = Thread({ loop() }, "tagent-adb").also { it.start() }
            scheduleOff()
            schedulePing()
        }
        OngoingNotice.refresh(this)
        return START_STICKY
    }

    override fun onDestroy() {
        stopped = true
        main.removeCallbacksAndMessages(null)
        stopDiscovery()
        unwatchNetwork()
        // The close message is a network write, which Android refuses on the main thread.
        val socket = ws
        if (socket != null) Live.background { socket.close() }
        forward?.closeAll()
        worker?.interrupt()
        worker = null
        AdbRuntime.setLink(AdbRuntime.Link.IDLE)
        ports.clear()
        AdbRuntime.setPorts(ports.snapshot())
        // Android keeps the shared row while another service still uses it; with none left it goes.
        if (!AdbRuntime.wanted(this)) AdbRuntime.setOn(false)
        OngoingNotice.refresh(this)
        super.onDestroy()
    }

    // ---- The time ----

    private fun scheduleOff() {
        val at = AdbRuntime.offAt(this) ?: return
        main.postDelayed({
            if (AdbRuntime.expired(this)) { AdbRuntime.remember(this, false); AdbRuntime.setOn(false); stopSelf() }
        }, maxOf(0L, at - System.currentTimeMillis()) + 500)
    }

    private fun schedulePing() {
        main.postDelayed({
            val socket = ws
            if (socket != null) Live.background {
                if (System.currentTimeMillis() - socket.lastReadMs > SILENT_MS) socket.close() else socket.sendPing()
            }
            if (!stopped) schedulePing()
        }, PING_MS)
    }

    // ---- The daemon's TCP-mode port, and the network ----

    /**
     * Opens and closes a TCP connection to 127.0.0.1:<the TCP-mode port>, sending nothing: when it is accepted the daemon is in TCP mode (`adb tcpip`). Off the
     * main thread. The result goes through [portsChanged] like a port found by NsdManager.
     */
    private fun checkTcp() {
        Live.background {
            if (stopped) return@background
            val port = tcpPort
            val open = try {
                Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 1000) }
                true
            } catch (e: IOException) { false }
            if (!stopped && ports.setTcp(if (open) port else null)) portsChanged()
        }
    }

    // Every 30 s while no daemon port is known, every 5 minutes otherwise (a failing stream or a change of network also asks for a check).
    private fun scheduleTcpCheck() {
        main.postDelayed({
            if (stopped) return@postDelayed
            checkTcp()
            scheduleTcpCheck()
        }, AdbRemote.tcpCheckMs(ports.snapshot().mode))
    }

    // Wi-Fi and mobile data both carry the WebSocket. When the default network changes, the old socket is bound to a network that may be gone: close it so the
    // loop reconnects at once (it would find out only after the silent time), and look for the TCP-mode port again.
    private fun watchNetwork() {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val previous = lastNetwork
                lastNetwork = network
                checkTcp()
                if (previous != null && previous != network) Live.background { ws?.close() }
            }
            override fun onLost(network: Network) {
                if (lastNetwork == network) lastNetwork = null
                checkTcp()
            }
        }
        try {
            manager.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        } catch (e: RuntimeException) {
            // No callback now: the interval above still looks.
        }
    }

    private fun unwatchNetwork() {
        val callback = networkCallback ?: return
        networkCallback = null
        try { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback) } catch (e: RuntimeException) { /* not registered */ }
    }

    // ---- The adb daemon's ports (NsdManager) ----

    @Suppress("DEPRECATION")
    private fun discover() {
        val nsd = getSystemService(NsdManager::class.java) ?: return
        for ((kind, type) in listOf(AdbKind.CONNECT to CONNECT_TYPE, AdbKind.PAIR to PAIR_TYPE)) {
            val listener = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(serviceType: String) {}
                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
                override fun onDiscoveryStopped(serviceType: String) {}
                override fun onServiceFound(info: NsdServiceInfo) { resolve(kind, info) }
                override fun onServiceLost(info: NsdServiceInfo) { if (ports.lost(kind, info.serviceName)) portsChanged() }
            }
            try {
                nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
                discovery[kind] = listener
            } catch (e: RuntimeException) {
                // No discovery now: the screen says Wireless debugging was not found.
            }
        }
    }

    private fun stopDiscovery() {
        val nsd = getSystemService(NsdManager::class.java) ?: return
        for (listener in discovery.values) try { nsd.stopServiceDiscovery(listener) } catch (e: RuntimeException) { /* not started */ }
        discovery.clear()
    }

    // Android resolves one service at a time.
    private fun resolve(kind: AdbKind, info: NsdServiceInfo) {
        synchronized(resolveQueue) {
            resolveQueue.addLast(kind to info)
            if (resolving) return
            resolving = true
        }
        resolveNext()
    }

    @Suppress("DEPRECATION")
    private fun resolveNext() {
        val next = synchronized(resolveQueue) { resolveQueue.removeFirstOrNull() ?: run { resolving = false; null } } ?: return
        val (kind, info) = next
        val nsd = getSystemService(NsdManager::class.java)
        if (nsd == null) { synchronized(resolveQueue) { resolving = false }; return }
        try {
            nsd.resolveService(info, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { resolveNext() }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    if (ports.found(kind, serviceInfo.serviceName, serviceInfo.port, isLocal(serviceInfo.host))) portsChanged()
                    resolveNext()
                }
            })
        } catch (e: RuntimeException) {
            resolveNext()
        }
    }

    /** The service runs on this phone: its address is the loopback or one of this phone's own (the network also shows other phones' Wireless debugging). */
    private fun isLocal(host: InetAddress?): Boolean {
        if (host == null) return false
        if (host.isLoopbackAddress) return true
        return try { NetworkInterface.getByInetAddress(host) != null } catch (e: SocketException) { false }
    }

    private fun portsChanged() {
        val now = ports.snapshot()
        val before = sentPorts
        if (now == before) return
        sentPorts = now
        AdbRuntime.setPorts(now)
        val gone = HashSet<AdbKind>()
        if (now.of(AdbKind.CONNECT) != before.of(AdbKind.CONNECT)) gone.add(AdbKind.CONNECT)
        if (now.pair != before.pair) gone.add(AdbKind.PAIR)
        Live.background {
            forward?.portsChanged(gone)
            ws?.sendText(AdbRemote.portsMessage("ports", now))
        }
        OngoingNotice.refresh(this)
        // `adb tcpip` restarts the daemon: the Wireless debugging service goes away and the TCP port opens a moment later, so look again soon rather than at the slow interval.
        if (now.of(AdbKind.CONNECT) == null) for (delay in longArrayOf(1_500, 4_000, 9_000)) main.postDelayed({ if (!stopped) checkTcp() }, delay)
    }

    // ---- The connection to the engine (its own thread) ----

    private fun pause(ms: Long): Boolean = try { Thread.sleep(ms); !stopped } catch (e: InterruptedException) { false }

    private fun loop() {
        var attempt = 0
        var index = 0
        while (!stopped) {
            val engine = store.engine
            if (engine == null) { AdbRuntime.setLink(AdbRuntime.Link.NO_ENGINE); if (!pause(30_000)) return; continue }
            val base = engine.urls[index % engine.urls.size]
            val parsed = Urls.parse(base)
            val cookie = try { CookieManager.getInstance().getCookie(base) } catch (e: Exception) { null }
            if (parsed == null || cookie.isNullOrEmpty()) {
                AdbRuntime.setLink(AdbRuntime.Link.REFUSED)
                index += 1
                if (!pause(AdbRemote.retryMs(attempt++, Math.random()))) return
                continue
            }
            AdbRuntime.setLink(AdbRuntime.Link.CONNECTING)
            val secure = parsed.scheme == "https"
            val client = local.tagent.android.core.WsClient(
                scheme = if (secure) "wss" else "ws", host = parsed.host.trim('[', ']'), port = parsed.effectivePort, path = PATH,
                headers = mapOf("Cookie" to cookie, "User-Agent" to "T-AgentAndroid/" + BuildConfig.VERSION_NAME, "X-T-Agent-Device" to device),
                tls = if (secure) SSLSocketFactory.getDefault() as SSLSocketFactory else null, verifier = HttpsURLConnection.getDefaultHostnameVerifier(),
            )
            try {
                client.connect()
            } catch (e: local.tagent.android.core.WsException) {
                AdbRuntime.setLink(if (e.status == 409) AdbRuntime.Link.NOT_MAIN else if (e.status in 400..499) AdbRuntime.Link.REFUSED else AdbRuntime.Link.UNREACHABLE)
                index += 1
                if (!pause(if (e.status == 409) 30_000 else AdbRemote.retryMs(attempt++, Math.random()))) return
                continue
            } catch (e: IOException) {
                AdbRuntime.setLink(AdbRuntime.Link.UNREACHABLE)
                index += 1
                if (!pause(AdbRemote.retryMs(attempt++, Math.random()))) return
                continue
            }
            attempt = 0
            val mux = AdbForward(
                wire = { bytes -> client.sendBinary(bytes) },
                dialer = { port, events -> dial(port, events) },
                portOf = { kind -> ports.snapshot().of(kind) },
                async = { job -> Live.background(job) },
            )
            mux.onCount = { count -> AdbRuntime.setConnections(count) }
            ws = client
            forward = mux
            sentPorts = ports.snapshot()
            AdbRuntime.setLink(AdbRuntime.Link.CONNECTED)
            client.sendText(AdbRemote.portsMessage("hello", sentPorts))
            var code = 1006
            client.run(object : local.tagent.android.core.WsListener {
                override fun onText(text: String) {
                    val state = AdbRemote.parseState(text)
                    if (state != null) AdbRuntime.setEngine(state)
                    // The engine says which TCP-mode port to look for (in its hello and in each state message); an engine of 2.276.0 says none, 5555 stays.
                    val wanted = state?.tcpPort ?: AdbRemote.parseHelloTcpPort(text)
                    if (wanted != null && wanted != tcpPort) { tcpPort = wanted; ports.setTcp(null); portsChanged(); checkTcp() }
                }
                override fun onBinary(bytes: ByteArray) { mux.onMessage(bytes) }
                override fun onClosed(code1: Int) { code = code1 }
            })
            ws = null
            forward = null
            mux.closeAll()
            AdbRuntime.setEngine(AdbRemote.EngineState(null, null, 0))
            if (stopped) return
            AdbRuntime.setLink(AdbRuntime.Link.UNREACHABLE)
            // 4000: another phone connection replaced this one; wait longer so two do not fight.
            if (!pause(if (code == 4000) 30_000 else AdbRemote.retryMs(attempt++, Math.random()))) return
        }
    }

    // ---- A TCP connection to the adb daemon ----

    private fun dial(port: Int, events: AdbLocalEvents): AdbLocalConn? {
        val socket = Socket()
        try {
            socket.connect(InetSocketAddress("127.0.0.1", port), 3000)
        } catch (e: IOException) {
            try { socket.close() } catch (ignored: IOException) { /* closed */ }
            return null
        }
        socket.tcpNoDelay = true
        val output = socket.getOutputStream()
        val queue = LinkedBlockingQueue<Pair<ByteArray, () -> Unit>>()
        val closedFlag = java.util.concurrent.atomic.AtomicBoolean(false)
        val conn = object : AdbLocalConn {
            override fun write(bytes: ByteArray, done: () -> Unit) { if (closedFlag.get()) done() else queue.add(bytes to done) }
            override fun close() { closedFlag.set(true); queue.add(ByteArray(0) to {}); try { socket.close() } catch (e: IOException) { /* closed */ } }
        }
        Thread({
            try {
                while (true) {
                    val (bytes, done) = queue.take()
                    if (closedFlag.get()) { done(); break }
                    output.write(bytes); output.flush()
                    done()
                }
            } catch (e: IOException) {
                try { socket.close() } catch (ignored: IOException) { /* closed */ }
            } catch (e: InterruptedException) { /* leaving */ }
        }, "tagent-adb-write").also { it.isDaemon = true; it.start() }
        Thread({
            val buffer = ByteArray(local.tagent.android.core.AdbFrames.MAX_DATA)
            var failed = false
            try {
                val input = socket.getInputStream()
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    events.onData(buffer, n)
                }
            } catch (e: IOException) {
                failed = !closedFlag.get()
            }
            events.onEnd(failed)
        }, "tagent-adb-read").also { it.isDaemon = true; it.start() }
        return conn
    }
}
