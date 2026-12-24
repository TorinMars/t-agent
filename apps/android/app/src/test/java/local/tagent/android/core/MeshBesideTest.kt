package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings

class MeshBesideTest {
    private val hubKey = Curve25519.toBase64(ByteArray(32) { 1 })
    private val reg = MeshRegistration("10.8.8.20", "10.8.8.0/24", 1280, 25, "82.156.109.160:13820", hubKey, listOf("192.168.1.0/24", "10.20.0.0/16"), "Pixel")
    private val carry = MeshCarry(40123, "u", "proxy-password", listOf("10.8.8.0/24", "192.168.1.0/24"))

    @Suppress("UNCHECKED_CAST")
    private fun built(profile: String, mesh: MeshCarry? = carry, mode: String? = null, name: ((String) -> Unit)? = null): Map<String, Any?> {
        val text = VpnConfig.build(profile, VpnConfig.Options(controllerPort = 9091, secret = "s", tunFd = 17, mode = mode, mesh = mesh, onMeshName = name))
        return Load(LoadSettings.builder().build()).loadFromString(text) as Map<String, Any?>
    }

    private val profile = """
        mode: rule
        proxies:
          - { name: node, type: direct }
        proxy-groups:
          - { name: Pick, type: select, proxies: [node] }
          - { name: All, type: url-test, include-all: true, exclude-filter: "old", url: "http://x/", interval: 300 }
          - { name: Every, type: select, include-all-proxies: true }
        rules:
          - DOMAIN-SUFFIX,example.com,Pick
          - MATCH,node
    """.trimIndent()

    @Test
    fun `the proxy and its rules are first and no group takes it`() {
        var used = ""
        val config = built(profile) { used = it }
        assertEquals("tagent-mesh", used)
        val proxy = (config["proxies"] as List<*>).last() as Map<*, *>
        assertEquals(listOf("tagent-mesh", "socks5", "127.0.0.1", 40123, "u", "proxy-password", true), listOf("name", "type", "server", "port", "username", "password", "udp").map { proxy[it] })
        assertEquals(
            listOf("IP-CIDR,10.8.8.0/24,tagent-mesh,no-resolve", "IP-CIDR,192.168.1.0/24,tagent-mesh,no-resolve", "DOMAIN-SUFFIX,example.com,Pick", "MATCH,node"),
            config["rules"],
        )
        val groups = (config["proxy-groups"] as List<*>).map { it as Map<*, *> }
        assertNull(groups[0]["exclude-filter"])
        assertEquals("old`^tagent-mesh$", groups[1]["exclude-filter"])
        assertEquals("^tagent-mesh$", groups[2]["exclude-filter"])
        // Without the private network the config is the profile's as before.
        val plain = built(profile, mesh = null)
        assertEquals(listOf("DOMAIN-SUFFIX,example.com,Pick", "MATCH,node"), plain["rules"])
        assertEquals(1, (plain["proxies"] as List<*>).size)
    }

    @Test
    fun `a profile that uses the name keeps it, and ours gets another`() {
        var used = ""
        val own = profile.replace("name: node,", "name: tagent-mesh,").replace("[node]", "[tagent-mesh]").replace("MATCH,node", "MATCH,tagent-mesh").replace("name: Pick", "name: tagent-mesh-2")
        val config = built(own) { used = it }
        assertEquals("tagent-mesh-3", used)
        assertEquals("IP-CIDR,10.8.8.0/24,tagent-mesh-3,no-resolve", (config["rules"] as List<*>).first())
        assertTrue((config["rules"] as List<*>).contains("MATCH,tagent-mesh"))
    }

    @Test
    fun `a profile without rules or proxies gets them`() {
        val config = built("proxy-providers: { p: { type: http, url: 'http://x/', path: p.yaml } }")
        assertEquals(listOf("IP-CIDR,10.8.8.0/24,tagent-mesh,no-resolve", "IP-CIDR,192.168.1.0/24,tagent-mesh,no-resolve"), config["rules"])
        assertEquals(1, (config["proxies"] as List<*>).size)
    }

    @Test
    fun `global and direct modes keep their outcome and still reach the private network`() {
        val mesh = listOf("IP-CIDR,10.8.8.0/24,tagent-mesh,no-resolve", "IP-CIDR,192.168.1.0/24,tagent-mesh,no-resolve")
        val global = built(profile, mode = "global")
        assertEquals("rule", global["mode"])
        assertEquals(mesh + listOf("MATCH,GLOBAL", "NETWORK,UDP,REJECT"), global["rules"])
        val direct = built(profile.replace("mode: rule", "mode: Direct"))
        assertEquals("rule", direct["mode"])
        assertEquals(mesh + "MATCH,DIRECT", direct["rules"])
        assertEquals("global", built(profile, mesh = null, mode = "global")["mode"])
    }

    @Test
    fun `a change of the switch is a reload, not a restart`() {
        fun text(mesh: MeshCarry?, mode: String? = null) = VpnConfig.build(profile, VpnConfig.Options(controllerPort = 9091, secret = "s", tunFd = 17, mode = mode, mesh = mesh))
        for (mode in listOf(null, "global", "direct")) {
            assertEquals(VpnReload.Kind.RELOAD, VpnReload.plan(text(null, mode), text(carry, mode)).kind)
            assertEquals(VpnReload.Kind.RELOAD, VpnReload.plan(text(carry, mode), text(null, mode)).kind)
        }
    }

    @Test
    fun `the home network the phone is on is reached directly`() {
        val routes = reg.routes
        assertEquals(listOf("192.168.1.0/24"), MeshNets.overlapping(routes, listOf("192.168.1.23/24")))
        assertEquals(emptyList<String>(), MeshNets.overlapping(routes, listOf("192.168.0.23/24", "172.16.0.2/16")))
        // A wider network around it, and a gateway network that holds the phone's address.
        assertEquals(listOf("192.168.1.0/24"), MeshNets.overlapping(routes, listOf("192.168.0.5/16")))
        assertEquals(listOf("10.20.0.0/16"), MeshNets.overlapping(routes, listOf("10.20.3.4/32")))
        assertEquals(emptyList<String>(), MeshNets.overlapping(routes, emptyList()))
        val at = MeshNets.carry(reg, 1, "u", "p", listOf("192.168.1.23/24"))
        assertEquals(listOf("10.8.8.0/24", "10.20.0.0/16"), at.nets)
        assertEquals(listOf("192.168.1.0/24"), at.direct)
        // The mesh subnet itself is always sent to the private network.
        assertEquals("10.8.8.0/24", MeshNets.carry(reg, 1, "u", "p", listOf("10.8.8.9/24")).nets.first())
        assertEquals("IP-CIDR,192.168.1.0/24,DIRECT,no-resolve", (built(profile, at)["rules"] as List<*>).first())
        assertFalse(at.toString().contains("p,") || MeshCarry(1, "u", "proxy-password", emptyList()).toString().contains("proxy-password"))
    }

    @Test
    fun `the helper beside the VPN always protects its socket, takes no inbound connection and sends nothing by itself`() {
        // The app's choice of which apps use the VPN plays no part: the same configuration in every one.
        val config = Json.parse(MeshWire.besideConfig(reg, "PRIVATEKEY", "/data/b.sock", "/data/protect.sock", carry)) as Map<*, *>
        assertEquals("/data/protect.sock", config["protect"])
        assertEquals(true, config["noInbound"])
        assertEquals(0.0, config["keepalive"])
        assertEquals(40123.0, config["proxyPort"])
        assertEquals("u", config["proxyUser"])
        assertEquals("proxy-password", config["proxyPassword"])
        assertEquals(listOf("10.8.8.0/24", "192.168.1.0/24", "10.20.0.0/16"), config["allowedIPs"])
        assertNull(config["gatewayRoutes"])
    }

    @Test
    fun `the keepalive is on only after a wake, for the idle time`() {
        assertEquals(0, MeshKeepalive.seconds(1_000, 0, 999, 10))
        assertEquals(25, MeshKeepalive.seconds(1_000, 1_000, 0, 10))
        assertEquals(25, MeshKeepalive.seconds(1_599, 1_000, 0, 10))
        assertEquals(0, MeshKeepalive.seconds(1_600, 1_000, 0, 10))
        // Traffic keeps it, as it keeps the private network's own VPN; "never" keeps it.
        assertEquals(25, MeshKeepalive.seconds(1_600, 1_000, 1_200, 10))
        assertEquals(25, MeshKeepalive.seconds(1_000_000, 1_000, 0, 0))
    }

    @Test
    fun `the changes between the two ways`() {
        assertTrue(MeshHandover.carriesAtStart(on = true, registered = true, helperInstalled = true))
        assertFalse(MeshHandover.carriesAtStart(false, true, true))
        assertFalse(MeshHandover.carriesAtStart(true, false, true))
        assertFalse(MeshHandover.carriesAtStart(true, true, false))

        var asked = 0
        fun after(on: Boolean = true, revoked: Boolean = false, other: OtherVpn = OtherVpn.NONE, consent: Boolean = true, helper: Boolean = true) =
            MeshHandover.afterVpnEnds(on, true, helper, revoked, other) { asked++; consent }
        assertEquals(MeshHandover.Next(MeshHandover.Action.SYSTEM), after())
        assertEquals(MeshHandover.Next(MeshHandover.Action.NOTHING), after(on = false))
        assertEquals(MeshHandover.Next(MeshHandover.Action.ASK, MeshRestore.NEEDS_CONSENT), after(consent = false))
        assertEquals(MeshHandover.Next(MeshHandover.Action.ASK, MeshReason.NO_HELPER), after(helper = false))
        val before = asked
        // Taken away by Android: never prepare(), which would take the slot from the VPN that is coming.
        assertEquals(MeshHandover.Next(MeshHandover.Action.ASK, MeshRestore.OTHER_VPN), after(revoked = true, other = OtherVpn.OTHER))
        assertEquals(MeshHandover.Next(MeshHandover.Action.ASK, MeshRestore.VPN_ENDED), after(revoked = true))
        assertEquals(before, asked)
    }

    @Test
    fun `the report says which way it is up`() {
        assertEquals("""{"device_id":"dev","state":"up","via":"vpn"}""", MeshWire.stateBody("dev", MeshReport.UP, null, null, MeshWay.VPN))
        assertEquals("""{"device_id":"dev","state":"up","reason":"restored","request":"r1","via":"system"}""", MeshWire.stateBody("dev", MeshReport.UP, "restored", "r1", MeshWay.SYSTEM))
        assertEquals("""{"device_id":"dev","state":"up"}""", MeshWire.stateBody("dev", MeshReport.UP, null, null))
    }

    @Test
    fun `the private network's proxy is not offered as a member of a group`() {
        val answer = """{"proxies":{"GLOBAL":{"type":"Selector","now":"a","all":["a","tagent-mesh"]},"a":{"type":"Direct"},"tagent-mesh":{"type":"Socks5"}}}"""
        MihomoApi.hidden = "tagent-mesh"
        try {
            assertEquals(listOf("a"), MihomoApi.parseGroups(answer).single().proxies.map { it.name })
        } finally {
            MihomoApi.hidden = null
        }
    }

    @Test
    fun `a wake holds it only when the switch was off`() {
        // Switched off: the wake holds it. Switched on (up or waiting to come back): a wake does not make it "woken".
        assertTrue(MeshHold.wokenOnly(current = false, on = false, source = MeshSource.REMOTE))
        assertFalse(MeshHold.wokenOnly(current = false, on = true, source = MeshSource.REMOTE))
        // A second wake of a woken one leaves it woken.
        assertTrue(MeshHold.wokenOnly(current = true, on = true, source = MeshSource.REMOTE))
        // The person turns it on: theirs.
        assertFalse(MeshHold.wokenOnly(current = true, on = true, source = MeshSource.PERSON))
        assertFalse(MeshHold.wokenOnly(current = true, on = false, source = MeshSource.PERSON))
    }

    @Test
    fun `the idle time ends only a woken one`() {
        val last = 1_000L
        assertFalse(MeshHold.ends(true, last + 599, last, 10))
        assertTrue(MeshHold.ends(true, last + 600, last, 10))
        // A later packet or wake counts from there again.
        assertFalse(MeshHold.ends(true, last + 600, last + 300, 10))
        // Switched on by the person: never for being idle; "never": not even a woken one.
        assertFalse(MeshHold.ends(false, last + 100_000, last, 10))
        assertFalse(MeshHold.ends(true, last + 100_000, last, 0))
    }

    @Test
    fun `the chosen mode is written again when the private network goes`() {
        for (mode in listOf("global", "direct")) {
            assertEquals("rule", built(profile, mode = mode)["mode"])
            assertEquals(mode, built(profile, mesh = null, mode = mode)["mode"])
        }
    }
}
