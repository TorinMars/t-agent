package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatBallTest {
    // px: a tap's slop 16, the swipe starting (and the cancel zone) at 20, the long press's slop 12; the double tap 250 ms, the long press 500, the hold 300.
    private fun touch() = BallTouch(BallTouch.Config(slop = 16f, axis = 20f, holdSlop = 12f))

    private val defaults = BallGestures.recognition(GestureAssignment.DEFAULT)
    private val reach = Reach(left = 144f, right = 144f, up = null, down = 144f)
    private fun plan(r: Recognition = defaults, reach: Reach = this.reach) = TouchPlan(r, reach)
    private fun assigned(vararg pairs: Pair<GestureSlot, GestureAction>) = BallGestures.recognition(GestureAssignment(pairs.toMap()))
    private val allNone = GestureAssignment(GestureSlot.entries.associateWith { GestureAction.NONE })

    // ---- The regions and the swipes ----

    /** The finger at [degrees] (0 right, 90 down, screen y down) and 100 px from the touch. */
    private fun at(degrees: Double): Pair<Float, Float> =
        (100.0 * Math.cos(Math.toRadians(degrees))).toFloat() to (100.0 * Math.sin(Math.toRadians(degrees))).toFloat()

    private fun regionAtDegrees(degrees: Double, previous: Region? = null): Region = at(degrees).let { SwipeRules.regionAt(it.first, it.second, previous) }

    @Test
    fun theBorderOfEveryRegionIsADiagonal() {
        // Both sides of each of the four diagonals (8 sides), with no previous region.
        assertEquals(Region.RIGHT, regionAtDegrees(44.0))
        assertEquals(Region.DOWN, regionAtDegrees(46.0))
        assertEquals(Region.DOWN, regionAtDegrees(134.0))
        assertEquals(Region.LEFT, regionAtDegrees(136.0))
        assertEquals(Region.LEFT, regionAtDegrees(224.0))
        assertEquals(Region.UP, regionAtDegrees(226.0))
        assertEquals(Region.UP, regionAtDegrees(314.0))
        assertEquals(Region.RIGHT, regionAtDegrees(316.0))
        // The four directions themselves, and exactly on a diagonal (up or down, as the lane rule of the page does).
        assertEquals(Region.RIGHT, SwipeRules.regionAt(50f, 0f))
        assertEquals(Region.LEFT, SwipeRules.regionAt(-50f, 0f))
        assertEquals(Region.UP, SwipeRules.regionAt(0f, -50f))
        assertEquals(Region.DOWN, SwipeRules.regionAt(0f, 50f))
        assertEquals(Region.UP, SwipeRules.regionAt(50f, -50f))
        assertEquals(Region.DOWN, SwipeRules.regionAt(-50f, 50f))
        assertTrue(Region.LEFT.sideways && Region.RIGHT.sideways && !Region.UP.sideways && !Region.DOWN.sideways)
    }

    @Test
    fun aFingerStaysInItsRegionUntilItIsTenDegreesPastTheBorder() {
        // From the right: 45 to 55 degrees past its centre it stays, then it changes (down side and up side).
        assertEquals(Region.RIGHT, regionAtDegrees(50.0, Region.RIGHT))
        assertEquals(Region.RIGHT, regionAtDegrees(54.0, Region.RIGHT))
        assertEquals(Region.DOWN, regionAtDegrees(56.0, Region.RIGHT))
        assertEquals(Region.RIGHT, regionAtDegrees(-54.0, Region.RIGHT))
        assertEquals(Region.UP, regionAtDegrees(-56.0, Region.RIGHT))
        // From down, and from up (the angle wraps around at 180 degrees).
        assertEquals(Region.DOWN, regionAtDegrees(36.0, Region.DOWN))
        assertEquals(Region.RIGHT, regionAtDegrees(34.0, Region.DOWN))
        assertEquals(Region.UP, regionAtDegrees(-37.0, Region.UP))
        assertEquals(Region.RIGHT, regionAtDegrees(-33.0, Region.UP))
        assertEquals(Region.LEFT, regionAtDegrees(-130.0, Region.LEFT))
        assertEquals(Region.UP, regionAtDegrees(-124.0, Region.LEFT))
        assertEquals(Region.LEFT, regionAtDegrees(130.0, Region.LEFT))
        assertEquals(Region.DOWN, regionAtDegrees(124.0, Region.LEFT))
        // A finger shaking on the diagonal keeps the region it came from, whichever it is.
        for (degrees in listOf(44.0, 45.0, 46.0, 45.5, 44.5)) {
            assertEquals(Region.RIGHT, regionAtDegrees(degrees, Region.RIGHT))
            assertEquals(Region.DOWN, regionAtDegrees(degrees, Region.DOWN))
        }
    }

    @Test
    fun theSlotFollowsTheRegionAndTheDistanceAlongItsOwnDirection() {
        val r = Reach(left = 144f, right = 144f, up = 100f, down = 144f)
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.RIGHT, 143f, 0f, 20f, r))
        assertEquals(GestureSlot.SIDE_LONG, SwipeRules.slotAt(Region.RIGHT, 144f, 0f, 20f, r))
        assertEquals("either way", GestureSlot.SIDE_LONG, SwipeRules.slotAt(Region.LEFT, -150f, 0f, 20f, r))
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.LEFT, -143f, 0f, 20f, r))
        assertEquals(GestureSlot.DOWN_SHORT, SwipeRules.slotAt(Region.DOWN, 0f, 143f, 20f, r))
        assertEquals(GestureSlot.DOWN_LONG, SwipeRules.slotAt(Region.DOWN, 0f, 144f, 20f, r))
        assertEquals(GestureSlot.UP_SHORT, SwipeRules.slotAt(Region.UP, 0f, -99f, 20f, r))
        assertEquals(GestureSlot.UP_LONG, SwipeRules.slotAt(Region.UP, 0f, -100f, 20f, r))
        // Along the region's own direction: the other axis does not count, however far the finger is.
        assertEquals(GestureSlot.SIDE_LONG, SwipeRules.slotAt(Region.RIGHT, 150f, 100f, 20f, r))
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.RIGHT, 100f, 100f, 20f, r))
        assertEquals(GestureSlot.UP_LONG, SwipeRules.slotAt(Region.UP, 80f, -110f, 20f, r))
        assertEquals(GestureSlot.UP_SHORT, SwipeRules.slotAt(Region.UP, 90f, -90f, 20f, r))
        // Inside the cancel zone (a circle round the touch), and with no region: nothing.
        assertNull(SwipeRules.slotAt(Region.RIGHT, 14f, 14f, 20f, r))
        assertNull(SwipeRules.slotAt(Region.RIGHT, 19f, 0f, 20f, r))
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.RIGHT, 20f, 0f, 20f, Reach.NONE))
        assertNull(SwipeRules.slotAt(null, 500f, 0f, 20f, r))
        // A way with one action has no threshold.
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.RIGHT, 5000f, 0f, 20f, Reach.NONE))
        assertEquals(GestureSlot.UP_SHORT, SwipeRules.slotAt(Region.UP, 0f, -5000f, 20f, Reach.NONE))
    }

    @Test
    fun theFirstTravelStartsASwipeAndTheBallFollowsInEveryDirection() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        assertEquals(emptyList<BallEvent>(), t.move(510f, 505f, 10))
        val side = t.move(470f, 505f, 20)
        assertEquals(BallEvent.SwipeStart, side[0])
        assertEquals(BallEvent.SwipeMove(-30f, 5f, Region.LEFT, GestureSlot.SIDE_SHORT), side[1])
        // Turning up: the ball follows in both axes and the region changes (no lane is kept).
        assertEquals(listOf(BallEvent.SwipeMove(-30f, -200f, Region.UP, GestureSlot.UP_SHORT)), t.move(470f, 300f, 30))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.UP_SHORT, false)), t.up(470f, 300f, 40))
        val v = touch()
        v.down(500f, 500f, 0, plan())
        val down = v.move(505f, 525f, 10)
        assertEquals(BallEvent.SwipeStart, down[0])
        assertEquals(BallEvent.SwipeMove(5f, 25f, Region.DOWN, GestureSlot.DOWN_SHORT), down[1])
        assertEquals("a vertical start that turns sideways ends sideways", listOf(BallEvent.SwipeMove(300f, 25f, Region.RIGHT, GestureSlot.SIDE_LONG)), v.move(800f, 525f, 20))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_LONG, false)), v.up(800f, 525f, 40))
    }

    @Test
    fun aDiagonalDragEndingUpIsUp() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(510f, 480f, 10) // up and a little right
        t.move(520f, 420f, 30)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.UP_SHORT, false)), t.up(520f, 420f, 50))
        // Exactly on the diagonal it is up (the page's lane rule breaks a tie the same way).
        val d = touch()
        d.down(500f, 500f, 0, plan())
        assertEquals(BallEvent.SwipeMove(60f, -60f, Region.UP, GestureSlot.UP_SHORT), d.move(560f, 440f, 10)[1])
    }

    @Test
    fun anArcFromUpToSidewaysEndsSidewaysAndTheBorderHasAHysteresis() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        assertEquals(Region.UP, (t.move(500f, 440f, 10)[1] as BallEvent.SwipeMove).region)
        // Past the diagonal (|dx| > |dy|) but not 10 degrees past it: still up.
        assertEquals(listOf(BallEvent.SwipeMove(90f, -70f, Region.UP, GestureSlot.UP_SHORT)), t.move(590f, 430f, 20))
        // Well past it: sideways, short at 120 px.
        assertEquals(listOf(BallEvent.SwipeMove(120f, -60f, Region.RIGHT, GestureSlot.SIDE_SHORT)), t.move(620f, 440f, 30))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), t.up(620f, 440f, 40))
        // The lift is judged by where the finger is then, with the same hysteresis.
        val u = touch()
        u.down(500f, 500f, 0, plan())
        u.move(500f, 440f, 10)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.UP_SHORT, false)), u.up(590f, 430f, 20))
    }

    @Test
    fun shortAndLongAreDecidedAtTheLiftByTheDistanceFromTheTouch() {
        fun side(dx: Float): List<BallEvent> {
            val t = touch()
            t.down(500f, 500f, 0, plan())
            t.move(500f + dx, 500f, 50)
            return t.up(500f + dx, 500f, 100)
        }
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), side(143f))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_LONG, false)), side(144f))
        assertEquals("either way", listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_LONG, false)), side(-150f))
        // Up has no threshold in the defaults (both slots open T-Agent): any length is the short slot.
        val u = touch()
        u.down(500f, 500f, 0, plan())
        u.move(500f, 100f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.UP_SHORT, false)), u.up(500f, 100f, 80))
        val d = touch()
        d.down(500f, 500f, 0, plan())
        d.move(500f, 700f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_LONG, false)), d.up(500f, 700f, 80))
        // A diagonal drag down and right: down while |dy| leads, measured along down.
        val g = touch()
        g.down(500f, 500f, 0, plan())
        g.move(560f, 600f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_SHORT, false)), g.up(560f, 600f, 80))
        val h = touch()
        h.down(500f, 500f, 0, plan())
        h.move(560f, 650f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_LONG, false)), h.up(560f, 650f, 80))
    }

    @Test
    fun aSwipeThatComesBackInsideTheCancelZoneDoesNothing() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(400f, 500f, 50)
        assertEquals(listOf(BallEvent.SwipeMove(-19f, 0f, null, null)), t.move(481f, 500f, 80))
        assertEquals(listOf(BallEvent.SwipeEnd(null, false)), t.up(481f, 500f, 100))
        // Also the other way past the touch, still inside the zone.
        val v = touch()
        v.down(500f, 500f, 0, plan())
        v.move(500f, 560f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(null, false)), v.up(500f, 485f, 90))
        // The zone is a circle: a diagonal point 19.8 px away is inside, 20.5 px outside.
        val c = touch()
        c.down(500f, 500f, 0, plan())
        c.move(500f, 560f, 50)
        assertEquals(listOf(BallEvent.SwipeMove(14f, 14f, null, null)), c.move(514f, 514f, 60))
        assertEquals(listOf(BallEvent.SwipeEnd(null, false)), c.up(514f, 514f, 70))
        // A cancelled touch runs nothing.
        val x = touch()
        x.down(500f, 500f, 0, plan())
        x.move(300f, 500f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(null, true)), x.cancel(60))
    }

    @Test
    fun theRegionStartsAgainAfterTheFingerCameBackToTheCancelZone() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(500f, 440f, 10) // up
        t.move(500f, 495f, 20) // back inside: no region
        // 41 degrees from up: it would stay up with the hysteresis, but the region begins anew here, and |dx| > |dy| is sideways.
        assertEquals(listOf(BallEvent.SwipeMove(30f, -26f, Region.RIGHT, GestureSlot.SIDE_SHORT)), t.move(530f, 474f, 30))
    }

    @Test
    fun crossingTheLongThresholdEitherWayIsOneTick() {
        assertTrue(SwipeRules.crossed(GestureSlot.SIDE_SHORT, GestureSlot.SIDE_LONG))
        assertTrue(SwipeRules.crossed(GestureSlot.DOWN_LONG, GestureSlot.DOWN_SHORT))
        assertFalse("leaving the cancel zone is no tick", SwipeRules.crossed(null, GestureSlot.SIDE_SHORT))
        assertFalse(SwipeRules.crossed(GestureSlot.SIDE_SHORT, GestureSlot.SIDE_SHORT))
        assertFalse("up and down are not the same way", SwipeRules.crossed(GestureSlot.UP_SHORT, GestureSlot.DOWN_SHORT))
    }

    @Test
    fun crossingABorderThatChangesTheSlotIsOneTick() {
        assertTrue(SwipeRules.borderCrossed(GestureSlot.UP_SHORT, GestureSlot.SIDE_SHORT))
        assertTrue(SwipeRules.borderCrossed(GestureSlot.SIDE_LONG, GestureSlot.DOWN_SHORT))
        assertFalse("the same slot: the region changed but the slot did not (left to right)", SwipeRules.borderCrossed(GestureSlot.SIDE_SHORT, GestureSlot.SIDE_SHORT))
        assertFalse("short to long is the other tick", SwipeRules.borderCrossed(GestureSlot.SIDE_SHORT, GestureSlot.SIDE_LONG))
        assertFalse("leaving the cancel zone", SwipeRules.borderCrossed(null, GestureSlot.UP_SHORT))
        assertFalse("coming back into it", SwipeRules.borderCrossed(GestureSlot.UP_SHORT, null))
    }

    @Test
    fun theLongThresholdFollowsTheRoomToTheEdge() {
        val density = 2.75f
        assertEquals("plenty of room", 72f * density, SwipeRules.longAt(1000f, density), 0.01f)
        assertEquals("near the edge: 12 dp inside it", (60f - 12f) * density, SwipeRules.longAt(60f * density, density), 0.01f)
        assertEquals("never shorter than 32 dp", 32f * density, SwipeRules.longAt(20f * density, density), 0.01f)
    }

    // ---- The hold ----

    @Test
    fun aFingerStillInTheSidewaysRegionAtTheHoldTimeIsTheTool() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(470f, 500f, 40) // the sideways region at 40 ms
        assertEquals(340L, t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(339))
        assertEquals(listOf(BallEvent.ToolStart(470f, 500f), BallEvent.ToolMove(470f, 500f, 340)), t.tick(340))
        assertNull("no timer while the tool is out", t.deadline())
        assertEquals(listOf(BallEvent.ToolMove(300f, 400f, 500)), t.move(300f, 400f, 500))
        assertEquals(listOf(BallEvent.ToolEnd(300f, 400f, 900, false)), t.up(300f, 400f, 900))
    }

    @Test
    fun theHoldClockRunsInTheSidewaysRegionAndStartsAgainWhenTheFingerLeavesIt() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(470f, 500f, 40) // sideways since 40
        assertEquals(340L, t.deadline())
        t.move(480f, 420f, 100) // up: out of the region, no clock
        assertNull(t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(340))
        assertEquals(emptyList<BallEvent>(), t.tick(5000))
        // The finger is sideways again (the arc from up, drawn to the left): the clock starts at 200.
        t.move(400f, 490f, 200)
        assertEquals(500L, t.deadline())
        // A move inside the region does not restart it.
        t.move(380f, 495f, 300)
        assertEquals(500L, t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(499))
        assertEquals(BallEvent.ToolStart(380f, 495f), t.tick(500)[0])
        // Back into the cancel zone also ends it.
        val z = touch()
        z.down(500f, 500f, 0, plan())
        z.move(470f, 500f, 40)
        z.move(495f, 500f, 100)
        assertNull(z.deadline())
        z.move(450f, 500f, 150)
        assertEquals(450L, z.deadline())
    }

    @Test
    fun anArcFromUpToSidewaysStartsTheHoldClockOnlyInTheSidewaysRegion() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(500f, 440f, 40)
        assertNull("up: no hold", t.deadline())
        t.move(400f, 470f, 100)
        assertEquals(400L, t.deadline())
        assertEquals(BallEvent.ToolStart(400f, 470f), t.tick(400)[0])
    }

    @Test
    fun aQuickSidewaysFlickIsAlwaysASwipe() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(470f, 500f, 40)
        t.move(300f, 500f, 120)
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_LONG, false)), t.up(300f, 500f, 339))
        assertNull(t.deadline())
    }

    @Test
    fun withTheHoldSetToNoneAHeldPullStaysASwipeAndNoTimerRuns() {
        val r = assigned(GestureSlot.HOLD to GestureAction.NONE)
        assertFalse(r.holdTool)
        val t = touch()
        t.down(500f, 500f, 0, plan(r))
        t.move(470f, 500f, 40)
        assertNull("no hold timer", t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(5000))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), t.up(470f, 500f, 5000))
    }

    @Test
    fun upAndDownHaveNoHold() {
        for (dy in listOf(40f, -40f)) {
            val t = touch()
            t.down(500f, 500f, 0, plan())
            t.move(500f, 500f + dy, 40)
            assertNull(t.deadline())
            assertEquals(emptyList<BallEvent>(), t.tick(2000))
            assertEquals(listOf(BallEvent.SwipeEnd(if (dy > 0f) GestureSlot.DOWN_SHORT else GestureSlot.UP_SHORT, false)), t.up(500f, 500f + dy, 2000))
        }
    }

    @Test
    fun withNoSidewaysActionALiftInTheSidewaysRegionDoesNothingButTheHoldStillWorks() {
        val r = assigned(GestureSlot.SIDE_SHORT to GestureAction.NONE, GestureSlot.SIDE_LONG to GestureAction.NONE)
        assertFalse(r.sideSplit)
        assertTrue(r.holdTool)
        val none = GestureAssignment(mapOf(GestureSlot.SIDE_SHORT to GestureAction.NONE, GestureSlot.SIDE_LONG to GestureAction.NONE))
        val p = plan(r, Reach(left = null, right = null, up = null, down = 144f))
        val t = touch()
        t.down(500f, 500f, 0, p)
        t.move(300f, 520f, 40)
        val lift = t.up(300f, 520f, 100)
        assertEquals("no threshold and no tick: one slot", listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), lift)
        assertEquals("that slot does nothing", GestureAction.NONE, none[GestureSlot.SIDE_SHORT])
        // The hold is its own slot: it still comes out.
        val h = touch()
        h.down(500f, 500f, 0, p)
        h.move(470f, 500f, 40)
        assertEquals(340L, h.deadline())
        assertEquals(BallEvent.ToolStart(470f, 500f), h.tick(340)[0])
    }

    // ---- Taps, the long press ----

    @Test
    fun withBothTapsNoneATapDoesNothingAndSchedulesNothing() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        assertEquals(emptyList<BallEvent>(), t.up(502f, 501f, 80))
        assertNull("nothing scheduled", t.deadline())
        assertEquals(emptyList<BallEvent>(), t.down(500f, 500f, 150, plan()))
        assertEquals("a second tap is nothing too", emptyList<BallEvent>(), t.up(500f, 500f, 200))
    }

    @Test
    fun withTheDoubleTapNoneATapFiresAtOnce() {
        val r = assigned(GestureSlot.TAP to GestureAction.HOME)
        val t = touch()
        t.down(500f, 500f, 0, plan(r))
        assertEquals(listOf(BallEvent.Tapped(GestureSlot.TAP)), t.up(500f, 500f, 80))
        assertNull(t.deadline())
        t.down(500f, 500f, 120, plan(r))
        assertEquals("two quick taps are two taps", listOf(BallEvent.Tapped(GestureSlot.TAP)), t.up(500f, 500f, 180))
    }

    @Test
    fun withTheDoubleTapSetATapWaitsForASecondOne() {
        val r = assigned(GestureSlot.TAP to GestureAction.BACK, GestureSlot.DOUBLE_TAP to GestureAction.LOCK_SCREEN)
        val t = touch()
        t.down(500f, 500f, 0, plan(r))
        assertEquals(emptyList<BallEvent>(), t.up(500f, 500f, 80))
        assertEquals(330L, t.deadline())
        assertEquals(listOf(BallEvent.Tapped(GestureSlot.TAP)), t.tick(330))
        // Two quick taps: the double tap, no tap.
        t.down(500f, 500f, 1000, plan(r))
        t.up(500f, 500f, 1050)
        assertEquals(emptyList<BallEvent>(), t.down(500f, 500f, 1200, plan(r)))
        assertEquals(listOf(BallEvent.Tapped(GestureSlot.DOUBLE_TAP)), t.up(500f, 500f, 1250))
        assertNull(t.deadline())
        // A second touch that swipes tells the first tap at once.
        t.down(500f, 500f, 2000, plan(r))
        t.up(500f, 500f, 2050)
        t.down(500f, 500f, 2100, plan(r))
        val events = t.move(400f, 500f, 2150)
        assertEquals(BallEvent.Tapped(GestureSlot.TAP), events[0])
        assertEquals(BallEvent.SwipeStart, events[1])
    }

    @Test
    fun aWaitForATapThatDoesNothingSchedulesNoTimer() {
        val r = assigned(GestureSlot.DOUBLE_TAP to GestureAction.HOME)
        val t = touch()
        t.down(500f, 500f, 0, plan(r))
        t.up(500f, 500f, 50)
        assertNull("the tap is None: no timer", t.deadline())
        t.down(500f, 500f, 200, plan(r))
        assertEquals(listOf(BallEvent.Tapped(GestureSlot.DOUBLE_TAP)), t.up(500f, 500f, 240))
    }

    @Test
    fun aLongPressMovesTheBallAndTheLiftIsTheNewHome() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        assertEquals(500L, t.deadline())
        t.move(505f, 504f, 100) // within the hold slop
        assertEquals(listOf(BallEvent.LongPress, BallEvent.Move(505f, 504f)), t.tick(500))
        assertEquals(listOf(BallEvent.Move(900f, 1200f)), t.move(900f, 1200f, 600))
        assertEquals(listOf(BallEvent.Drop(900f, 1200f, false)), t.up(900f, 1200f, 700))
        // With every slot None the long press still moves the ball.
        val n = touch()
        n.down(500f, 500f, 0, plan(BallGestures.recognition(allNone), Reach.NONE))
        assertEquals(listOf(BallEvent.LongPress, BallEvent.Move(500f, 500f)), n.tick(500))
        assertEquals(listOf(BallEvent.Drop(500f, 500f, true)), n.cancel(600))
    }

    @Test
    fun theLongPressStopsCountingPastTheHoldSlop() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(513f, 500f, 100) // 13 px: past the hold slop, before the lane
        assertNull(t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(600))
        assertEquals("a slow start comes out as a swipe instead", BallEvent.SwipeStart, t.move(470f, 500f, 700)[0])
    }

    @Test
    fun aNewTouchWhileOneIsOpenEndsTheOldOne() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(300f, 500f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(null, true)), t.down(500f, 500f, 100, plan()))
    }

    @Test
    fun withEverySlotNoneTheBallOnlyMoves() {
        val r = BallGestures.recognition(allNone)
        assertFalse(r.tapsMatter || r.tapWaits || r.holdTool || r.sideSplit || r.upSplit || r.downSplit)
        val t = touch()
        t.down(500f, 500f, 0, plan(r, Reach.NONE))
        t.move(470f, 500f, 40)
        assertNull("no hold, no tap timer", t.deadline())
        // The ball still follows the finger but every slot is None: the service runs nothing.
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), t.up(300f, 500f, 900))
        assertEquals(GestureAction.NONE, allNone[GestureSlot.SIDE_SHORT])
    }

    // ---- The home and the keyboard ----

    private val screen = Area(0f, 100f, 1080f, 2300f)

    @Test
    fun theHomeIsAFractionOfTheScreenAndSurvivesRotation() {
        val (x, y) = BallPlace.centre(BallHome(1f, 0f), screen, 150f)
        assertEquals(1005f, x, 0.01f)
        assertEquals(175f, y, 0.01f)
        val home = BallPlace.home(300f, 1200f, screen, 150f)
        val (x2, y2) = BallPlace.centre(home, screen, 150f)
        assertEquals(300f, x2, 0.5f)
        assertEquals(1200f, y2, 0.5f)
        // The other orientation: the same fractions, a place on the new screen.
        val landscape = Area(0f, 0f, 2300f, 1080f)
        val (x3, y3) = BallPlace.centre(home, landscape, 150f)
        assertTrue(x3 in 75f..2225f && y3 in 75f..1005f)
        // A drop outside is kept inside.
        assertEquals(BallHome(1f, 1f), BallPlace.home(5000f, 5000f, screen, 150f))
        assertEquals(BallHome(0f, 0f), BallPlace.home(-5f, -5f, screen, 150f))
        assertEquals(1005f to 175f, BallPlace.clamp(2000f, -40f, screen, 150f))
    }

    @Test
    fun theStoredHomeFallsBackToTheDefault() {
        assertEquals(BallHome.DEFAULT, BallHome.parse(null))
        assertEquals(BallHome.DEFAULT, BallHome.parse(""))
        assertEquals(BallHome.DEFAULT, BallHome.parse("1,2"))
        assertEquals(BallHome.DEFAULT, BallHome.parse("a,b"))
        assertEquals(BallHome.DEFAULT, BallHome.parse("0.5"))
        assertEquals(BallHome.DEFAULT, BallHome.parse("NaN,0.5"))
        assertEquals(BallHome(0.25f, 0.5f), BallHome.parse("0.25,0.5"))
        assertEquals("0.123,1.0", BallHome(0.12345f, 1f).encode())
        assertEquals(BallHome(0.123f, 1f), BallHome.parse(BallHome(0.12345f, 1f).encode()))
    }

    @Test
    fun theBallMovesOnlyWhenTheKeyboardWouldCoverIt() {
        val size = 150f
        val margin = 24f
        val keyboard = 1400f // the margin line is 1376; a ball is covered when its centre is below 1376 - 75 = 1301
        val short = BallPlace.aboveKeyboard(screen, keyboard, margin)
        assertEquals("the range ends a margin above the keyboard", Area(0f, 100f, 1080f, 1376f), short)
        assertEquals("no keyboard: the area itself", screen, BallPlace.aboveKeyboard(screen, null, margin))
        // No keyboard: the home's place.
        for (y in listOf(0f, 0.5f, 1f)) {
            val home = BallHome(0.5f, y)
            assertEquals(BallPlace.centre(home, screen, size), BallPlace.centreAboveKeyboard(home, screen, size, null, margin))
        }
        // Not covered: exactly where the home puts it, for several homes and keyboards (no proportional move).
        for (y in listOf(0f, 0.1f, 0.3f, 0.5f, 0.54f)) {
            val home = BallHome(0.3f, y)
            val normal = BallPlace.centre(home, screen, size)
            assertTrue("the case is a ball the keyboard does not reach", normal.second + size / 2f <= 1376f)
            assertEquals("home $y stays", normal, BallPlace.centreAboveKeyboard(home, screen, size, keyboard, margin))
            assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, 1600f, margin))
            assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, 2000f, margin))
        }
        // Covered: straight up to just above the keyboard (a margin between, the ball's inset inside its box), the x unchanged.
        for (y in listOf(0.6f, 0.62f, 0.8f, 1f)) {
            val home = BallHome(0.3f, y)
            val normal = BallPlace.centre(home, screen, size)
            val moved = BallPlace.centreAboveKeyboard(home, screen, size, keyboard, margin)
            assertEquals("its bottom is a margin above the keyboard", keyboard - margin - 75f, moved.second, 0.01f)
            assertEquals(normal.first, moved.first, 0f)
            assertTrue(moved.second < normal.second)
        }
        // A home that is not covered by a short keyboard is covered by a taller one, and lands above the taller one.
        val home = BallHome(0.5f, 0.62f)
        val normal = BallPlace.centre(home, screen, size)
        assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, 1600f, margin))
        assertEquals(1000f - margin - 75f, BallPlace.centreAboveKeyboard(home, screen, size, 1000f, margin).second, 0.01f)
        // A keyboard that leaves less room than the ball: a covered ball is at the top of the usable area (never above it); one already there stays.
        for (y in listOf(0f, 0.5f, 1f)) {
            assertEquals(175f, BallPlace.centreAboveKeyboard(BallHome(0.5f, y), screen, size, 120f, margin).second, 0.01f)
            assertEquals(175f, BallPlace.centreAboveKeyboard(BallHome(0.5f, y), screen, size, 250f, margin).second, 0.01f)
        }
        // An area shorter than the ball: its place is the top of the area plus half the ball, and a keyboard changes nothing.
        val tiny = Area(0f, 0f, 500f, 100f)
        assertEquals(BallPlace.centre(BallHome(0.5f, 0.5f), tiny, size), BallPlace.centreAboveKeyboard(BallHome(0.5f, 0.5f), tiny, size, 60f, margin))
    }

    @Test
    fun aBallExactlyOnTheMarginLineIsNotMoved() {
        // Numbers that are exact in a float: a 100 px ball centred at 1000 in an area from 0 to 2000 (home 0.5), bottom edge at 1050.
        val area = Area(0f, 0f, 1000f, 2000f)
        val size = 100f
        val margin = 24f
        val home = BallHome(0.5f, 0.5f)
        assertEquals(1000f, BallPlace.centre(home, area, size).second, 0f)
        // The keyboard's top is exactly a margin below the ball's bottom edge: not moved.
        assertEquals(1000f, BallPlace.centreAboveKeyboard(home, area, size, 1074f, margin).second, 0f)
        // One pixel higher: covered by one pixel, so it moves up by one pixel.
        assertEquals(999f, BallPlace.centreAboveKeyboard(home, area, size, 1073f, margin).second, 0f)
    }

    @Test
    fun theKeyboardHeightMovesABallContinuouslyAndNeverOneItDoesNotReach() {
        val size = 150f
        val margin = 24f
        for (y in listOf(0f, 0.25f, 0.5f, 0.62f, 0.9f, 1f)) {
            val home = BallHome(0.4f, y)
            val normal = BallPlace.centre(home, screen, size).second
            var previous: Float? = null
            // A keyboard growing from 0 dp to the whole screen, 1 px at a time (its top falls from 2300 to 100 and below).
            var top = 2300f
            while (top >= 0f) {
                val placed = BallPlace.centreAboveKeyboard(home, screen, size, top, margin).second
                val reaches = normal + size / 2f > top - margin
                if (!reaches) assertEquals("home $y, keyboard top $top: not covered, not moved", normal, placed, 0f)
                assertTrue("never lower than home", placed <= normal)
                assertTrue("never above the top of the area", placed >= 175f - 0.001f)
                if (previous != null) {
                    assertTrue("the ball only goes up as the keyboard grows", placed <= previous + 0.001f)
                    assertTrue("no jump: at most the pixel the keyboard grew", previous - placed <= 1.001f)
                }
                previous = placed
                top -= 1f
            }
        }
    }

    @Test
    fun aKeyboardWhoseHeightChangesMovesTheBallAndReturnsItHome() {
        val size = 150f
        val margin = 24f
        val home = BallHome(0.5f, 0.62f) // centre 1446, bottom edge 1521
        val normal = BallPlace.centre(home, screen, size).second
        // Closed: home. Opens low (suggestion strip only): not reached, home. Grows: lands above it. Shrinks: back to home. Closes: home.
        assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, null, margin).second, 0f)
        val low = normal + size / 2f + margin + 40f
        assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, low, margin).second, 0f)
        val tall = normal + 80f
        assertEquals(tall - margin - size / 2f, BallPlace.centreAboveKeyboard(home, screen, size, tall, margin).second, 0.01f)
        val taller = normal - 200f
        assertEquals("it follows the keyboard while it grows", taller - margin - size / 2f, BallPlace.centreAboveKeyboard(home, screen, size, taller, margin).second, 0.01f)
        assertEquals("a shorter keyboard again: home", normal, BallPlace.centreAboveKeyboard(home, screen, size, low, margin).second, 0f)
        assertEquals(normal, BallPlace.centreAboveKeyboard(home, screen, size, null, margin).second, 0f)
        // The home itself is a value: nothing above changed it.
        assertEquals(BallHome(0.5f, 0.62f), home)
    }

    @Test
    fun theLineClearsTheKeyboardWithItsBox() {
        val size = 150f
        val margin = 24f
        val box = 400f // the line's box, 400 px tall here
        for (x in listOf(0f, 1f)) {
            val home = BallHome(x, 0.62f)
            val normal = BallPlace.centre(home, screen, size)
            // Not covered by the box: stays (the ball's own box would be 75 px, the line's is 200 px below its centre).
            val keyboardTop = normal.second + box / 2f + margin + 10f
            assertEquals("at the edge $x it stays", normal, BallPlace.centreAboveKeyboard(home, screen, size, keyboardTop, margin, box))
            // The same keyboard does not reach the ball's box, and a slightly taller one reaches the line's box first.
            val reaching = normal.second + box / 2f + margin - 10f
            val lifted = BallPlace.centreAboveKeyboard(home, screen, size, reaching, margin, box)
            assertEquals(normal.first, lifted.first, 0f)
            assertEquals("the box's bottom is a margin above the keyboard", reaching - margin - box / 2f, lifted.second, 0.01f)
            assertEquals("the ball's box is not reached by it", normal, BallPlace.centreAboveKeyboard(home, screen, size, reaching, margin))
            // A keyboard that leaves less room than the box: the box at the top of the area.
            assertEquals(100f + box / 2f, BallPlace.centreAboveKeyboard(home, screen, size, 300f, margin, box).second, 0.01f)
        }
    }

    @Test
    fun aBallMovedWithTheKeyboardOpenKeepsItsHomeAsFractionsOfTheFullArea() {
        val size = 150f
        val margin = 24f
        val keyboard = 1400f
        // Where the ball is shown, it is dropped: the same home comes back, whatever the keyboard, for a covered ball too.
        for (home in listOf(BallHome(0f, 0f), BallHome(0f, 0.3f), BallHome(0.4f, 0.5f))) {
            val (x, y) = BallPlace.centreAboveKeyboard(home, screen, size, keyboard, margin)
            val back = BallPlace.homeAboveKeyboard(x, y, screen, size, keyboard, margin)
            assertEquals(home.x, back.x, 0.001f)
            assertEquals(home.y, back.y, 0.001f)
        }
        // A covered home is shown above the keyboard; dropped there it keeps that place, which is a home that is not covered.
        val (cx, cy) = BallPlace.centreAboveKeyboard(BallHome(1f, 1f), screen, size, keyboard, margin)
        val stored = BallPlace.homeAboveKeyboard(cx, cy, screen, size, keyboard, margin)
        assertEquals(BallPlace.centre(stored, screen, size).second, cy, 0.01f)
        assertEquals(BallPlace.centreAboveKeyboard(stored, screen, size, keyboard, margin).second, cy, 0.01f)
        // Without a keyboard: the plain home of the full area.
        assertEquals(BallPlace.home(300f, 1200f, screen, size), BallPlace.homeAboveKeyboard(300f, 1200f, screen, size, null, margin))
        // Not covered: the plain home too.
        assertEquals(BallPlace.home(300f, 1200f, screen, size), BallPlace.homeAboveKeyboard(300f, 1200f, screen, size, keyboard, margin))
        // Dropped over the keyboard: the place just above it, not the covered one.
        assertEquals(BallPlace.home(500f, 1301f, screen, size), BallPlace.homeAboveKeyboard(500f, 2200f, screen, size, keyboard, margin))
        // A keyboard with no room for the ball: the full area's fraction is kept (no made-up height).
        assertEquals(BallPlace.home(500f, 1200f, screen, size), BallPlace.homeAboveKeyboard(500f, 1200f, screen, size, 200f, margin))
    }

    private val screen2 = Area(0f, 0f, 1000f, 2000f)
    private val geometry = MouseGeometry(2f) // 2 px per dp

    @Test
    fun theCursorIsUpLeftOfTheBallAndReachesTheEdges() {
        assertEquals(92f to 92f, geometry.cursorOffset(500f, 500f, screen2)) // 46 dp
        assertEquals(408f to 408f, geometry.cursorFor(500f, 500f, screen2, screen2))
        // The edge rule (in px at density 2): the band starts 236 px (118 dp) before the right and bottom edges, the offset is 0 at 144 px (72 dp) and
        // the cursor is on the edge from 72 px (36 dp) on, the page's table.
        assertEquals(92f, geometry.cursorOffset(1000f - 236f, 500f, screen2).first)
        assertEquals(0f, geometry.cursorOffset(1000f - 144f, 500f, screen2).first)
        assertEquals(-72f, geometry.cursorOffset(1000f - 72f, 500f, screen2).first)
        assertEquals(-72f to -72f, geometry.cursorOffset(1000f - 72f, 2000f - 72f, screen2))
        assertEquals(999.5f, geometry.cursorFor(1000f - 72f, 500f, screen2, screen2).first)
        for (span in listOf(1000f, 480f, 200f, 60f)) {
            var last = Float.NEGATIVE_INFINITY
            var b = 0f
            while (b <= span) {
                val now = geometry.cursorFor(b, b, Area(0f, 0f, span, span), Area(0f, 0f, span, span)).first
                assertTrue("span $span: never back at $b", now >= last - 1e-3f)
                last = now
                b += 0.5f
            }
            assertEquals(0f, geometry.cursorFor(0f, 0f, Area(0f, 0f, span, span), Area(0f, 0f, span, span)).first)
            assertEquals(span - 0.5f, geometry.cursorFor(span, span, Area(0f, 0f, span, span), Area(0f, 0f, span, span)).first)
        }
        assertEquals("the last column and row are reached", 999.5f to 1999.5f, geometry.cursorFor(1000f, 2000f, screen2, screen2))
        // Kept inside its bounds.
        assertEquals(0f to 0f, geometry.cursorFor(20f, 20f, screen2, screen2))
        val inner = Area(0f, 300f, 1000f, 1500f)
        assertEquals(408f to 300f, geometry.cursorFor(500f, 340f, screen2, inner))
        assertEquals(1000f to 0f, geometry.ballFor(1200f, -5f, screen2))
    }

    @Test
    fun theDwellPressesAfterItsTimeStillAndRestartsOnAMove() {
        var d = Dwell.IDLE.down(100f, 100f, 0)
        assertEquals(Dwell.Phase.WAITING, d.phase)
        d = d.move(105f, 103f, 300, slop = 12f) // within 6 dp
        assertEquals(0L, d.since)
        assertEquals(0.5f, d.progress(300), 0.001f)
        d = d.move(130f, 100f, 400, slop = 12f) // more: the wait starts again from there
        assertEquals(400L, d.since)
        assertEquals(Dwell.Phase.WAITING, d.tick(999).phase)
        assertEquals(Dwell.Phase.PRESSED, d.tick(1000).phase)
        // A move after the wait was over presses first, where the ball stood.
        val late = Dwell.IDLE.down(0f, 0f, 0).move(200f, 0f, 700, slop = 12f)
        assertEquals(Dwell.Phase.PRESSED, late.phase)
        assertEquals(0f, late.x, 0f)
        assertEquals(1f, late.progress(800), 0f)
        assertEquals(0f, Dwell.IDLE.progress(5), 0f)
    }

    @Test
    fun theSettingsAreThisPhonesOwn() {
        val store = MemoryStore()
        val settings = FloatBallSettings(store)
        assertTrue("shown by default", settings.show)
        assertEquals(BallHome.DEFAULT, settings.home)
        settings.show = false
        settings.home = BallHome(0.1f, 0.9f)
        val again = FloatBallSettings(store)
        assertFalse(again.show)
        assertEquals(BallHome(0.1f, 0.9f), again.home)
        assertTrue("the status on the edge is on by default", again.statusEdge)
        again.statusEdge = false
        assertFalse(FloatBallSettings(store).statusEdge)
        assertEquals("the stored key of the status dot it replaced", "tagent.floatball.statusDot", FloatBallSettings.KEY_STATUS_EDGE)
        assertEquals("tagent_floatball", FloatBallSettings.PREFS)
    }

    @Test
    fun theThreePartsOfTheStatusAreShownByDefaultAndChosenOnePerKey() {
        val store = MemoryStore()
        val settings = FloatBallSettings(store)
        assertEquals("all three by default", BallPart.values().toSet(), settings.statusParts)
        assertEquals("tagent.floatball.statusVpn", FloatBallSettings.KEY_STATUS_VPN)
        assertEquals("tagent.floatball.statusNotify", FloatBallSettings.KEY_STATUS_NOTIFY)
        assertEquals("tagent.floatball.statusSkip", FloatBallSettings.KEY_STATUS_SKIP)
        assertEquals(3, BallPart.values().map { FloatBallSettings.statusKey(it) }.toSet().size)
        settings.setStatusShows(BallPart.NOTIFICATIONS, false)
        val again = FloatBallSettings(store)
        assertFalse(again.statusShows(BallPart.NOTIFICATIONS))
        assertTrue(again.statusShows(BallPart.VPN) && again.statusShows(BallPart.SKIP_ADS))
        assertEquals(setOf(BallPart.VPN, BallPart.SKIP_ADS), again.statusParts)
        assertTrue("the switch is a separate key, untouched", store.getBoolean(FloatBallSettings.KEY_STATUS_EDGE, true))
        for (part in BallPart.values()) again.setStatusShows(part, false)
        assertTrue("all three hidden: the plain look", FloatBallSettings(store).statusParts.isEmpty())
        assertNull(EdgeParts.of(null, FloatBallSettings(store).statusParts))
        again.setStatusShows(BallPart.SKIP_ADS, true)
        assertEquals(setOf(BallPart.SKIP_ADS), FloatBallSettings(store).statusParts)
    }

    @Test
    fun theDefaultHomeIsTheLeftEdgeAndAChosenHomeIsKept() {
        assertEquals(BallHome(0f, 0.62f), BallHome.DEFAULT)
        val store = MemoryStore()
        store.putString(FloatBallSettings.KEY_HOME, "1.0,0.62") // a person who moved it to the old default's place
        assertEquals(BallHome(1f, 0.62f), FloatBallSettings(store).home)
    }

    @Test
    fun theFormsKeysGoAndTheGesturesAreStoredPerSlot() {
        val store = MemoryStore()
        store.putBoolean("tagent.floatball.hinted", true)
        store.putBoolean("tagent.floatball.hintedNormal", true)
        val settings = FloatBallSettings(store)
        settings.dropOldKeys()
        assertNull(store.getString("tagent.floatball.hinted"))
        assertFalse(store.getBoolean("tagent.floatball.hinted", false))
        assertFalse(store.getBoolean("tagent.floatball.hintedNormal", false))
        assertEquals(GestureAssignment.DEFAULT, settings.gestures)
        settings.setGesture(GestureSlot.TAP, GestureAction.LOCK_SCREEN)
        assertEquals("lockScreen", store.getString("tagent.floatball.gesture.tap"))
        assertEquals(GestureAction.LOCK_SCREEN, FloatBallSettings(store).gestures[GestureSlot.TAP])
        settings.setGesture(GestureSlot.HOLD, GestureAction.HOME) // not offered for the hold: nothing stored
        assertNull(store.getString("tagent.floatball.gesture.hold"))
        settings.resetGestures()
        assertEquals(GestureAssignment.DEFAULT, FloatBallSettings(store).gestures)
    }

    // ---- The edge and the line ("Place" and "Look" in docs/design/android-floating-ball.md) ----

    // A 392 dp wide phone at 2.75x: the area without the bars, the 32 dp ball in its 40 dp room, the 24 dp limit.
    private val d = 2.75f
    private val phone = Area(0f, 66f, 1080f, 2250f)
    private val placePx = 40f * d
    private val ballPx = 32f * d
    private val snapPx = EdgeDock.SNAP_DP * d

    private fun dockOf(home: BallHome, area: Area = phone) = EdgeDock.of(home, area, placePx, ballPx, snapPx)

    /** The home of a ball dropped with its centre at (x, y), as the service stores it. */
    private fun dropped(x: Float, y: Float = 1200f) = BallPlace.home(x, y, phone, placePx)

    @Test
    fun theDefaultHomeAndAnOldHomeAtTheEdgeAreTheLine() {
        assertEquals("the default home is the left edge at 62%", EdgeDock.LEFT, dockOf(BallHome.DEFAULT))
        assertEquals("a home stored before task 320 (the right edge)", EdgeDock.RIGHT, dockOf(BallHome.parse("1.0,0.62")))
        assertEquals(EdgeDock.LEFT, dockOf(BallHome.parse("0.0,0.1")))
        assertEquals(EdgeDock.RIGHT, dockOf(BallHome.parse("1.0,0.95")))
        assertEquals("a corner is still the side's edge", EdgeDock.LEFT, dockOf(BallHome(0f, 0f)))
        assertEquals(EdgeDock.RIGHT, dockOf(BallHome(1f, 1f)))
    }

    @Test
    fun theTopAndBottomEdgesNeverMakeALine() {
        for (y in listOf(0f, 0.01f, 0.5f, 0.99f, 1f)) assertEquals("x in the middle, y=$y", EdgeDock.NONE, dockOf(BallHome(0.5f, y)))
        assertEquals(EdgeDock.NONE, dockOf(BallHome(0.3f, 0f)))
        assertEquals(EdgeDock.NONE, dockOf(BallHome(0.7f, 1f)))
    }

    @Test
    fun theBallIsAtTheEdgeWithinTwentyFourDpOfItsOuterEdge() {
        val half = ballPx / 2f
        // Left: the ball's outer edge is at (centre - 16 dp); the limit is 24 dp from the area's left edge, so the centre may be 40 dp in.
        val limit = phone.left + 24f * d + half
        assertEquals("exactly 24 dp in", EdgeDock.LEFT, dockOf(dropped(limit)))
        assertEquals(EdgeDock.LEFT, dockOf(dropped(limit - 1f)))
        assertEquals("a pixel more", EdgeDock.NONE, dockOf(dropped(limit + 1f)))
        assertEquals("dropped against the edge", EdgeDock.LEFT, dockOf(dropped(-50f)))
        // Right, the same from the other side.
        val rightLimit = phone.right - 24f * d - half
        assertEquals(EdgeDock.RIGHT, dockOf(dropped(rightLimit)))
        assertEquals(EdgeDock.RIGHT, dockOf(dropped(rightLimit + 1f)))
        assertEquals(EdgeDock.NONE, dockOf(dropped(rightLimit - 1f)))
        assertEquals(EdgeDock.RIGHT, dockOf(dropped(5000f)))
        assertEquals("the middle", EdgeDock.NONE, dockOf(dropped(540f)))
    }

    @Test
    fun aHomeIsRememberedAsFractionsSoTheOtherOrientationDecidesAgain() {
        // 0.03 of the room is 14.6 dp from the edge in portrait (the line), but 27.9 dp in landscape (a ball): the same home, a different screen.
        val home = BallHome(0.03f, 0.5f)
        assertEquals(EdgeDock.LEFT, dockOf(home))
        assertEquals(EdgeDock.NONE, dockOf(home, Area(0f, 66f, 2300f, 1000f)))
    }

    @Test
    fun aNarrowAreaTakesTheNearerEdgeAndTheLeftOnATie() {
        val narrow = Area(0f, 0f, 200f, 1000f)
        assertEquals("a tie", EdgeDock.LEFT, dockOf(BallHome(0.5f, 0.5f), narrow))
        assertEquals(EdgeDock.RIGHT, dockOf(BallHome(0.9f, 0.5f), narrow))
        assertEquals(EdgeDock.LEFT, dockOf(BallHome(0.1f, 0.5f), narrow))
    }

    @Test
    fun aBallDroppedAtAnEdgeSnapsOntoItAndOtherwiseStaysWhereItWas() {
        val left = dropped(60f, 900f)
        assertEquals(BallHome(0f, left.y), EdgeDock.snap(left, dockOf(left)))
        val right = dropped(1050f, 700f)
        assertEquals(BallHome(1f, right.y), EdgeDock.snap(right, dockOf(right)))
        val middle = dropped(500f, 900f)
        assertEquals(middle, EdgeDock.snap(middle, dockOf(middle)))
        // The snapped home is at the same edge, 4 dp in from it (the ball's usual place at an edge).
        val (x, _) = BallPlace.centre(EdgeDock.snap(left, EdgeDock.LEFT), phone, placePx)
        assertEquals(phone.left + 20f * d, x, 0.01f)
        assertEquals(EdgeDock.LEFT, dockOf(EdgeDock.snap(left, EdgeDock.LEFT)))
        assertTrue(EdgeDock.LEFT.docked && EdgeDock.RIGHT.docked && !EdgeDock.NONE.docked)
    }

    // The finger goes down on the line's box at (x, y): somewhere on it, not at the ball's centre.
    private fun lineTouch(dock: EdgeDock, fromTop: Float, fromEdge: Float): Triple<Float, Float, Area> {
        val (_, cy) = BallPlace.centre(EdgeDock.snap(BallHome.DEFAULT, dock), phone, placePx)
        val box = LineLook.box(dock, cy, phone, d)
        // Whole pixels, so the distances of the swipes below are exact.
        val x = Math.round(if (dock == EdgeDock.LEFT) box.left + fromEdge else box.right - fromEdge).toFloat()
        return Triple(x, Math.round(box.top + fromTop).toFloat(), box)
    }

    @Test
    fun aSwipeStartedOnTheLineIsTheBallsSwipeFromWhereTheFingerWentDown() {
        // The ball comes out at its docked place; the finger is on the line, 20 dp above the ball's centre. The window changes size meanwhile, but the points are
        // screen coordinates, so every distance is the finger's own.
        val (x, y, box) = lineTouch(EdgeDock.LEFT, fromTop = 6f * d, fromEdge = 5f * d)
        val t = touch()
        t.down(x, y, 0, plan())
        assertEquals(emptyList<BallEvent>(), t.move(x + 8f, y + 2f, 10))
        val inward = t.move(x + 30f, y + 2f, 20)
        assertEquals(BallEvent.SwipeStart, inward[0])
        assertEquals("the inward slide is the sideways region's gesture", BallEvent.SwipeMove(30f, 2f, Region.RIGHT, GestureSlot.SIDE_SHORT), inward[1])
        assertEquals(listOf(BallEvent.SwipeMove(200f, 2f, Region.RIGHT, GestureSlot.SIDE_LONG)), t.move(x + 200f, y + 2f, 40))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.SIDE_LONG, false)), t.up(x + 200f, y + 2f, 60))
        // Down from the line's top is Down, up from its bottom is Up: the regions are the finger's, not the ball's.
        val v = touch()
        v.down(x, y, 100, plan())
        assertEquals(BallEvent.SwipeMove(0f, 60f, Region.DOWN, GestureSlot.DOWN_SHORT), v.move(x, y + 60f, 110)[1])
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_SHORT, false)), v.up(x, y + 60f, 120))
        assertTrue("the touch is inside the box", x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
        // The ball comes out at the docked place, which is not where the finger is.
        val (cx, cy) = BallPlace.centre(EdgeDock.snap(BallHome.DEFAULT, EdgeDock.LEFT), phone, placePx)
        assertTrue(Math.abs(cy - y) > 10f * d)
        assertEquals(phone.left + 20f * d, cx, 0.01f)
    }

    @Test
    fun theTapsTheLongPressAndTheHoldWorkFromTheLineToo() {
        val r = assigned(GestureSlot.TAP to GestureAction.BACK, GestureSlot.DOUBLE_TAP to GestureAction.LOCK_SCREEN)
        for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) {
            val (x, y, _) = lineTouch(dock, fromTop = 58f * d, fromEdge = 3f * d)
            val t = touch()
            // A tap, then the tap's slot after the double tap's wait.
            t.down(x, y, 0, plan(r))
            assertEquals(emptyList<BallEvent>(), t.up(x + 2f, y, 60))
            assertEquals(listOf(BallEvent.Tapped(GestureSlot.TAP)), t.tick(310))
            // Two taps: the double tap.
            t.down(x, y, 1000, plan(r))
            t.up(x, y, 1040)
            t.down(x + 1f, y + 1f, 1150, plan(r))
            assertEquals(listOf(BallEvent.Tapped(GestureSlot.DOUBLE_TAP)), t.up(x + 1f, y + 1f, 1190))
            // A long press picks the ball up at the finger; the lift is the drop.
            val m = touch()
            m.down(x, y, 2000, plan())
            assertEquals(listOf(BallEvent.LongPress, BallEvent.Move(x, y)), m.tick(2500))
            assertEquals(listOf(BallEvent.Move(540f, 900f)), m.move(540f, 900f, 2600))
            assertEquals(listOf(BallEvent.Drop(540f, 900f, false)), m.up(540f, 900f, 2700))
            // The hold: kept 300 ms in the sideways region (inward) is the tool.
            val h = touch()
            h.down(x, y, 3000, plan())
            val inwards = if (dock == EdgeDock.LEFT) 40f else -40f
            h.move(x + inwards, y, 3040)
            assertEquals(listOf(BallEvent.ToolStart(x + inwards, y), BallEvent.ToolMove(x + inwards, y, 3340)), h.tick(3340))
        }
    }
}
