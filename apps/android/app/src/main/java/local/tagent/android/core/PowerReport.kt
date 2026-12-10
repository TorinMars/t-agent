package local.tagent.android.core

// The counters of App settings › About › Battery ("Battery" in docs/design/android-app.md): what the app did that costs power, counted where it happens
// (PowerCounters.kt) and shown as plain lines the person can copy into a report. Numbers and the phone's own package names only: no address, no token, no
// engine name, no screen text. Kept per phone: they describe this phone's radio, screen and services. No android.* import: covered by PowerReportTest.

/** The counts since [sinceMs] (wall clock). Every field is a plain number so the record stays tiny. */
data class PowerCounts(
    val sinceMs: Long = 0L,
    /** Long polls of the live connection that ended, and their held time in total. */
    val polls: Long = 0L,
    val pollHeldMs: Long = 0L,
    /** Polls that a NAT or proxy cut while held (they lowered the wait), and polls ended because the phone's network changed. */
    val pollCuts: Long = 0L,
    val networkChanges: Long = 0L,
    /** Posts of the ongoing row (`notify` and `startForeground`), and posts left out because the person hid the row. */
    val rowPosts: Long = 0L,
    val rowSkipped: Long = 0L,
    /** Starts of the VPN's core, and the times it ended by itself. */
    val coreStarts: Long = 0L,
    val coreEnded: Long = 0L,
    /** Accessibility events the Skip ads service received, the scans it ran, and the times it asked for content changes (a scan window opened). */
    val skipEvents: Long = 0L,
    val skipScans: Long = 0L,
    val skipContentOn: Long = 0L,
    /** The page's timers paused in the background. */
    val pagePauses: Long = 0L,
    /** Time with the screen off (finished stretches; the current one is added when shown). */
    val screenOffMs: Long = 0L,
    /** The engine's events the live connection ran, per topic ("Events" in docs/design/android-app.md). */
    val events: Map<String, Long> = emptyMap(),
    /**
     * More counts by name ([EXTRA_NAMES]): the engine's node choices applied and the phone's own test rounds ("Node tests" in
     * docs/design/vpn-engine-core.md). A 16th field of the record; a record without it still reads.
     */
    val extra: Map<String, Long> = emptyMap(),
) {
    /** These counts with [other]'s added (its [sinceMs] is ignored): what one process counted before it read the saved record. */
    fun plus(other: PowerCounts): PowerCounts = PowerCounts(
        sinceMs, polls + other.polls, pollHeldMs + other.pollHeldMs, pollCuts + other.pollCuts, networkChanges + other.networkChanges, rowPosts + other.rowPosts,
        rowSkipped + other.rowSkipped, coreStarts + other.coreStarts, coreEnded + other.coreEnded, skipEvents + other.skipEvents, skipScans + other.skipScans,
        skipContentOn + other.skipContentOn, pagePauses + other.pagePauses, screenOffMs + other.screenOffMs,
        (events.keys + other.events.keys).associateWith { (events[it] ?: 0L) + (other.events[it] ?: 0L) },
        (extra.keys + other.extra.keys).associateWith { (extra[it] ?: 0L) + (other.extra[it] ?: 0L) },
    )

    /**
     * The 14 numbers, the events as `topic:count|topic:count`, and the [extra] counts the same way. The events are left out while there are none and
     * nothing follows them, so a record without events is the old one; with extra counts they are written (maybe empty) to keep the 16th field's place.
     */
    fun encode(): String {
        val numbers = listOf(
            sinceMs, polls, pollHeldMs, pollCuts, networkChanges, rowPosts, rowSkipped, coreStarts, coreEnded, skipEvents, skipScans, skipContentOn, pagePauses, screenOffMs,
        ).map { it.toString() }
        val pairs = { map: Map<String, Long> -> map.toSortedMap().entries.joinToString("|") { "${it.key}:${it.value}" } }
        val tail = when {
            extra.isNotEmpty() -> listOf(pairs(events), pairs(extra))
            events.isNotEmpty() -> listOf(pairs(events))
            else -> emptyList()
        }
        return (numbers + tail).joinToString(",")
    }

    companion object {
        private const val FIELDS = 14
        private val TOPIC = Regex("^[a-z0-9-]{1,40}$")
        /** The names of [extra]. */
        const val NODES_APPLIED = "nodes-applied"
        const val OWN_TEST_ROUNDS = "own-test-rounds"
        /** Files mirrored from the engine, and their bytes by the network they came over (`file-bytes-wifi`, `-cellular`, `-other`). */
        const val FILES_MIRRORED = "files-mirrored"
        const val FILE_BYTES = "file-bytes-"

        /** `name:count|name:count` (empty: none); null when it is not that. */
        private fun pairs(text: String): Map<String, Long>? {
            if (text.isEmpty()) return emptyMap()
            return text.split('|').associate { entry ->
                val pair = entry.split(':')
                val count = pair.getOrNull(1)?.toLongOrNull()?.takeIf { it >= 0 }
                if (pair.size != 2 || !TOPIC.matches(pair[0]) || count == null) return null
                pair[0] to count
            }
        }

        /** The record of [encode] (with or without its events and extra counts); null for anything else (the counters then start again). */
        fun decode(text: String?): PowerCounts? {
            val parts = text?.split(',') ?: return null
            if (parts.size !in FIELDS..FIELDS + 2) return null
            val n = parts.take(FIELDS).map { it.toLongOrNull()?.takeIf { value -> value >= 0 } ?: return null }
            val events = if (parts.size > FIELDS) pairs(parts[FIELDS]) ?: return null else emptyMap()
            val extra = if (parts.size > FIELDS + 1) pairs(parts[FIELDS + 1]) ?: return null else emptyMap()
            return PowerCounts(n[0], n[1], n[2], n[3], n[4], n[5], n[6], n[7], n[8], n[9], n[10], n[11], n[12], n[13], events, extra)
        }
    }
}

/** What runs on the phone now, for the first line of the report. */
data class PowerFeatures(val notifications: Boolean, val vpn: Boolean, val skipAds: Boolean, val ball: Boolean, val rowHidden: Boolean)

/** The live connection's wait now ([PollWait]) and the kind of network it was learnt on; null while the connection does not run. */
data class PowerWait(val askS: Int, val network: String, val reason: PollWait.Reason, val cutAtS: Int?, val engineCapS: Int?)

object PowerReport {
    private fun onOff(on: Boolean) = if (on) "on" else "off"

    /** "3 h 12 min", "12 min", "40 s". */
    fun duration(ms: Long): String {
        val seconds = (ms.coerceAtLeast(0L)) / 1000L
        val hours = seconds / 3600
        val minutes = (seconds % 3600) / 60
        return when {
            hours > 0 -> "$hours h $minutes min"
            minutes > 0 -> "$minutes min"
            else -> "$seconds s"
        }
    }

    /** "Engine events: 3 (skip-rules 1, vpn-profile 2)": the events the live connection ran, per topic; each woke the phone once. */
    fun eventsLine(events: Map<String, Long>): String {
        val total = events.values.sum()
        if (total == 0L) return "Engine events: none"
        return "Engine events: $total (" + events.toSortedMap().filterValues { it > 0 }.entries.joinToString(", ") { "${it.key} ${it.value}" } + ")"
    }

    /** "VPN node tests: 3 choices of the engine applied, 1 test round of this phone": what the engine's tests saved and what the phone still did. */
    fun nodesLine(extra: Map<String, Long>): String {
        val applied = extra[PowerCounts.NODES_APPLIED] ?: 0L
        val own = extra[PowerCounts.OWN_TEST_ROUNDS] ?: 0L
        return "VPN node tests: $applied ${if (applied == 1L) "choice" else "choices"} of the engine applied, $own test ${if (own == 1L) "round" else "rounds"} of this phone"
    }

    /** "VPN files from the engine: 3, 1.2 MB over wifi, 0.0 MB over cellular". */
    fun filesLine(extra: Map<String, Long>): String {
        val files = extra[PowerCounts.FILES_MIRRORED] ?: 0L
        val mb = { type: String -> "%.1f MB over %s".format(java.util.Locale.ROOT, (extra[PowerCounts.FILE_BYTES + type] ?: 0L) / 1_048_576.0, type) }
        val other = extra[PowerCounts.FILE_BYTES + "other"] ?: 0L
        return "VPN files from the engine: $files, ${mb("wifi")}, ${mb("cellular")}" + if (other > 0) ", ${mb("other")}" else ""
    }

    /** "VPN restored: 3 (boot 1, update 1, restart 1)": the VPN came back by itself (docs/design/android-vpn-coming-back.md; the names of VpnRestore.Reason). */
    fun restoredLine(extra: Map<String, Long>): String {
        val boot = extra["vpn-restored-boot"] ?: 0L
        val update = extra["vpn-restored-update"] ?: 0L
        val restart = extra["vpn-restored-restart"] ?: 0L
        return "VPN restored: ${boot + update + restart} (boot $boot, update $update, restart $restart)"
    }

    fun waitLine(wait: PowerWait?): String {
        if (wait == null) return "Poll wait: the connection is off"
        val why = when (wait.reason) {
            PollWait.Reason.START -> "starting value"
            PollWait.Reason.GROWN -> "grown while polls came back on time"
            PollWait.Reason.CUT -> "cut at ${wait.cutAtS ?: 0} s, held below it for ${PollWait.HOLD_AFTER_CUT_MS / 3_600_000} h"
            PollWait.Reason.ENGINE_CAP -> "the engine answers after ${wait.engineCapS ?: 0} s"
        }
        return "Poll wait: ${wait.askS} s on ${wait.network} ($why)"
    }

    /**
     * The lines of the Battery section, in order. [nowMs] is the wall clock, [screenOffNowMs] the current stretch with the screen off (0 while it is on),
     * [skipAdsEventsNow] what the Skip ads service asks for now ("window changes" or "window and content changes").
     */
    fun lines(counts: PowerCounts, features: PowerFeatures, wait: PowerWait?, nowMs: Long, screenOffNowMs: Long, skipAdsEventsNow: String?): List<String> {
        val span = (nowMs - counts.sinceMs).coerceAtLeast(0L)
        val average = if (counts.polls > 0) counts.pollHeldMs / counts.polls / 1000L else 0L
        val perHour = if (span >= 60_000L) String.format(java.util.Locale.US, ", %.1f an hour", counts.polls * 3_600_000.0 / span) else ""
        return listOf(
            "Notifications ${onOff(features.notifications)} · VPN ${onOff(features.vpn)} · Skip ads ${onOff(features.skipAds)} · Floating ball ${onOff(features.ball)} · " +
                "Ongoing notification ${if (features.rowHidden) "hidden" else "shown"}",
            "Counting for ${duration(span)}",
            "Polls: ${counts.polls}$perHour, held $average s on average; cut ${counts.pollCuts}, network changes ${counts.networkChanges}",
            waitLine(wait),
            "Ongoing notification posts: ${counts.rowPosts}" + (if (counts.rowSkipped > 0) ", ${counts.rowSkipped} left out while hidden" else ""),
            "VPN core starts: ${counts.coreStarts}, ended by itself: ${counts.coreEnded}",
            "Skip ads: ${counts.skipEvents} events, ${counts.skipScans} scans, ${counts.skipContentOn} scan windows" + (skipAdsEventsNow?.let { "; asks for $it now" } ?: ""),
            "Page timers paused in the background: ${counts.pagePauses}",
            "Screen off: ${duration(counts.screenOffMs + screenOffNowMs)}",
            eventsLine(counts.events),
            nodesLine(counts.extra),
            filesLine(counts.extra),
            restoredLine(counts.extra),
        )
    }
}
