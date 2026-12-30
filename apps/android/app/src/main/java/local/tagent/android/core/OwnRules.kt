package local.tagent.android.core

/**
 * The person's own routing rules on the phone ("Own rules" in docs/design/android-vpn.md): what a connection's host can become a rule for, and the list the
 * engine answers. The engine checks and keeps them; a copy of its [SHARED] endings lives here (test/vpn-rules-phone.test.js keeps both the same).
 */
object OwnRules {
    /** Endings under which anybody can have a name: never a whole-domain rule. */
    val SHARED: Set<String> = setOf(
        "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn", "com.hk", "org.hk",
        "net.hk", "com.tw", "org.tw", "co.jp", "ne.jp", "or.jp", "ac.jp", "co.kr",
        "or.kr", "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "com.au", "net.au",
        "org.au", "co.nz", "com.sg", "com.my", "co.in", "net.in", "org.in", "com.br",
        "com.mx", "com.tr", "co.id", "co.th", "in.th", "com.vn", "co.za", "com.ar",
        "aliyuncs.com", "alicdn.com", "amazonaws.com", "cloudfront.net", "github.io", "githubusercontent.com", "gitlab.io", "pages.dev",
        "workers.dev", "vercel.app", "netlify.app", "herokuapp.com", "appspot.com", "web.app", "firebaseapp.com", "azurewebsites.net",
        "azureedge.net", "blob.core.windows.net", "akamaized.net", "akamai.net", "akamaiedge.net", "edgekey.net", "edgesuite.net", "fastly.net",
        "cloudflare.net", "myqcloud.com", "qcloudcdn.com", "volces.com", "ksyuncs.com", "bcebos.com", "myhuaweicloud.com", "elasticbeanstalk.com",
        "duckdns.org",
    )

    enum class Kind(val type: String) { HOST("host"), SUFFIX("suffix"), IP("ip") }

    data class Match(val kind: Kind, val value: String)

    data class Rule(val id: String, val type: String, val value: String, val target: String, val applied: Boolean)

    data class View(val rules: List<Rule>, val groups: List<String>)

    private val IPV4 = Regex("""\d{1,3}(\.\d{1,3}){3}""")
    private val LABEL = Regex("[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?")

    fun isIp(host: String): Boolean = IPV4.matches(host) || host.contains(':')

    /** The whole domain of a host: the last two labels, or one more while those are shared; null when only a shared ending is left. */
    fun suffixOf(host: String): String? {
        val labels = host.lowercase().trimEnd('.').split('.')
        if (labels.size < 2 || !labels.all { LABEL.matches(it) }) return null
        for (size in 2..labels.size) {
            val candidate = labels.takeLast(size).joinToString(".")
            if (candidate !in SHARED) return candidate
        }
        return null
    }

    /** What a rule made from a connection to `host` can match: the address, or this host and (when there is one) its whole domain. */
    fun matches(host: String): List<Match> {
        if (isIp(host)) return listOf(Match(Kind.IP, host))
        val clean = host.lowercase().trimEnd('.')
        return listOfNotNull(Match(Kind.HOST, clean), suffixOf(clean)?.let { Match(Kind.SUFFIX, it) })
    }

    /** The answer of `.../vpn-config/rules`, or null when it is not one. */
    fun parse(text: String): View? {
        val map = (try { Json.parse(text) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val rules = map["rules"] as? List<*> ?: return null
        return View(
            rules.mapNotNull { item ->
                val rule = item as? Map<*, *> ?: return@mapNotNull null
                Rule(
                    rule["id"] as? String ?: return@mapNotNull null, rule["type"] as? String ?: return@mapNotNull null,
                    rule["value"] as? String ?: return@mapNotNull null, rule["target"] as? String ?: return@mapNotNull null, rule["applied"] as? Boolean ?: true,
                )
            },
            (map["groups"] as? List<*>).orEmpty().filterIsInstance<String>(),
        )
    }

    fun addBody(match: Match, target: String): String = Json.write(mapOf("type" to match.kind.type, "value" to match.value, "target" to target))
    fun targetBody(target: String): String = Json.write(mapOf("target" to target))
    fun rulesUrl(base: String, id: String? = null): String = base.trimEnd('/') + "/api/android-app/vpn-config/rules" + (id?.let { "/$it" } ?: "")
}
