package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings

class EngineNodesTest {
    private val minute = 60_000L

    @Suppress("UNCHECKED_CAST")
    private fun parse(text: String): Map<String, Any?> = Load(LoadSettings.builder().build()).loadFromString(text) as Map<String, Any?>

    // ---- What the engine answers ----

    @Test
    fun theChoicesOfTheRouteAndThePollAreReadStrictly() {
        val choices = EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{"Auto":"HK 01","Backup":"JP 02","bad":3,"":"x"},"at":"2026-12-10T00:00:00Z","tested_ago_s":120}""")!!
        assertTrue(choices.enabled && choices.testing)
        assertEquals(mapOf("Auto" to "HK 01", "Backup" to "JP 02"), choices.groups)
        assertEquals(120L, choices.testedAgoS)
        assertEquals(null, EngineNodes.parseChoices("""{"enabled":true,"testing":false,"groups":{},"at":null,"tested_ago_s":null}""")!!.testedAgoS)
        for (bad in listOf(null, "", "[]", "not json", """{"testing":true}""", """{"enabled":"yes","testing":true}""")) assertNull(bad, EngineNodes.parseChoices(bad))
        assertEquals(EngineNodes.PollInfo(true, 30), EngineNodes.parsePollInfo(mapOf("testing" to true, "tested_ago_s" to 30L)))
        assertEquals(EngineNodes.PollInfo(false, null), EngineNodes.parsePollInfo(mapOf("testing" to false, "tested_ago_s" to -1L)))
        assertNull(EngineNodes.parsePollInfo(null))
        assertNull(EngineNodes.parsePollInfo(mapOf("tested_ago_s" to 3L)))
        val many = (1..300).associate { "g$it" to "p$it" }
        assertEquals(200, EngineNodes.groupsOf(many).size)
        assertEquals(emptyMap<String, String>(), EngineNodes.groupsOf(mapOf("g" to "x".repeat(201))))
    }

    @Test
    fun aPollOfAnEngineThatTestsCarriesItsVpnPart() {
        val answer = Notices.parse("""{"seq":5,"notices":[],"events":[],"vpn":{"testing":true,"tested_ago_s":42}}""") as PollAnswer.Notices
        assertEquals(EngineNodes.PollInfo(true, 42), answer.vpn)
        assertNull("an older engine", (Notices.parse("""{"seq":5,"notices":[]}""") as PollAnswer.Notices).vpn)
    }

    // ---- When the phone uses the engine's tests ----

    @Test
    fun theEnginesTestsAreUsedOnlyWhenItSaysItTestsAndTheLiveConnectionRuns() {
        val now = 100 * minute
        val testing = EngineNodes.Choices(enabled = true, testing = true, groups = emptyMap(), testedAgoS = null)
        assertTrue(EngineNodes.useEngine(true, testing, true, null, now))
        assertFalse("no live connection: the engine never hears the VPN is on", EngineNodes.useEngine(false, testing, true, now, now))
        assertFalse("the switch is off", EngineNodes.useEngine(true, testing.copy(enabled = false), true, now, now))
        assertFalse("no core on the engine's system", EngineNodes.useEngine(true, testing.copy(testing = false), true, now, now))
        assertFalse("an older engine answers 404", EngineNodes.useEngine(true, null, true, now, now))
        assertTrue("no answer, but current a moment ago", EngineNodes.useEngine(true, null, false, now - 29 * minute, now))
        assertFalse("no answer, and quiet for 30 min", EngineNodes.useEngine(true, null, false, now - 30 * minute, now))
        assertFalse("no answer and never heard", EngineNodes.useEngine(true, null, false, null, now))
        assertEquals(now - 120_000, EngineNodes.testedAt(true, 120, now))
        assertNull(EngineNodes.testedAt(false, 120, now))
        assertNull(EngineNodes.testedAt(true, null, now))
    }

    @Test
    fun thePhoneTestsItselfOnlyAfterThirtyQuietMinutesAndAtMostEveryThirty() {
        val start = 1_000 * minute
        assertFalse("not in a run that uses the engine", EngineNodes.ownRoundDue(false, null, start, null, start + 120 * minute))
        assertFalse("the start counts as current", EngineNodes.ownRoundDue(true, null, start, null, start + 29 * minute))
        assertTrue(EngineNodes.ownRoundDue(true, null, start, null, start + 30 * minute))
        assertFalse("the engine tested 10 min ago", EngineNodes.ownRoundDue(true, start + 50 * minute, start, null, start + 60 * minute))
        assertTrue(EngineNodes.ownRoundDue(true, start + 10 * minute, start, null, start + 45 * minute))
        assertFalse("one round 20 min ago", EngineNodes.ownRoundDue(true, start, start, start + 40 * minute, start + 60 * minute))
        assertTrue(EngineNodes.ownRoundDue(true, start, start, start + 40 * minute, start + 70 * minute))
        assertTrue(EngineNodes.fresh(start, start + 29 * minute))
        assertFalse(EngineNodes.fresh(start, start + 30 * minute))
        assertFalse(EngineNodes.fresh(null, start))
    }

    // ---- Pins ----

    @Test
    fun onlyUrlTestAndFallbackGroupsArePinnedAndOnlyToTheirOwnMembers() {
        val groups = MihomoApi.parseGroups(
            """{"proxies":{
              "Auto":{"type":"URLTest","now":"b","all":["a","b"]},
              "Backup":{"type":"Fallback","now":"a","all":["a","b"],"testUrl":"https://cp.example/generate_204","fixed":"a"},
              "Balance":{"type":"LoadBalance","now":"a","all":["a","b"]},
              "Proxy":{"type":"Selector","now":"Auto","all":["Auto","Backup"]},
              "a":{"type":"Http"},"b":{"type":"Http"}}}""",
        )
        val choices = mapOf("Auto" to "a", "Backup" to "gone", "Balance" to "b", "Proxy" to "Backup", "Missing" to "a")
        assertEquals(listOf("Auto" to "a"), EngineNodes.pins(choices, groups))
        assertEquals(listOf("Auto", "Backup"), EngineNodes.unpins(groups).sorted())
        val backup = groups.first { it.name == "Backup" }
        assertEquals("https://cp.example/generate_204", backup.testUrl)
        assertEquals("a", backup.fixed)
        assertNull(groups.first { it.name == "Auto" }.fixed)
        assertEquals("/group/Auto/delay?timeout=${MihomoApi.DELAY_TIMEOUT_MS}&url=https%3A%2F%2Fcp.example%2Fgenerate_204", MihomoApi.groupDelayPath("Auto", "https://cp.example/generate_204"))
    }

    // ---- The config of a run that uses the engine's tests ----

    private val profile = """
        proxies:
          - { name: a, type: http, server: 192.0.2.1, port: 8080 }
          - { name: b, type: http, server: 192.0.2.2, port: 8080 }
        proxy-providers:
          sub: { type: http, url: "https://sub.example/x", health-check: { enable: true, url: "https://cp.example/204", interval: 600 } }
          lb: { type: http, url: "https://sub.example/y", health-check: { enable: true, interval: 300 } }
          quiet: { type: http, url: "https://sub.example/z", health-check: { enable: false, interval: 300 } }
        proxy-groups:
          - { name: Auto, type: url-test, proxies: [a, b], url: "https://cp.example/204" }
          - { name: Backup, type: fallback, proxies: [a, b], interval: 120 }
          - { name: FromSub, type: url-test, use: [sub] }
          - { name: FromSubOwn, type: url-test, use: [sub], interval: 900 }
          - { name: Balance, type: load-balance, use: [lb], interval: 300 }
          - { name: Proxy, type: select, proxies: [Auto, Backup, Balance] }
        rules:
          - MATCH,Proxy
    """.trimIndent()

    @Suppress("UNCHECKED_CAST")
    @Test
    fun aRunThatUsesTheEngineTurnsThePeriodicChecksOffButKeepsLoadBalance() {
        val options = VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule")
        val off = parse(VpnConfig.build(profile, VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule", engineTests = true)))
        val groups = (off["proxy-groups"] as List<Map<String, Any?>>).associateBy { it["name"] }
        val never = EngineNodes.NO_PERIODIC_CHECK_S
        assertEquals("lists proxies: mihomo would check every 300 s", never, groups["Auto"]!!["interval"])
        assertEquals(never, groups["Backup"]!!["interval"])
        assertNull("uses a provider only, no interval: the provider's own check decides", groups["FromSub"]!!["interval"])
        assertEquals(never, groups["FromSubOwn"]!!["interval"])
        assertEquals("load-balance stays with the phone", 300, groups["Balance"]!!["interval"])
        assertNull(groups["Proxy"]!!["interval"])
        val providers = off["proxy-providers"] as Map<String, Map<String, Any?>>
        assertEquals(never, (providers["sub"]!!["health-check"] as Map<String, Any?>)["interval"])
        assertEquals("used by load-balance", 300, (providers["lb"]!!["health-check"] as Map<String, Any?>)["interval"])
        assertEquals("a check that is off stays as it is", 300, (providers["quiet"]!!["health-check"] as Map<String, Any?>)["interval"])

        val usual = parse(VpnConfig.build(profile, options))
        val usualGroups = (usual["proxy-groups"] as List<Map<String, Any?>>).associateBy { it["name"] }
        assertNull("without the engine nothing changes", usualGroups["Auto"]!!["interval"])
        assertEquals(120, usualGroups["Backup"]!!["interval"])
    }

    // ---- The VPN screen ----

    @Test
    fun theScreenSaysWhatTheEngineAndThePhoneDo() {
        val status = EngineNodes.parseStatus(
            """{"enabled":true,"serves_apps":true,"supported":true,"has_profile":true,"core":{"state":"ready","version":"1.19.34"},"twin":"running",
               "phone_vpn_on":true,"error":null,"nodes":{"enabled":true,"testing":true,"groups":{"Auto":"HK 01","Backup":"JP 02","Video":"US 03"},"tested_ago_s":130}}""",
        )!!
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.READY_RUNNING, "1.19.34"), EngineNodes.coreLine(status))
        assertEquals(EngineNodes.Tested(130_000, EngineNodes.Choice("Auto", "HK 01", 2)), EngineNodes.tested(status.testedAgoS, status.groups))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.MINUTES, 2), EngineNodes.ago(130_000))
        assertNull(EngineNodes.tested(null, status.groups))
        assertNull(EngineNodes.tested(130, emptyMap()))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.DOWNLOADING, "40"), EngineNodes.coreLine(status.copy(coreState = "downloading", percent = 40)))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.FAILED, "the checksum did not match"), EngineNodes.coreLine(status.copy(coreState = "failed", coreError = "the checksum did not match")))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.FAILED, null), EngineNodes.coreLine(status.copy(coreState = "failed", coreError = null)))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.UNSUPPORTED), EngineNodes.coreLine(status.copy(supported = false)))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.OFF), EngineNodes.coreLine(status.copy(enabled = false)))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.READY, "1.19.34"), EngineNodes.coreLine(status.copy(twin = "off")))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.FAILED, "boom"), EngineNodes.coreLine(status.copy(twin = "off", error = "boom")))
        assertEquals(EngineNodes.CoreLine(EngineNodes.CoreState.NOT_DOWNLOADED), EngineNodes.coreLine(status.copy(coreState = "missing")))
        assertNull(EngineNodes.parseStatus("""{"enabled":true}"""))
        assertFalse(EngineNodes.hostProxy(status))
        val proxied = EngineNodes.parseStatus("""{"enabled":true,"supported":true,"core":{"state":"ready"},"host_proxy":{"detected":true,"kinds":["tun"]}}""")!!
        assertTrue(EngineNodes.hostProxy(proxied))
        assertFalse("the switch is off", EngineNodes.hostProxy(proxied.copy(enabled = false)))
        val start = 1_000 * minute
        assertNull(EngineNodes.phoneLine(false, false, null, start, true, start))
        assertEquals(EngineNodes.PhoneLine.STARTING_POINT, EngineNodes.phoneLine(true, true, start, start, true, start + minute))
        assertEquals(EngineNodes.PhoneLine.STALE, EngineNodes.phoneLine(true, true, start, start, true, start + 31 * minute))
        assertEquals(EngineNodes.PhoneLine.SWITCH_OFF, EngineNodes.phoneLine(true, false, null, start, false, start))
        assertEquals(EngineNodes.PhoneLine.NOT_ASKED, EngineNodes.phoneLine(true, false, null, start, true, start))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.NOW, 0), EngineNodes.ago(30_000))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.HOURS, 3), EngineNodes.ago(3 * 60 * minute + 5))
        assertNull(EngineNodes.choice(emptyMap()))
        assertEquals(EngineNodes.Choice("Auto", "a", 0), EngineNodes.choice(mapOf("Auto" to "a")))
    }
}
