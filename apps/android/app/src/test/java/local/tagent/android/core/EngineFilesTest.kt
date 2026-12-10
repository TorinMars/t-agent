package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings
import java.security.MessageDigest

class EngineFilesTest {
    private val a = "a".repeat(64)
    private val b = "b".repeat(64)
    private fun sha(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    @Suppress("UNCHECKED_CAST")
    private fun parse(text: String): MutableMap<Any?, Any?> = Load(LoadSettings.builder().build()).loadFromString(text) as MutableMap<Any?, Any?>

    @Test
    fun theListIsReadStrictlyAndNothingLeavesTheCoresFolder() {
        val list = EngineFiles.parseList(
            """{"files":[
              {"name":"providers/sub.yaml","kind":"proxy-provider","key":"sub","sha256":"$a","size":12,"source":"$b"},
              {"name":"geoip.metadb","kind":"geo","key":"geoip.metadb","sha256":"$b","size":5000000},
              {"name":"../evil","kind":"geo","key":"x","sha256":"$a","size":1},
              {"name":"a/./b","kind":"geo","key":"x","sha256":"$a","size":1},
              {"name":"/etc/passwd","kind":"geo","key":"x","sha256":"$a","size":1},
              {"name":"x","kind":"script","key":"x","sha256":"$a","size":1},
              {"name":"x","kind":"geo","key":"x","sha256":"ABC","size":1}
            ]}""",
        )!!
        assertEquals(listOf("providers/sub.yaml", "geoip.metadb"), list.map { it.name })
        assertEquals("engine/providers/sub.yaml", list[0].localName)
        assertEquals("geoip.metadb", list[1].localName)
        assertEquals(b, list[0].source)
        assertNull(list[1].source)
        assertNull(EngineFiles.parseList("""{"error":"NOT_FOUND"}"""))
        assertNull(EngineFiles.parseList(null))
    }

    @Test
    fun smallFilesComeOnAnyNetworkLargeOnesOnWifiUnlessMissingAndNeeded() {
        val small = EngineFiles.Entry("rules/x", "rule-provider", "ads", a, 4000, null)
        val large = EngineFiles.Entry("geoip.metadb", "geo", "geoip.metadb", a, 5_000_000, null)
        assertEquals(EngineFiles.Decision.HAVE, EngineFiles.decide(small, a, false, true))
        assertEquals(EngineFiles.Decision.FETCH, EngineFiles.decide(small, b, false, true))
        assertEquals(EngineFiles.Decision.SKIP, EngineFiles.decide(small, null, true, false))
        assertEquals(EngineFiles.Decision.WAIT_UNMETERED, EngineFiles.decide(large, b, false, true))
        assertEquals(EngineFiles.Decision.FETCH, EngineFiles.decide(large, b, true, true))
        assertEquals("missing and needed: fetched now", EngineFiles.Decision.FETCH, EngineFiles.decide(large, null, false, true))
        assertEquals("Files from the engine: 5 (2 waiting for Wi-Fi)", EngineFiles.statusLine(5, 2))
        assertEquals("Files from the engine: 3", EngineFiles.statusLine(3, 0))
        assertNull(EngineFiles.statusLine(0, 0))
    }

    private val profile = """
        geo-auto-update: true
        proxy-providers:
          sub: { type: http, url: "https://sub.example/nodes", path: ./providers/sub.yaml, interval: 3600, health-check: { enable: true, url: "https://cp.example/204", interval: 600 } }
          other: { type: http, url: "https://sub.example/other", interval: 3600 }
          mine: { type: file, path: ./mine.yaml }
        rule-providers:
          ads: { type: http, behavior: domain, url: "https://rules.example/ads.yaml", interval: 86400 }
        rules:
          - GEOIP,CN,DIRECT
          - MATCH,DIRECT
    """.trimIndent()

    @Test
    fun whatTheProfileNeeds() {
        val root = parse(profile)
        assertTrue(EngineFiles.needed(EngineFiles.Entry("providers/sub.yaml", "proxy-provider", "sub", a, 1, null), root, profile))
        assertFalse("a file provider", EngineFiles.needed(EngineFiles.Entry("mine.yaml", "proxy-provider", "mine", a, 1, null), root, profile))
        assertFalse("not in the profile", EngineFiles.needed(EngineFiles.Entry("x", "rule-provider", "gone", a, 1, null), root, profile))
        assertTrue("a GEOIP rule", EngineFiles.needed(EngineFiles.Entry("geoip.metadb", "geo", "geoip.metadb", a, 1, null), root, profile))
        assertFalse(EngineFiles.needed(EngineFiles.Entry("geoip.metadb", "geo", "geoip.metadb", a, 1, null), root, "rules:\n  - MATCH,DIRECT\n"))
    }

    @Suppress("UNCHECKED_CAST")
    @Test
    fun aMirroredHttpProviderBecomesAFileProviderOfTheSameSource() {
        val mirrored = mapOf(
            "proxy-provider/sub" to ("engine/providers/sub.yaml" to sha("https://sub.example/nodes")),
            "proxy-provider/other" to ("engine/proxies/abc" to sha("https://sub.example/changed")),
            "rule-provider/ads" to ("engine/rules/def" to null),
        )
        val root = parse(profile)
        val done = EngineFiles.rewrite(root, mirrored, true, ::sha)
        assertEquals(setOf("proxy-provider/sub", "rule-provider/ads"), done)
        val providers = root["proxy-providers"] as Map<String, Map<String, Any?>>
        assertEquals("file", providers["sub"]!!["type"])
        assertEquals("./engine/providers/sub.yaml", providers["sub"]!!["path"])
        assertNull(providers["sub"]!!["url"])
        assertNull(providers["sub"]!!["interval"])
        assertEquals("the health check stays", true, (providers["sub"]!!["health-check"] as Map<String, Any?>)["enable"])
        assertEquals("another url: not the same provider", "http", providers["other"]!!["type"])
        assertEquals("./engine/rules/def", ((root["rule-providers"] as Map<String, Map<String, Any?>>)["ads"]!!)["path"])
        assertEquals(false, root["geo-auto-update"])

        val options = VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule", engineFiles = mirrored, engineGeo = false)
        val built = parse(VpnConfig.build(profile, options))
        assertEquals("file", ((built["proxy-providers"] as Map<String, Map<String, Any?>>)["sub"]!!)["type"])
        assertEquals("without the geo files the profile's own setting stays", true, built["geo-auto-update"])
    }
}
