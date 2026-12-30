package local.tagent.android.core

/**
 * "Recent connections" ("Recent connections" in docs/design/vpn-log.md): the entries the core gives, how repeats are merged, what is kept, what is uploaded and
 * how the screen filters them. Host names are browsing history: kept [KEEP_MS] on this phone, never a path, a header or content.
 */
object RouteLog {
    const val WINDOW_MS = 60_000L
    const val KEEP_MS = 3 * 86_400_000L
    const val MAX_ENTRIES = 3000
    const val UPLOAD_ENTRIES = 500

    /** `app` is the package name, "" when unknown. `route`: "direct", "proxy" or "reject". */
    data class Entry(
        val t: Long, val last: Long, val app: String, val host: String, val port: Int, val net: String, val rule: String,
        val route: String, val group: String, val node: String, val ok: Boolean, val error: String, val n: Int,
    )

    enum class Filter { ALL, FAILED, DIRECT, PROXIED }

    private fun entryOf(map: Map<*, *>, app: String): Entry? {
        fun text(name: String) = map[name] as? String ?: ""
        fun number(name: String) = (map[name] as? Double)?.toLong()
        val t = number("t") ?: return null
        val host = text("host").takeIf { it.isNotEmpty() } ?: return null
        val route = text("route").takeIf { it in ROUTES } ?: return null
        return Entry(
            t, number("last") ?: t, app, host, number("port")?.toInt() ?: return null, text("net"), text("rule"),
            route, text("group"), text("node"), map["ok"] as? Boolean ?: return null, text("error"), number("n")?.toInt() ?: 1,
        )
    }

    private val ROUTES = setOf("direct", "proxy", "reject")

    /** The entries of the core's answer to "routes"; `appOf` gives the package of a UID (null or "" when unknown). */
    fun fromCore(answer: Map<*, *>?, appOf: (Int) -> String?): List<Entry> = (answer?.get("entries") as? List<*>).orEmpty().mapNotNull { item ->
        val map = item as? Map<*, *> ?: return@mapNotNull null
        val uid = (map["uid"] as? Double)?.toInt() ?: -1
        entryOf(map, if (uid < 0) "" else appOf(uid).orEmpty())
    }

    fun line(e: Entry): String = Json.write(
        mapOf(
            "t" to e.t, "last" to e.last, "app" to e.app, "host" to e.host, "port" to e.port, "net" to e.net, "rule" to e.rule,
            "route" to e.route, "group" to e.group, "node" to e.node, "ok" to e.ok, "error" to e.error, "n" to e.n,
        ),
    )

    fun read(text: String): List<Entry> = text.split('\n').mapNotNull { raw ->
        val map = (try { Json.parse(raw) } catch (e: JsonException) { null }) as? Map<*, *> ?: return@mapNotNull null
        entryOf(map, map["app"] as? String ?: "")
    }

    private fun key(e: Entry) = listOf(e.app, e.host, e.port, e.net, e.rule, e.group, e.node, e.ok, e.error).joinToString("\u0000")

    /** `add` (oldest first) put into `kept` (oldest first): the same app, host and route within [WINDOW_MS] of the last one is one entry with a count. */
    fun merged(kept: List<Entry>, add: List<Entry>): List<Entry> {
        val out = ArrayList(kept)
        val index = HashMap<String, Int>()
        out.forEachIndexed { at, e -> index[key(e)] = at }
        for (e in add) {
            val at = index[key(e)]
            if (at != null && e.t - out[at].last <= WINDOW_MS) {
                out[at] = out[at].copy(last = maxOf(out[at].last, e.last), n = out[at].n + e.n)
            } else {
                index[key(e)] = out.size
                out.add(e)
            }
        }
        return out
    }

    /** Without what is older than [KEEP_MS], and at most [MAX_ENTRIES], the newest. */
    fun trimmed(list: List<Entry>, now: Long): List<Entry> = list.filter { now - it.last <= KEEP_MS }.takeLast(MAX_ENTRIES)

    /** Newest first; `text` matches the host, the app's package or its label. */
    fun filtered(list: List<Entry>, filter: Filter, text: String, label: (String) -> String = { it }): List<Entry> {
        val needle = text.trim().lowercase()
        return list.asReversed().filter { e ->
            when (filter) {
                Filter.ALL -> true
                Filter.FAILED -> !e.ok
                Filter.DIRECT -> e.route == "direct"
                Filter.PROXIED -> e.route == "proxy"
            } && (needle.isEmpty() || e.host.contains(needle) || e.app.lowercase().contains(needle) || label(e.app).lowercase().contains(needle))
        }.sortedByDescending { it.last }
    }

    /** "DIRECT", "REJECT" or "Group[Node]". */
    fun routeText(e: Entry): String = when (e.route) {
        "direct" -> "DIRECT"
        "reject" -> "REJECT"
        else -> if (e.group.isEmpty()) e.node else if (e.node.isEmpty()) e.group else "${e.group}[${e.node}]"
    }

    private fun iso(ms: Long): String = java.time.Instant.ofEpochMilli(ms).toString()

    /** The body of one upload (`POST /api/android-app/vpn-log/routes`). */
    fun uploadBody(entries: List<Entry>): String = Json.write(
        mapOf(
            "routes" to entries.map { e ->
                mapOf(
                    "t" to iso(e.t), "last" to iso(e.last), "app" to e.app, "host" to e.host, "port" to e.port, "net" to e.net, "rule" to e.rule,
                    "route" to e.route, "group" to e.group, "node" to e.node, "ok" to e.ok, "error" to e.error, "n" to e.n,
                )
            },
        ),
    )

    /** The text of Copy: the rows as they are shown, one a line. */
    fun copyText(list: List<Entry>, time: (Long) -> String): String = list.joinToString("\n") { e ->
        "${time(e.last)}  ${e.app.ifEmpty { "unknown" }}  ${e.host}:${e.port}/${e.net}  ${e.rule.ifEmpty { "-" }} -> ${routeText(e)}  ${if (e.ok) "ok" else "FAILED (${e.error})"}${if (e.n > 1) "  x${e.n}" else ""}"
    }
}
