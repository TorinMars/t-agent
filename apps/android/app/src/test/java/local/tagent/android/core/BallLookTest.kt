package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class BallLookTest {
    @Test
    fun theRingShowsOnlyTryingAndNeedsYou() {
        assertEquals("nothing on: the plain look", BallEdge.NONE, BallEdge.of(null as BallStatus?))
        assertEquals(BallEdge.NONE, BallEdge.of(StatusLevel.WORKING))
        assertEquals(BallEdge.ORANGE, BallEdge.of(StatusLevel.TRYING))
        assertEquals(BallEdge.RED, BallEdge.of(StatusLevel.NEEDS_YOU))
        val flags = listOf(false, true)
        var cases = 0
        for (notifications in flags) for (needsSignIn in flags) for (mainOnly in flags) for (connection in NotifyConnection.values()) {
            for (vpn in BallVpn.values()) for (problem in listOf(null, "The core stopped")) {
                val status = BallStatus.of(notifications, needsSignIn, mainOnly, connection, vpn, problem)
                val expected = when (status?.level) {
                    null, StatusLevel.WORKING -> BallEdge.NONE
                    StatusLevel.TRYING -> BallEdge.ORANGE
                    StatusLevel.NEEDS_YOU -> BallEdge.RED
                }
                assertEquals("$notifications $needsSignIn $mainOnly $connection $vpn $problem", expected, BallEdge.of(status))
                cases++
            }
        }
        assertEquals(2 * 2 * 2 * 6 * 4 * 2, cases)
        // The cases by name: working never changes the look (no green anywhere).
        assertEquals(BallEdge.NONE, BallEdge.of(BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null)))
        assertEquals(BallEdge.ORANGE, BallEdge.of(BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.ON, null)))
        assertEquals(BallEdge.ORANGE, BallEdge.of(BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.STARTING, null)))
        assertEquals(BallEdge.RED, BallEdge.of(BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null)))
        assertEquals("red wins over orange", BallEdge.RED, BallEdge.of(BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "x")))
    }

    @Test
    fun theStatesRingsAreWiderSoTheyDoNotRelyOnColourAlone() {
        assertEquals(1.25f, BallLook.ringWidth(BallEdge.NONE))
        assertEquals(2f, BallLook.ringWidth(BallEdge.ORANGE))
        assertEquals(2.5f, BallLook.ringWidth(BallEdge.RED))
        // Every ring starts at the same outer radius, inside the disc's rim, with the slate band outside it.
        assertEquals(15.25f, BallLook.ringOuter, 0.001f)
        for (edge in BallEdge.values()) assertTrue("$edge ring inside the disc", BallLook.ringInner(edge) > 0f && BallLook.ringOuter < BallLook.RADIUS_DP)
    }

    @Test
    fun theWheelSitsInsideTheRingAtEveryState() {
        val inner = BallEdge.values().minOf { BallLook.ringInner(it) }
        for (shape in BallLook.wheelOutlines) {
            assertTrue("$shape clears the widest ring by a dp: ${inner - shape.reach}", inner - shape.reach >= 1f)
        }
        // Each light or slate part is inside its dark outline shape.
        for ((outline, part) in listOf(BallLook.tabOut to BallLook.tabIn, BallLook.rimOut to BallLook.rimIn, BallLook.bodyOut to BallLook.body)) {
            assertTrue(outline.halfWidth > part.halfWidth && outline.halfHeight > part.halfHeight)
        }
        // The tabs show beside the rims' outline, the rims beside the body's.
        assertTrue(BallLook.tabIn.halfWidth > BallLook.rimOut.halfWidth)
        assertTrue(BallLook.rimIn.halfWidth > BallLook.bodyOut.halfWidth)
        // The ribs are inside the wheel's body, round caps included.
        val ribs = BallLook.ribs()
        assertEquals(BallLook.RIBS, ribs.size)
        assertEquals(0f, ribs[ribs.size / 2], 0.001f)
        for (y in ribs) assertTrue("rib at $y", kotlin.math.abs(y) + BallLook.RIB_DP / 2f < BallLook.body.halfHeight)
        assertTrue(BallLook.RIB_HALF_DP + BallLook.RIB_DP / 2f < BallLook.body.halfWidth)
    }

    @Test
    fun nothingIsCutInTheWindowOrAtEitherScreenEdge() {
        // BallView: a 32 dp ball in a 48 dp window, 4 dp in from an edge at rest, 1.1 times larger while it is moved. The drawing is round and centred,
        // so the left, right, top and bottom are the same: nothing reaches past the window or the screen's edge.
        val halfWindow = 48f / 2f
        val toScreenEdge = 32f / 2f + 4f
        for (moving in listOf(false, true)) for (scale in listOf(1f, 1.1f)) {
            val reach = BallLook.reach(scale, moving)
            assertTrue("inside the window: $reach at $scale moving=$moving", reach <= halfWindow)
            assertTrue("not cut at a screen edge: $reach at $scale moving=$moving", reach <= toScreenEdge)
        }
        assertEquals(18.7f, BallLook.reach(1.1f, true), 0.001f)
    }

    @Test
    fun theWheelBadgeAndTheStatusDotAreGone() {
        for (name in listOf("BallBadge", "BallDot", "DotColor")) {
            try {
                Class.forName("local.tagent.android.core.$name")
                fail("$name is still there")
            } catch (_: ClassNotFoundException) {
            }
        }
    }
}
