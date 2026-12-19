package local.tagent.android.core

// The mode of a VPN run is chosen by hand ("Let the engine choose nodes" on the VPN screen, VpnStore.engineChooses): on = engine mode, the url-test and
// fallback groups are select groups the main engine chooses for; off = self mode, the profile's own groups and the phone's own tests. Nothing here switches the
// mode by itself. What is decided here is a hint: in engine mode the "This phone" row says when the engine looks gone, so the person can turn the switch off
// ("Node tests" and "Limits" in docs/design/vpn-engine-core.md). Pure, no android.* import, covered by EngineModeTest.

object EngineMode {
    /** The engine's results count as current this long after they were made (the engine tests every 60 s: five minutes without one means it stopped). */
    const val FRESH_MS = 5L * 60 * 1000
    /** The live connection in the state "Can't reach" for this long: the engine looks gone. */
    const val UNREACHABLE_MS = 2L * 60 * 1000

    /** What the hint says; the Android side has the words. */
    enum class Reason { UNREACHABLE, STALE }

    /** [sinceMs]: when the cause began (for "not reachable for 3 min"). */
    data class Hint(val reason: Reason, val sinceMs: Long)

    /**
     * The hint for a run in engine mode ([engineRun]): the live connection has been "Can't reach" since [cantReachSinceMs] for [UNREACHABLE_MS], or the engine's
     * results are older than [FRESH_MS] ([freshMs] the last time they were known to be current, the run's start counting as current since the engine answered
     * then). Null: nothing to say.
     */
    fun hint(engineRun: Boolean, nowMs: Long, freshMs: Long?, runStartMs: Long, cantReachSinceMs: Long?): Hint? {
        if (!engineRun) return null
        if (cantReachSinceMs != null && nowMs - cantReachSinceMs >= UNREACHABLE_MS) return Hint(Reason.UNREACHABLE, cantReachSinceMs)
        val last = maxOf(freshMs ?: Long.MIN_VALUE, runStartMs)
        if (nowMs - last >= FRESH_MS) return Hint(Reason.STALE, last)
        return null
    }
}
