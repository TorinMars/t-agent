package local.tagent.android

import local.tagent.android.core.MihomoApi
import java.util.concurrent.CopyOnWriteArrayList

/**
 * What the VPN is doing now, in this process: the service sets it, the VPN screen, the tile and the notification read it. The controller's port and secret are
 * here only: they are made at each start and are never written to disk.
 */
object VpnRuntime {
    enum class Status { OFF, STARTING, ON, STOPPING }

    @Volatile var status = Status.OFF
        private set
    /** Why the VPN is off when it stopped by itself or could not start; null otherwise. */
    @Volatile var problem: String? = null
        private set
    @Volatile var port = 0
        private set
    @Volatile var secret = ""
        private set
    @Volatile var startedMs = 0L
        private set
    /** The last line of the core's traffic stream (speed now and totals), read by the service once a second while the VPN is on; null when there is none. */
    @Volatile var traffic: MihomoApi.Traffic? = null
    /**
     * Whether HTTP/HTTPS capture is on ("HTTP/HTTPS capture" in docs/design/android-vpn.md). Kept in memory only, so it is off again after every start of the
     * app; the service sends it to the core after each start of the core (a restart for the apps or the profile keeps it on).
     */
    @Volatile var captureOn = false
    /** Why the core refused the capture settings after its start (they were saved earlier), shown on the Capture screen; null when it took them. */
    @Volatile var captureProblem: String? = null

    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    fun listen(listener: () -> Unit) { listeners.add(listener) }

    fun unlisten(listener: () -> Unit) { listeners.remove(listener) }

    fun set(status: Status, problem: String? = null, port: Int = 0, secret: String = "") {
        this.status = status
        this.problem = problem
        this.port = if (status == Status.ON || status == Status.STARTING) port else 0
        this.secret = if (status == Status.ON || status == Status.STARTING) secret else ""
        if (status == Status.ON) startedMs = System.currentTimeMillis()
        if (status != Status.ON) traffic = null
        Live.post { listeners.forEach { it() } }
    }

    val running: Boolean get() = status == Status.ON || status == Status.STARTING
}
