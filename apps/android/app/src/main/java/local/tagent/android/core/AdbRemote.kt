package local.tagent.android.core

// The pure rules of Remote ADB ("The phone's side" in docs/design/android-remote-adb.md): which adb ports this phone has, the auto-off choices, the retry wait,
// the state the screen tells and the commands the person runs on the computer. No android.*: covered by AdbRemoteTest.

/** The adb daemon's ports on this phone, found with NsdManager (the services `_adb-tls-connect._tcp` and `_adb-tls-pairing._tcp`). They are random and change. */
class AdbPorts {
    /**
     * [connect]: the Wireless debugging (TLS) connect port; [pair]: the pairing port; [tcp]: the daemon's TCP-mode port when it accepts a connection on
     * the loopback (`adb tcpip`, "Without Wi-Fi" in docs/design/android-remote-adb.md). The daemon runs in one mode at a time, so the TLS port is normally
     * gone while [tcp] is set; if both exist, TCP mode wins (it survives the loss of Wi-Fi).
     */
    data class Snapshot(val connect: Int?, val pair: Int?, val tcp: Int? = null) {
        /** The port a stream of [kind] is dialled to: the TCP-mode port for a connect stream when it is open, else the Wireless debugging port. Pairing is TLS mode only. */
        fun of(kind: AdbKind): Int? = if (kind == AdbKind.CONNECT) tcp ?: connect else pair

        val mode: AdbMode get() = if (tcp != null) AdbMode.TCP else if (connect != null) AdbMode.WIRELESS else AdbMode.NONE
    }

    /** The TCP-mode port is open or not (a probe of 127.0.0.1:<port>). Returns whether the snapshot changed. */
    @Synchronized fun setTcp(port: Int?): Boolean {
        val next = port?.takeIf { it in 1..65535 }
        if (next == tcp) return false
        tcp = next
        return true
    }

    private var tcp: Int? = null

    private val connect = LinkedHashMap<String, Int>()
    private val pair = LinkedHashMap<String, Int>()

    private fun map(kind: AdbKind) = if (kind == AdbKind.CONNECT) connect else pair

    /**
     * A service of this phone was found and resolved. [local]: its address is one of this phone's own (the same network also shows other phones' wireless
     * debugging, which are never ours). Returns whether the snapshot changed.
     */
    @Synchronized fun found(kind: AdbKind, name: String, port: Int, local: Boolean): Boolean {
        if (!local || port !in 1..65535) return false
        val before = snapshot()
        map(kind)[name] = port
        return snapshot() != before
    }

    /** A service disappeared. Returns whether the snapshot changed. */
    @Synchronized fun lost(kind: AdbKind, name: String): Boolean {
        val before = snapshot()
        map(kind).remove(name)
        return snapshot() != before
    }

    /** Everything is forgotten (discovery stopped). */
    @Synchronized fun clear(): Boolean {
        val before = snapshot()
        connect.clear(); pair.clear(); tcp = null
        return snapshot() != before
    }

    /** The newest service of a kind wins: a restarted daemon announces a new one before the old one is gone. */
    @Synchronized fun snapshot(): Snapshot = Snapshot(connect.values.lastOrNull(), pair.values.lastOrNull(), tcp)
}

/** How long Remote ADB stays on after the person turns it on. */
enum class AdbAutoOff(val key: String, val ms: Long) {
    MIN30("30m", 30L * 60_000), HOUR1("1h", 60L * 60_000), HOUR4("4h", 4L * 60 * 60_000), NEVER("never", 0);

    companion object {
        val DEFAULT = HOUR1
        fun of(key: String?): AdbAutoOff = entries.firstOrNull { it.key == key } ?: DEFAULT
    }
}

/** How the phone's adb daemon can be reached: Wireless debugging (TLS, needs Wi-Fi), TCP mode (`adb tcpip`, no Wi-Fi needed) or not at all. */
enum class AdbMode(val key: String) { WIRELESS("wireless"), TCP("tcp"), NONE("none") }

/** What the screen says about Remote ADB. */
enum class AdbPhase { OFF, NO_DEBUGGING, CONNECTING, CONNECTED }

object AdbRemote {
    /** The time at which forwarding turns itself off, or null for never. */
    fun offAt(startedMs: Long, choice: AdbAutoOff): Long? = if (choice == AdbAutoOff.NEVER) null else startedMs + choice.ms

    /** The wait before the next try to reach the engine: 1 s, 2 s, 4 s ... at most 30 s, with up to a quarter more so phones do not retry together. */
    fun retryMs(attempt: Int, random: Double = 0.0): Long {
        val base = minOf(30_000L, 1_000L shl minOf(attempt, 5))
        return base + (base * 0.25 * random.coerceIn(0.0, 1.0)).toLong()
    }

    fun phase(on: Boolean, ports: AdbPorts.Snapshot, connected: Boolean): AdbPhase = when {
        !on -> AdbPhase.OFF
        ports.of(AdbKind.CONNECT) == null -> AdbPhase.NO_DEBUGGING
        connected -> AdbPhase.CONNECTED
        else -> AdbPhase.CONNECTING
    }

    /** The TCP-mode port the engine says to look for (its setting; 5555 until it says), 1024 to 65535. */
    const val DEFAULT_TCP_PORT = 5555

    /**
     * The wait before the next probe of the TCP-mode port. While the daemon's mode is not known (nothing found) it is looked for often (30 s); with a port
     * known, rarely (5 minutes), as a stream that fails or a network change asks for a probe by itself.
     */
    fun tcpCheckMs(mode: AdbMode): Long = if (mode == AdbMode.NONE) 30_000L else 300_000L

    /** The two commands to run on the computer, for the ports the engine listens on ([host] is 127.0.0.1). A port that is not known yet is left out (null). */
    data class Commands(val pair: String?, val connect: String?)

    fun commands(host: String, enginePair: Int?, engineConnect: Int?): Commands = Commands(
        pair = enginePair?.let { "adb pair $host:$it <code>" },
        connect = engineConnect?.let { "adb connect $host:$it" },
    )

    /** Whether the engine state frame `{"type":"state", ...}` is one: the ports the engine listens on and its count of connections. */
    data class EngineState(val connectPort: Int?, val pairPort: Int?, val connections: Int, val tcpPort: Int? = null)

    fun parseState(text: String): EngineState? {
        val root = try { Json.parse(text) } catch (e: JsonException) { return null }
        val map = root as? Map<*, *> ?: return null
        if (map["type"] != "state") return null
        fun port(key: String): Int? = (map[key] as? Double)?.toInt()?.takeIf { it in 1..65535 }
        return EngineState(port("connect_port"), port("pair_port"), ((map["connections"] as? Double) ?: 0.0).toInt(), port("tcp_port"))
    }

    /** The engine's `hello` frame, which carries the TCP-mode port (null for an engine that does not send it). */
    fun parseHelloTcpPort(text: String): Int? {
        val map = (try { Json.parse(text) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        if (map["type"] != "hello") return null
        return (map["tcp_port"] as? Double)?.toInt()?.takeIf { it in 1024..65535 }
    }

    /**
     * The text message that tells the engine this phone's ports: `connect_port` is the port a connect stream is dialled to (the TCP-mode port in TCP mode,
     * which is how an engine that knows nothing of modes still works), and `mode` is wireless, tcp or none.
     */
    fun portsMessage(type: String, ports: AdbPorts.Snapshot): String = Json.write(
        mapOf("type" to type, "v" to 1, "connect_port" to ports.of(AdbKind.CONNECT), "pair_port" to ports.pair, "mode" to ports.mode.key),
    )
}
