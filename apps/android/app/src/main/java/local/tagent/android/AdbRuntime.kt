package local.tagent.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.AdbAutoOff
import local.tagent.android.core.AdbPorts
import local.tagent.android.core.AdbRemote

/**
 * What Remote ADB is doing now, for its screen and the ongoing row ("The phone's side" in docs/design/android-remote-adb.md): the switch and its auto-off
 * (kept in the app's own preferences file, so a restart of the app or the phone keeps them), the adb ports found, the connection to the engine and the
 * engine's own ports. [AdbForwardService] writes it; [AdbActivity] and [OngoingNotice] read it.
 */
object AdbRuntime {
    /** How the connection to the engine is, for the screen. */
    enum class Link { IDLE, CONNECTING, CONNECTED, UNREACHABLE, NOT_MAIN, REFUSED, NO_ENGINE }

    private const val FILE = "tagent_adb"
    private const val KEY_ON = "on"
    private const val KEY_AUTO_OFF = "auto_off"
    private const val KEY_OFF_AT = "off_at"
    private val main = Handler(Looper.getMainLooper())

    /** Whether the forwarding is on (the service runs, or is about to). */
    @Volatile var on: Boolean = false
        private set
    @Volatile var link: Link = Link.IDLE
        private set
    @Volatile var ports: AdbPorts.Snapshot = AdbPorts.Snapshot(null, null)
        private set
    @Volatile var engine: AdbRemote.EngineState = AdbRemote.EngineState(null, null, 0)
        private set

    /** Called on the main thread when anything above changes. */
    @Volatile var listener: (() -> Unit)? = null

    private fun changed() { main.post { listener?.invoke() } }

    fun setOn(value: Boolean) { if (on != value) { on = value; if (!value) { link = Link.IDLE; ports = AdbPorts.Snapshot(null, null); engine = AdbRemote.EngineState(null, null, 0) }; changed() } }
    fun setLink(value: Link) { if (link != value) { link = value; changed() } }
    fun setPorts(value: AdbPorts.Snapshot) { if (ports != value) { ports = value; changed() } }
    fun setEngine(value: AdbRemote.EngineState) { if (engine != value) { engine = value; changed() } }
    fun setConnections(count: Int) { if (engine.connections != count) { engine = engine.copy(connections = count); changed() } }

    // ---- What the person chose (kept) ----
    private fun prefs(context: Context) = PrefsStore(context, FILE)

    fun wanted(context: Context): Boolean = prefs(context).getBoolean(KEY_ON, false)
    fun autoOff(context: Context): AdbAutoOff = AdbAutoOff.of(prefs(context).getString(KEY_AUTO_OFF))
    fun setAutoOff(context: Context, choice: AdbAutoOff) = prefs(context).putString(KEY_AUTO_OFF, choice.key)

    /** The time forwarding turns itself off, or null (never, or off). */
    fun offAt(context: Context): Long? = prefs(context).getString(KEY_OFF_AT)?.toLongOrNull()

    /** Remembers the switch; turning it on starts the auto-off clock. */
    fun remember(context: Context, wanted: Boolean) {
        val store = prefs(context)
        store.putBoolean(KEY_ON, wanted)
        val at = if (wanted) AdbRemote.offAt(System.currentTimeMillis(), autoOff(context)) else null
        if (at == null) store.remove(KEY_OFF_AT) else store.putString(KEY_OFF_AT, at.toString())
    }

    /** True when the switch is on but its time has passed (a restart long after the person turned it on). */
    fun expired(context: Context, now: Long = System.currentTimeMillis()): Boolean = wanted(context) && (offAt(context)?.let { now >= it } ?: false)
}
