package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings

class SystemDnsTest {
    private val phone = listOf("192.168.1.1", "2001:db8::53")

    @Suppress("UNCHECKED_CAST")
    private fun dnsOf(dnsBlock: String, servers: List<String> = phone): Map<String, Any?> {
        val profile = "proxies:\n  - { name: a, type: direct }\ndns:\n" + dnsBlock.trimIndent().prependIndent("  ")
        val text = VpnConfig.build(profile, VpnConfig.Options(controllerPort = 9091, secret = "s", tunFd = 5, systemDns = servers))
        return (Load(LoadSettings.builder().build()).loadFromString(text) as Map<String, Any?>)["dns"] as Map<String, Any?>
    }

    @Test
    fun everySystemEntryBecomesThePhonesServers() {
        val dns = dnsOf(
            """
            default-nameserver: ["system"]
            proxy-server-nameserver: ["system://"]
            direct-nameserver: [ "dhcp://system" ]
            nameserver: [ "system", "https://doh.pub/dns-query", "192.168.1.1" ]
            fallback: [ "tls://1.1.1.1", "system" ]
            nameserver-policy:
              "asr.example.com": "system"
              "+.b.example": [ "system", "8.8.8.8" ]
              "c.example": "9.9.9.9"
            proxy-server-nameserver-policy:
              "p.example": system
            """,
        )
        assertEquals(phone, dns["default-nameserver"])
        assertEquals(phone, dns["proxy-server-nameserver"])
        assertEquals(phone, dns["direct-nameserver"])
        assertEquals(phone + "https://doh.pub/dns-query", dns["nameserver"])
        assertEquals(listOf("tls://1.1.1.1") + phone, dns["fallback"])
        val policy = dns["nameserver-policy"] as Map<*, *>
        assertEquals(phone, policy["asr.example.com"])
        assertEquals(phone + "8.8.8.8", policy["+.b.example"])
        assertEquals("9.9.9.9", policy["c.example"])
        assertEquals(phone, (dns["proxy-server-nameserver-policy"] as Map<*, *>)["p.example"])
    }

    @Test
    fun noUsableServerFallsBack() {
        val block = """nameserver-policy: { "a.example": "system" }"""
        for (servers in listOf(emptyList(), listOf("127.0.0.1", "::1", "fe80::1%wlan0", "fe80::2", "172.19.0.2", "fdfe:dcba:9876::1", "0.0.0.0", "router.lan"))) {
            assertEquals(SystemDns.FALLBACK, (dnsOf(block, servers)["nameserver-policy"] as Map<*, *>)["a.example"])
        }
        assertEquals(listOf("10.0.0.1"), SystemDns.usable(listOf("127.0.0.1", "10.0.0.1", "10.0.0.1")))
    }

    @Test
    fun parametersStayAndRespectRulesGoesDirect() {
        val dns = dnsOf(
            """
            respect-rules: true
            default-nameserver: ["system"]
            proxy-server-nameserver: ["system"]
            nameserver: [ "system" ]
            fallback: [ "system://#h3=false" ]
            """,
        )
        assertEquals(phone, dns["default-nameserver"])
        assertEquals(phone, dns["proxy-server-nameserver"])
        assertEquals(listOf("192.168.1.1#DIRECT", "udp://[2001:db8::53]#DIRECT"), dns["nameserver"])
        assertEquals(listOf("192.168.1.1#h3=false", "udp://[2001:db8::53]#h3=false"), dns["fallback"])
    }

    @Test
    fun otherSettingsStay() {
        val dns = dnsOf("nameserver: [ \"https://dns.example/dns-query\" ]\nhosts-like: system-ish")
        assertEquals(listOf("https://dns.example/dns-query"), dns["nameserver"])
        assertEquals("system-ish", dns["hosts-like"])
        assertFalse(VpnConfig.usesSystemDns("proxies: []\ndns: { nameserver: [1.1.1.1] }"))
        assertTrue(VpnConfig.usesSystemDns("proxies: []\ndns: { nameserver-policy: { a.example: system } }"))
    }

    @Test
    fun theValidatedNetworkOfTheBestKindIsAsked() {
        assertNull(SystemDns.choose(emptyList()))
        val wifi = SystemDns.Net(true, 1, listOf("192.168.1.1"))
        val mobile = SystemDns.Net(true, 2, listOf("10.1.1.1"))
        assertEquals(listOf("192.168.1.1"), SystemDns.choose(listOf(mobile, wifi)))
        assertEquals(listOf("10.1.1.1"), SystemDns.choose(listOf(SystemDns.Net(false, 1, listOf("192.168.9.9")), mobile)))
        assertEquals(SystemDns.FALLBACK, SystemDns.choose(listOf(SystemDns.Net(true, 1, emptyList()))))
    }
}
