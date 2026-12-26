package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MeshTest {
    private fun hex(text: String): ByteArray = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    private fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }

    @Test
    fun x25519MatchesTheRfc7748Vectors() {
        // RFC 7748 section 5.2, first vector.
        val out = Curve25519.scalarMult(hex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"), hex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"))
        assertEquals("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552", out.hex())
        // Section 6.1: Alice's public key from her private key, and the shared secret with Bob's.
        val alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        val bob = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
        assertEquals("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a", Curve25519.publicKey(alice).hex())
        assertEquals("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742", Curve25519.scalarMult(alice, Curve25519.publicKey(bob)).hex())
    }

    @Test
    fun keysAreBase64OfThirtyTwoBytes() {
        val key = ByteArray(32) { it.toByte() }
        assertEquals(key.toList(), Curve25519.fromBase64(Curve25519.toBase64(key))!!.toList())
        assertNull(Curve25519.fromBase64("abc"))
        assertNull(Curve25519.fromBase64(Curve25519.toBase64(ByteArray(31))))
        assertEquals(0, Curve25519.clamp(ByteArray(32) { -1 })[0].toInt() and 7)
    }

    private val hubKey = Curve25519.toBase64(ByteArray(32) { 1 })
    private val answer = """{"member":{"id":"phone:dev","name":"Pixel","address":"10.8.8.20"},"subnet":"10.8.8.0/24","mtu":1280,"keepalive":25,"hub":{"endpoint":"82.156.109.160:13820","public_key":"$hubKey"},"routes":["192.168.1.0/24"]}"""

    @Test
    fun theRegistrationIsReadFromTheEnginesAnswerAndFromItsOwnForm() {
        val reg = MeshRegistration.parse(answer)!!
        assertEquals(listOf("10.8.8.20", "10.8.8.0/24", 1280, 25, "82.156.109.160:13820"), listOf(reg.address, reg.subnet, reg.mtu, reg.keepalive, reg.hubEndpoint))
        assertEquals(listOf("10.8.8.0/24", "192.168.1.0/24"), reg.vpnRoutes())
        assertEquals(reg, MeshRegistration.parse(reg.toJson()))
        // Anything wrong is refused: a bad key, an address that is not an address, a route that is not a network, an odd mtu, too many routes.
        assertNull(MeshRegistration.parse(answer.replace(hubKey, "short")))
        assertNull(MeshRegistration.parse(answer.replace("10.8.8.20", "ten")))
        assertNull(MeshRegistration.parse(answer.replace("192.168.1.0/24", "192.168.1.0")))
        assertNull(MeshRegistration.parse(answer.replace("1280", "100")))
        assertNull(MeshRegistration.parse(answer.replace("82.156.109.160:13820", "hub.example")))
        assertNull(MeshRegistration.parse("not json"))
        assertNull(MeshRegistration.parse("{}"))
        assertEquals("10.8.8.0/24", MeshRegistration.parse(answer.replace("\"routes\":[\"192.168.1.0/24\"]", "\"routes\":[\"10.8.8.0/24\"]"))!!.vpnRoutes().single())
    }

    @Test
    fun theClosedDetailsRowSaysTheAddressAndTheIdleChoiceOfAJoinedPhone() {
        assertEquals(MeshBrief("10.8.8.20", 10), MeshBrief.of(MeshRegistration.parse(answer), 10))
        assertNull(MeshBrief.of(null, 10))
    }

    @Test
    fun cidrIsParsedStrictly() {
        assertEquals("192.168.1.0" to 24, MeshRegistration.cidr("192.168.1.0/24"))
        assertNull(MeshRegistration.cidr("300.1.1.1/24"))
        assertNull(MeshRegistration.cidr("1.1.1.1/33"))
        assertNull(MeshRegistration.cidr("1.1.1.1"))
    }

    @Test
    fun theHelperConfigHasTheHubTheRoutesAndTheKeyOnlyInIt() {
        val reg = MeshRegistration.parse(answer)!!
        val config = Json.parse(MeshWire.helperConfig(reg, "PRIVATEKEY", "/data/c.sock")) as Map<*, *>
        assertEquals("PRIVATEKEY", config["privateKey"])
        assertEquals(listOf("10.8.8.0/24", "192.168.1.0/24"), config["allowedIPs"])
        assertEquals(25.0, config["keepalive"])
        assertEquals("/data/c.sock", config["controlSocket"])
        assertEquals(hubKey, (config["hub"] as Map<*, *>)["publicKey"])
        // The registration kept on the phone and the bodies sent to the engine hold no private key.
        assertFalse(reg.toJson().contains("PRIVATEKEY"))
        assertFalse(MeshWire.joinBody("dev", "Pixel", "PUB").contains("PRIVATEKEY"))
        assertEquals("""{"device_id":"dev","state":"busy-vpn","request":"r1"}""", MeshWire.stateBody("dev", MeshReport.BUSY_VPN, null, "r1"))
        assertEquals("""{"device_id":"dev","state":"stopped","reason":"idle"}""", MeshWire.stateBody("dev", MeshReport.STOPPED, "idle", null))
    }

    @Test
    fun aRemoteWakeNeverReplacesAnotherVpnUnlessAllowed() {
        fun decide(source: MeshSource, registered: Boolean = true, up: Boolean = false, consent: Boolean = true, other: OtherVpn = OtherVpn.NONE, allow: Boolean = false) =
            MeshPolicy.decide(source, registered, up, other, allow) { consent }
        assertEquals(MeshStart.Start(false), decide(MeshSource.REMOTE))
        assertEquals(MeshStart.AlreadyUp, decide(MeshSource.REMOTE, up = true))
        assertEquals(MeshStart.Refuse(MeshReport.NOT_REGISTERED, null), decide(MeshSource.REMOTE, registered = false))
        assertEquals(MeshStart.Refuse(MeshReport.NEEDS_CONSENT, null), decide(MeshSource.REMOTE, consent = false))
        assertEquals(MeshStart.Refuse(MeshReport.BUSY_VPN, null), decide(MeshSource.REMOTE, other = OtherVpn.OTHER))
        // The T-Agent VPN is no reason to refuse: the wake brings the private network up beside it, without the setting and without asking about consent.
        assertEquals(MeshStart.Start(false, MeshWay.VPN), decide(MeshSource.REMOTE, other = OtherVpn.TAGENT, consent = false))
        assertEquals(MeshStart.AlreadyUp, decide(MeshSource.REMOTE, up = true, other = OtherVpn.TAGENT))
        assertEquals(MeshStart.Start(true), decide(MeshSource.REMOTE, other = OtherVpn.OTHER, allow = true))
        // Consent comes before the other VPN: without it a remote wake cannot start whatever else is on.
        assertEquals(MeshStart.Refuse(MeshReport.NEEDS_CONSENT, null), decide(MeshSource.REMOTE, consent = false, other = OtherVpn.OTHER, allow = true))
    }

    @Test
    fun thePersonIsAskedForConsentAndBeforeAnotherVpnGoesAway() {
        assertEquals(MeshStart.AskConsent, MeshPolicy.decide(MeshSource.PERSON, true, false, OtherVpn.NONE, false) { false })
        assertEquals(MeshStart.AskReplace(OtherVpn.OTHER), MeshPolicy.decide(MeshSource.PERSON, true, false, OtherVpn.OTHER, false) { true })
        assertEquals(MeshStart.Start(false, MeshWay.VPN), MeshPolicy.decide(MeshSource.PERSON, true, false, OtherVpn.TAGENT, false) { false })
        assertEquals(MeshStart.Start(false), MeshPolicy.decide(MeshSource.PERSON, false, false, OtherVpn.NONE, false) { true })
        assertEquals(MeshStart.AlreadyUp, MeshPolicy.decide(MeshSource.PERSON, true, true, OtherVpn.NONE, false) { true })
    }

    @Test
    fun idleStopsAfterTheChosenMinutesAndNeverWhenNever() {
        assertFalse(MeshIdle.shouldStop(1_000 + 599, 1_000, 10))
        assertTrue(MeshIdle.shouldStop(1_000 + 600, 1_000, 10))
        assertFalse(MeshIdle.shouldStop(1_000_000, 1_000, 0))
        assertEquals(10, MeshIdle.choice(null))
        assertEquals(10, MeshIdle.choice(7))
        assertEquals(30, MeshIdle.choice(30))
        assertEquals(0, MeshIdle.choice(0))
    }

    @Test
    fun aWakeRequestIsReadStrictlyAndOnlyWhenFresh() {
        val data = mapOf("action" to "wake", "id" to "ab12", "member" to "phone:dev", "at" to 1_700_000_000_000.0)
        val request = MeshWake.parse(data)!!
        assertEquals(MeshWake.Action.WAKE, request.action)
        assertTrue(MeshWake.isFresh(request, 1_700_000_100_000))
        assertFalse(MeshWake.isFresh(request, 1_700_000_130_000))
        assertFalse(MeshWake.isFresh(request, 1_699_999_000_000))
        assertTrue(MeshWake.isForDevice(request, "dev"))
        assertFalse(MeshWake.isForDevice(request, "other"))
        assertEquals(MeshWake.Action.REMOVE, MeshWake.parse(data + ("action" to "remove"))!!.action)
        for (bad in listOf(data + ("action" to "reboot"), data + ("id" to "a b"), data + ("member" to ""), data + ("at" to "now"), data - "id", emptyMap())) assertNull(bad.toString(), MeshWake.parse(bad))
        assertNotNull(MeshWake.TOPIC)
    }

    @Test
    fun theReportWordsAreTheEnginesStates() {
        assertEquals(listOf("up", "stopped", "needs-consent", "busy-vpn", "not-registered", "error"), MeshReport.values().map { it.wire })
    }

    @Test
    fun theHelpersStatusIsReadOrRefused() {
        val status = MeshStatus.parse("""{"up":true,"address":"10.8.8.20","lastHandshake":1700000000,"rxBytes":10,"txBytes":20,"lastTraffic":1700000005}""")!!
        assertEquals(listOf(1_700_000_000L, 10L, 20L, 1_700_000_005L), listOf(status.lastHandshakeSec, status.rxBytes, status.txBytes, status.lastTrafficSec))
        assertNull(MeshStatus.parse("""{"error":"bad request"}"""))
        assertNull(MeshStatus.parse("nope"))
        assertNull(MeshStatus.parse(null))
        assertEquals(0L, MeshStatus.parse("""{"up":true}""")!!.lastHandshakeSec)
    }
}
