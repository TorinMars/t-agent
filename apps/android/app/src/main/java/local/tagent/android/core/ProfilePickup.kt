package local.tagent.android.core

// When the phone fetches the profile of its own accord ("Applying a change" and "What counts as a change" in docs/design/android-vpn.md). The engine does not send
// the event `vpn-profile` for a quiet change (only the `server` of proxies moved, under the same parent domain), so the phone takes it lazily, at moments it has
// anyway and never with a timer or a wake-up of its own:
// - at every VPN start;
// - at a wake-up it has anyway (a poll ending, the screen turning on) when its copy is older than [AGE_MS] (a quiet change that is older than that is older
//   than the copy too).
// Pure decisions, no android.* import: covered by ProfilePickupTest. The calls are in ProfilePickupRunner.kt.

object ProfilePickup {
    /** A copy older than this is fetched at the next wake-up. */
    const val AGE_MS = 6L * 60 * 60 * 1000
    /** After a try (an answer or none) another one for the same reason waits this long, so an engine that cannot be reached is not asked at every wake-up. */
    const val RETRY_MS = 10L * 60 * 1000
    /** The fetch at a start waits at most this long. */
    const val START_TIMEOUT_MS = 4000

    /** Why a fetch is made; [word] is the `why` of the log's `profile` event. */
    enum class Why(val word: String) { START("start"), AGE("age"), EVENT("event"), UPDATE("update") }

    /** What the log's `profile` event says of a fetch. */
    data class Logged(val changed: Boolean, val applied: String)

    /**
     * Whether a wake-up fetches the profile: the VPN is on, the copy is older than [AGE_MS] (or there is none, or the clock went back), and the last try
     * ([lastTryMs]) is not within [RETRY_MS].
     */
    fun wakeDue(vpnOn: Boolean, fetchedMs: Long?, lastTryMs: Long?, nowMs: Long): Boolean {
        if (!vpnOn) return false
        if (lastTryMs != null && nowMs >= lastTryMs && nowMs - lastTryMs < RETRY_MS) return false
        return fetchedMs == null || nowMs < fetchedMs || nowMs - fetchedMs >= AGE_MS
    }

    /**
     * Whether a start fetches the profile: not while the live connection is in the "Can't reach" state ([engineCantReach]), because the fetch would only wait
     * for its timeout; the one exception is a phone with no copy at all ([haveCopy] false), which has nothing to start from.
     */
    fun startFetchDue(engineCantReach: Boolean, haveCopy: Boolean): Boolean = !engineCantReach || !haveCopy

    /**
     * The `applied` word of the log: "none" for a start (it reads the copy itself) and for an unchanged profile or a VPN that is off, otherwise "reload" (the
     * running core takes it in place; a refused reload ends in a restart, which the phone's own log says).
     */
    fun applied(why: Why, changed: Boolean, vpnRunning: Boolean): String = if (why == Why.START || !changed || !vpnRunning) "none" else "reload"

    /**
     * The `profile` event of a fetch that ended in [result]; null when no line is written: a fetch that brought no answer to use, and an unchanged profile at an
     * event or an update of the screen (the pickups of the phone's own accord are all written). A text the phone cannot read is "refused".
     */
    fun logged(why: Why, result: VpnEngine.ProfileResult, vpnRunning: Boolean): Logged? = when (result) {
        is VpnEngine.ProfileResult.Updated -> Logged(true, applied(why, true, vpnRunning))
        VpnEngine.ProfileResult.NotModified -> if (why == Why.EVENT || why == Why.UPDATE) null else Logged(false, "none")
        is VpnEngine.ProfileResult.Failed -> if (result.reason == VpnEngine.Failure.UNREADABLE) Logged(true, "refused") else null
    }
}
