package local.tagent.android.core

// The pure rules of Remote ADB ("The phone's side" in docs/design/android-remote-adb.md): which adb ports this phone has, the auto-off choices, the retry wait,
// the state the screen tells and the commands the person runs on the computer. No android.*: covered by AdbRemoteTest.

/** The adb daemon's ports on this phone, found with NsdManager (the services `_adb-tls-connect._tcp` and `_adb-tls-pairing._tcp`). They are random and change. */
class AdbPorts {
    data class Snapshot(val connect: Int?, val pair: Int?) {
        fun of(kind: AdbKind): Int? = if (kind == AdbKind.CONNECT) connect else pair
    }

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
        connect.clear(); pair.clear()
        return snapshot() != before
    }

    /** The newest service of a kind wins: a restarted daemon announces a new one before the old one is gone. */
    @Synchronized fun snapshot(): Snapshot = Snapshot(connect.values.lastOrNull(), pair.values.lastOrNull())
}

/** How long Remote ADB stays on after the person turns it on. */
enum class AdbAutoOff(val key: String, val ms: Long) {
    MIN30("30m", 30L * 60_000), HOUR1("1h", 60L * 60_000), HOUR4("4h", 4L * 60 * 60_000), NEVER("never", 0);

    companion object {
        val DEFAULT = HOUR1
        fun of(key: String?): AdbAutoOff = entries.firstOrNull { it.key == key } ?: DEFAULT
    }
}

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
        ports.connect == null -> AdbPhase.NO_DEBUGGING
        connected -> AdbPhase.CONNECTED
        else -> AdbPhase.CONNECTING
    }

    /** The two commands to run on the computer, for the ports the engine listens on ([host] is 127.0.0.1). A port that is not known yet is left out (null). */
    data class Commands(val pair: String?, val connect: String?)

    fun commands(host: String, enginePair: Int?, engineConnect: Int?): Commands = Commands(
        pair = enginePair?.let { "adb pair $host:$it <code>" },
        connect = engineConnect?.let { "adb connect $host:$it" },
    )

    /** Whether the engine state frame `{"type":"state", ...}` is one: the ports the engine listens on and its count of connections. */
    data class EngineState(val connectPort: Int?, val pairPort: Int?, val connections: Int)

    fun parseState(text: String): EngineState? {
        val root = try { Json.parse(text) } catch (e: JsonException) { return null }
        val map = root as? Map<*, *> ?: return null
        if (map["type"] != "state") return null
        fun port(key: String): Int? = (map[key] as? Double)?.toInt()?.takeIf { it in 1..65535 }
        return EngineState(port("connect_port"), port("pair_port"), ((map["connections"] as? Double) ?: 0.0).toInt())
    }

    /** The text message that tells the engine this phone's ports. */
    fun portsMessage(type: String, ports: AdbPorts.Snapshot): String = Json.write(
        mapOf("type" to type, "v" to 1, "connect_port" to ports.connect, "pair_port" to ports.pair),
    )
}
