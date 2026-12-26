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
 * old. Nothing here runs on a timer or wakes the phone. Every answered fetch is recorded in the VPN log (`profile`),
 * and so are the fetches of an engine event and of the VPN screen that brought a new text ([record]).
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

    /**
     * The fetch at a VPN start, begun on a thread of its own so that it runs beside the start's request for the engine's node choices; the caller joins it
     * ([finishStart]) before it reads the profile. Null when no fetch is made ([ProfilePickup.startFetchDue]: the engine cannot be reached, and a copy exists).
     */
    fun beginStart(app: Context): Thread? {
        val base = EngineNodesRunner.engineBase(app) ?: return null
        if (!ProfilePickup.startFetchDue(VpnRuntime.engineCantReachSinceMs != null, VpnStore(app).profile != null)) return null
        val thread = Thread { try { pick(app, base, ProfilePickup.Why.START, ProfilePickup.START_TIMEOUT_MS) } catch (e: Throwable) { /* the copy the phone has is used */ } }
        thread.isDaemon = true
        thread.start()
        return thread
    }

    /** Waits for the fetch of [beginStart] (it ends within [ProfilePickup.START_TIMEOUT_MS] of reading; the extra second covers the connection). */
    fun finishStart(thread: Thread?) {
        try { thread?.join(ProfilePickup.START_TIMEOUT_MS + 1000L) } catch (e: InterruptedException) { Thread.currentThread().interrupt() }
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

    /** Writes the VPN log's `profile` event of a fetch, if it has one ([ProfilePickup.logged]). */
    fun record(app: Context, why: ProfilePickup.Why, result: VpnEngine.ProfileResult) {
        val line = ProfilePickup.logged(why, result, VpnRuntime.running) ?: return
        VpnLog.record(app, VpnLogEvents.profile(System.currentTimeMillis(), why.word, line.changed, line.applied))
    }

    /** One fetch with the ETag; true when the engine had a newer profile. A newer one goes to the running core by the rule of [VpnApplier]. */
    private fun pick(app: Context, base: String, why: ProfilePickup.Why, timeoutMs: Int): Boolean {
        if (!busy.compareAndSet(false, true)) return false
        try {
            val result = VpnSync.fetchProfileNow(app, base, timeoutMs = timeoutMs)
            if (result is VpnEngine.ProfileResult.Failed) {
                record(app, why, result)
                return false
            }
            quietS = null // the engine counts what a fetch of the phone took as sent
            val changed = result is VpnEngine.ProfileResult.Updated
            record(app, why, result)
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
