package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MihomoApiTest {
    private val proxies = """
        {"proxies":{
          "DIRECT":{"type":"Direct","history":[]},
          "node one":{"type":"Shadowsocks","history":[{"time":"t","delay":120},{"time":"t","delay":88}]},
          "dead":{"type":"Shadowsocks","history":[{"time":"t","delay":0}]},
          "Auto":{"type":"Selector","now":"node one","all":["node one","dead","DIRECT"]},
          "Fast":{"type":"URLTest","now":"dead","all":["node one","dead"]},
          "Rule":{"type":"Selector","now":"Auto","all":["Auto","Fast"]},
          "REJECT":{"type":"Reject"},
          "GLOBAL":{"type":"Selector","now":"Rule","all":["Fast","Rule","Auto","DIRECT"]}
        }}
    """.trimIndent()

    @Test
    fun groupsFollowTheOrderOfGlobalAndGlobalIsLast() {
        val groups = MihomoApi.parseGroups(proxies)
        assertEquals(listOf("Fast", "Rule", "Auto", "GLOBAL"), groups.map { it.name })
    }

    @Test
    fun aGroupHasItsChosenProxyAndLastDelays() {
        val auto = MihomoApi.parseGroups(proxies).first { it.name == "Auto" }
        assertEquals("node one", auto.now)
        assertTrue(auto.selectable)
        assertEquals(listOf("node one", "dead", "DIRECT"), auto.proxies.map { it.name })
        assertEquals(88, auto.proxies[0].delayMs)
        assertNull(auto.proxies[1].delayMs)
        assertNull(auto.proxies[2].delayMs)
        assertEquals("Direct", auto.proxies[2].type)
        assertEquals(false, MihomoApi.parseGroups(proxies).first { it.name == "Fast" }.selectable)
    }

    @Test
    fun theReloadIsAPutOfTheConfigAsPayloadWithoutRecreatingTheListeners() {
        assertEquals("/configs?force=false", MihomoApi.reloadPath())
        val body = Json.parse(MihomoApi.reloadBody("proxies:\n  - { name: \"a b\", type: direct }\n")) as Map<*, *>
        assertEquals(setOf("payload"), body.keys)
        assertEquals("proxies:\n  - { name: \"a b\", type: direct }\n", body["payload"])
    }

    @Test
    fun brokenAnswersGiveNothing() {
        for (bad in listOf("", "x", "[]", "{}", """{"proxies":5}""")) assertEquals(emptyList<MihomoApi.Group>(), MihomoApi.parseGroups(bad))
    }

    @Test
    fun delayAnswers() {
        assertEquals(231, MihomoApi.parseDelay("""{"delay":231}"""))
        assertNull(MihomoApi.parseDelay("""{"message":"An error occurred in the delay test"}"""))
        assertNull(MihomoApi.parseDelay("nope"))
        assertNull(MihomoApi.parseDelay("""{"delay":0}"""))
    }

    @Test
    fun trafficLines() {
        val now = MihomoApi.parseTraffic("""{"up":1200,"down":5000,"upTotal":99000,"downTotal":7340032}""")!!
        assertEquals(1200L, now.up)
        assertEquals(5000L, now.down)
        assertEquals(99000L, now.upTotal)
        assertEquals(7340032L, now.downTotal)
        val older = MihomoApi.parseTraffic("""{"up":1,"down":2}""")!!
        assertEquals(0L, older.upTotal)
        assertNull(MihomoApi.parseTraffic("""{"down":5000}"""))
        assertNull(MihomoApi.parseTraffic("x"))
        assertNull(MihomoApi.parseTraffic(""))
    }

    @Test
    fun byteTexts() {
        assertEquals("0 B", MihomoApi.bytes(0))
        assertEquals("1023 B", MihomoApi.bytes(1023))
        assertEquals("1.0 KB", MihomoApi.bytes(1024))
        assertEquals("1.5 MB", MihomoApi.bytes(1_572_864))
        assertEquals("120 KB", MihomoApi.bytes(120 * 1024))
        assertEquals("2.0 GB/s", MihomoApi.perSecond(2L * 1024 * 1024 * 1024))
    }

    @Test
    fun pathsEncodeNamesWithSpacesSlashesAndNonAscii() {
        assertEquals("/proxies/node%20one", MihomoApi.selectPath("node one"))
        assertEquals("/proxies/a%2Fb", MihomoApi.selectPath("a/b"))
        assertTrue(MihomoApi.groupDelayPath("Auto").startsWith("/group/Auto/delay?"))
        assertEquals("http://127.0.0.1:9091", MihomoApi.base(9091))
    }

    @Test
    fun bodies() {
        assertEquals("""{"mode":"global"}""", MihomoApi.modeBody("global"))
        assertEquals("""{"name":"a \"b\""}""", MihomoApi.selectBody("a \"b\""))
    }

    @Test
    fun theAutomaticGroupsAreTheOnesAStartUnpins() {
        val groups = listOf("URLTest", "Selector", "Fallback", "LoadBalance").map { MihomoApi.Group(it, it, null, emptyList()) }
        assertEquals(listOf("URLTest", "Fallback"), MihomoApi.automaticGroups(groups))
    }
}
