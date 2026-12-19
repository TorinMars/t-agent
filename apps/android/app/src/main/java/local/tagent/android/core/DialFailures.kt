package local.tagent.android.core

import java.time.OffsetDateTime

// The phone's fallback for what the engine cannot see ("Node tests" in docs/design/vpn-engine-core.md, "The phone's own network"): the engine tests every node
// from its own network, so a node that works there but not from this phone's network (an operator that blocks a port, a Wi-Fi with a filter) looks fine to it.
// The phone reads the dial errors of its running core's log (mihomo writes them at warning level, the level the phone uses), and a node that fails to be
// dialled three times in a minute is tested once by the phone itself; when that fails too the phone moves its groups away from it and tells the engine.
// Pure decisions, no android.* import: covered by DialFailuresTest. The calls (the log file, the network check, the tests, the switches, the report) are in
// EngineNodesRunner.kt.

object DialFailures {
    /** Failed dials of one node within [WINDOW_MS] that make it suspect, and how many different targets they must have (one site down fails on every node). */
    const val FAILURES = 3
    const val TARGETS = 2
    const val WINDOW_MS = 60_000L
    /** A log line older than this is not looked at (the phone looks at wake-ups it has anyway, so it may be late, but not for hours). */
    const val MAX_AGE_MS = 5 * 60_000L
    /** A node the phone found bad stays in its list this long; then the phone tests it once more and drops it when it works. */
    const val BAD_MS = 30 * 60_000L
    /** At most this many suspects are tested at one wake-up. */
    const val MAX_TESTS = 3

    /** One failed dial of the log: when, the outbound the rule chose (a node or a group), and the target (`host:port`). */
    data class Failure(val atMs: Long, val outbound: String, val target: String)

    private val LINE = Regex("""^time="([^"]+)" level=(\w+) msg="(.*)"$""")
    private val DIAL = Regex("""^\[(?:TCP|UDP)\] dial (.+?) (?:\(match .*?\) )?(\S+) --> (\S+) error: (.*)$""")

    /** The failed dial a log line tells, or null for any other line (the app's own lines, other errors, a line that does not parse). */
    fun parse(line: String): Failure? {
        val outer = LINE.find(line.trim()) ?: return null
        if (outer.groupValues[2] != "warning" && outer.groupValues[2] != "error") return null
        val message = outer.groupValues[3].replace("\\\"", "\"").replace("\\\\", "\\")
        val dial = DIAL.find(message) ?: return null
        val at = try { OffsetDateTime.parse(outer.groupValues[1]).toInstant().toEpochMilli() } catch (e: RuntimeException) { return null }
        val outbound = dial.groupValues[1]
        val target = dial.groupValues[3]
        if (outbound.isEmpty() || target.isEmpty()) return null
        return Failure(at, outbound, target)
    }

    /** The failed dials of the lines that are newer than [sinceMs] and not older than [MAX_AGE_MS] before [nowMs]. */
    fun failures(lines: List<String>, sinceMs: Long, nowMs: Long): List<Failure> =
        lines.mapNotNull { parse(it) }.filter { it.atMs > sinceMs && nowMs - it.atMs <= MAX_AGE_MS }

    /**
     * The leaf node a failed dial went through: the outbound itself when it is a node, or, for a group, the node its `now` reaches through nested groups
     * ([byName] are the groups of the running core now); null for DIRECT and the like, a cycle or a group without `now`. The core's log names the outbound the
     * rule chose, so the leaf is the one the group is on now (a node the group left a moment ago is not blamed).
     */
    fun leaf(outbound: String, byName: Map<String, MihomoApi.Group>): String? {
        var name = outbound
        val seen = HashSet<String>()
        while (true) {
            val group = byName[name] ?: break
            if (!seen.add(name)) return null
            name = group.now ?: return null
        }
        return if (SelectFailover.isSpecial(name)) null else name
    }

    /**
     * The nodes to test: a node with at least [FAILURES] failed dials inside some [WINDOW_MS], to at least [TARGETS] different targets (the targets of those
     * failures), at most [MAX_TESTS], the ones with most failures first. [skip] are nodes that are in the bad list or were tested a moment ago. No time is
     * looked at but the lines' own, so a late look finds what a timely one would.
     */
    fun suspects(failures: List<Failure>, byName: Map<String, MihomoApi.Group>, skip: Set<String> = emptySet()): List<String> {
        val perNode = LinkedHashMap<String, MutableList<Failure>>()
        for (failure in failures) {
            val node = leaf(failure.outbound, byName) ?: continue
            if (node in skip) continue
            perNode.getOrPut(node) { ArrayList() } += failure
        }
        val found = ArrayList<Pair<String, Int>>()
        for ((node, list) in perNode) {
            val sorted = list.sortedBy { it.atMs }
            var best = 0
            for (start in sorted.indices) {
                val window = sorted.drop(start).takeWhile { it.atMs - sorted[start].atMs <= WINDOW_MS }
                if (window.size >= FAILURES && window.map { it.target }.toSet().size >= TARGETS) best = maxOf(best, window.size)
            }
            if (best > 0) found += node to best
        }
        return found.sortedByDescending { it.second }.take(MAX_TESTS).map { it.first }
    }

    /** The bad list of this phone: node -> when the phone found it bad (memory only). */
    fun expired(bad: Map<String, Long>, nowMs: Long): List<String> = bad.filter { nowMs - it.value >= BAD_MS }.keys.toList()

    /** The engine's health with the nodes bad for this phone counted as dead (`null` health and no bad nodes stay null: an older engine). */
    fun effective(health: SelectFailover.Health?, bad: Set<String>): SelectFailover.Health? =
        if (bad.isEmpty()) health else SelectFailover.Health((health?.dead ?: emptySet()) + bad, health?.delays ?: emptyMap())

    /** Whether a test of a node by the phone's own core (`GET /proxies/<node>/delay`) says it works: status 200 and a delay above 0. */
    fun testPassed(status: Int?, body: String?): Boolean {
        if (status != 200) return false
        val delay = (try { Json.parse(body ?: return false) } catch (e: JsonException) { null } as? Map<*, *>)?.get("delay") as? Number ?: return false
        return delay.toDouble() > 0
    }

    /**
     * The fastest member in the answer of `GET /group/<name>/delay` (`{ "node": delay-ms }`, only members that answered): not a node in [bad], no special outbound,
     * a delay above 0; null without one. Used when the phone has no data of the engine to choose a replacement from.
     */
    fun fastest(body: String?, bad: Set<String>): String? {
        val map = (try { Json.parse(body ?: return null) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        return map.entries.mapNotNull { (key, value) ->
            val name = key as? String ?: return@mapNotNull null
            val delay = (value as? Number)?.toLong() ?: return@mapNotNull null
            if (delay <= 0 || name in bad || SelectFailover.isSpecial(name)) null else name to delay
        }.minByOrNull { it.second }?.first
    }
}
