package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Settings page (2026-12-13)" in docs/design/android-floating-ball.md: the rows of "Touch and distances" for the line and the two sentences that follow the assignment. */
class LinePageTest {
    private fun settings(vararg pairs: Pair<String, String>): Triple<FloatBallSettings, LineSettings, MemoryStore> {
        val store = MemoryStore()
        for ((k, v) in pairs) store.putString(k, v)
        return Triple(FloatBallSettings(store), LineSettings(store), store)
    }

    // ---- The rows ----

    @Test
    fun theRowsAreTheBoxTheInsetAndTheThreePullsInThatOrder() {
        assertEquals(
            listOf(PageSize.LINE_WIDTH, PageSize.LINE_HEIGHT, PageSize.INSET, PageSize.LONG_SIDE, PageSize.LONG_UP, PageSize.LONG_DOWN),
            LinePage.SIZES,
        )
        assertEquals("every size is listed once", PageSize.entries.toSet(), LinePage.SIZES.toSet())
        // None of the four-way ball's left and right distances is a row any more: they are the sideways pull.
        assertEquals(6, LinePage.SIZES.size)
    }

    @Test
    fun theRangesAndDefaultsAreTheOnesOfTheirOwners() {
        assertEquals(listOf(0, 0, 24, 2), with(PageSize.INSET) { listOf(default, min, max, step) })
        assertEquals(listOf(72, 32, 160, 8), with(PageSize.LONG_SIDE) { listOf(default, min, max, step) })
        assertEquals(listOf(72, 32, 160, 8), with(PageSize.LONG_UP) { listOf(default, min, max, step) })
        assertEquals(listOf(72, 32, 160, 8), with(PageSize.LONG_DOWN) { listOf(default, min, max, step) })
        assertEquals(listOf(16, 8, 40, 2), with(PageSize.LINE_WIDTH) { listOf(default, min, max, step) })
        assertEquals(listOf(64, 48, 160, 8), with(PageSize.LINE_HEIGHT) { listOf(default, min, max, step) })
        assertEquals("the inset slider meets only even numbers", 14, PageSize.INSET.fit(13))
        assertEquals(24, PageSize.INSET.fit(99))
        assertEquals(32, PageSize.LONG_SIDE.fit(1))
    }

    @Test
    fun onlyTheThreeLongPullsArePullsAndTheyHaveAWay() {
        assertEquals(listOf(PageSize.LONG_SIDE, PageSize.LONG_UP, PageSize.LONG_DOWN), LinePage.SIZES.filter { it.isPull })
        assertEquals(Region.UP, PageSize.LONG_UP.way)
        assertEquals(Region.DOWN, PageSize.LONG_DOWN.way)
        assertEquals("sideways is measured as the way into the screen from the right edge in the running ball's terms", Region.RIGHT, PageSize.LONG_SIDE.way)
        assertNull(PageSize.INSET.way)
        assertNull(PageSize.LINE_WIDTH.way)
        assertNull(PageSize.LINE_HEIGHT.way)
    }

    @Test
    fun theRunningBallIsToldTheBoxForTheBoxAndTheInsetAndALineForAPull() {
        assertEquals(BallSize.LINE_WIDTH, PageSize.LINE_WIDTH.measure)
        assertEquals(BallSize.LINE_HEIGHT, PageSize.LINE_HEIGHT.measure)
        assertEquals("the inset moves the box, so its dialog outlines the box", BallSize.LINE_WIDTH, PageSize.INSET.measure)
        assertEquals(BallSize.LONG_UP, PageSize.LONG_UP.measure)
        assertEquals(BallSize.LONG_DOWN, PageSize.LONG_DOWN.measure)
        for (size in LinePage.SIZES) assertEquals("only a pull has a measuring line", size.isPull, size.measure.way != null)
    }

    // ---- Reading and writing ----

    @Test
    fun aFreshInstallReadsEveryDefault() {
        val (ball, line, store) = settings()
        for (size in LinePage.SIZES) assertEquals(size.name, size.default, size.read(ball, line))
        assertEquals("reading stores nothing", 0, store.size())
    }

    @Test
    fun theInsetIsStoredThroughTheLineSettingsAndTheBoxThroughTheBallSettings() {
        val (ball, line, store) = settings()
        PageSize.INSET.write(ball, line, 10)
        PageSize.LINE_WIDTH.write(ball, line, 24)
        PageSize.LONG_SIDE.write(ball, line, 96)
        assertEquals("10", store.getString("tagent.floatball.lineInset"))
        assertEquals("24", store.getString("tagent.floatball.lineWidth"))
        assertEquals("96", store.getString("tagent.floatball.longSide"))
        assertEquals(10, line.inset)
        assertEquals(PullDistances(96, 72, 72), line.pullDistances)
        assertEquals(24, ball.size(BallSize.LINE_WIDTH))
        assertEquals(10, PageSize.INSET.read(ball, line))
    }

    @Test
    fun aValueIsMadeValidAndTheDefaultIsStoredAsNoKey() {
        val (ball, line, store) = settings()
        PageSize.INSET.write(ball, line, 13)
        assertEquals("on the step of 2, never 13", 0, store.getString("tagent.floatball.lineInset")?.toInt()?.rem(2))
        PageSize.INSET.write(ball, line, 0)
        assertNull("the default is no key", store.getString("tagent.floatball.lineInset"))
        PageSize.LONG_UP.write(ball, line, 500)
        assertEquals(160, PageSize.LONG_UP.read(ball, line))
        PageSize.LONG_UP.write(ball, line, 72)
        assertNull(store.getString("tagent.floatball.longUp"))
    }

    @Test
    fun theSidewaysRowShowsTheMigratedValueOfAnOlderLeftAndRight() {
        // The page does not repeat the migration: it reads through LineSettings, so the larger of the two old values is what the row shows, once.
        val (ball, line, store) = settings("tagent.floatball.longLeft" to "96", "tagent.floatball.longRight" to "56")
        assertEquals(96, PageSize.LONG_SIDE.read(ball, line))
        assertNull(store.getString("tagent.floatball.longLeft"))
        assertNull(store.getString("tagent.floatball.longRight"))
        assertEquals("96", store.getString("tagent.floatball.longSide"))
    }

    @Test
    fun anOlderUpAndDownDistanceIsKeptByTheirRows() {
        val (ball, line, _) = settings("tagent.floatball.longUp" to "104", "tagent.floatball.longDown" to "40")
        assertEquals(104, PageSize.LONG_UP.read(ball, line))
        assertEquals(40, PageSize.LONG_DOWN.read(ball, line))
    }

    // ---- Reset ----

    @Test
    fun resetGivesEverySizeItsDefaultAndLeavesNoKeyOfTheOlderBall() {
        val (ball, line, store) = settings(
            "tagent.floatball.lineInset" to "12", "tagent.floatball.lineWidth" to "30", "tagent.floatball.lineHeight" to "96",
            "tagent.floatball.longSide" to "120", "tagent.floatball.longUp" to "40", "tagent.floatball.longDown" to "152",
            "tagent.floatball.longLeft" to "128", "tagent.floatball.longRight" to "48",
        )
        ball.setGesture(GestureSlot.TAP, GestureAction.HOME)
        LinePage.resetSizes(ball, line)
        for (size in LinePage.SIZES) assertEquals(size.name, size.default, size.read(ball, line))
        assertEquals("only the tap's gesture key is left: the sizes took their keys with them", 1, store.size())
        assertEquals("the gestures are the page's own reset, not the sizes'", GestureAction.HOME, ball.gestures[GestureSlot.TAP])
        // The old per-way keys cannot come back as the sideways value.
        assertEquals(72, line.size(LineSize.LONG_SIDE))
    }

    // ---- The pull-out note and the hold help ----

    @Test
    fun theBallComesOutAt120DpByDefaultAndFurtherForALongerLongPull() {
        assertEquals(120, LinePage.pullOutNote(GestureAction.SELECT, 72))
        assertEquals("the number is the rules' (120 dp), not typed again", PullRules.PULL_OUT_DP.toInt(), LinePage.pullOutNote(GestureAction.SELECT, PageSize.LONG_UP.default))
        assertEquals(120, LinePage.pullOutNote(GestureAction.SELECT, 88))
        assertEquals("long distance + 32 above 88", 128, LinePage.pullOutNote(GestureAction.SELECT, 96))
        assertEquals(192, LinePage.pullOutNote(GestureAction.SELECT, 160))
    }

    @Test
    fun withNoneOnPullOutAndHoldThereIsNoNoteAndTheHelpSaysSo() {
        assertNull(LinePage.pullOutNote(GestureAction.NONE, 72))
        assertEquals(LinePage.HoldHelp.NO_PULL_OUT, LinePage.holdHelp(GestureAction.NONE))
        assertEquals(LinePage.HoldHelp.PULLS_OUT, LinePage.holdHelp(GestureAction.SELECT))
        assertTrue(GestureAction.NONE in BallGestures.choices(GestureSlot.HOLD))
        assertFalse(GestureAction.BACK in BallGestures.choices(GestureSlot.HOLD))
    }
}
