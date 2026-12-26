package local.tagent.android.core

import java.time.Instant

// The phone's part of the VPN log ("The VPN log" in docs/design/vpn-log.md): the events the app records about its own VPN (starts, stops, the engine's
// choices applied, switches, dial failures, the "engine not reachable" hint, the person's mode switch, the network type, an hourly summary of the wake-ups) and
// how they are kept and sent. The engine writes them to its log files with `src: "phone"`. Pure, no android.* import: covered by VpnLogEventsTest. The file, the
// upload and the hooks are in VpnLog.kt.
//
// Privacy: only node and group NAMES, counts, seconds and a few fixed words. Never the subscription address, a server address or port, a password, a uuid, the
// controller's secret, an SSID or an IP address. Every string is cut to [STRING_CHARS] and a number that is not finite is left out.

object VpnLogEvents {
    /** The events kept for the upload (the oldest go first) and the size of the file that keeps them while the engine cannot be reached. */
    const val MAX_PENDING = 500
    const val MAX_FILE_BYTES = 1024 * 1024
    /** One upload: at most this many events and bytes of body (the engine takes 500 events and 256 KB). */
    const val MAX_UPLOAD_EVENTS = 500
    const val MAX_UPLOAD_BYTES = 200 * 1024
    const val STRING_CHARS = 200
    /** The fields of a `crash` event that are longer than [STRING_CHARS] (the engine's list has the same limits). */
    val LONG_FIELDS = mapOf("msg" to 300, "description" to 300, "stack" to 8000, "trace" to 4096)
    const val CHANGED_MAX = 16
    /** An upload at a wake-up goes at most this often (a start and a stop of the VPN ignore it). */
    const val UPLOAD_GAP_MS = 20_000L
    /** The summary of the wake-ups is made at most once per this time. */
    const val POLL_SUMMARY_MS = 60L * 60 * 1000
    /** A line longer than this is never kept (every field is short, so none is). */
    private const val LINE_MAX_BYTES = 16 * 1024

    /** One event: the time (the phone's clock), the kind, and its fields (already clean, see [clean]). */
    data class Event(val atMs: Long, val kind: String, val fields: Map<String, Any?>)

    /** The fields a kind may have is the engine's list (services/vpn-log.js PHONE_KINDS); the builders below are the only code that makes events. */
    private fun make(atMs: Long, kind: String, vararg pairs: Pair<String, Any?>): Event = Event(atMs, kind, clean(linkedMapOf(*pairs)))

    /** Strings cut, numbers that are not finite and nulls left out, anything that is no string, number, boolean or list of changes dropped. */
    fun clean(fields: Map<String, Any?>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for ((name, value) in fields) {
            when (value) {
                null -> {}
                is String -> out[name] = value.take(LONG_FIELDS[name] ?: STRING_CHARS)
                is Boolean -> out[name] = value
                is Int, is Long -> out[name] = value
                is Double -> if (value.isFinite()) out[name] = value
                is Float -> if (value.isFinite()) out[name] = value
                is List<*> -> out[name] = value.filterIsInstance<Map<*, *>>().take(CHANGED_MAX).map { item ->
                    linkedMapOf("group" to (item["group"] as? String ?: "").take(STRING_CHARS), "from" to (item["from"] as? String ?: "").take(STRING_CHARS), "to" to (item["to"] as? String ?: "").take(STRING_CHARS))
                }
                else -> {}
            }
        }
        return out
    }

    // ---- The events ----

    /** The VPN started: [mode] "engine" or "self", why ([reason]), how old the engine's result was ([engineAgeS], when known) and what "test now" did at the start. */
    fun start(atMs: Long, mode: String, reason: String, engineAgeS: Long?, testNow: String) =
        make(atMs, "start", "mode" to mode, "reason" to reason, "engine_age_s" to engineAgeS, "test_now" to testNow)

    fun stop(atMs: Long, reason: String, runS: Long) = make(atMs, "stop", "reason" to reason, "run_s" to runS)

    fun apply(atMs: Long, groups: Int, changed: List<Triple<String, String, String>>) =
        make(atMs, "apply", "groups" to groups, "changed" to changed.map { mapOf("group" to it.first, "from" to it.second, "to" to it.third) })

    /** [why]: "engine-dead" (the node is dead for the engine), "back" (the person's pick works again) or "dial-failure" (the phone's own finding). */
    fun selectSwitch(atMs: Long, group: String, from: String, to: String, why: String) =
        make(atMs, "select-switch", "group" to group, "from" to from, "to" to to, "why" to why)

    /** The rule "three failed dials in a minute" fired for [node]; [localTest] "ok" or "fail" is the phone's own test of it. */
    fun dialFail(atMs: Long, node: String, targets: Int, localTest: String, ms: Long?) =
        make(atMs, "dial-fail", "node" to node, "targets" to targets, "local_test" to localTest, "ms" to ms)

    fun badExpire(atMs: Long, node: String, retestOk: Boolean) = make(atMs, "bad-expire", "node" to node, "retest" to (if (retestOk) "ok" else "fail"))

    fun hint(atMs: Long, shown: Boolean, reason: String, forS: Long?) = make(atMs, "hint", "shown" to shown, "reason" to reason, "for_s" to forS)

    /** The phone fetched the profile ([ProfilePickup]): [why] "start", "dial-failure", "age", "event" or "update"; [changed] the engine had a newer one; [applied] "reload", "restart", "none" or "refused". */
    fun profile(atMs: Long, why: String, changed: Boolean, applied: String) = make(atMs, "profile", "why" to why, "changed" to changed, "applied" to applied)

    fun modeSwitch(atMs: Long, toEngine: Boolean) = make(atMs, "mode-switch", "to" to (if (toEngine) "engine" else "self"))

    fun net(atMs: Long, type: String) = make(atMs, "net", "type" to type)

    fun poll(atMs: Long, polls: Long, events: Long, waitS: Long, cuts: Long) = make(atMs, "poll", "polls" to polls, "events" to events, "wait_s" to waitS, "cuts" to cuts)

    // ---- Words ----

    /** The network type of the poll's network key (PollWait.networkKey: "wifi", "cellular", "ethernet", "other", with "vpn+" in front while a VPN is up); null: none. */
    fun netType(key: String?): String = when (key?.removePrefix("vpn+")) {
        "wifi" -> "wifi"
        "cellular" -> "cell"
        null -> "none"
        else -> "other"
    }

    // ---- Lines ----

    /** One event as a JSON line (no new line): `{ t: ISO, kind, ...fields }`. */
    fun line(event: Event): String {
        val map = LinkedHashMap<String, Any?>()
        map["t"] = Instant.ofEpochMilli(event.atMs).toString()
        map["kind"] = event.kind
        map.putAll(event.fields)
        return Json.write(map)
    }

    /** The event of a line made by [line], or null for any other text (a half-written last line of a file is one). */
    fun parse(text: String): Event? {
        val map = (try { Json.parse(text.trim()) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val kind = map["kind"] as? String ?: return null
        val at = try { Instant.parse(map["t"] as? String ?: return null).toEpochMilli() } catch (e: RuntimeException) { return null }
        val fields = LinkedHashMap<String, Any?>()
        for ((key, value) in map) if (key is String && key != "t" && key != "kind") fields[key] = value
        return Event(at, kind, fields)
    }

    // ---- What is kept ----

    /** [lines] with [line] added; the oldest go while there are more than [MAX_PENDING] or more than [maxBytes] of text (a line and its new line count). */
    fun appended(lines: List<String>, line: String, maxBytes: Int = MAX_FILE_BYTES): List<String> {
        if (line.isEmpty() || line.toByteArray(Charsets.UTF_8).size > LINE_MAX_BYTES) return lines
        return trimmed(lines + line, maxBytes)
    }

    fun trimmed(lines: List<String>, maxBytes: Int = MAX_FILE_BYTES): List<String> {
        var from = maxOf(0, lines.size - MAX_PENDING)
        var bytes = 0L
        for (index in from until lines.size) bytes += lines[index].toByteArray(Charsets.UTF_8).size + 1
        while (bytes > maxBytes && from < lines.size) { bytes -= lines[from].toByteArray(Charsets.UTF_8).size + 1; from++ }
        return lines.subList(from, lines.size).toList()
    }

    /** The lines of a file: the ones that are events, in order (a half-written last line and any other text are left out). */
    fun readLines(text: String): List<String> = text.split('\n').filter { it.isNotBlank() && parse(it) != null }

    // ---- The upload ----

    /** The lines cut into uploads of at most [MAX_UPLOAD_EVENTS] events and [MAX_UPLOAD_BYTES] bytes of body. */
    fun batches(lines: List<String>): List<List<String>> {
        val out = ArrayList<List<String>>()
        var current = ArrayList<String>()
        var bytes = 0
        for (line in lines) {
            val size = line.toByteArray(Charsets.UTF_8).size + 1
            if (current.isNotEmpty() && (current.size >= MAX_UPLOAD_EVENTS || bytes + size > MAX_UPLOAD_BYTES)) { out += current; current = ArrayList(); bytes = 0 }
            current += line
            bytes += size
        }
        if (current.isNotEmpty()) out += current
        return out
    }

    /** The body of one upload: the lines are JSON already. */
    fun body(batch: List<String>): String = "{\"events\":[" + batch.joinToString(",") + "]}"

    /** Whether a wake-up uploads now: something waits, and the last upload is older than [UPLOAD_GAP_MS] or [force]. */
    fun uploadDue(pending: Int, lastMs: Long?, nowMs: Long, force: Boolean): Boolean = pending > 0 && (force || lastMs == null || nowMs - lastMs >= UPLOAD_GAP_MS)

    // ---- The hint ----

    /** Follows the hint "engine not reachable" / "results are old" ([EngineMode.hint]) and says when it turned on or off. Looked at at wake-ups only. */
    class HintTracker {
        private var reason: String? = null
        private var sinceMs = 0L

        fun update(current: EngineMode.Hint?, nowMs: Long): List<Event> {
            val now = current?.reason?.name?.lowercase()
            if (now == reason) return emptyList()
            val out = ArrayList<Event>()
            val before = reason
            if (before != null) out += VpnLogEvents.hint(nowMs, false, before, ((nowMs - sinceMs) / 1000).coerceAtLeast(0L))
            if (now != null) { out += VpnLogEvents.hint(nowMs, true, now, null); sinceMs = nowMs }
            reason = now
            return out
        }
    }

    // ---- The hourly summary ----

    fun pollSummaryDue(lastMs: Long?, nowMs: Long): Boolean = lastMs != null && nowMs - lastMs >= POLL_SUMMARY_MS

    /** The wake-ups between two looks at the counters of the Battery section: the polls, the engine's events, the seconds the polls waited, the cut ones. */
    fun pollSummary(atMs: Long, before: PowerCounts, after: PowerCounts): Event = poll(
        atMs,
        (after.polls - before.polls).coerceAtLeast(0L),
        (after.events.values.sum() - before.events.values.sum()).coerceAtLeast(0L),
        ((after.pollHeldMs - before.pollHeldMs) / 1000).coerceAtLeast(0L),
        (after.pollCuts - before.pollCuts).coerceAtLeast(0L),
    )
}
