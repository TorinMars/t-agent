package local.tagent.android.core

// The breaks of the notifications' live connection ("Short breaks stay calm" and "The record of a break" in docs/design/android-app.md): what the floating
// line shows for the connection while it is away, the one record made when a break ends, and when a waiting loop may be woken early. All times that measure a
// duration are on a clock that runs while the phone sleeps (elapsed realtime); the wall clock only dates a record. No android.* import: covered by LinkTrailTest.

/** A break that ended, as it goes into the phone's log (kind `break`). No address, name, cookie or token: kinds, numbers and fixed words. */
data class LinkBreak(
    /** When it began (wall clock): the first failed try, or the service's start. */
    val atMs: Long,
    val durationS: Long,
    /** The reasons of the first and the last failed try ([LinkTrail.word]); null for a start of the service without a failure. */
    val first: String?,
    val last: String?,
    val tries: Int,
    /** How long the first failed try ran, in seconds (a read time-out of a held poll shows here, also one stretched by sleep). */
    val pollS: Long?,
    /** The network type when it began ("wifi", "cell", "other", "none"); null while none was known. */
    val net: String?,
    val netChanged: Boolean,
    /** Whether the screen was on when it began. */
    val screenOn: Boolean,
    /** Whether it lasted long enough for the segment to turn orange. */
    val orange: Boolean,
    /** Whether a start of the service caused it. */
    val start: Boolean,
    /** How it ended: "back" (connected), "needs" (a state that needs the person) or "stopped" (the service stopped). */
    val end: String,
    /** Breaks left out before this one by the limit. */
    val skipped: Int = 0,
)

/** What the floating line shows for the connection now: [shown] null: nothing known yet (drawn as off); [leftMs]: when to look again, null: no deadline. */
data class CalmConnection(val shown: NotifyConnection?, val leftMs: Long?)

/**
 * The connection's states and failed tries as they come, one instance per process. The rule of the line: while the connection is away (not started,
 * connecting, can't reach) it keeps what it showed before, until it has been away for [GRACE_MS]; a state that needs the person is never held back.
 * Every method may be called from any thread.
 */
class LinkTrail {
    private class Open(val atMs: Long, val wallMs: Long, val screenOn: Boolean, var net: String?, val start: Boolean) {
        var first: String? = null
        var last: String? = null
        var tries = 0
        var pollMs: Long? = null
        var netChanged = false
        /** The line's state left "connected" during it (CONNECTING or UNREACHABLE), so the segment can turn orange. */
        var away = false
    }

    private var state = NotifyConnection.OFF
    /** The last state that was not "away": what the line keeps showing for a short break. */
    private var before: NotifyConnection? = null
    private var open: Open? = null
    /** Since when the service should run and has not started (first looked at). */
    private var idleSinceMs: Long? = null
    private val records = RecordLimit()

    /** A break is going on: the next poll should ask for an answer at once, so its end is known when it happens. */
    val broken: Boolean @Synchronized get() = open != null

    /** The service's loop starts: a break until the first answer. */
    @Synchronized
    fun started(nowMs: Long, wallMs: Long, net: String?, screenOn: Boolean) {
        if (open == null) open = Open(nowMs, wallMs, screenOn, net, start = true)
        idleSinceMs = null
    }

    /** A try failed (a poll, the check after a 404, an address without a login). Ignored while the service does not run. */
    @Synchronized
    fun failed(reason: UnreachableReason, nowMs: Long, wallMs: Long, net: String?, screenOn: Boolean, pollMs: Long?) {
        if (state == NotifyConnection.OFF) return
        val current = open ?: Open(nowMs, wallMs, screenOn, net, start = false).also { open = it }
        val word = word(reason)
        if (current.first == null) {
            current.first = word
            current.pollMs = pollMs
        }
        current.last = word
        current.tries += 1
    }

    /** The default network is [net] now; [changed]: it is another one than before. */
    @Synchronized
    fun network(net: String, changed: Boolean) {
        val current = open ?: return
        if (current.net == null) current.net = net else if (changed || current.net != net) current.netChanged = true
    }

    /** The connection's state is [next] (also when it did not change). Returns the record of a break this ends, unless the limit leaves it out. */
    @Synchronized
    fun state(next: NotifyConnection, nowMs: Long): LinkBreak? {
        state = next
        if (next != NotifyConnection.OFF) idleSinceMs = null
        return when (next) {
            NotifyConnection.CONNECTING, NotifyConnection.UNREACHABLE -> {
                open?.away = true
                null
            }
            NotifyConnection.CONNECTED -> {
                before = next
                end("back", nowMs)
            }
            NotifyConnection.ENGINE_TOO_OLD, NotifyConnection.MAIN_ENGINE_ONLY -> {
                before = next
                end("needs", nowMs)
            }
            NotifyConnection.OFF -> {
                // Stopped on purpose or by the system: a later start begins with nothing before it.
                before = null
                idleSinceMs = null
                end("stopped", nowMs)
            }
        }
    }

    /** What the line shows at [nowMs]. */
    @Synchronized
    fun calm(nowMs: Long): CalmConnection {
        if (state != NotifyConnection.OFF && state != NotifyConnection.CONNECTING && state != NotifyConnection.UNREACHABLE) return CalmConnection(state, null)
        val since = open?.atMs ?: idleSinceMs ?: nowMs.also { idleSinceMs = it }
        val left = since + GRACE_MS - nowMs
        return if (left > 0) CalmConnection(before, left) else CalmConnection(state, null)
    }

    private fun end(how: String, nowMs: Long): LinkBreak? {
        val current = open ?: return null
        open = null
        val lasted = (nowMs - current.atMs).coerceAtLeast(0L)
        val record = LinkBreak(
            current.wallMs, lasted / 1000, current.first, current.last, current.tries, current.pollMs?.let { it / 1000 }, current.net, current.netChanged,
            current.screenOn, orange = current.away && lasted >= GRACE_MS, start = current.start, end = how,
        )
        return records.pass(record, nowMs)
    }

    companion object {
        /** How long the connection is away before the line says it is trying. */
        const val GRACE_MS = 10_000L

        /** A reason as the log's word: "read_timeout", "refused", "http_502". */
        fun word(reason: UnreachableReason): String = reason.status?.let { "http_$it" } ?: reason.kind.name.lowercase()
    }
}

/**
 * The limit on records, so that a flapping connection does not flood the log: in any hour at most [CALM_PER_HOUR] breaks that did not turn orange and
 * [ORANGE_PER_HOUR] that did. The ones left out are counted on the next record (`skipped`).
 */
class RecordLimit {
    private val calm = ArrayDeque<Long>()
    private val orange = ArrayDeque<Long>()
    private var skipped = 0

    fun pass(record: LinkBreak, nowMs: Long): LinkBreak? {
        val times = if (record.orange) orange else calm
        while (times.isNotEmpty() && nowMs - times.first() >= HOUR_MS) times.removeFirst()
        if (times.size >= if (record.orange) ORANGE_PER_HOUR else CALM_PER_HOUR) {
            skipped += 1
            return null
        }
        times.addLast(nowMs)
        return record.copy(skipped = skipped).also { skipped = 0 }
    }

    companion object {
        const val CALM_PER_HOUR = 12
        const val ORANGE_PER_HOUR = 60
        private const val HOUR_MS = 60L * 60 * 1000
    }
}

/** A gate for an early wake of the retry pause: it opens at most once in [gapMs]. */
class KickGate(private val gapMs: Long = 5_000L) {
    private var lastMs: Long? = null

    @Synchronized
    fun pass(nowMs: Long): Boolean {
        val last = lastMs
        if (last != null && nowMs - last < gapMs) return false
        lastMs = nowMs
        return true
    }
}
