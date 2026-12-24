package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class VpnSlotTest {
    @Test
    fun `every path, with and without another VPN, allowed or not`() {
        val p = SlotStep.PREPARE
        val a = SlotStep.ASK_PERSON
        val l = SlotStep.LEAVE
        val b = SlotStep.BESIDE
        // path to (another app's VPN: not allowed, allowed) and (the app's own other VPN: not allowed, allowed)
        val table = mapOf(
            VpnPath.MESH_WAKE to listOf(l, p, b, b),
            VpnPath.MESH_SWITCH to listOf(a, p, b, b),
            VpnPath.MESH_RESTORE to listOf(l, l, b, b),
            VpnPath.VPN_SWITCH to listOf(a, p, p, p),
            VpnPath.VPN_RESTORE to listOf(l, l, l, l),
        )
        assertEquals(VpnPath.values().toSet(), table.keys)
        for ((path, expected) in table) {
            for (allowed in listOf(false, true)) assertEquals("$path none $allowed", p, VpnSlot.step(path, OtherVpn.NONE, allowed))
            assertEquals("$path other", expected.subList(0, 2), listOf(false, true).map { VpnSlot.step(path, OtherVpn.OTHER, it) })
            assertEquals("$path own", expected.subList(2, 4), listOf(false, true).map { VpnSlot.step(path, OtherVpn.TAGENT, it) })
        }
    }

    @Test
    fun `the consent is not asked about while another VPN is on and was not allowed`() {
        var asked = false
        val consent = { asked = true; true }
        MeshPolicy.decide(MeshSource.REMOTE, true, false, OtherVpn.OTHER, false, consent = consent)
        MeshPolicy.decide(MeshSource.PERSON, true, false, OtherVpn.OTHER, false, consent = consent)
        MeshPolicy.decide(MeshSource.REMOTE, true, true, OtherVpn.NONE, false, consent = consent)
        VpnRestore.decide(true, hasProfile = true, coreInstalled = true, alreadyRunning = false, other = OtherVpn.OTHER, consent = consent)
        VpnRestore.decide(false, hasProfile = true, coreInstalled = true, alreadyRunning = false, consent = consent)
        assertFalse(asked)
    }
}
