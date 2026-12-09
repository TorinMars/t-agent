package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BallPointerTest {
    // density 2: the dwell's 6 dp slop is 12 px.
    private fun trail() = PointerTrail(2f)

    // ---- Which tool, which target ----

    @Test
    fun theFormDecidesTheToolOfASidewaysDragOut() {
        assertEquals(BallTool.SELECT, BallTool.of(BallForm.NORMAL))
        assertEquals(BallTool.MOUSE, BallTool.of(BallForm.WHEEL))
        assertTrue("the Normal form's tool reads the screen", BallTool.SELECT.readsScreen)
        assertFalse("no node is read and nothing captured in the Wheel form", BallTool.MOUSE.readsScreen)
    }

    // ---- The pointer: tap or drag ----

    @Test
    fun aLiftWithinTheSlopIsATapAtThePressPoint() {
        val p = trail()
        p.press(100f, 200f, 1000)
        p.move(108f, 205f, 1100) // 9.4 px: within 12
        p.move(104f, 202f, 1200)
        assertEquals(PointerPlan.Tap(100f, 200f), p.lift(103f, 201f, 1300))
        assertFalse(p.pressed)
    }

    @Test
    fun aCursorThatLeftTheSlopIsADragEvenWhenItCameBack() {
        val p = trail()
        p.press(100f, 200f, 0)
        p.move(130f, 200f, 100)
        assertTrue(p.dragged)
        val plan = p.lift(101f, 200f, 200)
        assertTrue(plan is PointerPlan.Drag)
    }

    @Test
    fun aDragKeepsItsShapeEndsAndOwnTiming() {
        val p = trail()
        p.press(0f, 0f, 1000)
        for (i in 1..50) p.move(i * 10f, 0f, 1000L + i * 10) // 500 px right in 500 ms
        for (i in 1..30) p.move(500f, i * 10f, 1500L + i * 10) // then 300 px down in 300 ms
        val plan = p.lift(500f, 300f, 1900) as PointerPlan.Drag // rests 100 ms before the lift
        assertEquals(900L, plan.durationMs)
        val all = plan.segments.flatMap { it.points }
        assertEquals(TrailPoint(0f, 0f, 0), all.first())
        assertEquals(500f, all.last().x, 0.01f)
        assertEquals(300f, all.last().y, 0.01f)
        assertEquals("the rest before the lift is kept (no fling)", 900L, all.last().t)
        assertTrue("the corner is kept", all.any { it.x == 500f && it.y == 0f })
        // Each stroke continues the one before: it starts where the last ended.
        for (i in 1 until plan.segments.size) assertEquals(plan.segments[i - 1].points.last(), plan.segments[i].points.first())
        assertTrue("strokes of at least 40 ms but the last", plan.segments.dropLast(1).all { it.durationMs >= PointerRules.SEGMENT_MIN_MS })
        assertTrue(plan.segments.all { it.durationMs >= 1 })
    }

    @Test
    fun theDragsTimingIsClampedToItsRange() {
        val slow = trail()
        slow.press(0f, 0f, 0)
        for (i in 1..100) slow.move(i * 5f, 0f, i * 100L) // 10 s
        assertEquals(PointerRules.DRAG_MAX_MS, (slow.lift(500f, 0f, 10_000) as PointerPlan.Drag).durationMs)

        val quick = trail()
        quick.press(0f, 0f, 0)
        quick.move(50f, 0f, 10)
        assertEquals(PointerRules.DRAG_MIN_MS, (quick.lift(100f, 0f, 20) as PointerPlan.Drag).durationMs)
    }

    @Test
    fun aLongWobblyPathIsSimplifiedToABoundedNumberOfPoints() {
        val p = trail()
        p.press(0f, 0f, 0)
        for (i in 1..3000) p.move(i.toFloat(), if (i % 2 == 0) 0f else 20f, i.toLong()) // a zigzag of 3000 points in 3 s
        val plan = p.lift(3000f, 0f, 3000) as PointerPlan.Drag
        val points = plan.segments.size + 1
        assertTrue("at most ${PointerRules.MAX_POINTS} points, got $points", points <= PointerRules.MAX_POINTS)
        assertTrue("a bounded number of dispatches", plan.segments.size < PointerRules.MAX_POINTS)
    }

    @Test
    fun theSynchronousDistanceKeepsAPauseInTheMiddle() {
        // Straight right, but still for 1 s in the middle: the pause is kept (a slider dragged, held, dragged on).
        val path = listOf(TrailPoint(0f, 0f, 0), TrailPoint(100f, 0f, 100), TrailPoint(100f, 0f, 1100), TrailPoint(200f, 0f, 1200))
        val kept = PointerRules.simplify(path, 3f)
        assertEquals(path, kept)
        // A steady straight line needs only its ends.
        val line = (0..10).map { TrailPoint(it * 10f, 0f, it * 10L) }
        assertEquals(listOf(line.first(), line.last()), PointerRules.simplify(line, 3f))
    }

    @Test
    fun aLiftBeforeThePressAndACancelInjectNothing() {
        val p = trail()
        assertNull("no press, no injection", p.lift(10f, 10f, 100))
        p.press(0f, 0f, 0)
        p.move(100f, 0f, 100)
        p.cancel()
        assertFalse(p.pressed)
        assertNull("a cancelled touch injects nothing", p.lift(100f, 0f, 200))
        assertTrue(p.points.isEmpty())
    }

    @Test
    fun theTrailRecordsTheCursorAndStaysBounded() {
        val p = trail()
        assertFalse("nothing recorded before the press", p.move(5f, 5f, 0))
        p.press(0f, 0f, 0)
        assertFalse("less than half a dp is not a new point", p.move(0.5f, 0f, 10))
        assertTrue(p.move(10f, 0f, 20))
        for (i in 1..(PointerRules.MAX_RECORDED + 100)) p.move(10f + i, 0f, 20L + i)
        assertEquals(PointerRules.MAX_RECORDED, p.points.size)
        assertEquals("the end follows the cursor", 10f + PointerRules.MAX_RECORDED + 100, p.points.last().x, 0.01f)
    }

    @Test
    fun retimeNeverGoesBackAndSegmentsCoverThePath() {
        val path = listOf(TrailPoint(0f, 0f, 500), TrailPoint(1f, 0f, 500), TrailPoint(2f, 0f, 530), TrailPoint(3f, 0f, 700))
        val timed = PointerRules.retime(path)
        assertEquals(listOf(0L, 0L, 30L, 200L), timed.map { it.t })
        val segments = PointerRules.segments(timed)
        assertEquals(timed.first(), segments.first().points.first())
        assertEquals(timed.last(), segments.last().points.last())
        assertEquals(200L, segments.sumOf { it.durationMs })
    }
}
