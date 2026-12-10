package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    fun theWheelBadgeTheStatusDotAndTheFormsAreGone() {
        for (name in listOf("BallBadge", "BallDot", "DotColor", "BallForm", "BallForms", "Capsule", "WheelModel", "Detents", "SwipeLane", "BallTool",
            "PointerTrail", "MouseTarget", "TerminalBox", "PageFrame", "CopyGate", "BallScript", "MousePhase")) {
            try {
                Class.forName("local.tagent.android.core.$name")
                fail("$name is still there")
            } catch (_: ClassNotFoundException) {
            }
        }
    }

    // ---- The line ("Look" in docs/design/android-floating-ball.md) ----

    private val d = 2.75f
    private val phone = Area(0f, 66f, 1080f, 2250f)

    @Test
    fun theLineIsFourDpWideFortyTallTwoDpInAndTheBoxIsSixteenBySixtyFour() {
        assertEquals(4f, LineLook.WIDTH_DP)
        assertEquals(40f, LineLook.HEIGHT_DP)
        assertEquals(2f, LineLook.INSET_DP)
        assertEquals(1f, LineLook.OUTLINE_DP)
        assertEquals(16f, LineLook.BOX_WIDTH_DP)
        assertEquals(64f, LineLook.BOX_HEIGHT_DP)
        assertEquals(0.85f, LineLook.FILL_ALPHA)
        assertEquals(0xE3E8F0, LineLook.LIGHT_RGB)
        assertEquals(0x1C2229, LineLook.OUTLINE_RGB)
        assertEquals("the end is a full round: half the width", 2f * d, LineLook.radiusPx(d), 0f)
    }

    @Test
    fun theBoxIsAtTheEdgeAndCentredOnTheLine() {
        val cy = 1200f
        val left = LineLook.box(EdgeDock.LEFT, cy, phone, d)
        assertEquals(0f, left.left, 0f)
        assertEquals(16f * d, left.width, 0.001f)
        assertEquals(64f * d, left.height, 0.001f)
        assertEquals("centred on the ball's height", cy, (left.top + left.bottom) / 2f, 0.001f)
        val right = LineLook.box(EdgeDock.RIGHT, cy, phone, d)
        assertEquals(1080f, right.right, 0f)
        assertEquals(1080f - 16f * d, right.left, 0.001f)
        assertEquals(left.top, right.top, 0f)
        // The bar in it: 2 dp from the screen's edge, 4 dp wide, 40 dp tall, on the same centre.
        val barL = LineLook.bar(EdgeDock.LEFT, cy, left, d)
        assertEquals(2f * d, barL.left, 0.001f)
        assertEquals(6f * d, barL.right, 0.001f)
        assertEquals(40f * d, barL.height, 0.001f)
        assertEquals(cy, left.top + (barL.top + barL.bottom) / 2f, 0.001f)
        val barR = LineLook.bar(EdgeDock.RIGHT, cy, right, d)
        assertEquals("2 dp from the right edge", right.width - 2f * d, barR.right, 0.001f)
        assertEquals(4f * d, barR.width, 0.001f)
        assertEquals(barL.top, barR.top, 0f)
    }

    @Test
    fun theBoxAndTheBarStayInsideTheAreaAndTheOutlineInsideTheBox() {
        // From the top of the area to the bottom, and with the ball lifted above a keyboard (any centre the ball can have).
        for (cy in listOf(66f + 20f * d, 600f, 1200f, 2250f - 20f * d)) {
            for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) {
                val box = LineLook.box(dock, cy, phone, d)
                assertTrue("$dock at $cy: box inside the area", box.top >= phone.top - 0.001f && box.bottom <= phone.bottom + 0.001f)
                val bar = LineLook.bar(dock, cy, box, d)
                val out = LineLook.OUTLINE_DP * d
                assertTrue("$dock at $cy: the bar and its outline inside the box",
                    bar.left - out >= 0f && bar.right + out <= box.width && bar.top - out >= 0f && bar.bottom + out <= box.height)
                // On the ball's centre, but for the 1 dp the outline needs inside the box when the ball is at the very top or bottom of the area.
                assertEquals("$dock at $cy: the bar is on the ball's centre", cy, box.top + (bar.top + bar.bottom) / 2f, out + 0.001f)
            }
        }
    }

    @Test
    fun aBoxThatDoesNotFitStaysInsideTheAreaAndTheBarKeepsToTheBall() {
        // A ball at the very top (centre 20 dp from the area's top): the 64 dp box would reach 12 dp above the area, so it starts at the area's top.
        val cy = 66f + 20f * d
        val box = LineLook.box(EdgeDock.LEFT, cy, phone, d)
        assertEquals(66f, box.top, 0f)
        val bar = LineLook.bar(EdgeDock.LEFT, cy, box, d)
        assertEquals("1 dp off the centre: its outline needs the room", cy, box.top + (bar.top + bar.bottom) / 2f, 1f * d + 0.001f)
        assertEquals(1f * d, bar.top, 0.001f)
        // With the keyboard up the ball's centre may be 16 dp from the top: the bar then sits at the box's top, 5 dp off the ball's centre at most.
        val low = 66f + 16f * d
        val lowBox = LineLook.box(EdgeDock.RIGHT, low, phone, d)
        val lowBar = LineLook.bar(EdgeDock.RIGHT, low, lowBox, d)
        assertEquals(1f * d, lowBar.top, 0.001f)
        assertEquals(5f * d, Math.abs(low - (lowBox.top + (lowBar.top + lowBar.bottom) / 2f)), 0.001f)
    }

    @Test
    fun theLineHasTheLightFillAndAStateTakesOverOpaque() {
        assertEquals(0.85f, LineLook.fillAlpha(BallEdge.NONE))
        assertEquals(1f, LineLook.fillAlpha(BallEdge.ORANGE))
        assertEquals(1f, LineLook.fillAlpha(BallEdge.RED))
    }

    @Test
    fun theSystemIsAskedToKeepOnlyTheBoxOutOfItsBackGesture() {
        val box = LineLook.box(EdgeDock.LEFT, 1200f, phone, d)
        // At rest the window is the box: all of it.
        assertEquals(Area(0f, 0f, box.width, box.height), LineLook.exclusion(box, box))
        // While the ball is out, its 48 dp window (centred 20 dp from the edge, 4 dp past it) holds a part of the box: that part, in the window's coordinates.
        val window = Area(-4f * d, 1200f - 24f * d, 44f * d, 1200f + 24f * d)
        val part = LineLook.exclusion(box, window)!!
        assertEquals(4f * d, part.left, 0.001f)
        assertEquals(20f * d, part.right, 0.001f)
        assertEquals(0f, part.top, 0.001f)
        assertEquals(48f * d, part.bottom, 0.001f)
        assertNull("a window away from the box", LineLook.exclusion(box, Area(300f, 300f, 400f, 400f)))
        assertNull("touching only", LineLook.exclusion(box, Area(box.right, box.top, box.right + 50f, box.bottom)))
        // What is asked is far under the 200 dp the system allows along one edge.
        assertTrue(box.height / d <= LineLook.EXCLUSION_LIMIT_DP)
        assertEquals(200f, LineLook.EXCLUSION_LIMIT_DP)
    }

    @Test
    fun aLineNeedsAnEdge() {
        try {
            LineLook.box(EdgeDock.NONE, 100f, phone, d)
            fail("no line without an edge")
        } catch (_: IllegalArgumentException) {
        }
    }
}
