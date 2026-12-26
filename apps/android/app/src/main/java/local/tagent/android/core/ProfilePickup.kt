package local.tagent.android.core

// When the phone fetches the profile of its own accord ("Applying a change" and "What counts as a change" in docs/design/android-vpn.md). The engine does not send
// the event `vpn-profile` for a quiet change (only the `server` of proxies moved, under the same parent domain), so the phone takes it lazily, at moments it has
// anyway and never with a timer or a wake-up of its own:
// - at every VPN start;
// - when the dial-failure rule fires, before the groups are moved away from a node (the old server name may be the reason);
// - at a wake-up it has anyway (a poll ending, the screen turning on) when its copy is older than [AGE_MS], or the engine says its unsent quiet change is.
// Pure decisions, no android.* import: covered by ProfilePickupTest. The calls are in ProfilePickupRunner.kt.

object ProfilePickup {
    /** A copy older than this, or a quiet change unsent for this long, is fetched at the next wake-up. */
    const val AGE_MS = 6L * 60 * 60 * 1000
    /** After a try (an answer or none) another one for the same reason waits this long, so an engine that cannot be reached is not asked at every wake-up. */
    const val RETRY_MS = 10L * 60 * 1000
    /** A fetch before a dial failure is acted on is made at most this often. */
    const val DIAL_GAP_MS = 5L * 60 * 1000
    /** The fetch at a start waits at most this long (the start also asks the engine for its node choices). */
    const val START_TIMEOUT_MS = 4000

    /** Why a fetch is made; [word] is the `why` of the log's `profile` event. */
    enum class Why(val word: String) { START("start"), DIAL_FAILURE("dial-failure"), AGE("age"), EVENT("event"), UPDATE("update") }

    /** What the log's `profile` event says of a fetch. */
    data class Logged(val changed: Boolean, val applied: String)

    /**
     * Whether a wake-up fetches the profile: the VPN is on, the copy is older than [AGE_MS] (or there is none, or the clock went back) or the engine's [quietS]
     * (seconds since the first quiet change it has not sent) is longer than [AGE_MS], and the last try ([lastTryMs]) is not within [RETRY_MS].
     */
    fun wakeDue(vpnOn: Boolean, fetchedMs: Long?, quietS: Long?, lastTryMs: Long?, nowMs: Long): Boolean {
        if (!vpnOn) return false
        if (lastTryMs != null && nowMs >= lastTryMs && nowMs - lastTryMs < RETRY_MS) return false
        val old = fetchedMs == null || nowMs < fetchedMs || nowMs - fetchedMs >= AGE_MS
        val quiet = quietS != null && quietS * 1000 >= AGE_MS
        return old || quiet
    }

    /** Whether a fired dial-failure rule fetches the profile first: not within [DIAL_GAP_MS] of the last try of this kind. */
    fun dialDue(lastTryMs: Long?, nowMs: Long): Boolean = lastTryMs == null || nowMs < lastTryMs || nowMs - lastTryMs >= DIAL_GAP_MS

    /**
     * Whether a start fetches the profile: not while the live connection is in the "Can't reach" state ([engineCantReach]), because the fetch would only wait
     * for its timeout; the one exception is a phone with no copy at all ([haveCopy] false), which has nothing to start from. The fetch runs beside the start's
     * request for the engine's node choices, so the start waits for the longer of the two, not for both in turn.
     */
    fun startFetchDue(engineCantReach: Boolean, haveCopy: Boolean): Boolean = !engineCantReach || !haveCopy

    /** Seconds since the engine's first unsent quiet change, from the moment ([learnedMs]) the phone heard [quietS] of it; null when none. */
    fun quietNow(quietS: Long?, learnedMs: Long, nowMs: Long): Long? = quietS?.let { it + maxOf(0L, (nowMs - learnedMs) / 1000) }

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
