package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LineWireTest {
    private val area = Area(0f, 0f, 1000f, 2000f)

    @Test
    fun theLensGrowsOutOfTheEdgeTheLineRestsAt() {
        assertEquals(LensSide.LEFT, LineWire.side(LineEdge.LEFT))
        assertEquals(LensSide.RIGHT, LineWire.side(LineEdge.RIGHT))
    }

    @Test
    fun theWayOfTheLensFollowsTheRegion() {
        assertEquals(LensWay.SIDEWAYS, LineWire.way(Region.LEFT))
        assertEquals(LensWay.SIDEWAYS, LineWire.way(Region.RIGHT))
        assertEquals(LensWay.UP, LineWire.way(Region.UP))
        assertEquals(LensWay.DOWN, LineWire.way(Region.DOWN))
    }

    @Test
    fun everyPullStageShowsItsLensStageAndNoneShowsNone() {
        assertNull(LineWire.lensStage(PullStage.NONE, true))
        assertEquals(LensStage.EARLY, LineWire.lensStage(PullStage.EARLY, true))
        assertEquals(LensStage.ARMED, LineWire.lensStage(PullStage.ARMED, true))
        assertEquals(LensStage.LONG, LineWire.lensStage(PullStage.LONG, true))
        assertNull(LineWire.lensStage(PullStage.BALL, true))
    }

    @Test
    fun theRingKeepsTheMarkOfTheStageItGrewFrom() {
        assertEquals(LensStage.LONG, LineWire.lensStage(PullStage.RING, hasLong = true))
        assertEquals(LensStage.ARMED, LineWire.lensStage(PullStage.RING, hasLong = false))
    }

    @Test
    fun theFrameCarriesTheMarkOfItsStageAndTheRingOnlyInTheRingStage() {
        val back = LensMark.Chevron
        val home = LensMark.Icon(7)
        val early = LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.EARLY, 15f, 500f, 72f, back, home, 0f)!!
        assertEquals(LensLook.EARLY_ARROW, early.markColour)
        val armed = LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.ARMED, 30f, 500f, 72f, back, home, 0f)!!
        assertEquals(back, armed.mark)
        assertEquals(500f, armed.centreY, 0.001f)
        val long = LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.LONG, 80f, 500f, 72f, back, home, 0f)!!
        assertEquals(home, long.mark)
        assertEquals(LensLook.LONG_DEPTH_DP, long.depthDp, 0.001f)
        val ring = LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.RING, 130f, 500f, 72f, back, home, 0.5f)!!
        assertEquals(0.5f, ring.ringProgress, 0.001f)
        assertEquals(0f, long.ringProgress, 0.001f)
    }

    @Test
    fun anUpOrDownPullSitsSixtyDpAheadOfTheFinger() {
        val up = LineWire.spec(LineEdge.RIGHT, Region.UP, PullStage.ARMED, 30f, 500f, null, LensMark.Chevron, LensMark.None, 0f)!!
        assertEquals(500f - LensLook.AHEAD_DP, up.centreY, 0.001f)
        assertEquals(LensSide.RIGHT, up.side)
        // The armed Back chevron points inward whatever the way; the early arrow turns to point along the pull.
        assertEquals(LensWay.SIDEWAYS, up.markWay)
        assertEquals(LensWay.UP, LineWire.spec(LineEdge.RIGHT, Region.UP, PullStage.EARLY, 15f, 500f, null, LensMark.Chevron, LensMark.None, 0f)!!.markWay)
        val down = LineWire.spec(LineEdge.LEFT, Region.DOWN, PullStage.ARMED, 30f, 500f, null, LensMark.Chevron, LensMark.None, 0f)!!
        assertEquals(500f + LensLook.AHEAD_DP, down.centreY, 0.001f)
    }

    @Test
    fun noRegionOrNoStageIsNoLens() {
        assertNull(LineWire.spec(LineEdge.LEFT, null, PullStage.ARMED, 30f, 500f, 72f, LensMark.Chevron, LensMark.None, 0f))
        assertNull(LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.NONE, 12f, 500f, 72f, LensMark.Chevron, LensMark.None, 0f))
        assertNotNull(LineWire.spec(LineEdge.LEFT, Region.RIGHT, PullStage.EARLY, 12f, 500f, 72f, LensMark.Chevron, LensMark.None, 0f))
    }

    @Test
    fun theBallComesOutUnderTheFingerKeptTwentyDpInsideTheGlass() {
        val d = 3f
        assertEquals(60f, LineWire.ballX(0f, area, d), 0.001f)
        assertEquals(60f, LineWire.ballX(30f, area, d), 0.001f)
        assertEquals(400f, LineWire.ballX(400f, area, d), 0.001f)
        assertEquals(940f, LineWire.ballX(999f, area, d), 0.001f)
    }

    @Test
    fun theCursorIsHeldAtTheEdgeUntilTheFingerMovesInward() {
        val geometry = MouseGeometry(3f)
        val screen = Area(0f, 0f, 1000f, 2000f)
        // The ball kept 20 dp inside the left edge: the cursor (46 dp up and left) is clamped to the glass until the ball is more than 46 dp in.
        val at = LineWire.ballX(0f, area, 3f)
        assertEquals(0f, geometry.cursorFor(at, 1000f, area, screen).first, 0.001f)
        val inward = LineWire.ballX(300f, area, 3f)
        assertTrue(geometry.cursorFor(inward, 1000f, area, screen).first > 100f)
    }

    @Test
    fun theLineKeepsItsEdgeUntilTheFingerHasMovedFortyEightDp() {
        val d = 3f
        val handover = PlaceHandover(900f, 1000f, LineEdge.LEFT, PlaceHandover.RELEASE_DP * d)
        // The Place button is on the far (right) edge: the half rule says RIGHT at once, but the line stays at the left.
        assertEquals(LineEdge.LEFT, handover.edge(900f, 1000f, LineEdge.RIGHT))
        assertEquals(LineEdge.LEFT, handover.edge(900f, 1100f, LineEdge.RIGHT))
        // 48 dp = 144 px of travel: from then on the rule's edge counts, also when the finger comes back.
        assertEquals(LineEdge.RIGHT, handover.edge(900f, 1150f, LineEdge.RIGHT))
        assertEquals(LineEdge.LEFT, handover.edge(900f, 1000f, LineEdge.LEFT))
        assertEquals(LineEdge.RIGHT, handover.edge(900f, 1000f, LineEdge.RIGHT))
    }

    @Test
    fun aHandOverThatNeverMovesNeverJumpsSides() {
        val handover = PlaceHandover(900f, 1000f, LineEdge.LEFT, 144f)
        assertEquals(LineEdge.LEFT, handover.edge(905f, 1004f, LineEdge.RIGHT))
    }
}
