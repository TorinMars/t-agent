package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatBallTest {
    // px: a tap's slop 16, the lane decided (and the cancel zone) at 20, the long press's slop 12; the double tap 250 ms, the long press 500, the hold 300.
    private fun touch() = BallTouch(BallTouch.Config(slop = 16f, axis = 20f, holdSlop = 12f))

    private val defaults = BallGestures.recognition(GestureAssignment.DEFAULT)
    private val reach = Reach(left = 144f, right = 144f, up = null, down = 144f)
    private fun plan(r: Recognition = defaults, reach: Reach = this.reach) = TouchPlan(r, reach)
    private fun assigned(vararg pairs: Pair<GestureSlot, GestureAction>) = BallGestures.recognition(GestureAssignment(pairs.toMap()))
    private val allNone = GestureAssignment(GestureSlot.entries.associateWith { GestureAction.NONE })

    // ---- The lanes and the swipes ----

    @Test
    fun theFirstTravelDecidesTheLaneAndKeepsIt() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        assertEquals(emptyList<BallEvent>(), t.move(510f, 505f, 10))
        val side = t.move(470f, 505f, 20)
        assertEquals(BallEvent.SwipeStart(Lane.SIDE), side[0])
        assertEquals(BallEvent.SwipeMove(-30f, 0f, GestureSlot.SIDE_SHORT), side[1])
        // Turning up and down later stays sideways: only the sideways travel counts.
        assertEquals(listOf(BallEvent.SwipeMove(-30f, 0f, GestureSlot.SIDE_SHORT)), t.move(470f, 300f, 30))
        val v = touch()
        v.down(500f, 500f, 0, plan())
        assertEquals(BallEvent.SwipeStart(Lane.VERTICAL), v.move(505f, 525f, 10)[0])
        assertEquals("a vertical start that turns sideways stays vertical", listOf(BallEvent.SwipeMove(0f, 25f, GestureSlot.DOWN_SHORT)), v.move(800f, 525f, 20))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_SHORT, false)), v.up(800f, 525f, 40))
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
    }

    @Test
    fun aSwipeThatComesBackInsideTheCancelZoneDoesNothing() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(400f, 500f, 50)
        assertEquals(listOf(BallEvent.SwipeMove(-19f, 0f, null)), t.move(481f, 500f, 80))
        assertEquals(listOf(BallEvent.SwipeEnd(null, false)), t.up(481f, 500f, 100))
        // Also the other way past the touch, still inside the zone.
        val v = touch()
        v.down(500f, 500f, 0, plan())
        v.move(500f, 560f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(null, false)), v.up(500f, 485f, 90))
        // A cancelled touch runs nothing.
        val c = touch()
        c.down(500f, 500f, 0, plan())
        c.move(300f, 500f, 50)
        assertEquals(listOf(BallEvent.SwipeEnd(null, true)), c.cancel(60))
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
    fun theLongThresholdFollowsTheRoomToTheEdge() {
        val density = 2.75f
        assertEquals("plenty of room", 72f * density, SwipeRules.longAt(1000f, density), 0.01f)
        assertEquals("near the edge: 12 dp inside it", (60f - 12f) * density, SwipeRules.longAt(60f * density, density), 0.01f)
        assertEquals("never shorter than 32 dp", 32f * density, SwipeRules.longAt(20f * density, density), 0.01f)
        assertNull("one action in the lane: no threshold", SwipeRules.slotAt(Lane.SIDE, 5f, 0f, 20f, Reach.NONE))
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Lane.SIDE, 5000f, 0f, 20f, Reach.NONE))
        assertEquals(GestureSlot.UP_LONG, SwipeRules.slotAt(Lane.VERTICAL, 0f, -100f, 20f, Reach(null, null, 100f, null)))
        assertEquals(GestureSlot.DOWN_SHORT, SwipeRules.slotAt(Lane.VERTICAL, 0f, 99f, 20f, Reach(null, null, null, 100f)))
    }

    // ---- The hold ----

    @Test
    fun aSidewaysPullStillDownAtTheHoldTimeIsTheTool() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(470f, 500f, 40) // the lane at 40 ms
        assertEquals(340L, t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(339))
        assertEquals(listOf(BallEvent.ToolStart(470f, 500f), BallEvent.ToolMove(470f, 500f, 340)), t.tick(340))
        assertNull("no timer while the tool is out", t.deadline())
        assertEquals(listOf(BallEvent.ToolMove(300f, 400f, 500)), t.move(300f, 400f, 500))
        assertEquals(listOf(BallEvent.ToolEnd(300f, 400f, 900, false)), t.up(300f, 400f, 900))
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
    fun theVerticalLaneHasNoHold() {
        val t = touch()
        t.down(500f, 500f, 0, plan())
        t.move(500f, 540f, 40)
        assertNull(t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(2000))
        assertEquals(listOf(BallEvent.SwipeEnd(GestureSlot.DOWN_SHORT, false)), t.up(500f, 540f, 2000))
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
        assertEquals(BallEvent.SwipeStart(Lane.SIDE), events[1])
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
        assertEquals("a slow start comes out sideways instead", BallEvent.SwipeStart(Lane.SIDE), t.move(470f, 500f, 700)[0])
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
        // The lane still runs (the ball follows the finger) but every slot is None: the service runs nothing.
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
    fun theBallNeverCoversTheKeyboard() {
        assertEquals("no keyboard", 2000f, BallPlace.aboveKeyboard(2000f, 150f, null, 24f, screen), 0f)
        assertEquals("above the keyboard already", 900f, BallPlace.aboveKeyboard(900f, 150f, 1400f, 24f, screen), 0f)
        assertEquals("moved above it", 1400f - 24f - 75f, BallPlace.aboveKeyboard(2000f, 150f, 1400f, 24f, screen), 0.01f)
        assertEquals("never above the top", 175f, BallPlace.aboveKeyboard(2000f, 150f, 120f, 24f, screen), 0.01f)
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
}
