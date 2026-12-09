package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class FloatBallTest {
    private fun touch() = BallTouch(BallTouch.Config(slop = 16f, swipe = 64f, axis = 20f, holdSlop = 12f))

    // ---- Forms ----

    @Test
    fun doubleTapSwitchesBetweenTheTwoForms() {
        assertEquals(BallForm.WHEEL, BallForms.next(BallForm.NORMAL))
        assertEquals(BallForm.NORMAL, BallForms.next(BallForm.WHEEL))
        assertEquals("two forms only, no Mouse form", listOf("normal", "wheel"), BallForm.values().map { it.word })
    }

    // ---- Gestures ----

    @Test
    fun aSingleTapIsToldOnlyAfterTheDoubleTapWait() {
        val t = touch()
        assertTrue(t.down(100f, 100f, 0, BallForm.NORMAL).isEmpty())
        assertTrue(t.up(101f, 100f, 80).isEmpty())
        assertEquals(330L, t.deadline())
        assertTrue("not yet", t.tick(329).isEmpty())
        assertEquals(listOf(BallAction.Tap), t.tick(330))
        assertNull(t.deadline())
        assertTrue("told once", t.tick(400).isEmpty())
    }

    @Test
    fun twoQuickTapsAreADoubleTapAndNoTap() {
        val t = touch()
        t.down(100f, 100f, 0, BallForm.NORMAL)
        t.up(100f, 100f, 60)
        assertTrue(t.down(102f, 101f, 200, BallForm.NORMAL).isEmpty())
        assertEquals(listOf(BallAction.DoubleTap), t.up(102f, 101f, 260))
        assertNull(t.deadline())
        assertTrue(t.tick(1000).isEmpty())
    }

    @Test
    fun aSecondTapAfterTheWaitIsTwoSingleTaps() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        t.up(0f, 0f, 50)
        // The handler was late: the next touch comes after the wait ran out, before the tick.
        assertEquals(listOf(BallAction.Tap), t.down(0f, 0f, 400, BallForm.WHEEL))
        t.up(0f, 0f, 450)
        assertEquals(listOf(BallAction.Tap), t.tick(700))
    }

    @Test
    fun aSecondTouchThatDragsTellsTheFirstTapAndDrags() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        t.up(0f, 0f, 50)
        t.down(0f, 0f, 150, BallForm.WHEEL)
        val out = t.move(0f, 30f, 170)
        assertEquals(BallAction.Tap, out[0])
        assertEquals(BallAction.DragStart(0f, 0f), out[1])
        assertEquals(BallAction.Drag(0f, 30f), out[2])
    }

    @Test
    fun aLongPressMovesTheBallAndTheLiftIsTheNewHome() {
        val t = touch()
        t.down(50f, 50f, 0, BallForm.NORMAL)
        assertEquals(500L, t.deadline())
        assertEquals(listOf(BallAction.LongPress, BallAction.Move(50f, 50f)), t.tick(500))
        assertEquals(listOf(BallAction.Move(200f, 400f)), t.move(200f, 400f, 600))
        assertEquals(listOf(BallAction.Drop(210f, 410f, cancelled = false)), t.up(210f, 410f, 700))
        // In the Wheel form as well; a cancel keeps the old home.
        t.down(0f, 0f, 1000, BallForm.WHEEL)
        t.tick(1500)
        t.move(30f, 30f, 1600)
        assertEquals(listOf(BallAction.Drop(30f, 30f, cancelled = true)), t.cancel(1700))
    }

    @Test
    fun aDragBeforeTheTimerIsNeverAMove() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        t.move(0f, 40f, 100)
        assertNull("no timer once it drags", t.deadline())
        assertTrue(t.tick(1000).isEmpty())
        val end = t.up(0f, 40f, 1100)
        assertEquals(BallAction.DragEnd::class, end[0]::class)
        assertEquals("no swipe outside the Normal form", 1, end.size)
    }

    @Test
    fun swipesUpAndDownInTheNormalForm() {
        val t = touch()
        t.down(100f, 300f, 0, BallForm.NORMAL)
        t.move(100f, 260f, 30)
        t.move(102f, 200f, 60)
        val up = t.up(102f, 200f, 80)
        assertTrue(up.contains(BallAction.SwipeUp))
        t.down(100f, 300f, 1000, BallForm.NORMAL)
        t.move(100f, 380f, 1040)
        assertTrue(t.up(100f, 380f, 1060).contains(BallAction.SwipeDown))
        // Too short, or more sideways than vertical: no swipe.
        t.down(100f, 300f, 2000, BallForm.NORMAL)
        t.move(100f, 340f, 2040)
        assertFalse(t.up(100f, 340f, 2060).any { it == BallAction.SwipeDown || it == BallAction.SwipeUp })
        t.down(100f, 300f, 3000, BallForm.NORMAL)
        t.move(200f, 380f, 3040)
        assertFalse(t.up(200f, 380f, 3060).any { it == BallAction.SwipeDown || it == BallAction.SwipeUp })
        // A cancelled drag is no swipe.
        t.down(100f, 300f, 4000, BallForm.NORMAL)
        t.move(100f, 100f, 4040)
        assertEquals(listOf(BallAction.DragEnd(0f, 0f, cancelled = true)), t.cancel(4050))
    }

    @Test
    fun aDragReportsItsStepsAndItsSpeed() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        assertTrue("within the slop", t.move(0f, 10f, 10).isEmpty())
        val start = t.move(0f, 20f, 20)
        assertEquals(listOf(BallAction.DragStart(0f, 0f), BallAction.Drag(0f, 20f)), start)
        assertEquals(listOf(BallAction.Drag(0f, 20f)), t.move(0f, 40f, 40))
        assertEquals(listOf(BallAction.Drag(0f, 20f)), t.move(0f, 60f, 60))
        val end = t.up(0f, 60f, 60)
        val drag = end.single() as BallAction.DragEnd
        assertEquals(1000f, drag.vy, 1f) // 60 px in 60 ms
        assertFalse(drag.cancelled)
    }

    @Test
    fun aNewTouchWhileOneIsOpenEndsTheOldOne() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        t.move(30f, 0f, 50)
        assertEquals(listOf(BallAction.MouseEnd(30f, 0f, 500, cancelled = true)), t.down(0f, 0f, 500, BallForm.WHEEL))
    }

    // ---- The Wheel form's axis: scroll or mouse (the page handle's handleAxis) ----

    @Test
    fun theFirstTravelDecidesScrollOrMouse() {
        val t = touch()
        t.down(100f, 100f, 0, BallForm.WHEEL)
        assertTrue("under the axis travel nothing is decided", t.move(115f, 100f, 20).isEmpty())
        assertEquals(listOf(BallAction.MouseStart(100f, 100f), BallAction.MouseMove(120f, 102f, 30)), t.move(120f, 102f, 30))
        assertEquals("kept until the lift, even straight down", listOf(BallAction.MouseMove(120f, 400f, 40)), t.move(120f, 400f, 40))
        assertEquals(listOf(BallAction.MouseEnd(121f, 400f, 50, cancelled = false)), t.up(121f, 400f, 50))
        // Either way sideways: the ball's home can be anywhere.
        t.down(100f, 100f, 1000, BallForm.WHEEL)
        assertEquals(BallAction.MouseStart(100f, 100f), t.move(70f, 95f, 1020)[0])
        assertEquals(listOf(BallAction.MouseEnd(70f, 95f, 1030, cancelled = true)), t.cancel(1030))
        // As much up or down as sideways: the wheel.
        t.down(100f, 100f, 2000, BallForm.WHEEL)
        assertEquals(BallAction.DragStart(100f, 100f), t.move(115f, 115f, 2020)[0])
    }

    @Test
    fun aVerticalStartThatTurnsSidewaysStaysAScroll() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        assertEquals(BallAction.DragStart(0f, 0f), t.move(0f, 25f, 20)[0])
        assertEquals(listOf(BallAction.Drag(200f, 0f)), t.move(200f, 25f, 40))
        assertEquals(BallAction.DragEnd::class, t.up(200f, 25f, 60)[0]::class)
    }

    @Test
    fun theMoveTimerStopsWithTheFirstHoldSlopOfTravel() {
        val t = touch()
        t.down(0f, 0f, 0, BallForm.WHEEL)
        assertEquals(500L, t.deadline())
        assertTrue("within the hold slop it still counts", t.move(10f, 0f, 100).isEmpty())
        assertEquals(500L, t.deadline())
        assertTrue("past the hold slop, before the axis: the timer stops", t.move(14f, 0f, 200).isEmpty())
        assertNull(t.deadline())
        assertTrue("no move of the ball", t.tick(600).isEmpty())
        assertEquals(BallAction.MouseStart(0f, 0f), t.move(22f, 0f, 700)[0])
        // A slow slide that ends between the hold slop and the axis: nothing (not a tap either, as it left the tap slop).
        t.up(22f, 0f, 800)
        t.down(0f, 0f, 2000, BallForm.WHEEL)
        t.move(18f, 0f, 2100)
        assertTrue(t.up(18f, 0f, 2200).isEmpty())
        assertNull(t.deadline())
        // The Normal form keeps its own rule: no axis, a sideways drag is a drag of the ball.
        t.down(0f, 0f, 3000, BallForm.NORMAL)
        assertEquals(BallAction.DragStart(0f, 0f), t.move(30f, 0f, 3020)[0])
    }

    @Test
    fun aRestBeforeTheLiftIsNoFling() {
        val speed = Speed()
        speed.reset(0f, 0f, 0)
        speed.add(0f, 100f, 50)
        speed.add(0f, 100f, 300)
        val (_, vy) = speed.velocity()
        assertEquals(0f, vy, 0.01f)
    }

    // ---- The wheel ----

    private fun wheel() = WheelModel(stopSpeed = 30f, flingSpeed = 900f, maxSpeed = 9000f)

    @Test
    fun theWheelScrollsByItsGainAndAFlickSlowsDownAndStops() {
        val w = wheel()
        assertEquals(30f, w.drag(10f), 0.001f)
        assertEquals(-30f, w.drag(-10f), 0.001f)
        assertFalse("a slow lift does not fling", w.release(200f))
        assertFalse(w.moving)
        assertTrue(w.release(1000f)) // 3000 px/s of content
        var total = 0f
        var last = Float.MAX_VALUE
        var frames = 0
        while (w.moving && frames < 1000) {
            val step = w.step(16f)
            assertTrue("each frame moves less than the one before", step <= last)
            last = step
            total += step
            frames++
        }
        assertFalse("it stops", w.moving)
        assertTrue("within a few seconds", frames < 300)
        // The whole distance is about speed x tau (3000 px/s x 0.325 s), less the slow tail that is cut.
        assertEquals(3000f * 0.325f, total, 20f)
    }

    @Test
    fun theFlingDoesNotDependOnTheFrameRate() {
        val a = wheel().apply { release(-2000f) }
        val b = wheel().apply { release(-2000f) }
        var da = 0f
        var db = 0f
        repeat(30) { da += a.step(8f) }
        repeat(15) { db += b.step(16f) }
        assertEquals(da, db, 0.5f)
        assertTrue("upward flick scrolls back", da < 0f)
    }

    @Test
    fun aFlingHasACeilingAndCanBeStopped() {
        val w = wheel()
        w.release(100000f)
        assertEquals(9000f, w.speed, 0.01f)
        w.stop()
        assertFalse(w.moving)
        assertEquals(0f, w.step(16f), 0f)
    }

    @Test
    fun detentsTickEverySpacingEitherWay() {
        val d = Detents(20f)
        assertEquals(0, d.add(15f))
        assertEquals(1, d.add(10f)) // 25
        assertEquals(0, d.add(10f)) // 35
        assertEquals(2, d.add(30f)) // 65 → 3 crossed in all
        assertEquals("a turn starts again", 0, d.add(-10f))
        assertEquals(1, d.add(-15f))
        assertEquals(0, d.add(0f))
        d.reset()
        assertEquals(0, d.add(19f))
        assertEquals(0, Detents(0f).add(100f))
    }

    // ---- The injected drag of other apps ----

    @Test
    fun theLaneStartsLowForLaterContentAndEndsAtItsEdge() {
        val lane = SwipeLane(500f, 0f, 1000f)
        assertEquals(200f, lane.high, 0.01f)
        assertEquals(800f, lane.low, 0.01f)
        assertEquals(800f, lane.start(10f), 0f)
        assertEquals(200f, lane.start(-10f), 0f)
        assertEquals(LaneStep(700f, 100f, ends = false), lane.step(800f, 100f))
        assertEquals("the rest goes into a new stroke", LaneStep(200f, 500f, ends = true), lane.step(700f, 900f))
        assertEquals(LaneStep(300f, -100f, ends = false), lane.step(200f, -100f))
        assertTrue(lane.usable(100f))
        assertFalse(SwipeLane(0f, 0f, 100f).usable(100f))
    }

    @Test
    fun theLaneStaysClearOfTheBall() {
        assertEquals(500f, SwipeLane.laneX(0f, 1000f, 980f, 150f), 0f)
        assertEquals(275f, SwipeLane.laneX(0f, 1000f, 520f, 150f), 0f)
        assertEquals(725f, SwipeLane.laneX(0f, 1000f, 480f, 150f), 0f)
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

    // ---- The scripts for the page, and the settings ----

    @Test
    fun theScriptsCarryOnlyWordsAndNumbers() {
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"state\",\"on\":true,\"form\":\"wheel\"})", BallScript.state(true, BallForm.WHEEL))
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"state\",\"on\":false,\"form\":\"normal\"})", BallScript.state(false, BallForm.NORMAL))
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"scroll\",\"dp\":12.35})", BallScript.scroll(12.3456f))
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"scroll\",\"dp\":-5000.0})", BallScript.scroll(-1e9f))
        assertNull(BallScript.scroll(Float.NaN))
        assertNull(BallScript.scroll(Float.POSITIVE_INFINITY))
        assertNull(BallScript.scroll(0.001f))
        // The mouse's pointer: CSS px with one decimal, clamped, never a number that is not finite.
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"mouse\",\"phase\":\"down\",\"x\":12.3,\"y\":-4.6})", BallScript.mouse(MousePhase.DOWN, 12.34f, -4.56f))
        assertEquals("window.TAMouse&&window.TAMouse.receive({\"type\":\"mouse\",\"phase\":\"cancel\",\"x\":20000.0,\"y\":-20000.0})", BallScript.mouse(MousePhase.CANCEL, 1e9f, -1e9f))
        assertEquals(listOf("down", "move", "up", "cancel"), MousePhase.values().map { it.word })
        assertNull(BallScript.mouse(MousePhase.MOVE, Float.NaN, 1f))
        assertNull(BallScript.mouse(MousePhase.UP, 1f, Float.NEGATIVE_INFINITY))
    }

    // ---- The mouse: the page's rules in dp ----

    private val screen2 = Area(0f, 0f, 1000f, 2000f)
    private val geometry = MouseGeometry(2f) // 2 px per dp

    @Test
    fun theBallLetsGoAtTheDetachDistanceEitherWay() {
        assertEquals(0f, geometry.stretchProgress(500f, 500f, -1), 0f)
        assertEquals(0.5f, geometry.stretchProgress(500f, 460f, -1), 0.001f) // 40 px = 20 dp of 40
        assertEquals(1f, geometry.stretchProgress(500f, 420f, -1), 0.001f)
        assertEquals("back toward where it started", 0f, geometry.stretchProgress(500f, 520f, -1), 0f)
        assertEquals(1f, geometry.stretchProgress(500f, 600f, 1), 0f)
    }

    @Test
    fun theCursorIsUpLeftOfTheBallAndReachesTheEdges() {
        assertEquals(92f to 92f, geometry.cursorOffset(500f, 500f, screen2)) // 46 dp
        assertEquals(408f to 408f, geometry.cursorFor(500f, 500f, screen2, screen2))
        // The edge rule: the offset fades over the last 80 dp (160 px) before the right and bottom edges.
        assertEquals(46f to 92f, geometry.cursorOffset(920f, 500f, screen2))
        assertEquals(0f to 0f, geometry.cursorOffset(1000f, 2000f, screen2))
        assertEquals("the last column and row are reached", 999.5f to 1999.5f, geometry.cursorFor(1000f, 2000f, screen2, screen2))
        // Kept inside its bounds (the screen, or the terminal after a press there).
        assertEquals(0f to 0f, geometry.cursorFor(20f, 20f, screen2, screen2))
        val terminal = Area(0f, 300f, 1000f, 1500f)
        assertEquals(408f to 300f, geometry.cursorFor(500f, 340f, screen2, terminal))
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
    fun thePressGoesToTheTerminalOnlyInsideItsBox() {
        val box = Area(0f, 200f, 1000f, 1600f)
        assertEquals(MouseTarget.TERMINAL, MouseTarget.of(500f, 900f, box))
        assertEquals(MouseTarget.ELSEWHERE, MouseTarget.of(500f, 100f, box))
        assertEquals("the box's right edge is outside", MouseTarget.ELSEWHERE, MouseTarget.of(1000f, 900f, box))
        assertEquals("no terminal in front", MouseTarget.ELSEWHERE, MouseTarget.of(500f, 900f, null))
    }

    @Test
    fun theTerminalBoxAndTheWebViewsPlaceConvertBothWays() {
        assertEquals(TerminalBox(0, 56, 390, 600), TerminalBox.parse("0,56,390,600"))
        for (body in listOf("", "1,2,3", "1,2,0,4", "a,b,c,d", "1,2,3,4,5", "-1,2,3,4", "1.5,2,3,4", "0,0,20001,10")) assertNull(body, TerminalBox.parse(body))
        val frame = PageFrame(0f, 63f, 2.625f)
        val (x, y) = frame.toPage(262.5f, 325.5f)!!
        assertEquals(100f, x, 0.001f)
        assertEquals(100f, y, 0.001f)
        assertEquals(Area(0f, 63f + 56 * 2.625f, 390 * 2.625f, 63f + 656 * 2.625f), frame.toScreen(TerminalBox(0, 56, 390, 600)))
        assertNull(PageFrame(0f, 0f, 0f).toPage(1f, 1f))
        assertNull(PageFrame(0f, 0f, Float.NaN).toPage(1f, 1f))
    }

    @Test
    fun aPressAndLiftInPlaceIsATapAndAHoldIsALongPress() {
        val tap = GesturePath(300f, 400f, 1000).plan(1080)
        assertEquals(listOf(GestureSegment(300f, 400f, 300f, 400f, 80)), tap)
        assertEquals("never shorter than a tap", GesturePath.MIN_MS, GesturePath(1f, 1f, 0).plan(0).single().durationMs)
        val hold = GesturePath(300f, 400f, 0).apply { add(300.2f, 400f, 900) }.plan(1500)
        assertEquals(listOf(GestureSegment(300f, 400f, 300f, 400f, 1500)), hold)
        assertEquals("a very long hold is cut", GesturePath.MAX_MS, GesturePath(1f, 1f, 0).plan(60_000).single().durationMs)
        assertEquals("never a negative point", GestureSegment(0f, 0f, 0f, 0f, 100), GesturePath(-3f, -4f, 0).plan(100).single())
    }

    @Test
    fun aDragKeepsItsPathAndTiming() {
        val path = GesturePath(100f, 100f, 0)
        path.add(100f, 100f, 200) // held 200 ms, then moved right in 100 ms
        path.add(200f, 100f, 300)
        path.add(50f, 50f, 250) // an earlier time is ignored
        val plan = path.plan(400)
        assertEquals(8, plan.size) // 50 ms segments
        assertTrue(plan.all { it.durationMs == 50L })
        assertEquals(GestureSegment(100f, 100f, 100f, 100f, 50), plan[0])
        assertEquals(GestureSegment(100f, 100f, 150f, 100f, 50), plan[4])
        assertEquals(GestureSegment(150f, 100f, 200f, 100f, 50), plan[5])
        assertEquals(GestureSegment(200f, 100f, 200f, 100f, 50), plan[7])
        for (i in 1 until plan.size) assertEquals("each segment continues the one before", plan[i - 1].toX to plan[i - 1].toY, plan[i].fromX to plan[i].fromY)
        // A long drag takes longer segments, never more than MAX_SEGMENTS.
        val long = GesturePath(0f, 0f, 0).apply { add(500f, 500f, 9000) }.plan(9000)
        assertTrue(long.size <= GesturePath.MAX_SEGMENTS)
        assertEquals(9000L, long.sumOf { it.durationMs })
    }

    @Test
    fun theCopyGateAllowsOneCopyRightAfterTheLift() {
        val gate = CopyGate()
        assertFalse("no lift yet", gate.take(0, "text"))
        gate.open(1000)
        assertFalse("empty", gate.take(1100, ""))
        assertFalse("too long", gate.take(1100, "x".repeat(CopyGate.MAX_CHARS + 1)))
        assertTrue(gate.take(1200, "text"))
        assertFalse("once", gate.take(1300, "text"))
        gate.open(5000)
        assertFalse("too late", gate.take(5000 + CopyGate.WINDOW_MS + 1, "text"))
        gate.open(9000)
        gate.close()
        assertFalse("closed by a new press", gate.take(9100, "text"))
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
        assertFalse("the Wheel form's hint not shown yet", again.hinted)
        again.hinted = true
        assertTrue(FloatBallSettings(store).hinted)
        assertEquals("tagent_floatball", FloatBallSettings.PREFS)
        assertTrue(abs(BallHome.DEFAULT.x - 1f) < 0.001f)
    }
}
