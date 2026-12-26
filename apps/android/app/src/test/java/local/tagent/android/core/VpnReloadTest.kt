package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnReloadTest {
    private val options = VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule")

    private fun profile(
        nodes: List<String> = listOf("one", "two"),
        rules: List<String> = listOf("DOMAIN-SUFFIX,a.example,Auto", "MATCH,Auto"),
        extra: String = "",
        comment: String = "# usage 1 GB",
    ) = buildString {
        appendLine(comment)
        appendLine("proxies:")
        for (name in nodes) appendLine("  - { name: \"$name\", type: ss, server: example.com, port: 8388, cipher: aes-128-gcm, password: \"p-$name\" }")
        appendLine("proxy-groups:")
        appendLine("  - { name: Auto, type: select, proxies: [${nodes.joinToString(", ") { "\"$it\"" }}, DIRECT] }")
        appendLine("rules:")
        for (rule in rules) appendLine("  - $rule")
        append(extra)
    }

    private fun config(text: String, o: VpnConfig.Options = options) = VpnConfig.build(text, o)

    private fun plan(running: String, next: String) = VpnReload.plan(running, next)

    @Test
    fun theSameProfileOrOnlyACommentIsNothingToDo() {
        val running = config(profile())
        assertEquals(VpnReload.Kind.NOTHING, plan(running, config(profile())).kind)
        assertEquals("a comment is not in the config", VpnReload.Kind.NOTHING, plan(running, config(profile(comment = "# usage 9 GB"))).kind)
    }

    @Test
    fun changedProxiesGroupsRulesAndProvidersAreReloaded() {
        val running = config(profile())
        val nodeAdded = plan(running, config(profile(nodes = listOf("one", "two", "three"))))
        assertEquals(VpnReload.Kind.RELOAD, nodeAdded.kind)
        assertEquals(setOf("proxies", "proxy-groups"), nodeAdded.changed)
        assertTrue(nodeAdded.other.isEmpty())

        val renamed = plan(running, config(profile(nodes = listOf("one (3 GB left)", "two (3 GB left)"))))
        assertEquals(VpnReload.Kind.RELOAD, renamed.kind)

        val rule = plan(running, config(profile(rules = listOf("MATCH,Auto"))))
        assertEquals(VpnReload.Kind.RELOAD, rule.kind)
        assertEquals(setOf("rules"), rule.changed)

        val order = plan(running, config(profile(rules = listOf("MATCH,Auto", "DOMAIN-SUFFIX,a.example,Auto"))))
        assertEquals("the order of rules matters", VpnReload.Kind.RELOAD, order.kind)

        val providers = plan(
            running,
            config(profile(extra = "proxy-providers:\n  more: { type: http, url: \"https://nodes.example.test/a\", path: ./more.yaml, interval: 3600 }\nrule-providers:\n  ads: { type: http, behavior: domain, url: \"https://rules.example.test/a\", path: ./ads.yaml, interval: 86400 }\n")),
        )
        assertEquals(VpnReload.Kind.RELOAD, providers.kind)
        assertEquals(setOf("proxy-providers", "rule-providers"), providers.changed)
    }

    @Test
    fun theModeAndTheLogLevelOfTheScreenAreReloadedWithTheProfile() {
        val running = config(profile())
        val next = plan(running, config(profile(nodes = listOf("one")), VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "global", detailedLog = true)))
        assertEquals(VpnReload.Kind.RELOAD, next.kind)
        assertEquals(setOf("proxies", "proxy-groups", "mode", "log-level"), next.changed)
    }

    @Test
    fun anyOtherPartThatChangedIsARestart() {
        val running = config(profile())
        val dns = plan(running, config(profile(nodes = listOf("one"), extra = "dns:\n  enable: true\n  nameserver: [ \"9.9.9.9\" ]\n  default-nameserver: [ \"9.9.9.9\" ]\n")))
        assertEquals(VpnReload.Kind.RESTART, dns.kind)
        assertEquals(setOf("dns"), dns.other)

        val hosts = plan(running, config(profile(extra = "hosts:\n  a.example: 192.0.2.1\n")))
        assertEquals(VpnReload.Kind.RESTART, hosts.kind)
        assertEquals(setOf("hosts"), hosts.other)

        // The core's own parts: another controller, secret or descriptor means it is not the core this config was made for.
        for (other in listOf(
            VpnConfig.Options(controllerPort = 9092, secret = "s3cret", tunFd = 17, mode = "rule"),
            VpnConfig.Options(controllerPort = 9091, secret = "another", tunFd = 17, mode = "rule"),
            VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 18, mode = "rule"),
        )) assertEquals(VpnReload.Kind.RESTART, plan(running, config(profile(), other)).kind)

        // One part that a reload takes and one that it does not: a restart.
        val both = plan(running, config(profile(nodes = listOf("one"), extra = "ntp:\n  enable: true\n")))
        assertEquals(VpnReload.Kind.RESTART, both.kind)
        assertEquals(setOf("ntp"), both.other)
        assertTrue(both.changed!!.contains("proxies"))
    }

    @Test
    fun aConfigThatCannotBeReadIsARestart() {
        val next = config(profile())
        assertEquals(VpnReload.Kind.RESTART, plan("a: [unclosed", next).kind)
        assertNull(plan("a: [unclosed", next).changed)
        assertEquals(VpnReload.Kind.RESTART, VpnReload.plan(null, next).kind)
        assertEquals(VpnReload.Kind.RESTART, plan(next, "- just\n- a list\n").kind)
    }

    @Test
    fun theConfigOfAReloadIsTheConfigOfAStartWithTheTunOff() {
        val start = config(profile())
        val reload = config(profile(), VpnConfig.Options(controllerPort = 9091, secret = "s3cret", tunFd = 17, mode = "rule", reload = true))
        // Everything but `tun.enable` is the same, so a reload cannot change the controller, the DNS or the descriptor.
        val loader = org.snakeyaml.engine.v2.api.Load(org.snakeyaml.engine.v2.api.LoadSettings.builder().build())

        @Suppress("UNCHECKED_CAST")
        fun parse(text: String) = (loader.loadFromString(text) as Map<String, Any?>).toMutableMap()
        val a = parse(start)
        val b = parse(reload)

        @Suppress("UNCHECKED_CAST")
        val tunA = (a.remove("tun") as Map<String, Any?>).toMutableMap()

        @Suppress("UNCHECKED_CAST")
        val tunB = (b.remove("tun") as Map<String, Any?>).toMutableMap()
        assertEquals(true, tunA.remove("enable"))
        assertEquals(false, tunB.remove("enable"))
        assertEquals(tunA, tunB)
        assertEquals(a, b)
    }

    @Test
    fun aFlagInAProxyNameDoesNotMakeAReloadARestart() {
        for ((where, text, _) in flagSweep()) assertEquals(where, VpnReload.Kind.NOTHING, VpnReload.plan(text, text).kind)
    }

    // ---- The choices of the groups ----

    private fun group(name: String, type: String, now: String?, vararg members: String) = MihomoApi.Group(name, type, now, members.map { MihomoApi.Proxy(it, "Shadowsocks", null) })

    @Test
    fun theProxyAGroupWasOnStaysWhenItIsStillAMember() {
        val before = listOf(group("Auto", "Selector", "two", "one", "two", "DIRECT"), group("Media", "Selector", "DIRECT", "one", "DIRECT"))
        val after = listOf(group("Auto", "Selector", "one", "one", "two", "three", "DIRECT"), group("Media", "Selector", "one", "one", "DIRECT"))
        assertEquals(mapOf("Auto" to "two", "Media" to "DIRECT"), VpnReload.selectionsToKeep(before, after))
    }

    @Test
    fun nothingIsPutBackWhenTheChoiceIsGoneOrAlreadyThere() {
        val before = listOf(group("Auto", "Selector", "two", "one", "two"), group("Same", "Selector", "one", "one", "two"), group("Gone", "Selector", "one", "one"))
        val after = listOf(group("Auto", "Selector", "one", "one", "three"), group("Same", "Selector", "one", "one", "two"))
        assertEquals("a removed member, a choice already in place and a removed group", emptyMap<String, String>(), VpnReload.selectionsToKeep(before, after))
    }

    @Test
    fun onlySelectGroupsAreSet() {
        val before = listOf(group("Fast", "URLTest", "one", "one", "two"), group("Fallback", "Fallback", "two", "one", "two"), group("Auto", "Selector", null, "one", "two"))
        val after = listOf(group("Fast", "URLTest", "two", "one", "two"), group("Fallback", "Fallback", "one", "one", "two"), group("Auto", "Selector", "one", "one", "two"))
        assertEquals("url-test and fallback groups choose by themselves; a group without a choice has nothing to keep", emptyMap<String, String>(), VpnReload.selectionsToKeep(before, after))
        // A group that became another type is not set either.
        assertEquals(emptyMap<String, String>(), VpnReload.selectionsToKeep(listOf(group("Auto", "Selector", "two", "one", "two")), listOf(group("Auto", "URLTest", "one", "one", "two"))))
    }
}
