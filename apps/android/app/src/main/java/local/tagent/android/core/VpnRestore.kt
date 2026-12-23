package local.tagent.android.core

/**
 * The VPN coming back by itself (docs/design/android-vpn-coming-back.md): after the phone restarts, after the app is updated, and after Android ends the
 * app's process while the VPN is on. The person's wish is kept on this phone (VpnStore.wantedOn); these rules decide what each event does with it, and
 * whether a restore may start the VPN without the person or has to ask for a tap.
 */
object VpnRestore {
    /** What brought the VPN back: the broadcast after a restart, the one after an update, or Android's restart of the service after it ended the process. */
    enum class Reason(val counter: String) {
        BOOT("vpn-restored-boot"),
        UPDATE("vpn-restored-update"),
        RESTART("vpn-restored-restart"),
    }

    /** What a restore does: nothing, start the VPN without the person, or post "Tap to turn the VPN back on". */
    enum class Action { NOTHING, START, ASK }

    /** Why a restore cannot start the VPN without the person (the text of the notification and of the VPN screen's problem line). */
    enum class Missing { CORE, PROFILE, OTHER_VPN, CONSENT, REFUSED, TOO_OFTEN }

    data class Decision(val action: Action, val missing: Missing? = null)

    /**
     * What a restore does now. Nothing when the person does not want the VPN on, or when it runs already (Android's own Always-on VPN may have started it
     * first). Otherwise it starts only when everything a start needs is there: the core (an arm64 phone), a profile, and Android's consent for this app's VPN;
     * a missing piece needs the person, so the app asks with a notification instead. Nothing either when the private network's tunnel is coming back or is up
     * ([meshComingBack], [MeshRestore]): Android allows one VPN, and the tunnel that was up when the process ended goes first.
     */
    fun decide(wantedOn: Boolean, hasProfile: Boolean, coreInstalled: Boolean, alreadyRunning: Boolean, meshComingBack: Boolean = false, other: OtherVpn = OtherVpn.NONE, consent: () -> Boolean): Decision = when {
        !wantedOn || alreadyRunning || meshComingBack -> Decision(Action.NOTHING)
        !coreInstalled -> Decision(Action.ASK, Missing.CORE)
        !hasProfile -> Decision(Action.ASK, Missing.PROFILE)
        // Another VPN is left alone; the consent is not even asked about then, since prepare() would take its slot.
        VpnSlot.step(VpnPath.VPN_RESTORE, other, false) != SlotStep.PREPARE -> Decision(Action.ASK, Missing.OTHER_VPN)
        !consent() -> Decision(Action.ASK, Missing.CONSENT)
        else -> Decision(Action.START)
    }

    /**
     * The wish as it is read. Before this version nothing recorded it: when nothing is saved yet, a core that was running when the process ended (its pid is
     * still in `core.pid`; every stop of the app clears it) means the VPN was on, so the first update to this version and the first restart after it
     * restore a VPN that was on.
     */
    fun wanted(saved: Boolean?, lastCorePid: Int): Boolean = saved ?: (lastCorePid > 0)

    /** Who changes the wish. */
    enum class Event {
        /** The person turned it on: the switch, the tile, the consent dialog's OK, the notification "Tap to turn the VPN back on". */
        TURNED_ON,
        /** Android's Always-on VPN started it (the person chose that in Android's settings). */
        SYSTEM_START,
        /** The person turned it off: the switch, the tile, "Turn off VPN" on the notification. */
        TURNED_OFF,
        /** Android revoked it: another VPN app took over, or the person disconnected it in Android's settings. Android's choice wins. */
        REVOKED,
        /** It stopped with an error (the core ended, a start failed). The wish stays: the next restore tries again, and "The VPN stopped" says why. */
        STOPPED_WITH_ERROR,
        /** A restore started it (the wish was on already). */
        RESTORED,
    }

    fun next(wanted: Boolean, event: Event): Boolean = when (event) {
        Event.TURNED_ON, Event.SYSTEM_START -> true
        Event.TURNED_OFF, Event.REVOKED -> false
        Event.STOPPED_WITH_ERROR, Event.RESTORED -> wanted
    }

    /** Whether the service asks Android to start it again after its process ends (START_STICKY): only while the person wants the VPN on. */
    fun sticky(wanted: Boolean): Boolean = wanted

    /**
     * Whether a start command has to start the core, or finds it running (a second start, such as Android's Always-on start and the app's restore at the
     * same boot, only shows the row). The commands run one after another, so the second one sees the first one's result.
     */
    fun startNeeded(coreAlive: Boolean, running: Boolean): Boolean = !(coreAlive && running)

    /** At most this many restarts by Android within [RESTART_WINDOW_MS]: a process that keeps ending cannot keep starting the VPN. */
    const val MAX_RESTARTS = 3
    const val RESTART_WINDOW_MS = 10 * 60_000L

    /** The restarts by Android kept for [allowRestart]: the recent ones and [nowMs] (when it is allowed). */
    fun restartsAfter(times: List<Long>, nowMs: Long): List<Long> = times.filter { nowMs - it in 0 until RESTART_WINDOW_MS } + nowMs

    /** Whether Android's restart of the service at [nowMs] may start the VPN, given the earlier restarts ([times], wall clock). */
    fun allowRestart(times: List<Long>, nowMs: Long): Boolean = times.count { nowMs - it in 0 until RESTART_WINDOW_MS } < MAX_RESTARTS

    fun encodeTimes(times: List<Long>): String = times.joinToString(",")

    fun decodeTimes(text: String?): List<Long> = text?.split(',')?.mapNotNull { it.trim().toLongOrNull() } ?: emptyList()

    /** How long a failed restore waits for a network before it gives up. */
    const val NETWORK_WAIT_MS = 10 * 60_000L

    /**
     * Whether a restore whose start failed tries once more when a network appears: only a restore (the person can tap the switch themselves), only once, and
     * only when there was no network when it failed (a start that failed with a network would fail again).
     */
    fun retryOnNetwork(restore: Reason?, retriedAlready: Boolean, networkUp: Boolean): Boolean = restore != null && !retriedAlready && !networkUp
}

/**
 * Waits once for something (a network): [listen] starts listening and returns what stops it, [after] runs a block after a time and returns what cancels it.
 * The first of "it came" and "the time is up" wins; the other is ignored, and both the listener and the timer are stopped. Safe from any thread.
 */
class OnceWait(
    private val listen: (onCome: () -> Unit) -> Cancellable,
    private val after: (Long, () -> Unit) -> Cancellable,
) {
    private val lock = Any()
    private var started = false
    private var done = false
    private var listening: Cancellable? = null
    private var timer: Cancellable? = null

    /** False when this wait was started already (one wait per object). */
    fun start(limitMs: Long, onCome: () -> Unit, onTimeout: () -> Unit): Boolean {
        synchronized(lock) {
            if (started) return false
            started = true
        }
        val stopListening = listen { finish(onCome) }
        val cancelTimer = after(limitMs) { finish(onTimeout) }
        synchronized(lock) {
            listening = stopListening
            timer = cancelTimer
            // It came (or the time was up) before the listener and the timer were stored: stop them now.
            if (done) cleanUp()
        }
        return true
    }

    /** Ends the wait without running anything. */
    fun cancel() {
        synchronized(lock) {
            done = true
            cleanUp()
        }
    }

    val finished: Boolean get() = synchronized(lock) { done }

    private fun finish(block: () -> Unit) {
        synchronized(lock) {
            if (done) return
            done = true
            cleanUp()
        }
        block()
    }

    private fun cleanUp() {
        listening?.cancel()
        listening = null
        timer?.cancel()
        timer = null
    }
}
