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
        assertEquals(EngineNodes.PollInfo(true, 30, twinStartedS = 12, roundS = 60), EngineNodes.parsePollInfo(mapOf("testing" to true, "tested_ago_s" to 30L, "twin_started_s" to 12L, "round_s" to 60L)))
        val reported = EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{},"tested_ago_s":5,"round_s":60,"twin_started_s":null}""")!!
        assertEquals(60L, reported.roundS)
        assertEquals(null, reported.twinStartedS)
        assertEquals(7200L, EngineNodes.parsePollInfo(mapOf("testing" to true, "tested_ago_s" to 1L, "profile_quiet_s" to 7200L))!!.profileQuietS)
        assertNull(EngineNodes.parsePollInfo(mapOf("testing" to true, "tested_ago_s" to 1L, "profile_quiet_s" to null))!!.profileQuietS)
        assertEquals(30000L, EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{},"tested_ago_s":5,"profile_quiet_s":30000}""")!!.profileQuietS)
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
        assertTrue("no answer, but current a moment ago", EngineNodes.useEngine(true, null, false, now - 4 * minute, now))
        assertFalse("no answer, and quiet for 5 min", EngineNodes.useEngine(true, null, false, now - 5 * minute, now))
        assertFalse("no answer and never heard", EngineNodes.useEngine(true, null, false, null, now))
        assertTrue("tested 4 min ago", EngineNodes.useEngine(true, testing.copy(testedAgoS = 4 * 60), true, null, now))
        assertFalse("the last result is 5 min old: not fresh at the start", EngineNodes.useEngine(true, testing.copy(testedAgoS = 5 * 60), true, null, now))
        assertEquals(now - 120_000, EngineNodes.testedAt(true, 120, now))
        assertNull(EngineNodes.testedAt(false, 120, now))
        assertNull(EngineNodes.testedAt(true, null, now))
    }

    @Test
    fun theFreshnessOfTheEnginesResultsIsFiveMinutes() {
        val start = 1_000 * minute
        assertTrue(EngineNodes.fresh(start, start + 4 * minute))
        assertFalse(EngineNodes.fresh(start, start + 5 * minute))
        assertFalse(EngineNodes.fresh(null, start))
    }

    @Test
    fun aStartAsksTheEngineToTestNowOnlyWhenTheResultItKnowsIsOlderThanTwoMinutes() {
        val now = 500 * minute
        assertTrue("never heard", EngineNodes.startUsesTestNow(null, now))
        assertFalse("a minute ago", EngineNodes.startUsesTestNow(now - minute, now))
        assertFalse("exactly two minutes", EngineNodes.startUsesTestNow(now - 2 * minute, now))
        assertTrue("two minutes and a second", EngineNodes.startUsesTestNow(now - 2 * minute - 1000, now))
        assertEquals("the two calls of a start fit its 5 s", 5000, EngineNodes.START_TEST_NOW_MS + EngineNodes.START_READ_MS)
        // The answer of "test now" has the shape of the plain read, so the same parser reads it; one that is still running (202) has no `enabled` and is no answer.
        assertEquals(true, EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{"Auto":"A"},"nodes":{"A":{"alive":true,"delay":50}},"fresh":true,"tested_ago_s":0}""")!!.testing)
        assertNull(EngineNodes.parseChoices("""{"running":true}"""))
    }

    // ---- Pins ----

    @Test
    fun theEnginesChoicesGoToTheGroupsTheRunMadeSelectGroupsAndOnlyToTheirOwnMembers() {
        val groups = MihomoApi.parseGroups(
            """{"proxies":{
              "Auto":{"type":"Selector","now":"b","all":["a","b"]},
              "Backup":{"type":"Selector","now":"a","all":["a","b"]},
              "Third":{"type":"Selector","now":"b","all":["DIRECT","dead","b"]},
              "Balance":{"type":"LoadBalance","now":"a","all":["a","b"]},
              "Proxy":{"type":"Selector","now":"Auto","all":["Auto","Backup"]},
              "a":{"type":"Http"},"b":{"type":"Http"},"dead":{"type":"Http"}}}""",
        )
        val engineGroups = setOf("Auto", "Backup", "Third")
        val health = SelectFailover.Health(setOf("dead"), emptyMap())
        val choices = mapOf("Auto" to "a", "Backup" to "gone", "Balance" to "b", "Proxy" to "Backup", "Missing" to "a")
        assertEquals("a choice that is no member is ignored; the first alive member for a group without a choice; a group already there gets no call", listOf("Auto" to "a"), EngineNodes.pins(choices, groups, engineGroups, health))
        assertEquals(listOf("Auto" to "a"), EngineNodes.pins(choices, groups, setOf("Auto", "Backup"), null))
        assertEquals("no choice for Third: DIRECT and the dead node are skipped, b is already current", emptyList<Pair<String, String>>(), EngineNodes.pins(emptyMap(), groups, setOf("Third"), health))
        assertEquals(listOf("Third" to "b"), EngineNodes.pins(emptyMap(), groups.map { if (it.name == "Third") MihomoApi.Group("Third", "Selector", "dead", it.proxies) else it }, setOf("Third"), health))
        assertEquals(emptyList<Pair<String, String>>(), EngineNodes.pins(choices, groups, emptySet(), health))
        assertEquals(listOf("Balance"), EngineNodes.unpins(groups.filter { it.type == "LoadBalance" }.map { MihomoApi.Group(it.name, "URLTest", it.now, it.proxies) }))
        val urlTest = MihomoApi.parseGroups(
            """{"proxies":{"Backup":{"type":"Fallback","now":"a","all":["a","b"],"testUrl":"https://cp.example/generate_204","fixed":"a"},"a":{"type":"Http"},"b":{"type":"Http"}}}""",
        )
        assertEquals("https://cp.example/generate_204", urlTest[0].testUrl)
        assertEquals("a", urlTest[0].fixed)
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
    fun aRunThatUsesTheEngineTurnsUrlTestAndFallbackGroupsIntoSelectGroupsAndKeepsLoadBalanceAndSelect() {
        val options = VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule")
        var converted: List<String> = emptyList()
        val on = parse(VpnConfig.build(profile, VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule", engineTests = true, onEngineGroups = { converted = it })))
        val list = on["proxy-groups"] as List<Map<String, Any?>>
        assertEquals("the order of the groups is kept", listOf("Auto", "Backup", "FromSub", "FromSubOwn", "Balance", "Proxy"), list.map { it["name"] })
        assertEquals(listOf("Auto", "Backup", "FromSub", "FromSubOwn"), converted)
        val groups = list.associateBy { it["name"] }
        for (name in converted) {
            assertEquals("select", groups[name]!!["type"])
            for (key in listOf("url", "interval", "tolerance", "lazy", "timeout", "max-failed-times", "expected-status")) assertFalse("$name has $key", groups[name]!!.containsKey(key))
        }
        assertEquals("the members stay", listOf("a", "b"), groups["Auto"]!!["proxies"])
        assertEquals(listOf("sub"), groups["FromSub"]!!["use"])
        assertEquals("load-balance stays with the phone", "load-balance", groups["Balance"]!!["type"])
        assertEquals(300, groups["Balance"]!!["interval"])
        assertEquals("select", groups["Proxy"]!!["type"])
        assertEquals(listOf("Auto", "Backup", "Balance"), groups["Proxy"]!!["proxies"])
        val never = EngineNodes.NO_PERIODIC_CHECK_S
        val providers = on["proxy-providers"] as Map<String, Map<String, Any?>>
        assertEquals(never, (providers["sub"]!!["health-check"] as Map<String, Any?>)["interval"])
        assertEquals("used by load-balance", 300, (providers["lb"]!!["health-check"] as Map<String, Any?>)["interval"])
        assertEquals("a check that is off stays as it is", 300, (providers["quiet"]!!["health-check"] as Map<String, Any?>)["interval"])

        val usual = parse(VpnConfig.build(profile, options))
        val usualGroups = (usual["proxy-groups"] as List<Map<String, Any?>>).associateBy { it["name"] }
        assertEquals("without the engine nothing changes", "url-test", usualGroups["Auto"]!!["type"])
        assertEquals("https://cp.example/204", usualGroups["Auto"]!!["url"])
        assertEquals("fallback", usualGroups["Backup"]!!["type"])
        assertEquals(120, usualGroups["Backup"]!!["interval"])
        assertEquals(900, usualGroups["FromSubOwn"]!!["interval"])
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
        assertNull(EngineNodes.phoneLine(false, false, true, true))
        assertEquals(EngineNodes.PhoneLine.STARTING_POINT, EngineNodes.phoneLine(true, true, true, true))
        assertEquals("the person's switch is off", EngineNodes.PhoneLine.CHOICE_OFF, EngineNodes.phoneLine(true, false, false, true))
        assertEquals(EngineNodes.PhoneLine.SWITCH_OFF, EngineNodes.phoneLine(true, false, true, false))
        assertEquals("this run started in self mode: no fresh answer", EngineNodes.PhoneLine.NOT_ASKED, EngineNodes.phoneLine(true, false, true, true))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.NOW, 0), EngineNodes.ago(30_000))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.HOURS, 3), EngineNodes.ago(3 * 60 * minute + 5))
        assertNull(EngineNodes.choice(emptyMap()))
        assertEquals(EngineNodes.Choice("Auto", "a", 0), EngineNodes.choice(mapOf("Auto" to "a")))
    }
}
