package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MeshRestoreTest {
    private fun decide(wasUp: Boolean = true, registered: Boolean = true, running: Boolean = false, helper: Boolean = true, other: OtherVpn = OtherVpn.NONE, tooOften: Boolean = false, consent: Boolean = true) =
        MeshRestore.decide(wasUp, registered, running, helper, other, tooOften) { consent }

    @Test
    fun `the state is read from the helper's pid when an older version saved nothing`() {
        assertTrue(MeshRestore.wanted(null, 1234))
        assertFalse(MeshRestore.wanted(null, 0))
        assertFalse(MeshRestore.wanted(false, 1234))
        assertTrue(MeshRestore.wanted(true, 0))
    }

    @Test
    fun `an orderly stop ends it and an error leaves it`() {
        for (reason in listOf(MeshReason.PERSON, MeshReason.IDLE, MeshReason.REMOVED, MeshReason.REVOKED)) assertFalse(reason, MeshRestore.afterStop(true, reason))
        for (reason in listOf(MeshReason.HELPER_FAILED, MeshReason.ESTABLISH_FAILED, MeshReason.NO_HELPER, MeshReason.START_REFUSED)) {
            assertTrue(reason, MeshRestore.afterStop(true, reason))
            assertFalse(reason, MeshRestore.afterStop(false, reason))
        }
    }

    @Test
    fun `it starts only a tunnel that was up, on a member, that does not run`() {
        assertEquals(MeshRestore.Action.START, decide().action)
        assertEquals(MeshRestore.Action.NOTHING, decide(wasUp = false).action)
        assertEquals(MeshRestore.Action.NOTHING, decide(registered = false).action)
        assertEquals(MeshRestore.Action.NOTHING, decide(running = true).action)
    }

    @Test
    fun `it asks with the reason when it cannot start without the person`() {
        assertEquals(MeshReason.NO_HELPER, decide(helper = false).problem)
        assertEquals(MeshRestore.OTHER_VPN, decide(other = OtherVpn.OTHER).problem)
        assertEquals(MeshRestore.OTHER_VPN, decide(other = OtherVpn.TAGENT).problem)
        assertEquals(MeshRestore.NEEDS_CONSENT, decide(consent = false).problem)
        assertEquals(MeshReason.RESTORE_TOO_OFTEN, decide(tooOften = true).problem)
    }

    @Test
    fun `the consent is not asked about while another VPN is on`() {
        // VpnService.prepare would take the slot from that VPN.
        var asked = false
        MeshRestore.decide(true, true, false, true, OtherVpn.OTHER, false) { asked = true; true }
        assertFalse(asked)
    }

    @Test
    fun `only the restores that can repeat by themselves are counted`() {
        assertTrue(MeshRestore.counted(MeshRestore.Reason.RESTART))
        assertTrue(MeshRestore.counted(MeshRestore.Reason.APP))
        assertFalse(MeshRestore.counted(MeshRestore.Reason.UPDATE))
        assertFalse(MeshRestore.counted(MeshRestore.Reason.BOOT))
    }

    @Test
    fun `the notification is posted once until the tunnel is up again, and after an update or a restart`() {
        assertTrue(MeshRestore.notifyNow(MeshRestore.Reason.APP, askedAlready = false))
        assertFalse(MeshRestore.notifyNow(MeshRestore.Reason.APP, askedAlready = true))
        assertFalse(MeshRestore.notifyNow(MeshRestore.Reason.RESTART, askedAlready = true))
        assertTrue(MeshRestore.notifyNow(MeshRestore.Reason.UPDATE, askedAlready = true))
        assertTrue(MeshRestore.notifyNow(MeshRestore.Reason.BOOT, askedAlready = true))
    }

    @Test
    fun `the engine is told why it did not come back`() {
        assertEquals(MeshReport.NEEDS_CONSENT to null, MeshRestore.report(MeshRestore.NEEDS_CONSENT))
        assertEquals(MeshReport.BUSY_VPN to null, MeshRestore.report(MeshRestore.OTHER_VPN))
        assertEquals(MeshReport.ERROR to MeshReason.START_REFUSED, MeshRestore.report(MeshReason.START_REFUSED))
    }

    @Test
    fun `the two VPNs of this app never both come back`() {
        for (meshWasUp in listOf(false, true)) {
            for (vpnWanted in listOf(false, true)) {
                val mesh = decide(wasUp = meshWasUp).action == MeshRestore.Action.START
                val vpn = VpnRestore.decide(vpnWanted, consentGranted = true, hasProfile = true, coreInstalled = true, alreadyRunning = false, meshComingBack = mesh).action == VpnRestore.Action.START
                assertEquals("mesh $meshWasUp vpn $vpnWanted", meshWasUp, mesh)
                assertEquals("mesh $meshWasUp vpn $vpnWanted", vpnWanted && !meshWasUp, vpn)
            }
        }
        // A tunnel that cannot come back by itself leaves the VPN to its own rules.
        assertEquals(MeshRestore.Action.ASK, decide(consent = false).action)
        assertEquals(VpnRestore.Action.START, VpnRestore.decide(true, consentGranted = true, hasProfile = true, coreInstalled = true, alreadyRunning = false).action)
    }
}
