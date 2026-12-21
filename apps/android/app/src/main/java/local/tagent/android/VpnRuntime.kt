package local.tagent.android

import local.tagent.android.core.VpnApply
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
    /**
     * Whether HTTP/HTTPS capture is on ("HTTP/HTTPS capture" in docs/design/android-vpn.md). Kept in memory only, so it is off again after every start of the
     * app; the service sends it to the core after each start of the core (a restart for the apps or the profile keeps it on).
     */
    @Volatile var captureOn = false
    /** Why the core refused the capture settings after its start (they were saved earlier), shown on the Capture screen; null when it took them. */
    @Volatile var captureProblem: String? = null

    /**
     * A new profile or app list that the running VPN has not taken yet ("Applying a change" in docs/design/android-vpn.md): set by [VpnApplier] while the
     * screen is on, shown on the VPN screen with "Apply now", cleared by every start of the core (which reads the new data). In memory: the VPN does not
     * outlive the process.
     */
    @Volatile var pendingApply: VpnApply.Pending? = null
        private set

    fun setPendingApply(value: VpnApply.Pending?) {
        if (pendingApply == value) return
        pendingApply = value
        Live.post { listeners.forEach { it() } }
    }

    // ---- The main engine's node tests ("Node tests" in docs/design/vpn-engine-core.md; EngineNodesRunner) ----

    /** This run uses the engine's tests: the url-test and fallback groups are select groups the engine chooses for (decided at the start of the core). */
    @Volatile var engineTests = false
    /** When the engine's tests were last known to be current (the phone's clock); null while unknown. Kept across runs of this process. */
    @Volatile var engineFreshMs: Long? = null
    /** What the engine's last answer reported (a poll's `vpn` part, a fetch, an event), for the hint ([local.tagent.android.core.EngineMode.hint]); null while unknown or when the engine does not test. */
    @Volatile var engineReport: local.tagent.android.core.EngineMode.Report? = null
    /** The wait of the poll now open, in ms (NotificationService): no answer for longer than this plus two minutes means the engine is not reachable. */
    @Volatile var pollWaitMs: Long = 60_000L
    /** The engine's choice last pinned in the running core, and when (for the VPN screen). */
    @Volatile var engineChoices: Map<String, String> = emptyMap()
    @Volatile var engineChoicesMs: Long? = null
    /** The engine's count of nodes that work and that do not, and when the phone learned it (for the VPN screen); null before the first answer with `nodes`. */
    @Volatile var engineNodeCounts: local.tagent.android.core.SelectFailover.Counts? = null
    @Volatile var engineNodeCountsMs: Long? = null
    /** The last switch of a select group the app made because of a node the engine says is dead (or the return to the person's pick). */
    @Volatile var lastSelectSwitch: local.tagent.android.core.SelectFailover.LastSwitch? = null
    /** Since when the live connection is in "Can't reach" (the phone's clock), null while it is not (NotificationService). */
    @Volatile var engineCantReachSinceMs: Long? = null
    /** When the phone last became interactive (screen on, the phone's clock), null while the screen is off (EngineNodesRunner.watchScreen). */
    @Volatile var awakeSinceMs: Long? = null
    /** The state of the "Test now" action of the VPN screen's engine section. */
    @Volatile var testNow: local.tagent.android.core.EngineNodes.TestNow = local.tagent.android.core.EngineNodes.TestNow.IDLE
    /** The groups this run turned into select groups for the engine's choices (VpnConfig's `onEngineGroups`). */
    @Volatile var engineGroups: Set<String> = emptySet()
    /** The person turned "Let the engine choose nodes" off while this run was in engine mode, so the groups came back as the profile has them (a reload; MihomoVpnService.reloadNow drops the choices the cache kept). */
    @Volatile var engineReverted = false
    /** The engine's files ("Files" in docs/design/vpn-engine-core.md): how many the phone has as listed, how many wait for Wi-Fi (EngineFilesRunner). */
    @Volatile var engineFilesMirrored = 0
    @Volatile var engineFilesWaiting = 0
    /** The providers this run's config reads from their mirror (`"<kind>/<key>"`): a changed mirror of one is reloaded in the running core. */
    @Volatile var engineFilesInRun: Set<String> = emptySet()

    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    fun listen(listener: () -> Unit) { listeners.add(listener) }

    fun unlisten(listener: () -> Unit) { listeners.remove(listener) }

    /** Tells the listeners (the VPN screen) that something they show changed, such as the engine's choice. */
    fun notifyChanged() {
        Live.post { listeners.forEach { it() } }
    }

    fun set(status: Status, problem: String? = null, port: Int = 0, secret: String = "") {
        this.status = status
        this.problem = problem
        this.port = if (status == Status.ON || status == Status.STARTING) port else 0
        this.secret = if (status == Status.ON || status == Status.STARTING) secret else ""
        if (status == Status.ON) startedMs = System.currentTimeMillis()
        Live.post { listeners.forEach { it() } }
    }

    val running: Boolean get() = status == Status.ON || status == Status.STARTING
}
