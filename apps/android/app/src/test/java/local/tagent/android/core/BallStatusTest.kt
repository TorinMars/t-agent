package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BallStatusTest {
    private val connectionLevel = mapOf(
        NotifyConnection.OFF to StatusLevel.TRYING,
        NotifyConnection.CONNECTING to StatusLevel.TRYING,
        NotifyConnection.CONNECTED to StatusLevel.WORKING,
        NotifyConnection.UNREACHABLE to StatusLevel.TRYING,
        NotifyConnection.ENGINE_TOO_OLD to StatusLevel.NEEDS_YOU,
        NotifyConnection.MAIN_ENGINE_ONLY to StatusLevel.NEEDS_YOU,
    )

    /** The VPN's level, or null when it adds nothing (off without a problem). */
    private fun vpnLevel(vpn: BallVpn, problem: String?): StatusLevel? = when (vpn) {
        BallVpn.ON -> StatusLevel.WORKING
        BallVpn.STARTING, BallVpn.STOPPING -> StatusLevel.TRYING
        BallVpn.OFF -> if (problem.isNullOrBlank()) null else StatusLevel.NEEDS_YOU
    }

    @Test
    fun nothingWhileNothingIsOn() {
        for (connection in NotifyConnection.values()) {
            for (needsSignIn in listOf(false, true)) {
                for (problem in listOf(null, "", "  ")) {
                    assertNull("$connection $needsSignIn '$problem'", BallStatus.of(false, needsSignIn, false, connection, BallVpn.OFF, problem))
                }
            }
        }
    }

    @Test
    fun everyCombinationIsTheWorstOfItsParts() {
        val flags = listOf(false, true)
        var cases = 0
        for (notifications in flags) for (needsSignIn in flags) for (mainOnly in flags) for (connection in NotifyConnection.values()) {
            for (vpn in BallVpn.values()) for (problem in listOf(null, "The core stopped")) {
                val status = BallStatus.of(notifications, needsSignIn, mainOnly, connection, vpn, problem)
                val mine = if (!notifications) null else if (needsSignIn || mainOnly) StatusLevel.NEEDS_YOU else connectionLevel.getValue(connection)
                val levels = listOfNotNull(mine, vpnLevel(vpn, problem))
                val label = "$notifications $needsSignIn $mainOnly $connection $vpn $problem"
                cases++
                if (levels.isEmpty()) {
                    assertNull(label, status)
                    continue
                }
                assertEquals(label, levels.maxByOrNull { it.ordinal }, status!!.level)
                assertEquals(label, levels.size, status.parts.size)
                assertEquals(label, status.level, status.parts.first().level)
                assertTrue(label, status.parts.zipWithNext().all { (a, b) -> a.level.ordinal >= b.level.ordinal })
            }
        }
        assertEquals(2 * 2 * 2 * 6 * 4 * 2, cases)
    }

    @Test
    fun theMainEngineFlagNeedsThePersonLikeTheState() {
        val status = BallStatus.of(true, false, true, NotifyConnection.CONNECTING, BallVpn.OFF, null)!!
        assertEquals(StatusPart(StatusLevel.NEEDS_YOU, StatusPart.Kind.MAIN_ENGINE_ONLY, StatusScreen.NOTIFICATIONS), status.parts.single())
        assertEquals("signed out comes first", StatusPart.Kind.SIGNED_OUT, BallStatus.of(true, true, true, NotifyConnection.OFF, BallVpn.OFF, null)!!.parts.single().kind)
    }

    @Test
    fun workingWhenEverythingThatIsOnWorks() {
        val both = BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null)!!
        assertEquals(StatusLevel.WORKING, both.level)
        assertEquals(listOf(StatusPart.Kind.CONNECTED, StatusPart.Kind.VPN_ON), both.parts.map { it.kind })
        assertTrue(both.problems.isEmpty())
        assertEquals(StatusLevel.WORKING, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.OFF, null)!!.level)
        assertEquals(StatusLevel.WORKING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, null)!!.level)
        assertEquals("a problem left from before does not count while the VPN runs", StatusLevel.WORKING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, "old")!!.level)
    }

    @Test
    fun tryingWhileSomethingIsTrying() {
        assertEquals(StatusPart.Kind.UNREACHABLE, BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.ON, null)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTING, BallVpn.OFF, null)!!.problems.single().kind)
        assertEquals("the service has not started yet", StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.OFF, BallVpn.OFF, null)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.VPN_STARTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.STARTING, null)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.VPN_STOPPING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.STOPPING, null)!!.problems.single().kind)
    }

    @Test
    fun needsYouWhenSomethingStoppedAndNeedsThePerson() {
        val signedOut = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null)!!
        assertEquals(StatusLevel.NEEDS_YOU, signedOut.level)
        assertEquals(StatusPart(StatusLevel.NEEDS_YOU, StatusPart.Kind.SIGNED_OUT, StatusScreen.NOTIFICATIONS), signedOut.parts.first())
        assertEquals(StatusPart.Kind.MAIN_ENGINE_ONLY, BallStatus.of(true, false, false, NotifyConnection.MAIN_ENGINE_ONLY, BallVpn.OFF, null)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.ENGINE_TOO_OLD, BallStatus.of(true, false, false, NotifyConnection.ENGINE_TOO_OLD, BallVpn.OFF, null)!!.parts.single().kind)
        val vpn = BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "The core stopped")!!
        assertEquals("needs you wins over trying", StatusLevel.NEEDS_YOU, vpn.level)
        assertEquals(listOf(StatusPart.Kind.VPN_STOPPED, StatusPart.Kind.UNREACHABLE), vpn.problems.map { it.kind })
        assertEquals(StatusScreen.VPN, vpn.parts.first().screen)
    }

    @Test
    fun theConnectionComesFirstAmongEquals() {
        val both = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.OFF, "x")!!
        assertEquals(listOf(StatusScreen.NOTIFICATIONS, StatusScreen.VPN), both.parts.map { it.screen })
    }
}
