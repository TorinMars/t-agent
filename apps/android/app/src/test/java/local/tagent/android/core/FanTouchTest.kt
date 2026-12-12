package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FanTouchTest {
    private fun touch() = BallTouch(BallTouch.Config(slop = 16f, axis = 20f, holdSlop = 12f))
    private val defaults = BallGestures.recognition(GestureAssignment.DEFAULT)
    private val reach = Reach(left = 144f, right = 144f, up = null, down = 144f)
    private fun fanPlan(fan: Boolean = true) = TouchPlan(defaults, reach, fan)

    @Test
    fun theLongPressOpensTheFanWhenTheSwitchIsOn() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        assertEquals(500L, t.deadline())
        t.move(505f, 504f, 100)
        assertEquals(listOf<BallEvent>(BallEvent.FanOpen(505f, 504f)), t.tick(500))
        assertNull("no timer runs while the fan is open", t.deadline())
        assertEquals(listOf<BallEvent>(BallEvent.FanMove(300f, 500f, 600)), t.move(300f, 500f, 600))
        assertEquals(listOf<BallEvent>(BallEvent.FanEnd(300f, 500f, 700, false)), t.up(300f, 500f, 700))
        assertEquals("the touch is over", emptyList<BallEvent>(), t.up(300f, 500f, 800))
    }

    @Test
    fun withTheSwitchOffTheLongPressMovesTheBallAsBefore() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan(fan = false))
        assertEquals(listOf(BallEvent.LongPress, BallEvent.Move(500f, 500f)), t.tick(500))
        assertEquals(listOf<BallEvent>(BallEvent.Drop(700f, 800f, false)), t.up(700f, 800f, 700))
        // The default plan has no fan.
        assertFalse(TouchPlan(defaults, reach).fan)
    }

    @Test
    fun aFingerThatMovesBeforeTheLongPressIsASwipeNotTheFan() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        t.move(513f, 500f, 100) // past the hold slop
        assertNull(t.deadline())
        assertEquals(emptyList<BallEvent>(), t.tick(600))
        assertEquals(BallEvent.SwipeStart, t.move(470f, 500f, 700)[0])
    }

    @Test
    fun theSystemTakingTheTouchEndsTheFanCancelledAtTheLastPoint() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        t.tick(500)
        t.move(300f, 450f, 600)
        assertEquals(listOf<BallEvent>(BallEvent.FanEnd(300f, 450f, 700, true)), t.cancel(700))
    }

    @Test
    fun aNewTouchWhileTheFanIsOpenEndsTheOldOne() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        t.tick(500)
        assertEquals(listOf<BallEvent>(BallEvent.FanEnd(500f, 500f, 900, true)), t.down(500f, 500f, 900, fanPlan()))
    }

    @Test
    fun theSameTouchCarriesOnAsTheSelectToolAfterTheStay() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        t.tick(500)
        t.move(300f, 450f, 600)
        assertEquals(listOf(BallEvent.ToolStart(300f, 450f), BallEvent.ToolMove(300f, 450f, 900)), t.fanToTool(900))
        assertEquals(listOf<BallEvent>(BallEvent.ToolMove(280f, 440f, 950)), t.move(280f, 440f, 950))
        assertEquals(listOf<BallEvent>(BallEvent.ToolEnd(280f, 440f, 1000, false)), t.up(280f, 440f, 1000))
    }

    @Test
    fun theSameTouchCarriesOnAsTheBallsMoveAfterPlace() {
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        t.tick(500)
        t.move(100f, 450f, 600)
        assertEquals(listOf(BallEvent.LongPress, BallEvent.Move(100f, 450f)), t.fanToMove())
        assertEquals(listOf<BallEvent>(BallEvent.Move(90f, 300f)), t.move(90f, 300f, 700))
        assertEquals("the lift is the new home", listOf<BallEvent>(BallEvent.Drop(90f, 300f, false)), t.up(90f, 300f, 800))
    }

    @Test
    fun theHandOverDoesNothingWithoutAnOpenFan() {
        val t = touch()
        assertEquals(emptyList<BallEvent>(), t.fanToTool(0))
        assertEquals(emptyList<BallEvent>(), t.fanToMove())
        t.down(500f, 500f, 0, fanPlan())
        assertEquals("before the long press", emptyList<BallEvent>(), t.fanToTool(100))
        t.tick(500)
        t.up(500f, 500f, 600)
        assertEquals("after the lift", emptyList<BallEvent>(), t.fanToMove())
    }

    @Test
    fun theExistingGesturesAreUnchangedWithTheFanOn() {
        // A short touch is still a tap, and a swipe still ends with its slot.
        val t = touch()
        t.down(500f, 500f, 0, fanPlan())
        assertEquals(emptyList<BallEvent>(), t.up(500f, 500f, 100)) // taps do nothing by default
        val s = touch()
        s.down(500f, 500f, 0, fanPlan())
        assertEquals(BallEvent.SwipeStart, s.move(560f, 500f, 100)[0])
        assertEquals(listOf<BallEvent>(BallEvent.SwipeEnd(GestureSlot.SIDE_SHORT, false)), s.up(560f, 500f, 200))
        // Pull out and hold still comes out as the tool (the fan needs less than the hold slop, the pull more than the axis).
        val h = touch()
        h.down(500f, 500f, 0, fanPlan())
        h.move(530f, 500f, 100)
        assertEquals(400L, h.deadline())
        val events = h.tick(400)
        assertTrue(events[0] is BallEvent.ToolStart)
    }

    @Test
    fun theFanSettingsAreOnByDefaultAndTheCounterStopsAtThree() {
        val settings = FloatBallSettings(MemoryStore())
        assertTrue(settings.fanOnLongPress)
        assertTrue(settings.fanHints)
        assertEquals(0, settings.fanOpened)
        settings.fanOnLongPress = false
        settings.fanHints = false
        assertFalse(settings.fanOnLongPress)
        assertFalse(settings.fanHints)
        for (i in 1..6) settings.fanOpened = settings.fanOpened + 1
        assertEquals(FanRules.TEACH_OPENINGS, settings.fanOpened)
        val store = MemoryStore()
        store.putString(FloatBallSettings.KEY_FAN_OPENED, "junk")
        assertEquals(0, FloatBallSettings(store).fanOpened)
        store.putString(FloatBallSettings.KEY_FAN_OPENED, "-4")
        assertEquals(0, FloatBallSettings(store).fanOpened)
        assertEquals("tagent.floatball.fan", FloatBallSettings.KEY_FAN)
        assertEquals("tagent.floatball.fanHints", FloatBallSettings.KEY_FAN_HINTS)
    }
}
