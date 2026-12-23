package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.MeshSource
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.OtherVpn
import local.tagent.android.core.VpnRestore

/**
 * Brings the private network's tunnel back ("Coming back after an update, a restart and the end of the process" in docs/design/private-network.md) when it was up
 * ([MeshStore.wasUp]): from [BootReceiver], from [MeshVpnService] when Android restarts it, and from the live connection and the main screen as they start. The
 * rules are [MeshRestore]; this class reads the phone's state and does what they say.
 */
object MeshRestorer {
    /** A restore asked for the tunnel and the service has not said yet how it went: no second start, and the VPN's restore waits. */
    @Volatile private var inFlight = false

    /** How long a start refused after an update or a restart waits for the live connection to try again, before the notification asks. */
    private const val REFUSED_WAIT_MS = 20_000L

    private val main = Handler(Looper.getMainLooper())

    /**
     * Another VPN that is on: this app's own VPN, or another app's. A network of this app that no service of it runs is the tunnel of the process that just
     * ended, still being taken down, and is not counted (Android 11 and later tell an app which VPN network is its own).
     */
    @Suppress("DEPRECATION")
    private fun otherVpn(context: Context): OtherVpn {
        if (VpnRuntime.running) return OtherVpn.TAGENT
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return OtherVpn.NONE
        val other = try {
            manager.allNetworks.any { network ->
                val caps = manager.getNetworkCapabilities(network)
                caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && (Build.VERSION.SDK_INT < 30 || caps.ownerUid != Process.myUid())
            }
        } catch (e: RuntimeException) {
            false
        }
        return if (other) OtherVpn.OTHER else OtherVpn.NONE
    }

    private fun decide(context: Context, store: MeshStore, tooOften: Boolean): MeshRestore.Decision = MeshRestore.decide(
        wasUp = store.wasUp,
        registered = store.registration != null,
        running = MeshRuntime.running,
        helperInstalled = MeshVpnService.helper(context).isFile,
        other = otherVpn(context),
        tooOften = tooOften,
    ) { MeshController.consentGranted(context) }

    /** Whether the tunnel is up or a restore would bring it back now: the VPN's restore does nothing then. */
    fun comingBack(context: Context): Boolean {
        val app = context.applicationContext
        return inFlight || MeshRuntime.running || decide(app, MeshStore(app), tooOften = false).action == MeshRestore.Action.START
    }

    /**
     * Starts the tunnel without the person when the rules allow it, or asks with the notification "Tap to turn the private network back on". [start] is how the
     * service that was restarted by Android starts it in itself; otherwise the service is started (false: Android refused it).
     */
    @Synchronized
    fun restore(context: Context, reason: MeshRestore.Reason, start: ((replacing: Boolean) -> Boolean)? = null) {
        val app = context.applicationContext
        val store = MeshStore(app)
        // The state read from an older version (a helper still marked as running) is kept from now on.
        store.wasUp = store.wasUp
        if (inFlight) return
        val now = System.currentTimeMillis()
        val tooOften = MeshRestore.counted(reason) && !VpnRestore.allowRestart(store.restartTimes, now)
        val decision = decide(app, store, tooOften)
        when (decision.action) {
            MeshRestore.Action.NOTHING -> Unit
            MeshRestore.Action.ASK -> ask(app, decision.problem ?: MeshRestore.NEEDS_CONSENT, reason)
            MeshRestore.Action.START -> {
                inFlight = true
                // A tunnel that had replaced a VPN still owes the person the notice "Turn your VPN back on" when it ends.
                val replacing = store.replacedVpn
                val started = start?.invoke(replacing) ?: MeshVpnService.start(app, MeshSource.REMOTE, null, replacing, restore = true)
                if (!started) {
                    inFlight = false
                    refused(app, reason)
                } else if (MeshRestore.counted(reason)) {
                    store.restartTimes = VpnRestore.restartsAfter(store.restartTimes, now)
                }
            }
        }
    }

    /** Android refused the start. After an update or a restart the live connection tries again once it runs in the foreground; else the person is asked. */
    private fun refused(context: Context, reason: MeshRestore.Reason) {
        val engines = EngineStore(PrefsStore(context))
        val liveComes = (reason == MeshRestore.Reason.UPDATE || reason == MeshRestore.Reason.BOOT) &&
            NotifyPolicy.shouldRun(engines.engine != null, engines.notificationsEnabled, engines.notifyNeedsSignIn)
        if (!liveComes) return ask(context, MeshReason.START_REFUSED, reason)
        main.postDelayed({
            if (!inFlight && !MeshRuntime.running && MeshStore(context).wasUp) ask(context, MeshReason.START_REFUSED, reason)
        }, REFUSED_WAIT_MS)
    }

    /**
     * No start without the person is possible: the screen and the engine are told why, and one notification asks for a tap. The state stays "was up", so a later
     * restore tries again.
     */
    fun ask(context: Context, problem: String, reason: MeshRestore.Reason) {
        val store = MeshStore(context)
        if (!MeshRuntime.running) MeshRuntime.set(MeshRuntime.Status.OFF, problem)
        if (!MeshRestore.notifyNow(reason, store.askedBack)) return
        store.askedBack = true
        Notifier(context).showMeshRestore(context.getString(text(problem) ?: R.string.mesh_problem_refused))
        val (state, code) = MeshRestore.report(problem)
        MeshController.report(context, state, code)
    }

    /** The words for a problem code, or null for a code that needs none. */
    fun text(problem: String?): Int? = when (problem) {
        MeshReason.ESTABLISH_FAILED -> R.string.mesh_problem_establish
        MeshReason.START_REFUSED -> R.string.mesh_problem_refused
        MeshReason.HELPER_FAILED -> R.string.mesh_problem_helper
        MeshReason.NO_HELPER -> R.string.mesh_problem_no_helper
        MeshReason.RESTORE_TOO_OFTEN -> R.string.mesh_restore_too_often
        MeshRestore.NEEDS_CONSENT -> R.string.mesh_restore_consent
        MeshRestore.OTHER_VPN -> R.string.mesh_restore_other_vpn
        else -> null
    }

    /** The service says how a start went. */
    fun done() {
        inFlight = false
    }

    /** The tunnel is up: it was up from now on, and an earlier notification is over. */
    fun up(context: Context) {
        val store = MeshStore(context)
        store.wasUp = true
        store.askedBack = false
        Notifier(context).clearMeshRestore()
        done()
    }

    /** An orderly stop by the person, the engine or Android: an earlier notification is over. */
    fun stopped(context: Context, reason: String) {
        val store = MeshStore(context)
        val wasUp = MeshRestore.afterStop(store.wasUp, reason)
        store.wasUp = wasUp
        if (!wasUp) {
            store.askedBack = false
            Notifier(context).clearMeshRestore()
        }
    }

    /** The person (or Android's Always-on VPN) chose this app's other VPN: the private network does not come back over it. */
    fun personChoseVpn(context: Context) = stopped(context, MeshReason.REVOKED)
}
