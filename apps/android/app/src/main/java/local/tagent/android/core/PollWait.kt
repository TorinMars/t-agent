package local.tagent.android.core

// The adaptive wait of the live connection's long poll ("The adaptive wait" in docs/design/android-app.md). Every answer of a poll wakes the phone's radio,
// and the radio stays up for a few seconds after it (its "tail"), so the cost of an idle connection is the number of answers per hour. The engine answers at
// once when a notice is made, so a long wait changes only the idle cost, never how fast a notice or a call arrives on a live connection.
// A NAT, a carrier, a proxy (the VPN's, when T-Agent is inside the tunnel) or a reverse proxy may drop a connection that is idle for longer than its own
// time-out; then a held poll is cut before its deadline, or its answer never arrives and the read time-out ends it. So the wait starts at a safe value,
// grows step by step while held polls come back on time, and steps down below a cut, which it then keeps for hours (no flapping). It is remembered per kind of
// network ([PollWait.networkKey]). No android.* import: covered by PollWaitTest.

/** The wait the app asks for, and why it is that value. */
class PollWait(memory: Memory? = null) {
    /** What is kept per kind of network (a tiny record in the app's preferences). */
    data class Memory(
        val waitS: Int,
        /** The highest wait that is known to come back on this network since a cut; null when none was cut. */
        val ceilingS: Int?,
        /** Until when (wall clock, ms) the ceiling holds: no wait above it is tried before. */
        val ceilingUntilMs: Long,
        /** Where the last cut happened (seconds into the poll), for the Battery section. */
        val cutAtS: Int?,
    ) {
        fun encode(): String = listOf(waitS, ceilingS ?: "", ceilingUntilMs, cutAtS ?: "").joinToString(",")

        companion object {
            /** The record of [encode]; null for anything else (then the wait starts again at [START_S]). */
            fun decode(text: String?): Memory? {
                val parts = text?.split(',') ?: return null
                if (parts.size != 4) return null
                val wait = parts[0].toIntOrNull() ?: return null
                if (wait !in STEPS) return null
                val ceiling = if (parts[1].isEmpty()) null else parts[1].toIntOrNull()?.takeIf { it in STEPS } ?: return null
                val until = parts[2].toLongOrNull() ?: return null
                val cut = if (parts[3].isEmpty()) null else parts[3].toIntOrNull() ?: return null
                return Memory(wait, ceiling, until, cut)
            }
        }
    }

    /** Why the wait is what it is now. */
    enum class Reason { START, GROWN, CUT, ENGINE_CAP }

    /** How one poll ended. */
    enum class Outcome {
        /** 200 without a notice: the engine held it until its deadline (or answered early: an older engine with a shorter cap). */
        EMPTY,

        /** 200 with notices or a reset: it ended because something happened, which says nothing about idle time-outs. */
        NOTICES,

        /** No answer: an error, a refused connection, a read time-out, a proxy's error page. */
        FAILED,

        /** The app ended it itself because the phone's network changed. */
        NETWORK_CHANGED,
    }

    var waitS: Int = memory?.waitS ?: START_S
        private set
    var ceilingS: Int? = memory?.ceilingS
        private set
    var ceilingUntilMs: Long = memory?.ceilingUntilMs ?: 0L
        private set
    var cutAtS: Int? = memory?.cutAtS
        private set
    var reason: Reason = if (memory?.cutAtS != null && memory.ceilingS != null) Reason.CUT else if (memory != null && memory.waitS > START_S) Reason.GROWN else Reason.START
        private set

    /** The cap an older engine showed (it answered an empty poll well before the wait asked); asked instead until [engineCapUntilMs]. */
    var engineCapS: Int? = null
        private set
    private var engineCapUntilMs = 0L
    private var goodInRow = 0

    val memory: Memory get() = Memory(waitS, ceilingS, ceilingUntilMs, cutAtS)

    /** The wait to ask for now: the learnt one, or the engine's shorter cap while it is known. */
    fun askS(nowMs: Long): Int {
        val cap = engineCapS
        if (cap != null && nowMs < engineCapUntilMs) return minOf(waitS, cap)
        engineCapS = null
        return waitS
    }

    /** Takes in how a poll that asked [askedS] ended after [elapsedMs]; [nowMs] is the wall clock. */
    fun ended(askedS: Int, elapsedMs: Long, outcome: Outcome, nowMs: Long) {
        val elapsedS = (elapsedMs / 1000L).toInt()
        when (outcome) {
            Outcome.EMPTY -> when {
                elapsedS >= askedS - EARLY_S -> held(askedS, nowMs)
                elapsedS >= CUT_MIN_S -> {
                    // An engine that caps the wait (30 s before v2.234): it answered on time for itself. Asked at its cap for an hour, then probed again.
                    engineCapS = maxOf(MIN_S, elapsedS)
                    engineCapUntilMs = nowMs + ENGINE_CAP_RECHECK_MS
                    reason = Reason.ENGINE_CAP
                }
                else -> Unit // an engine that ignores the wait altogether (Backoff.pauseAfterEmpty keeps it from a tight loop)
            }
            Outcome.FAILED -> if (elapsedS >= CUT_MIN_S) cut(minOf(elapsedS, askedS), nowMs)
            Outcome.NOTICES, Outcome.NETWORK_CHANGED -> Unit
        }
    }

    private fun held(askedS: Int, nowMs: Long) {
        if (askedS != waitS) return // asked the engine's shorter cap: says nothing about this network
        goodInRow += 1
        if (goodInRow < GROW_AFTER) return
        val next = STEPS.firstOrNull { it > waitS } ?: return
        val ceiling = ceilingS
        if (ceiling != null && next > ceiling) {
            if (nowMs < ceilingUntilMs) return
            ceilingS = null // the hold is over: one step above the old cut is tried again
        }
        waitS = next
        goodInRow = 0
        if (reason != Reason.ENGINE_CAP || engineCapS == null) reason = Reason.GROWN
    }

    private fun cut(atS: Int, nowMs: Long) {
        val below = STEPS.lastOrNull { it <= atS - CUT_MARGIN_S } ?: MIN_S
        ceilingS = below
        ceilingUntilMs = nowMs + HOLD_AFTER_CUT_MS
        cutAtS = atS
        if (waitS > below) waitS = below
        goodInRow = 0
        reason = Reason.CUT
    }

    companion object {
        /** The steps of the wait, in seconds: 25 s was the fixed wait before; 300 s is the most the app asks (the engine allows 600). */
        val STEPS = listOf(25, 55, 90, 120, 180, 240, 300)
        const val MIN_S = 25
        const val START_S = 55
        const val MAX_S = 300

        /** Held polls in a row at one wait before the next step is tried. */
        const val GROW_AFTER = 3

        /** An empty answer this close to the deadline counts as held to it. */
        const val EARLY_S = 5

        /** A poll that failed after this long was held and then cut (an idle time-out); a faster failure is an ordinary one. */
        const val CUT_MIN_S = 20

        /** The new ceiling stays this far under the cut. */
        const val CUT_MARGIN_S = 10

        /** How long a ceiling holds after a cut before one step above it is tried again. */
        const val HOLD_AFTER_CUT_MS = 6 * 60 * 60 * 1000L

        const val ENGINE_CAP_RECHECK_MS = 60 * 60 * 1000L

        /** The read time-out is the wait plus this: a dead connection whose answer never comes ends then. */
        const val GRACE_S = 15

        fun readTimeoutMs(askedS: Int): Int = (askedS + GRACE_S) * 1000

        /**
         * The kind of network a wait is remembered for: `wifi`, `cellular`, `ethernet` or `other`, with `vpn+` in front when the phone's default network is a
         * VPN (T-Agent's own, with T-Agent inside the tunnel: the poll then goes through a proxy with its own idle time-out). The Wi-Fi's name is not read
         * (Android gives it only with the location permission).
         */
        fun networkKey(vpn: Boolean, wifi: Boolean, cellular: Boolean, ethernet: Boolean): String {
            val base = when {
                wifi -> "wifi"
                cellular -> "cellular"
                ethernet -> "ethernet"
                else -> "other"
            }
            return if (vpn) "vpn+$base" else base
        }
    }
}
