package local.tagent.android.core

import java.net.URI

/**
 * The VPN subscription as the app edits it ("The subscription in the app" in docs/design/android-vpn.md): the engine keeps it, shared by every linked engine; the
 * app reads it whole and saves it through `/api/android-app/vpn-config` (routes/vpn.js createVpnAppConfigRouter). The address carries the provider's key: it is
 * shown masked unless the person reveals it, and never logged or put in a notification.
 */
object Subscription {
    /** The same limit as the engine's check (services/vpn.js `checkUrl`). */
    const val MAX_CHARS = 2048

    /** The update intervals the engine accepts (services/vpn.js `UPDATE_HOURS`, the authority; test/vpn.test.js checks both lists agree), in the order of the choice (0 = manual only). */
    val HOURS: List<Int> = listOf(1, 6, 12, 24, 48, 0)

    /** The interval of a person who never chose one (services/vpn.js `DEFAULT_HOURS`); the engine's answer always carries the interval in effect. */
    const val DEFAULT_HOURS = 1

    private const val BULLETS = "••••••••"

    fun configUrl(base: String): String = base.trimEnd('/') + "/api/android-app/vpn-config"
    fun tokenUrl(base: String): String = configUrl(base) + "/token"
    fun refreshUrl(base: String): String = configUrl(base) + "/refresh"

    /** The address another Clash app subscribes to (this engine's profile route with the token). */
    fun profileAddress(base: String, token: String): String = base.trimEnd('/') + "/api/android-app/vpn-profile?token=" + token

    enum class Problem { EMPTY, TOO_LONG, SPACES, NOT_URL, SCHEME }

    sealed class Check {
        data class Ok(val url: String) : Check()
        data class Bad(val problem: Problem) : Check()
    }

    /** The checks of the engine, done before sending: http or https, a host, no spaces, at most [MAX_CHARS]. The engine checks again and has the last word. */
    fun check(text: String): Check {
        val value = text.trim()
        if (value.isEmpty()) return Check.Bad(Problem.EMPTY)
        if (value.length > MAX_CHARS) return Check.Bad(Problem.TOO_LONG)
        if (value.any { it.code <= 0x20 || it.code == 0x7f }) return Check.Bad(Problem.SPACES)
        val uri = try {
            URI(value)
        } catch (e: Exception) {
            return Check.Bad(Problem.NOT_URL)
        }
        val scheme = uri.scheme?.lowercase() ?: return Check.Bad(Problem.NOT_URL)
        if (scheme != "http" && scheme != "https") return Check.Bad(Problem.SCHEME)
        if (uri.host.isNullOrEmpty()) return Check.Bad(Problem.NOT_URL)
        return Check.Ok(value)
    }

    /**
     * The address as the screen shows it until the person reveals it: the scheme and the host (with the port), then bullets and the last 4 characters, like the
     * engine's hint. Never the path, the query or a user name. "" for no address.
     */
    fun mask(url: String): String {
        if (url.isEmpty()) return ""
        val tail = if (url.length > 12) url.takeLast(4) else ""
        val head = try {
            val uri = URI(url)
            val host = uri.host
            if (uri.scheme == null || host.isNullOrEmpty()) null else uri.scheme + "://" + host + (if (uri.port >= 0) ":" + uri.port else "") + "/"
        } catch (e: Exception) {
            null
        }
        return (head ?: "") + BULLETS + tail
    }

    /**
     * One change of the profile's content that the engine kept (services/vpn.js `summarizeChange`, "What changed" in docs/design/android-vpn.md): [sections] are
     * the changed ones (`proxies`, `proxy-groups`, `rules`, `proxy-providers`, `rule-providers`) and, when the proxies changed, only counts of them: never a name,
     * a server or a key.
     */
    /** [quiet]: only the servers of proxies moved, under the same parent domain: the engine did not send an event for it. */
    data class Change(val atMs: Long, val sections: List<String>, val proxies: ProxyChange?, val quiet: Boolean = false)

    /** The counts of a change of the proxies; [namesOnly]: every proxy kept its server and keys and only the names moved; [reordered]: the same proxies in another order. */
    data class ProxyChange(val added: Int, val removed: Int, val changed: Int, val renamed: Int, val namesOnly: Boolean, val reordered: Boolean)

    /** The engine keeps the last 20 (services/vpn.js `CHANGES_KEPT`); the screen shows the newest few. */
    const val MAX_CHANGES = 20

    /** What the engine answers (GET, PUT, refresh, DELETE /token). */
    data class View(
        val hasSubscription: Boolean,
        val url: String,
        val hint: String,
        val updateHours: Int,
        val updatedAtMs: Long?,
        val proxies: Int,
        val groups: Int,
        val error: String?,
        val tokenMade: Boolean,
        val tokenCreatedMs: Long?,
        /** The changes of the content of the engine's copy, oldest first (empty with an older engine, which does not keep them). */
        val changes: List<Change> = emptyList(),
    )

    private fun number(value: Any?): Long? = (value as? Double)?.takeIf { !it.isNaN() && it >= 0 }?.toLong()

    private fun count(value: Any?): Int = number(value)?.coerceAtMost(Int.MAX_VALUE.toLong())?.toInt() ?: 0

    private fun parseChange(value: Any?): Change? {
        val map = value as? Map<*, *> ?: return null
        val at = number(map["at"]) ?: return null
        val sections = (map["sections"] as? List<*>)?.filterIsInstance<String>()?.filter { it in SECTIONS } ?: emptyList()
        val proxies = (map["proxies"] as? Map<*, *>)?.let {
            ProxyChange(count(it["added"]), count(it["removed"]), count(it["changed"]), count(it["renamed"]), it["names_only"] == true, it["reordered"] == true)
        }
        return Change(at, sections, proxies, map["quiet"] == true)
    }

    /** The sections of a profile that decide what the VPN does (services/vpn.js `CONTENT_SECTIONS`). */
    val SECTIONS = listOf("proxies", "proxy-groups", "rules", "proxy-providers", "rule-providers")

    fun parseView(text: String): View? {
        val map = try {
            Json.parse(text) as? Map<*, *>
        } catch (e: JsonException) {
            null
        } ?: return null
        val has = map["has_subscription"] as? Boolean ?: return null
        val profile = map["profile"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val token = map["token"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val hours = number(map["update_hours"])?.toInt()?.takeIf { it in HOURS } ?: DEFAULT_HOURS
        return View(
            hasSubscription = has,
            url = (map["subscription_url"] as? String).orEmpty().take(MAX_CHARS),
            hint = (map["subscription_hint"] as? String).orEmpty().take(MAX_CHARS),
            updateHours = hours,
            updatedAtMs = number(profile["updated_at"]),
            proxies = number(profile["proxies"])?.toInt() ?: 0,
            groups = (profile["groups"] as? List<*>)?.size ?: 0,
            error = (profile["error"] as? String)?.take(300),
            tokenMade = token["has_token"] == true,
            tokenCreatedMs = number(token["created_at"]),
            changes = (profile["changes"] as? List<*>)?.mapNotNull { parseChange(it) }?.takeLast(MAX_CHANGES) ?: emptyList(),
        )
    }

    /** The body of a save: the address (when given; "" removes the subscription) and the interval (when given). */
    fun saveBody(url: String?, hours: Int?): String {
        val body = LinkedHashMap<String, Any?>()
        if (url != null) body["subscription_url"] = url
        if (hours != null) body["update_hours"] = hours
        return Json.write(body)
    }

    /** The token of POST /token, or null for anything else. */
    fun tokenOf(text: String): String? {
        val map = try {
            Json.parse(text) as? Map<*, *>
        } catch (e: JsonException) {
            null
        }
        return (map?.get("token") as? String)?.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }
    }

    /** The engine's reason for a refusal (`message` of `{ error, message }`), cut to one line, or null. */
    fun errorMessage(text: String): String? {
        val map = try {
            Json.parse(text) as? Map<*, *>
        } catch (e: JsonException) {
            null
        }
        return (map?.get("message") as? String)?.replace('\n', ' ')?.trim()?.take(300)?.takeIf { it.isNotEmpty() }
    }
}
