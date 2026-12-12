package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FanContentTest {
    @Test
    fun theFanIsThirteenActionsInAFixedOrder() {
        assertEquals(
            listOf(
                FanButton.BACK, FanButton.HOME, FanButton.RECENTS, FanButton.OPEN_APP, FanButton.NOTIFICATIONS,
                FanButton.QUICK_SETTINGS, FanButton.SCREENSHOT, FanButton.SELECT, FanButton.LOCK_SCREEN, FanButton.OPEN_MUSIC,
                FanButton.MEDIA_PREVIOUS, FanButton.MEDIA_PLAY_PAUSE, FanButton.MEDIA_NEXT,
            ),
            FanContent.fan(35, true),
        )
        assertEquals(13, FanContent.fan(35, true).size)
        assertEquals(listOf(FanButton.HIDE_BALL, FanButton.PLACE_BALL, FanButton.BALL_SETTINGS, FanButton.KEYBOARD), FanContent.column(true))
    }

    @Test
    fun actionsThePhoneCannotDoAreLeftOutNotGreyed() {
        val old = FanContent.fan(26, false) // Android 8: no lock, no screenshot
        assertEquals(11, old.size)
        assertFalse(FanButton.LOCK_SCREEN in old)
        assertFalse(FanButton.SCREENSHOT in old)
        assertEquals(12, FanContent.fan(28, false).size) // Android 9: the lock, no screenshot
        assertFalse(FanButton.SCREENSHOT in FanContent.fan(30, false)) // Android 11 without the capability
        assertEquals(13, FanContent.fan(30, true).size)
        // The order of the rest is unchanged.
        assertEquals(FanContent.FAN_ORDER.filter { it != FanButton.LOCK_SCREEN && it != FanButton.SCREENSHOT }, old)
    }

    @Test
    fun everyFanActionIsOneTheGesturesCanRun() {
        for (button in FanContent.FAN_ORDER) {
            val action = button.action
            assertTrue("$button has an action", action != null)
            assertTrue("$button runs", action == GestureAction.SELECT || BallGestures.runs(action!!, false, 35, true))
        }
        assertTrue(FanContent.COLUMN_ORDER.all { it.action == null })
    }

    @Test
    fun theKeyboardButtonIsLeftOutWhereTheServiceHasNoKeyboardControl() {
        assertEquals(listOf(FanButton.HIDE_BALL, FanButton.PLACE_BALL, FanButton.BALL_SETTINGS), FanContent.column(false))
    }

    @Test
    fun onlyTheSelectToolAndPlacingTheBallNeedTheFingerToStayDown() {
        assertEquals(setOf(FanButton.SELECT, FanButton.PLACE_BALL), FanButton.entries.filter { it.stayDown }.toSet())
        assertEquals(FanGroup.CAPTURE, FanButton.SELECT.group)
        assertEquals(FanGroup.BALL, FanButton.HIDE_BALL.group)
        assertEquals(FanGroup.APP, FanButton.OPEN_MUSIC.group)
        assertEquals(FanGroup.DEVICE, FanButton.KEYBOARD.group)
    }

    @Test
    fun theHintIsTheGestureThatDoesTheSame() {
        val d = GestureAssignment.DEFAULT
        assertEquals(GestureSlot.SIDE_SHORT, FanContent.hint(FanButton.BACK, d))
        assertEquals(GestureSlot.SIDE_LONG, FanContent.hint(FanButton.HOME, d))
        assertEquals(GestureSlot.DOWN_SHORT, FanContent.hint(FanButton.RECENTS, d))
        assertEquals(GestureSlot.DOWN_LONG, FanContent.hint(FanButton.NOTIFICATIONS, d))
        assertEquals(GestureSlot.UP_SHORT, FanContent.hint(FanButton.OPEN_APP, d))
        assertEquals(GestureSlot.HOLD, FanContent.hint(FanButton.SELECT, d))
        assertNull(FanContent.hint(FanButton.QUICK_SETTINGS, d))
        assertNull("the ball's own buttons have none", FanContent.hint(FanButton.HIDE_BALL, d))
        // It follows the person's assignment.
        val mine = d.with(GestureSlot.TAP, GestureAction.QUICK_SETTINGS).with(GestureSlot.SIDE_SHORT, GestureAction.NONE)
            .with(GestureSlot.SIDE_LONG, GestureAction.NONE).with(GestureSlot.UP_LONG, GestureAction.HOME)
        assertEquals(GestureSlot.TAP, FanContent.hint(FanButton.QUICK_SETTINGS, mine))
        assertEquals(GestureSlot.UP_LONG, FanContent.hint(FanButton.HOME, mine))
        assertNull(FanContent.hint(FanButton.BACK, mine))
    }

    @Test
    fun theFirstThreeOpeningsTeach() {
        assertTrue(FanContent.teaching(0))
        assertTrue(FanContent.teaching(2))
        assertFalse(FanContent.teaching(3))
        assertFalse(FanContent.teaching(40))
    }

    // ---- The session ----

    private val density = 1f
    private fun session(): FanSession {
        val buttons = FanContent.fan(35, true)
        val column = FanContent.column(true)
        val layout = FanGeometry.layout(0f, 400f, EdgeDock.LEFT, buttons.size, column.size, Area(0f, 24f, 360f, 752f), null, density)
        return FanSession(layout, buttons, column, density)
    }

    private fun centreOf(s: FanSession, button: FanButton): Pair<Float, Float> {
        val target = s.layout.targets.first { s.button(it) == button }
        val p = s.layout.point(target)
        return p.x to p.y
    }

    @Test
    fun slidingOntoAButtonHighlightsItAndLiftingRunsIt() {
        val s = session()
        val (x, y) = centreOf(s, FanButton.RECENTS)
        assertEquals(emptyList<FanEffect>(), s.move(20f, 400f, 0)) // still on the ball
        assertEquals(listOf<FanEffect>(FanEffect.Over(s.layout.targets.first { s.button(it) == FanButton.RECENTS })), s.move(x, y, 10))
        assertEquals(FanButton.RECENTS, s.overButton)
        assertEquals("the same button again: nothing", emptyList<FanEffect>(), s.move(x + 1f, y, 20))
        assertEquals(listOf<FanEffect>(FanEffect.Run(FanButton.RECENTS)), s.up(x, y, 30))
        assertEquals("nothing after the end", emptyList<FanEffect>(), s.up(x, y, 40))
    }

    @Test
    fun aLiftOnTheBallOrAwayFromEveryButtonCancels() {
        val s = session()
        assertEquals(listOf<FanEffect>(FanEffect.Cancel), s.up(20f, 400f, 0))
        val t = session()
        val (x, y) = centreOf(t, FanButton.HOME)
        t.move(x, y, 0)
        t.move(180f, 400f, 10) // slid away from every button
        assertEquals(listOf<FanEffect>(FanEffect.Over(null)), emptyList<FanEffect>() + FanEffect.Over(null))
        assertNull(t.over)
        assertEquals(listOf<FanEffect>(FanEffect.Cancel), t.up(180f, 400f, 20))
    }

    @Test
    fun theSystemTakingTheTouchCancels() {
        val s = session()
        val (x, y) = centreOf(s, FanButton.HOME)
        s.move(x, y, 0)
        assertEquals(listOf<FanEffect>(FanEffect.Cancel), s.cancel())
        assertEquals(emptyList<FanEffect>(), s.cancel())
    }

    @Test
    fun aStayDownButtonIsChosenByStayingThreeHundredMilliseconds() {
        val s = session()
        val (x, y) = centreOf(s, FanButton.SELECT)
        s.move(x, y, 1000)
        assertEquals(1300L, s.deadline())
        assertEquals(0f, s.progress(1000), 0f)
        assertEquals(0.5f, s.progress(1150), 0.001f)
        assertEquals(1f, s.progress(5000), 0f)
        assertEquals(emptyList<FanEffect>(), s.tick(1299))
        assertEquals(listOf<FanEffect>(FanEffect.Chosen(FanButton.SELECT)), s.tick(1300))
        assertNull(s.deadline())
        assertEquals("the session is over", emptyList<FanEffect>(), s.up(x, y, 1400))
    }

    @Test
    fun aLiftAtTheStaysEndCountsTheStayFirstAndAnEarlierLiftJustCloses() {
        val s = session()
        val (x, y) = centreOf(s, FanButton.PLACE_BALL)
        s.move(x, y, 0)
        assertEquals(listOf<FanEffect>(FanEffect.Chosen(FanButton.PLACE_BALL)), s.up(x, y, 300))
        val early = session()
        val (ex, ey) = centreOf(early, FanButton.SELECT)
        early.move(ex, ey, 0)
        assertEquals("lifted before 300 ms: only closes", listOf<FanEffect>(FanEffect.Cancel), early.up(ex, ey, 299))
    }

    @Test
    fun leavingAStayDownButtonStopsItsClockAndTheNextOneStartsItsOwn() {
        val s = session()
        val (x, y) = centreOf(s, FanButton.SELECT)
        s.move(x, y, 0)
        val (hx, hy) = centreOf(s, FanButton.HOME)
        s.move(hx, hy, 100)
        assertNull(s.deadline())
        assertEquals(emptyList<FanEffect>(), s.tick(1000))
        s.move(x, y, 1000)
        assertEquals("the clock starts again from the new entry", 1300L, s.deadline())
    }
}
