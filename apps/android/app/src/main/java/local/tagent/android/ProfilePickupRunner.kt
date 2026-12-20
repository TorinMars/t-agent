package local.tagent.android

import android.content.Context
import java.util.concurrent.atomic.AtomicBoolean
import local.tagent.android.core.ProfilePickup
import local.tagent.android.core.VpnApply
import local.tagent.android.core.VpnEngine
import local.tagent.android.core.VpnLogEvents

/**
 * The phone's own fetches of the profile ([ProfilePickup], "Applying a change" in docs/design/android-vpn.md): the engine does not send `vpn-profile` for a quiet
 * change (only the servers of proxies moved), so the phone takes it at a start, before it acts on a dial failure, and at a wake-up it has anyway when its copy is
 * old. Nothing here runs on a timer or wakes the phone. Every fetch is recorded in the VPN log (`profile`).
 */
object ProfilePickupRunner {
    /** What the last poll said of the engine's unsent quiet change, and when the phone heard it. */
    @Volatile private var quietS: Long? = null
    @Volatile private var quietLearnedMs = 0L
    @Volatile private var lastWakeTryMs: Long? = null
    @Volatile private var lastDialTryMs: Long? = null
    /** When a profile fetched before a dial failure went to the running core: the dial errors of the old core before it are not looked at again. */
    @Volatile var reloadedAtMs = 0L
        private set
    private val busy = AtomicBoolean(false)

    /** A poll's answer for a phone whose VPN is on (`vpn.profile_quiet_s`). */
    fun pollInfo(profileQuietS: Long?) {
        quietS = profileQuietS
        quietLearnedMs = System.currentTimeMillis()
    }

    /** The fetch at a VPN start: blocking (at most [ProfilePickup.START_TIMEOUT_MS] of reading), on the service's thread, before the profile is read. */
    fun atStart(app: Context) {
        val base = EngineNodesRunner.engineBase(app) ?: return
        pick(app, base, ProfilePickup.Why.START, ProfilePickup.START_TIMEOUT_MS)
    }

    /**
     * A wake-up the phone has anyway, on a background thread: fetches the profile when the copy is old or the engine says a quiet change waits
     * ([ProfilePickup.wakeDue]).
     */
    fun onWake(app: Context) {
        val now = System.currentTimeMillis()
        val fetched = VpnStore(app).fetchedMs
        val quiet = ProfilePickup.quietNow(quietS, quietLearnedMs, now)
        if (!ProfilePickup.wakeDue(VpnRuntime.status == VpnRuntime.Status.ON, fetched, quiet, lastWakeTryMs, now)) return
        val base = EngineNodesRunner.engineBase(app) ?: return
        lastWakeTryMs = now
        pick(app, base, ProfilePickup.Why.AGE, 15_000)
    }

    /**
     * The dial-failure rule fired and nodes are about to be marked bad: the profile is fetched first (the old server names may be the reason). True when a newer
     * profile came and was sent to the running core; the caller leaves this round, and the dial errors before [reloadedAtMs] are not counted at the next one.
     * On a background thread.
     */
    fun beforeSwitch(app: Context): Boolean {
        val now = System.currentTimeMillis()
        if (!ProfilePickup.dialDue(lastDialTryMs, now)) return false
        lastDialTryMs = now
        val base = EngineNodesRunner.engineBase(app) ?: return false
        return pick(app, base, ProfilePickup.Why.DIAL_FAILURE, 15_000)
    }

    /** One fetch with the ETag; true when the engine had a newer profile. A newer one goes to the running core by the rule of [VpnApplier]. */
    private fun pick(app: Context, base: String, why: ProfilePickup.Why, timeoutMs: Int): Boolean {
        if (!busy.compareAndSet(false, true)) return false
        try {
            val result = VpnSync.fetchProfileNow(app, base, timeoutMs = timeoutMs)
            if (result is VpnEngine.ProfileResult.Failed) return false
            quietS = null // the engine counts what a fetch of the phone took as sent
            val changed = result is VpnEngine.ProfileResult.Updated
            val running = VpnRuntime.running
            VpnLog.record(app, VpnLogEvents.profile(System.currentTimeMillis(), why.word, changed, ProfilePickup.applied(why, changed, running)))
            if (changed && why != ProfilePickup.Why.START) {
                reloadedAtMs = System.currentTimeMillis()
                Live.post { VpnApplier.newData(app, VpnApply.Pending.PROFILE) }
            }
            return changed
        } finally {
            busy.set(false)
        }
    }
}
