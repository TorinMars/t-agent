package local.tagent.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import local.tagent.android.core.EngineEvent
import local.tagent.android.core.EngineEvents
import local.tagent.android.core.EventAction
import local.tagent.android.core.ProfilePickup
import local.tagent.android.core.VersionCompare
import local.tagent.android.core.VpnApply
import local.tagent.android.core.VpnEngine

/**
 * What the app does with an event of the engine ("Events" in docs/design/android-app.md): the same fetch the matching screen runs, off the main thread
 * (each fetch runs on Live.background), with the web view's cookie of the address the live connection uses. Called by NotificationService for the new
 * events of a poll's answer; nothing here runs on a timer. The topic → action table is core/EngineEvents.kt.
 */
object EngineEventRunner {
    fun handle(context: Context, base: String, events: List<EngineEvent>) {
        val app = context.applicationContext
        for (event in events) {
            val action = EngineEvents.actionFor(event.topic) ?: continue
            PowerCounters.engineEvent(event.topic)
            when (action) {
                EventAction.FETCH_PROFILE -> VpnSync.fetchProfile(app, base) { result ->
                    ProfilePickupRunner.record(app, ProfilePickup.Why.EVENT, result)
                    if (result is VpnEngine.ProfileResult.Updated) VpnApplier.newData(app, VpnApply.Pending.PROFILE)
                }
                EventAction.FETCH_APPS -> VpnSync.fetchApps(app, base) { changed -> if (changed) VpnApplier.newData(app, VpnApply.Pending.APPS) }
                // SkipAdService reads the new copy at its next window change (SkipRulesFile.read sees the file's new time and size).
                EventAction.FETCH_SKIP_RULES -> SkipRulesSync.fetch(app, base, force = true)
                EventAction.APPLY_NODES -> EngineNodesRunner.onEvent(app, base, event)
                EventAction.FETCH_FILES -> EngineFilesRunner.syncSoon(app)
                EventAction.FETCH_CLIPBOARD -> ClipboardSync.receive(app, base)
                EventAction.MESH_WAKE -> Live.background { MeshController.handleEvent(app, event) }
                EventAction.CHECK_UPDATE -> {
                    if (EngineEvents.updateWorthChecking(event, BuildConfig.VERSION_NAME) { a, b -> VersionCompare.isNewer(a, b) }) {
                        val updater = Updater.get(app)
                        val before = updater.ready
                        updater.check(base, force = true) { ready -> if (ready != null && ready != before) updater.installWhenAway() }
                    }
                }
            }
        }
    }
}

/**
 * Applies a new profile or app list to a running VPN by the rule of [VpnApply] ("Applying a change" in docs/design/android-vpn.md): a profile is taken into
 * the running core in place at once ([MihomoVpnService.reload]); the app list, and a profile that a reload cannot take, restart the tunnel: at once with the
 * screen off; with the screen on it is kept pending (the VPN screen says so, with "Apply now") until the screen goes off. The screen's going off is the broadcast
 * PowerCounters already receives (no polling, no timer). A VPN that is off reads the new data at its next start, and every start clears what is pending.
 */
object VpnApplier {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var watching = false

    private fun screenOn(context: Context): Boolean = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive ?: true

    /** A new profile or app list was kept on the phone (an event's fetch). */
    fun newData(context: Context, what: VpnApply.Pending) {
        val app = context.applicationContext
        when (VpnApply.onNewData(VpnRuntime.running, screenOn(app), what)) {
            // A new profile is taken into the running core in place; when that cannot be done the service comes back to [reloadFailed].
            VpnApply.Decision.RELOAD -> MihomoVpnService.reload(app)
            VpnApply.Decision.RESTART -> restart(app)
            VpnApply.Decision.WAIT -> {
                VpnRuntime.setPendingApply(VpnApply.merge(VpnRuntime.pendingApply, what))
                watchScreen(app)
            }
            VpnApply.Decision.NOTHING -> VpnRuntime.setPendingApply(null)
        }
    }

    /** The running core has the new profile (a reload): what waited for the profile is done. May be called on any thread. */
    fun reloaded() {
        VpnRuntime.setPendingApply(VpnApply.afterReload(VpnRuntime.pendingApply))
    }

    /**
     * The new profile could not be taken in place: it is applied by a restart, by the rule of [VpnApply.onReloadFailed] (at once with the screen off, otherwise it
     * waits for the screen to go off or "Apply now"), or at once when the person asked on the VPN screen ([restartNow]). May be called on any thread.
     */
    fun reloadFailed(context: Context, restartNow: Boolean = false) {
        val app = context.applicationContext
        if (restartNow) {
            if (VpnRuntime.running) restart(app)
            return
        }
        when (VpnApply.onReloadFailed(VpnRuntime.running, screenOn(app))) {
            VpnApply.Decision.RESTART -> restart(app)
            VpnApply.Decision.WAIT -> {
                VpnRuntime.setPendingApply(VpnApply.merge(VpnRuntime.pendingApply, VpnApply.Pending.PROFILE))
                watchScreen(app)
            }
            else -> VpnRuntime.setPendingApply(null)
        }
    }

    /** "Apply now" on the VPN screen. */
    fun applyNow(context: Context) {
        val app = context.applicationContext
        if (VpnApply.onApplyNow(VpnRuntime.pendingApply, VpnRuntime.running) == VpnApply.Decision.RESTART) restart(app) else VpnRuntime.setPendingApply(null)
    }

    private fun screenWentOff(app: Context) {
        if (VpnRuntime.pendingApply == null) return
        if (VpnApply.onScreenOff(VpnRuntime.pendingApply, VpnRuntime.running) == VpnApply.Decision.RESTART) restart(app) else VpnRuntime.setPendingApply(null)
    }

    private fun restart(app: Context) {
        VpnRuntime.setPendingApply(null)
        MihomoVpnService.restart(app)
    }

    private fun watchScreen(app: Context) {
        if (watching) return
        watching = true
        PowerCounters.init(app)
        PowerCounters.onScreenOff { main.post { screenWentOff(app) } }
    }
}
