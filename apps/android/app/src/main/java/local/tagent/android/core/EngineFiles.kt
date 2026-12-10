package local.tagent.android.core

// The phone's mirror of the files the main engine's twin core downloaded ("Files" in docs/design/vpn-engine-core.md): the http proxy providers and rule
// providers of the profile and the geo databases (`GET /api/android-app/vpn-files`, `GET /api/android-app/vpn-file?name=`). A mirrored provider becomes
// `type: file` with the mirror's path in the phone's config, so the phone's core does not download it; geo databases mirrored into the core's folder
// turn `geo-auto-update` off. The pure decisions are here; the downloads are in EngineFilesRunner.kt. No android.* import: covered by EngineFilesTest.

object EngineFiles {
    /** Files up to this size are mirrored on any network; larger ones on an unmetered network, or at once when missing and the profile needs them. */
    const val SMALL_BYTES = 1024L * 1024
    /** The folder of the mirrored provider files, inside the core's folder (mihomo accepts only paths inside it). */
    const val DIR = "engine"

    val KINDS = setOf("proxy-provider", "rule-provider", "geo")
    private val NAME = Regex("^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+){0,3}$")
    private val HEX64 = Regex("^[0-9a-f]{64}$")
    private val GEO_RULE = Regex("(?m)^\\s*-\\s*(GEOIP|GEOSITE|SRC-GEOIP|IP-ASN|SRC-IP-ASN)\\s*,", RegexOption.IGNORE_CASE)

    data class Entry(val name: String, val kind: String, val key: String, val sha256: String, val size: Long, val source: String?) {
        /** Where the phone keeps it, relative to the core's folder: geo databases where mihomo reads them, providers under [DIR]. */
        val localName: String get() = if (kind == "geo") name else "$DIR/$name"
    }

    /** The list of `vpn-files`; entries that are not well formed are left out; null for an answer that is not the list. */
    fun parseList(body: String?): List<Entry>? {
        val map = (try { Json.parse(body ?: return null) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val list = map["files"] as? List<*> ?: return null
        return list.take(200).mapNotNull { item ->
            val entry = item as? Map<*, *> ?: return@mapNotNull null
            val name = entry["name"] as? String ?: return@mapNotNull null
            val kind = entry["kind"] as? String ?: return@mapNotNull null
            val key = entry["key"] as? String ?: return@mapNotNull null
            val sha = entry["sha256"] as? String ?: return@mapNotNull null
            val size = (entry["size"] as? Number)?.toLong() ?: return@mapNotNull null
            val source = (entry["source"] as? String)?.takeIf { HEX64.matches(it) }
            if (!NAME.matches(name) || name.split('/').any { it == "." || it == ".." } || kind !in KINDS || key.isEmpty() || key.length > 200 || !HEX64.matches(sha) || size < 0) null
            else Entry(name, kind, key, sha, size, source)
        }
    }

    /** Whether the profile needs this file now: its provider is an http provider of the profile, or a geo rule uses the geo databases. */
    @Suppress("UNCHECKED_CAST")
    fun needed(entry: Entry, root: Map<Any?, Any?>, profileText: String): Boolean = when (entry.kind) {
        "geo" -> GEO_RULE.containsMatchIn(profileText)
        else -> {
            val field = if (entry.kind == "proxy-provider") "proxy-providers" else "rule-providers"
            ((root[field] as? Map<*, *>)?.get(entry.key) as? Map<*, *>)?.get("type") == "http"
        }
    }

    enum class Decision { HAVE, FETCH, WAIT_UNMETERED, SKIP }

    /** What to do with one entry: [haveSha] is the phone's copy (null when missing), [unmetered] whether an unmetered network is up. */
    fun decide(entry: Entry, haveSha: String?, unmetered: Boolean, needed: Boolean): Decision = when {
        haveSha == entry.sha256 -> Decision.HAVE
        !needed -> Decision.SKIP
        entry.size <= SMALL_BYTES || unmetered -> Decision.FETCH
        haveSha == null -> Decision.FETCH // missing and needed: the core would download it itself now anyway
        else -> Decision.WAIT_UNMETERED
    }

    /** "Files from the engine: 5 (2 waiting for Wi-Fi)"; null when the engine offers none. */
    fun statusLine(mirrored: Int, waiting: Int): String? = when {
        mirrored == 0 && waiting == 0 -> null
        waiting == 0 -> "Files from the engine: $mirrored"
        else -> "Files from the engine: $mirrored ($waiting waiting for Wi-Fi)"
    }

    /**
     * The rewrite of the phone's config for the mirrored files ([VpnConfig.Options.engineFiles]): each http provider with a verified mirror ([mirrored]:
     * `"proxy-provider/<key>"` or `"rule-provider/<key>"` to the mirror's path relative to the core's folder, and the SHA-256 of its url) becomes `type:
     * file` with that path, without its `url` and `interval`; its health check stays. When [geoMirrored] the profile's `geo-auto-update` is turned off.
     * Returns the providers rewritten, by the same keys.
     */
    @Suppress("UNCHECKED_CAST")
    fun rewrite(root: MutableMap<Any?, Any?>, mirrored: Map<String, Pair<String, String?>>, geoMirrored: Boolean, sha256: (String) -> String): Set<String> {
        val done = HashSet<String>()
        for ((kind, field) in listOf("proxy-provider" to "proxy-providers", "rule-provider" to "rule-providers")) {
            val providers = root[field] as? MutableMap<Any?, Any?> ?: continue
            for ((name, item) in providers) {
                val provider = item as? MutableMap<Any?, Any?> ?: continue
                val key = "$kind/$name"
                val (path, source) = mirrored[key] ?: continue
                val url = provider["url"] as? String ?: continue
                if (provider["type"] != "http" || (source != null && source != sha256(url))) continue
                provider["type"] = "file"
                provider["path"] = "./$path"
                provider.remove("url")
                provider.remove("interval")
                provider.remove("proxy")
                provider.remove("header")
                done += key
            }
        }
        if (geoMirrored) root["geo-auto-update"] = false
        return done
    }
}
