package local.tagent.android.core

import java.net.URLEncoder

/**
 * The controller of the running core ("The controller" in docs/design/android-vpn.md): addresses, bodies and the reading of its answers, for the VPN screen (mode,
 * groups and their proxies, delay tests, traffic). The core listens on 127.0.0.1 on a port and with a secret that only the service made; the calls are in
 * VpnController.kt.
 */
object MihomoApi {
    const val DELAY_TEST_URL = "https://www.gstatic.com/generate_204"
    const val DELAY_TIMEOUT_MS = 5000
    private val GROUP_TYPES = setOf("Selector", "URLTest", "Fallback", "LoadBalance", "Relay")

    class Proxy(val name: String, val type: String, val delayMs: Int?)

    /**
     * A group of proxies: `now` is the chosen one; only a Selector can be changed by the person. `testUrl` is the group's test address (url-test, fallback,
     * load-balance); `fixed` the proxy a url-test or fallback group is pinned to, or null.
     */
    class Group(val name: String, val type: String, val now: String?, val proxies: List<Proxy>, val testUrl: String? = null, val fixed: String? = null) {
        val selectable: Boolean get() = type == "Selector"
    }

    fun encode(name: String): String = URLEncoder.encode(name, "UTF-8").replace("+", "%20")

    fun base(port: Int): String = "http://127.0.0.1:$port"
    fun versionPath(): String = "/version"
    fun proxiesPath(): String = "/proxies"
    fun trafficPath(): String = "/traffic"
    fun configsPath(): String = "/configs"

    /** `PUT /configs?force=false` with the config as `payload`: mihomo's own reload of a running core (the listeners and the controller are not recreated). Answers 204. */
    fun reloadPath(): String = "/configs?force=false"
    fun reloadBody(config: String): String = Json.write(mapOf("payload" to config))
    fun selectPath(group: String): String = "/proxies/${encode(group)}"
    fun groupDelayPath(group: String, url: String = DELAY_TEST_URL): String = "/group/${encode(group)}/delay?timeout=$DELAY_TIMEOUT_MS&url=${encode(url)}"

    fun modeBody(mode: String): String = Json.write(mapOf("mode" to mode))
    fun logLevelBody(level: String): String = Json.write(mapOf("log-level" to level))
    fun selectBody(proxy: String): String = Json.write(mapOf("name" to proxy))

    /** The groups of the answer of GET /proxies, in the order of the profile's `GLOBAL` group (the others after it); the proxy list of a group keeps its order. */
    /**
     * The name of the private network's proxy while the core carries it (MeshConfig), or null: it is the app's own and is not offered as a member of any
     * group (GLOBAL lists every proxy of the config).
     */
    @Volatile var hidden: String? = null

    fun parseGroups(text: String): List<Group> {
        val all = (((try { Json.parse(text) } catch (e: JsonException) { null }) as? Map<*, *>)?.get("proxies") as? Map<*, *>) ?: return emptyList()
        fun proxyOf(name: String): Proxy {
            val entry = all[name] as? Map<*, *>
            val history = entry?.get("history") as? List<*>
            val delay = ((history?.lastOrNull() as? Map<*, *>)?.get("delay") as? Double)?.toInt()?.takeIf { it > 0 }
            return Proxy(name, entry?.get("type") as? String ?: "", delay)
        }
        val groups = all.entries.mapNotNull { (key, value) ->
            val entry = value as? Map<*, *> ?: return@mapNotNull null
            val type = entry["type"] as? String ?: return@mapNotNull null
            val members = entry["all"] as? List<*> ?: return@mapNotNull null
            if (type !in GROUP_TYPES || key !is String) return@mapNotNull null
            Group(
                key, type, entry["now"] as? String, members.filterIsInstance<String>().filter { it != hidden }.map { proxyOf(it) },
                (entry["testUrl"] as? String)?.takeIf { it.startsWith("http://") || it.startsWith("https://") },
                (entry["fixed"] as? String)?.takeIf { it.isNotEmpty() },
            )
        }
        val order = (all["GLOBAL"] as? Map<*, *>)?.get("all") as? List<*> ?: emptyList<Any?>()
        val rank = order.filterIsInstance<String>().withIndex().associate { it.value to it.index }
        return groups.filter { it.name != "GLOBAL" }.sortedBy { rank[it.name] ?: Int.MAX_VALUE } + groups.filter { it.name == "GLOBAL" }
    }

    /**
     * The url-test and fallback groups: a start drops the pin of each (`DELETE /proxies/<group>`), because `profile.store-selected` keeps in the core's
     * cache what an older version of the app pinned.
     */
    fun automaticGroups(groups: List<Group>): List<String> = groups.filter { it.type == "URLTest" || it.type == "Fallback" }.map { it.name }

    /** The delay of a delay test (a number of milliseconds), or null when the proxy did not answer in time. */
    fun parseDelay(text: String): Int? =
        ((try { Json.parse(text) } catch (e: JsonException) { null }) as? Map<*, *>)?.get("delay")?.let { (it as? Double)?.toInt() }?.takeIf { it > 0 }

    /** One line of the stream of GET /traffic (one a second): the bytes per second now, and the totals since the core started. */
    class Traffic(val up: Long, val down: Long, val upTotal: Long, val downTotal: Long)

    fun parseTraffic(line: String): Traffic? {
        val value = (try { Json.parse(line) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val up = value["up"] as? Double ?: return null
        val down = value["down"] as? Double ?: return null
        return Traffic(up.toLong(), down.toLong(), (value["upTotal"] as? Double)?.toLong() ?: 0, (value["downTotal"] as? Double)?.toLong() ?: 0)
    }

    /** "0 B", "532 B", "1.5 KB", "12.3 MB" ... (1024 steps). */
    fun bytes(count: Long): String {
        if (count < 1024) return "$count B"
        val units = listOf("KB", "MB", "GB", "TB")
        var value = count.toDouble()
        var unit = -1
        while (value >= 1024 && unit < units.size - 1) {
            value /= 1024
            unit++
        }
        return String.format(java.util.Locale.US, if (value >= 100) "%.0f %s" else "%.1f %s", value, units[unit])
    }

    fun perSecond(count: Long): String = bytes(count) + "/s"
}
