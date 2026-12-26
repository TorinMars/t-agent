package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings

class VpnConfigTest {
    private val options = VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule")

    // Two Han characters, written as escapes: the source of the app holds no CJK text.
    private val cjkName = "\u8282\u70b9"

    private val profile = """
        mixed-port: 7890
        socks-port: 7891
        port: 7892
        redir-port: 7893
        tproxy-port: 7894
        allow-lan: true
        bind-address: "*"
        mode: global
        log-level: debug
        external-controller: 0.0.0.0:9090
        external-controller-unix: /tmp/clash.sock
        external-controller-tls: 0.0.0.0:9443
        external-ui: ui
        secret: old
        interface-name: wlan0
        routing-mark: 6666
        find-process-mode: always
        authentication: ["user:pass"]
        listeners:
          - name: in1
            type: mixed
            port: 8000
        tun:
          enable: false
          stack: gvisor
          auto-route: true
          device: tun0
        profile:
          store-fake-ip: true
        dns:
          enable: false
          listen: 0.0.0.0:1053
          enhanced-mode: redir-host
          nameserver: [ "1.1.1.1" ]
        proxies:
          - { name: "node one", type: ss, server: example.com, port: 8388, cipher: aes-128-gcm, password: "yes", udp: yes }
          - { name: "$cjkName", type: direct }
        proxy-groups:
          - { name: Auto, type: select, proxies: ["node one", DIRECT] }
        rules:
          - MATCH,Auto
    """.trimIndent()

    @Suppress("UNCHECKED_CAST")
    private fun parse(text: String): Map<String, Any?> = Load(LoadSettings.builder().build()).loadFromString(text) as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun map(value: Any?): Map<String, Any?> = value as Map<String, Any?>

    private fun built(text: String = profile, o: VpnConfig.Options = options) = parse(VpnConfig.build(text, o))

    @Test
    fun tunIsTheServicesDescriptor() {
        val tun = map(built()["tun"])
        assertEquals(true, tun["enable"])
        assertEquals("gvisor", tun["stack"]) // the core's UID is outside the tunnel, so the kernel's replies of system and mixed would not come back
        assertEquals(17, tun["file-descriptor"])
        assertEquals(false, tun["auto-route"])
        assertEquals(false, tun["auto-detect-interface"])
        assertEquals(9000, tun["mtu"])
        assertFalse("mihomo takes the IPv4 address from dns.fake-ip-range", tun.containsKey("inet4-address"))
        assertEquals(listOf("fdfe:dcba:9876::1/126"), tun["inet6-address"])
        assertEquals(listOf("any:53", "tcp://any:53"), tun["dns-hijack"])
        assertFalse(tun.containsKey("device"))
    }

    @Test
    fun controllerIsLocalWithOurSecretAndNothingElseListens() {
        val config = built()
        assertEquals("127.0.0.1:9091", config["external-controller"])
        assertEquals("s3cret", config["secret"])
        for (key in listOf("external-controller-unix", "external-controller-tls", "external-ui", "port", "socks-port", "mixed-port", "redir-port", "tproxy-port", "listeners", "authentication", "bind-address", "interface-name", "routing-mark")) {
            assertFalse("$key is left in", config.containsKey(key))
        }
        assertEquals(false, config["allow-lan"])
    }

    @Test
    fun processLookupIsOffAndSelectionsAreStored() {
        val config = built()
        assertEquals("off", config["find-process-mode"])
        assertEquals(true, map(config["profile"])["store-selected"])
        assertEquals(true, map(config["profile"])["store-fake-ip"])
    }

    @Test
    fun modeFollowsTheOptionOrTheProfile() {
        assertEquals("rule", built()["mode"])
        assertEquals("direct", built(o = VpnConfig.Options(1, "x", 5, "direct"))["mode"])
        assertEquals("global", built(o = VpnConfig.Options(1, "x", 5, null))["mode"])
    }

    @Test
    fun logLevelIsWarningUnlessTheDetailedLogIsOn() {
        // Quiet by default: the profile's debug and a profile without a level both run at warning (info writes a line for every connection).
        assertEquals("warning", built()["log-level"])
        assertEquals("warning", built("proxies: []\n")["log-level"])
        // "Detailed log" on: the profile's own level, info when it has none.
        assertEquals("debug", built(o = VpnConfig.Options(1, "x", 5, detailedLog = true))["log-level"])
        assertEquals("info", built("proxies: []\n", VpnConfig.Options(1, "x", 5, detailedLog = true))["log-level"])
    }

    @Test
    fun theLogLevelChoice() {
        for (level in listOf(null, "debug", "info", "INFO", "warning", " Info ", "chatty", 3)) assertEquals("warning", VpnConfig.logLevel(level, detailed = false))
        assertEquals("error", VpnConfig.logLevel("error", detailed = false))
        assertEquals("silent", VpnConfig.logLevel("silent", detailed = false))
        assertEquals("info", VpnConfig.logLevel(null, detailed = true))
        assertEquals("info", VpnConfig.logLevel("chatty", detailed = true))
        assertEquals("info", VpnConfig.logLevel(" Info ", detailed = true))
        assertEquals("debug", VpnConfig.logLevel("debug", detailed = true))
        assertEquals("error", VpnConfig.logLevel("error", detailed = true))
    }

    @Test
    fun tcpKeepAliveIsOffAsOnAndroidBuildsOfMihomo() {
        assertEquals(true, built()["disable-keep-alive"])
        val own = built("disable-keep-alive: false\nkeep-alive-idle: 15\nkeep-alive-interval: 15\nproxies: []\n")
        assertEquals(true, own["disable-keep-alive"])
        assertFalse(own.containsKey("keep-alive-idle"))
        assertFalse(own.containsKey("keep-alive-interval"))
    }

    @Test
    fun proxiesGroupsAndRulesAreUntouched() {
        val config = built()
        val proxies = config["proxies"] as List<*>
        assertEquals("node one", map(proxies[0])["name"])
        assertEquals("yes", map(proxies[0])["password"])
        assertEquals(cjkName, map(proxies[1])["name"])
        assertEquals(listOf("MATCH,Auto"), config["rules"])
        assertEquals(listOf("node one", "DIRECT"), map((config["proxy-groups"] as List<*>)[0])["proxies"])
    }

    @Test
    fun yesStaysAnUnquotedWordSoTheCoreStillReadsItAsABoolean() {
        val text = VpnConfig.build(profile, options)
        assertTrue(text, Regex("udp: yes\\b").containsMatchIn(text) || text.contains("udp: true"))
        assertFalse(text, text.contains("udp: 'yes'") || text.contains("udp: \"yes\""))
    }

    @Test
    fun anExistingDnsBlockIsKeptAndTurnedOn() {
        val dns = map(built()["dns"])
        assertEquals(true, dns["enable"])
        assertEquals("redir-host", dns["enhanced-mode"])
        assertEquals(listOf("1.1.1.1"), dns["nameserver"])
        assertFalse(dns.containsKey("listen"))
    }

    @Test
    fun aDnsBlockThatIsOffIsTurnedOnWithTheDefaultResolvers() {
        // A real subscription had only this: mihomo then refuses to start ("if DNS configuration is turned on, NameServer cannot be empty").
        val dns = map(built("proxies:\n  - { name: a, type: direct }\ndns: { enable: false }\n")["dns"])
        val defaults = VpnConfig.defaultDns()
        assertEquals(true, dns["enable"])
        for (key in listOf("nameserver", "default-nameserver", "enhanced-mode", "fake-ip-range", "ipv6")) assertEquals(key, defaults[key], dns[key])
        val empty = map(built("proxies:\n  - { name: a, type: direct }\ndns:\n  enable: true\n  nameserver: []\n  ipv6: true\n")["dns"])
        assertEquals(defaults["nameserver"], empty["nameserver"])
        assertEquals("the profile's own key stays", true, empty["ipv6"])
    }

    @Test
    fun aDnsBlockKeepsItsOwnResolversAndModeAndGetsTheRest() {
        val dns = map(built("proxies:\n  - { name: a, type: direct }\ndns:\n  enable: false\n  enhanced-mode: redir-host\n  nameserver: [https://1.1.1.1/dns-query]\n")["dns"])
        assertEquals(true, dns["enable"])
        assertEquals("redir-host", dns["enhanced-mode"])
        assertEquals(listOf("https://1.1.1.1/dns-query"), dns["nameserver"])
        assertEquals(VpnConfig.defaultDns()["default-nameserver"], dns["default-nameserver"])
        assertEquals(false, dns["ipv6"])
    }

    @Test
    fun aMissingDnsBlockIsAdded() {
        val dns = map(built("proxies:\n  - { name: a, type: direct }\n")["dns"])
        assertEquals(true, dns["enable"])
        assertEquals("fake-ip", dns["enhanced-mode"])
        assertTrue((dns["nameserver"] as List<*>).isNotEmpty())
        assertTrue((dns["default-nameserver"] as List<*>).isNotEmpty())
    }

    @Test
    fun aProviderOnlyProfileIsAccepted() {
        val config = built("proxy-providers:\n  p:\n    type: http\n    url: https://example.com/x\n    path: ./p.yaml\n")
        assertTrue(config.containsKey("proxy-providers"))
    }

    @Test
    fun anchorsAndMergeKeysAreResolved() {
        val text = """
            base: &base { type: ss, server: example.com, port: 1, cipher: aes-128-gcm, password: p }
            proxies:
              - { <<: *base, name: one }
              - { <<: *base, name: two }
        """.trimIndent()
        val proxies = built(text)["proxies"] as List<*>
        assertEquals("one", map(proxies[0])["name"])
        assertEquals("example.com", map(proxies[0])["server"])
        assertEquals("example.com", map(proxies[1])["server"])
    }

    @Test
    fun mergeKeysKeepTheMapsOwnKeysAndTakeTheFirstOfAList() {
        val text = """
            a: &a { server: first.example.com, port: 1, type: ss }
            b: &b { server: second.example.com, port: 2, tls: true }
            proxies:
              - { <<: [*a, *b], name: one, port: 9 }
            proxy-groups:
              - { <<: *a, name: g }
        """.trimIndent()
        val config = built(text)
        val proxy = map((config["proxies"] as List<*>)[0])
        assertEquals("first.example.com", proxy["server"])
        assertEquals(9, proxy["port"])
        assertEquals(true, proxy["tls"])
        assertFalse(proxy.containsKey("<<"))
        assertEquals("first.example.com", map((config["proxy-groups"] as List<*>)[0])["server"])
        assertFalse(VpnConfig.build(text, options).contains("<<"))
    }

    @Test
    fun theOutputIsValidYamlThatReadsBackTheSame() {
        val once = VpnConfig.build(profile, options)
        val twice = parse(VpnConfig.build(once, options))
        assertEquals(parse(once), twice)
    }

    @Test
    fun aBadProfileIsRefused() {
        for (bad in listOf("", "just text", "- a\n- b\n", "a: [1, 2", "a: 1\n", "proxies: 5\n")) {
            try {
                VpnConfig.build(bad, options)
                fail("accepted: $bad")
            } catch (e: VpnConfigException) {
                assertTrue(e.message!!.isNotEmpty())
            }
        }
    }

    @Test
    fun aBombOfAliasesIsRefused() {
        val lines = StringBuilder("a: &a [1,2,3,4,5,6,7,8,9]\n")
        var previous = "a"
        for (i in 1..12) {
            lines.append("l$i: &l$i [*$previous,*$previous,*$previous,*$previous,*$previous,*$previous,*$previous,*$previous,*$previous]\n")
            previous = "l$i"
        }
        lines.append("proxies: []\n")
        try {
            VpnConfig.build(lines.toString(), options)
            fail("accepted")
        } catch (e: VpnConfigException) {
            assertNull(null)
        }
    }

    @Test
    fun badOptionsAreProgrammingErrors() {
        for (o in listOf(VpnConfig.Options(0, "s", 5), VpnConfig.Options(1, "", 5), VpnConfig.Options(1, "s", 2), VpnConfig.Options(1, "s", 5, "wild"))) {
            try {
                VpnConfig.build(profile, o)
                fail("accepted")
            } catch (e: IllegalArgumentException) {
                assertTrue(true)
            }
        }
    }

    private val automatic = """
        proxies:
          - { name: "one", type: ss, server: 192.0.2.1, port: 8388, cipher: aes-128-gcm, password: "p" }
        proxy-providers:
          often: { type: http, url: "https://example.com/a", health-check: { enable: true, url: "https://example.com/204", interval: 60 } }
          rarely: { type: http, url: "https://example.com/b", health-check: { enable: true, interval: 3600, lazy: false } }
          off: { type: http, url: "https://example.com/c", health-check: { enable: false, interval: 60 } }
          none: { type: http, url: "https://example.com/d" }
        proxy-groups:
          - { name: Fast, type: url-test, proxies: ["one"], url: "https://example.com/204", interval: 180, lazy: false, tolerance: 50 }
          - { name: Spare, type: fallback, proxies: ["one"], timeout: 2000, max-failed-times: 3, expected-status: 204 }
          - { name: Spread, type: load-balance, use: [often], interval: "900", strategy: round-robin }
          - { name: Pick, type: select, proxies: ["one"], interval: 60, lazy: false }
        rules:
          - MATCH,Fast
    """.trimIndent()

    @Suppress("UNCHECKED_CAST")
    private fun groupsOf(config: Map<String, Any?>) = (config["proxy-groups"] as List<Map<String, Any?>>).associateBy { it["name"] as String }

    @Test
    fun testNodesLessOftenMakesTheTestedGroupsAndProvidersLazyAndRare() {
        val plain = built(automatic)
        val rare = built(automatic, VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule", testLessOften = true))
        val groups = groupsOf(rare)
        val before = groupsOf(plain)
        assertEquals(before.getValue("Fast") + mapOf("lazy" to true, "interval" to 600), groups.getValue("Fast"))
        assertEquals("a group without an interval gets one", before.getValue("Spare") + mapOf("lazy" to true, "interval" to 600), groups.getValue("Spare"))
        assertEquals("a longer interval of its own stays, as written", before.getValue("Spread") + mapOf("lazy" to true), groups.getValue("Spread"))
        assertEquals("a select group is not tested by itself", before.getValue("Pick"), groups.getValue("Pick"))
        val providers = map(rare["proxy-providers"])
        val checkOf = { name: String -> map(map(providers[name])["health-check"]) }
        assertEquals(600, checkOf("often")["interval"])
        assertEquals(true, checkOf("often")["lazy"])
        assertEquals("https://example.com/204", checkOf("often")["url"])
        assertEquals(3600, checkOf("rarely")["interval"])
        assertEquals(true, checkOf("rarely")["lazy"])
        assertEquals(map(plain["proxy-providers"])["off"], providers["off"])
        assertEquals(map(plain["proxy-providers"])["none"], providers["none"])
    }

    @Test
    fun withTestNodesLessOftenOffGroupsAndProvidersAreAsTheProfileSays() {
        val plain = built(automatic)
        assertEquals(parse(automatic)["proxy-groups"], plain["proxy-groups"])
        assertEquals(parse(automatic)["proxy-providers"], plain["proxy-providers"])
    }

    // snakeyaml-engine 2.8 throws when a surrogate pair lies across the end of its 1024-character buffer (YamlRead.kt).
    @Test
    fun aFlagInAProxyNameIsReadWhereverItFalls() {
        for ((where, text, name) in flagSweep()) {
            val built = try {
                VpnConfig.build(text, options)
            } catch (e: VpnConfigException) {
                throw AssertionError("refused with $where", e)
            }
            @Suppress("UNCHECKED_CAST")
            val proxies = (YamlRead.load(built) as Map<String, Any?>)["proxies"] as List<Map<String, Any?>>
            assertEquals(where, name, proxies.single()["name"])
        }
    }

    @Test
    fun aTextThatIsNotYamlIsStillRefused() {
        for (text in listOf("proxies: [unclosed", "# " + "x".repeat(3000) + "\nproxies: [unclosed")) {
            try {
                VpnConfig.build(text, options)
                fail("accepted")
            } catch (e: VpnConfigException) {
                assertEquals("The profile is not valid YAML", e.message)
            }
        }
    }
}

/**
 * Profiles with one flag-named proxy in which each of the flag's four chars falls at, and around, each of the first three ends of a 1024-character buffer:
 * (where, the text, the name).
 */
internal fun flagSweep(): List<Triple<String, String, String>> {
    val name = "\uD83C\uDDED\uD83C\uDDF0 HK"
    val head = "# "
    val middle = "\nproxies:\n  - { name: \""
    val tail = "\", type: ss, server: example.com, port: 8388, cipher: aes-128-gcm, password: \"p\" }\nrules:\n  - MATCH,DIRECT\n"
    return buildList {
        for (boundary in listOf(1024, 2048, 3072)) for (shift in 0..4) for (char in 0..3) {
            val padding = boundary - shift - char - head.length - middle.length
            val text = head + "x".repeat(padding) + middle + name + tail
            add(Triple("char $char of the flag at ${boundary - shift}", text, name))
        }
    }
}
