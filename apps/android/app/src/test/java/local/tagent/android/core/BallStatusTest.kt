package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BallStatusTest {
    private val connectionColor = mapOf(
        NotifyConnection.OFF to DotColor.AMBER,
        NotifyConnection.CONNECTING to DotColor.AMBER,
        NotifyConnection.CONNECTED to DotColor.GREEN,
        NotifyConnection.UNREACHABLE to DotColor.AMBER,
        NotifyConnection.ENGINE_TOO_OLD to DotColor.RED,
        NotifyConnection.MAIN_ENGINE_ONLY to DotColor.RED,
    )

    /** The VPN's colour, or null when it adds nothing (off without a problem). */
    private fun vpnColor(vpn: BallVpn, problem: String?): DotColor? = when (vpn) {
        BallVpn.ON -> DotColor.GREEN
        BallVpn.STARTING, BallVpn.STOPPING -> DotColor.AMBER
        BallVpn.OFF -> if (problem.isNullOrBlank()) null else DotColor.RED
    }

    @Test
    fun noDotWhileNothingIsOn() {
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
                val mine = if (!notifications) null else if (needsSignIn || mainOnly) DotColor.RED else connectionColor.getValue(connection)
                val colors = listOfNotNull(mine, vpnColor(vpn, problem))
                val label = "$notifications $needsSignIn $mainOnly $connection $vpn $problem"
                cases++
                if (colors.isEmpty()) {
                    assertNull(label, status)
                    continue
                }
                assertEquals(label, colors.maxByOrNull { it.ordinal }, status!!.color)
                assertEquals(label, colors.size, status.parts.size)
                assertEquals(label, status.color, status.parts.first().color)
                assertTrue(label, status.parts.zipWithNext().all { (a, b) -> a.color.ordinal >= b.color.ordinal })
            }
        }
        assertEquals(2 * 2 * 2 * 6 * 4 * 2, cases)
    }

    @Test
    fun theMainEngineFlagIsRedLikeTheState() {
        val status = BallStatus.of(true, false, true, NotifyConnection.CONNECTING, BallVpn.OFF, null)!!
        assertEquals(StatusPart(DotColor.RED, StatusPart.Kind.MAIN_ENGINE_ONLY, StatusScreen.NOTIFICATIONS), status.parts.single())
        assertEquals("signed out comes first", StatusPart.Kind.SIGNED_OUT, BallStatus.of(true, true, true, NotifyConnection.OFF, BallVpn.OFF, null)!!.parts.single().kind)
    }

    @Test
    fun greenWhenEverythingThatIsOnWorks() {
        val both = BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null)!!
        assertEquals(DotColor.GREEN, both.color)
        assertEquals(listOf(StatusPart.Kind.CONNECTED, StatusPart.Kind.VPN_ON), both.parts.map { it.kind })
        assertTrue(both.problems.isEmpty())
        assertEquals(DotColor.GREEN, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.OFF, null)!!.color)
        assertEquals(DotColor.GREEN, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, null)!!.color)
        assertEquals("a problem left from before does not count while the VPN runs", DotColor.GREEN, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, "old")!!.color)
    }

    @Test
    fun amberWhileSomethingIsTrying() {
        assertEquals(StatusPart.Kind.UNREACHABLE, BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.ON, null)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTING, BallVpn.OFF, null)!!.problems.single().kind)
        assertEquals("the service has not started yet", StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.OFF, BallVpn.OFF, null)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.VPN_STARTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.STARTING, null)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.VPN_STOPPING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.STOPPING, null)!!.problems.single().kind)
    }

    @Test
    fun redWhenSomethingStoppedAndNeedsThePerson() {
        val signedOut = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null)!!
        assertEquals(DotColor.RED, signedOut.color)
        assertEquals(StatusPart(DotColor.RED, StatusPart.Kind.SIGNED_OUT, StatusScreen.NOTIFICATIONS), signedOut.parts.first())
        assertEquals(StatusPart.Kind.MAIN_ENGINE_ONLY, BallStatus.of(true, false, false, NotifyConnection.MAIN_ENGINE_ONLY, BallVpn.OFF, null)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.ENGINE_TOO_OLD, BallStatus.of(true, false, false, NotifyConnection.ENGINE_TOO_OLD, BallVpn.OFF, null)!!.parts.single().kind)
        val vpn = BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "The core stopped")!!
        assertEquals("red wins over amber", DotColor.RED, vpn.color)
        assertEquals(listOf(StatusPart.Kind.VPN_STOPPED, StatusPart.Kind.UNREACHABLE), vpn.problems.map { it.kind })
        assertEquals(StatusScreen.VPN, vpn.parts.first().screen)
    }

    @Test
    fun theConnectionComesFirstAmongEquals() {
        val both = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.OFF, "x")!!
        assertEquals(listOf(StatusScreen.NOTIFICATIONS, StatusScreen.VPN), both.parts.map { it.screen })
    }

    @Test
    fun theDotSitsOnTheEdgeAtTheTopRight() {
        val (x, y) = BallDot.centre(32f)
        assertEquals(11.31f, x, 0.01f)
        assertEquals(-11.31f, y, 0.01f)
        assertEquals(8f, BallDot.diameter(DotColor.GREEN))
        assertEquals(8f, BallDot.diameter(DotColor.AMBER))
        assertEquals("red is larger, so it does not rely on colour alone", 10f, BallDot.diameter(DotColor.RED))
    }

    @Test
    fun theDotStaysInsideTheWindowAndTheScreenAtEveryDockSide() {
        // BallView: a 32 dp ball in a 48 dp window, 4 dp in from an edge at rest, 1.1 times larger while it is moved.
        val ball = 32f
        val halfWindow = 48f / 2f
        val atEdge = ball / 2f + 4f
        for (color in DotColor.values()) {
            val (right, top) = BallDot.reach(ball, color)
            for (scale in listOf(1f, 1.1f)) {
                assertTrue("$color inside the window to the right at $scale", right * scale <= halfWindow)
                assertTrue("$color inside the window to the top at $scale", top * scale <= halfWindow)
            }
            // Docked at the right edge (or the top of the area): the dot never reaches past the screen's edge, so it is never cut.
            assertTrue("$color not cut at the right edge", right <= atEdge)
            assertTrue("$color not cut at the top", top <= atEdge)
        }
    }
}
