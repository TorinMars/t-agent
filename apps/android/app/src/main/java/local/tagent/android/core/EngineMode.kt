package local.tagent.android.core

// The mode of a VPN run is chosen by hand ("Let the engine choose nodes" on the VPN screen, VpnStore.engineChooses): on = engine mode, the url-test and
// fallback groups are select groups the main engine chooses for; off = self mode, the profile's own groups and the phone's own tests. Nothing here switches the
// mode by itself. What is decided here is a hint: in engine mode the "This phone" row says when the engine looks gone, so the person can turn the switch off
// ("Node tests" and "Limits" in docs/design/vpn-engine-core.md). Pure, no android.* import, covered by EngineModeTest.

object EngineMode {
    /** The engine's results count as current when the engine itself says its last finished node round is at most this old (it tests every 60 s: five minutes without one means it stopped). */
    const val FRESH_MS = 5L * 60 * 1000
    /** The live connection in the state "Can't reach" for this long: the engine looks gone. */
    const val UNREACHABLE_MS = 2L * 60 * 1000
    /** No answer of the engine for longer than the poll's wait plus this: the engine looks gone (the poll answers only when the wait ends, up to five minutes). */
    const val POLL_SLACK_MS = 2L * 60 * 1000
    /** A twin the engine says it started less than this ago may still have no result (a profile change restarts it): no hint meanwhile. */
    const val TWIN_START_GRACE_MS = 3L * 60 * 1000

    /** What the hint says; the Android side has the words. */
    enum class Reason { UNREACHABLE, STALE }

    /**
     * What the engine's last answer reported: [answeredMs] when it came (the phone's clock), [testedAgoS] how old the engine's last finished node round was then (null:
     * none yet), [twinStartedS] how long before the answer its twin started (null: unknown or no twin), [roundS] its round interval. Freshness is judged from this, not
     * from how long ago the phone last asked.
     */
    data class Report(val answeredMs: Long, val testedAgoS: Long?, val twinStartedS: Long? = null, val roundS: Long? = null)

    /** [sinceMs]: when the cause began (for "not reachable for 3 min"). */
    data class Hint(val reason: Reason, val sinceMs: Long)

    /**
     * The hint for a run in engine mode ([engineRun]). UNREACHABLE: the live connection has been "Can't reach" since [cantReachSinceMs] for [UNREACHABLE_MS], or no
     * answer of the engine arrived (the run's start and the last screen-on [awakeSinceMs] count as one) for longer than [pollWaitMs] + [POLL_SLACK_MS]; with the screen
     * off ([awakeSinceMs] null) this age rule is skipped, because in Doze the phone's network stops and the silence says nothing about the engine. STALE: the latest [report] itself says the engine's
     * last node round is more than [FRESH_MS] old (or that it has none, five minutes into the run), except within [TWIN_START_GRACE_MS] of a twin start the engine
     * reported. A report that is old by the phone's clock but said "fresh" when it came is fresh. Null: nothing to say.
     */
    fun hint(engineRun: Boolean, nowMs: Long, report: Report?, runStartMs: Long, cantReachSinceMs: Long?, pollWaitMs: Long, awakeSinceMs: Long?): Hint? {
        if (!engineRun) return null
        if (cantReachSinceMs != null && nowMs - cantReachSinceMs >= UNREACHABLE_MS) return Hint(Reason.UNREACHABLE, cantReachSinceMs)
        val heardMs = maxOf(report?.answeredMs ?: Long.MIN_VALUE, runStartMs, awakeSinceMs ?: Long.MIN_VALUE)
        if (awakeSinceMs != null && nowMs - heardMs > pollWaitMs + POLL_SLACK_MS) return Hint(Reason.UNREACHABLE, heardMs)
        if (report == null) return null
        val twinAgeMs = report.twinStartedS?.let { it * 1000 + (nowMs - report.answeredMs) }
        if (twinAgeMs != null && twinAgeMs < TWIN_START_GRACE_MS) return null
        val ago = report.testedAgoS
        if (ago != null) return if (ago * 1000 > FRESH_MS) Hint(Reason.STALE, report.answeredMs - ago * 1000) else null
        return if (report.answeredMs - runStartMs > FRESH_MS) Hint(Reason.STALE, runStartMs) else null
    }
}
