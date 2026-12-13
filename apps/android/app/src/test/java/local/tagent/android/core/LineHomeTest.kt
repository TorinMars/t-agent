package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LineHomeTest {
    // A 392 dp wide phone at 2.75x, as FloatBallTest: the area without the bars, the ball's 40 dp room, the line's 16 x 64 dp box.
    private val d = 2.75f
    private val phone = Area(0f, 66f, 1080f, 2250f)
    private val placePx = 40f * d
    private val boxPx = 64f * d
    private val margin = 16f * d

    // ---- The migration of a stored home ----

    @Test
    fun aStoredXBelowHalfIsTheLeftEdgeElseTheRightAndTheHeightIsKept() {
        // x 0.0, 0.49, 0.5, 1.0 (and the ones round them): the edge, the height, and whether the ball was free in the middle.
        val table = listOf(
            Triple("0.0,0.62", LineHome(LineEdge.LEFT, 0.62f), false),
            Triple("0.0,0.0", LineHome(LineEdge.LEFT, 0f), false),
            Triple("0.001,0.3", LineHome(LineEdge.LEFT, 0.3f), true),
            Triple("0.49,0.3", LineHome(LineEdge.LEFT, 0.3f), true),
            Triple("0.4999,0.7", LineHome(LineEdge.LEFT, 0.7f), true),
            Triple("0.5,0.3", LineHome(LineEdge.RIGHT, 0.3f), true),
            Triple("0.51,0.9", LineHome(LineEdge.RIGHT, 0.9f), true),
            Triple("0.999,0.1", LineHome(LineEdge.RIGHT, 0.1f), true),
            Triple("1.0,0.9", LineHome(LineEdge.RIGHT, 0.9f), false),
            Triple("1,1", LineHome(LineEdge.RIGHT, 1f), false),
        )
        for ((text, home, free) in table) {
            val read = LineHome.migrate(text)
            assertEquals(text, home, read.home)
            assertEquals("$text free", free, read.wasFree)
            assertEquals(home, LineHome.parse(text))
        }
    }

    @Test
    fun aMissingOrDamagedHomeIsTheFreshInstallsAndNeverAFreeBall() {
        for (text in listOf(null, "", "abc", "0.3", "0.3,0.4,0.5", "1.5,0.2", "-0.1,0.2", "0.2,-1", "0.2,2", "NaN,0.1", "0.2,Infinity", "x,y", ",")) {
            val read = LineHome.migrate(text)
            assertEquals("$text", LineHome.DEFAULT, read.home)
            assertFalse("$text", read.wasFree)
        }
        assertEquals("left at 62% as the ball's default home was", LineHome(LineEdge.LEFT, 0.62f), LineHome.DEFAULT)
        assertEquals(BallHome.DEFAULT.y, LineHome.DEFAULT.y, 0f)
    }

    @Test
    fun theHomeIsStoredInTheBallsText_soAnOlderAppStillReadsIt() {
        assertEquals("0.0,0.62", LineHome.DEFAULT.encode())
        assertEquals("1.0,0.5", LineHome(LineEdge.RIGHT, 0.5f).encode())
        assertEquals(BallHome(1f, 0.5f), BallHome.parse(LineHome(LineEdge.RIGHT, 0.5f).encode()))
        assertEquals(BallHome(0f, 0.123f), LineHome(LineEdge.LEFT, 0.12345f).toBallHome().let { BallHome.parse(it.encode()) })
        for (home in listOf(LineHome(LineEdge.LEFT, 0.2f), LineHome(LineEdge.RIGHT, 0.987f))) {
            assertEquals(home, LineHome.parse(home.encode()))
            assertFalse("a stored line is never a free ball", LineHome.migrate(home.encode()).wasFree)
        }
    }

    @Test
    fun anEdgeIsOneOfTheTwoDocksOfTheLinesLook() {
        assertEquals(EdgeDock.LEFT, LineEdge.LEFT.dock)
        assertEquals(EdgeDock.RIGHT, LineEdge.RIGHT.dock)
        assertEquals(LineEdge.RIGHT, LineEdge.LEFT.other)
        assertEquals(LineEdge.LEFT, LineEdge.RIGHT.other)
        assertEquals(0f, LineEdge.LEFT.homeX, 0f)
        assertEquals(1f, LineEdge.RIGHT.homeX, 0f)
    }

    // ---- The edge from a finger (Place the line) ----

    @Test
    fun theHalfOfTheScreenTheFingerIsInPicksTheEdge() {
        assertEquals(LineEdge.LEFT, LinePlace.edgeAt(0f, phone))
        assertEquals(LineEdge.LEFT, LinePlace.edgeAt(539.9f, phone))
        assertEquals(LineEdge.RIGHT, LinePlace.edgeAt(540.1f, phone))
        assertEquals(LineEdge.RIGHT, LinePlace.edgeAt(1080f, phone))
        assertEquals("the middle with nothing before: the right edge, as a stored x of 0.5", LineEdge.RIGHT, LinePlace.edgeAt(540f, phone))
        assertEquals("the middle keeps the edge it was at", LineEdge.LEFT, LinePlace.edgeAt(540f, phone, LineEdge.LEFT))
        assertEquals(LineEdge.RIGHT, LinePlace.edgeAt(540f, phone, LineEdge.RIGHT))
        // The usable area's own middle, not the screen's: a cutout or a bar on one side moves it.
        val offset = Area(100f, 0f, 700f, 1000f)
        assertEquals(LineEdge.LEFT, LinePlace.edgeAt(399f, offset))
        assertEquals(LineEdge.RIGHT, LinePlace.edgeAt(401f, offset))
    }

    // ---- The inset and the box ----

    @Test
    fun theInsetMovesTheAreaInAndNeverPastItsMiddle() {
        assertEquals(phone, LinePlace.insetArea(phone, 0f))
        assertEquals(Area(22f, 66f, 1058f, 2250f), LinePlace.insetArea(phone, 22f))
        assertEquals(Area(540f, 66f, 540f, 2250f), LinePlace.insetArea(phone, 5000f))
        assertEquals("a negative inset is none", phone, LinePlace.insetArea(phone, -5f))
    }

    @Test
    fun theBoxIsOnTheEdgeAndAnInsetMovesItInward() {
        val left = LinePlace.box(LineEdge.LEFT, 1400f, phone, d, 0f, 16f, 64f)
        assertEquals(Area(0f, 1400f - 88f, 44f, 1400f + 88f), left)
        val right = LinePlace.box(LineEdge.RIGHT, 1400f, phone, d, 0f, 16f, 64f)
        assertEquals(Area(1036f, 1400f - 88f, 1080f, 1400f + 88f), right)
        val inset = 12f * d
        val leftIn = LinePlace.box(LineEdge.LEFT, 1400f, phone, d, 12f, 16f, 64f)
        assertEquals(inset, leftIn.left, 0.01f)
        assertEquals("the same size", left.width, leftIn.width, 0.01f)
        val rightIn = LinePlace.box(LineEdge.RIGHT, 1400f, phone, d, 12f, 16f, 64f)
        assertEquals(1080f - inset, rightIn.right, 0.01f)
        // The look's own numbers work in the moved box (the bar is the same distance inside it).
        val bar = LineLook.bar(EdgeDock.LEFT, 1400f, leftIn, d)
        assertEquals(LineLook.INSET_DP * d, bar.left, 0.01f)
    }

    @Test
    fun theBoxIsKeptInsideTheUsableAreaAtTheTopAndTheBottomAndWhenTheAreaIsShort() {
        val top = LinePlace.box(LineEdge.LEFT, phone.top, phone, d, 0f, 16f, 64f)
        assertEquals(phone.top, top.top, 0.01f)
        assertEquals(176f, top.height, 0.01f)
        val bottom = LinePlace.box(LineEdge.RIGHT, phone.bottom + 500f, phone, d, 0f, 16f, 64f)
        assertEquals(phone.bottom, bottom.bottom, 0.01f)
        val short = Area(0f, 0f, 1080f, 100f)
        val tall = LinePlace.box(LineEdge.LEFT, 50f, short, d, 0f, 16f, 160f)
        assertEquals("a box taller than the area starts at its top", 0f, tall.top, 0.01f)
    }

    // ---- The place and the keyboard (BallPlace's rules, not copies) ----

    @Test
    fun theLineRestsWhereTheBallsHomeWouldPutItWithoutAKeyboard() {
        for (y in listOf(0f, 0.2f, 0.62f, 1f)) {
            val home = LineHome(LineEdge.RIGHT, y)
            assertEquals(BallPlace.centre(BallHome(0f, y), phone, placePx).second, LinePlace.centreY(home, phone, placePx, boxPx, null, margin), 0.01f)
        }
        // The migrated home keeps the free ball's height: the same fraction gives the same place.
        val migrated = LineHome.parse("0.3,0.62")
        assertEquals(BallPlace.centre(BallHome(0.3f, 0.62f), phone, placePx).second, LinePlace.centreY(migrated, phone, placePx, boxPx, null, margin), 0.01f)
    }

    @Test
    fun theLineMovesUpOnlyWhenTheKeyboardWouldCoverItsBox() {
        val home = LineHome(LineEdge.LEFT, 0.5f) // a height whose numbers are exact in floats, so "exactly on the line" is exact
        val rest = LinePlace.centreY(home, phone, placePx, boxPx, null, margin)
        // A keyboard far below the box's bottom edge less the margin: nothing moves.
        assertEquals(rest, LinePlace.centreY(home, phone, placePx, boxPx, rest + boxPx / 2f + margin + 1f, margin), 0.01f)
        // Exactly on the margin line: not moved either.
        assertEquals(rest, LinePlace.centreY(home, phone, placePx, boxPx, rest + boxPx / 2f + margin, margin), 0.01f)
        // Covered: the box's bottom is on the margin line above the keyboard.
        val keyboardTop = rest + 100f
        val moved = LinePlace.centreY(home, phone, placePx, boxPx, keyboardTop, margin)
        assertEquals(keyboardTop - margin - boxPx / 2f, moved, 0.01f)
        assertTrue(moved < rest)
        // The same answer as the ball's own rule with the line's extent.
        assertEquals(BallPlace.centreAboveKeyboard(BallHome(0f, 0.5f), phone, placePx, keyboardTop, margin, boxPx).second, moved, 0.01f)
        // A keyboard with no room puts the box at the top of the area.
        assertEquals(phone.top + boxPx / 2f, LinePlace.centreY(home, phone, placePx, boxPx, phone.top + 10f, margin), 0.01f)
    }

    @Test
    fun theKeyboardRuleIsContinuousSoNothingJumps() {
        val home = LineHome(LineEdge.RIGHT, 0.62f)
        var last = LinePlace.centreY(home, phone, placePx, boxPx, 2250f, margin)
        var top = 2250f
        while (top > 300f) {
            top -= 7f
            val now = LinePlace.centreY(home, phone, placePx, boxPx, top, margin)
            assertTrue("no jump at $top", Math.abs(now - last) <= 7.01f)
            assertTrue("never lower than the home", now <= LinePlace.centreY(home, phone, placePx, boxPx, null, margin) + 0.01f)
            last = now
        }
    }

    @Test
    fun aFingerCarriesTheLineByItsHeightOnlyKeptInsideTheArea() {
        assertEquals(1200f, LinePlace.followY(1200f, phone, placePx), 0.01f)
        assertEquals(phone.top + placePx / 2f, LinePlace.followY(0f, phone, placePx), 0.01f)
        assertEquals(phone.bottom - placePx / 2f, LinePlace.followY(9999f, phone, placePx), 0.01f)
    }

    @Test
    fun aDroppedLineIsTheFractionOfTheAreaAtTheEdgeTheFingerWasOver() {
        val dropped = LinePlace.dropped(LineEdge.RIGHT, 1200f, phone, placePx, null, margin)
        assertEquals(LineEdge.RIGHT, dropped.edge)
        assertEquals(BallPlace.home(0f, 1200f, phone, placePx).y, dropped.y, 0.0001f)
        // Rest again at the same place the finger left it.
        assertEquals(1200f, LinePlace.centreY(dropped, phone, placePx, boxPx, null, margin), 0.5f)
        assertEquals(0f, LinePlace.dropped(LineEdge.LEFT, -50f, phone, placePx, null, margin).y, 0f)
        assertEquals(1f, LinePlace.dropped(LineEdge.LEFT, 99999f, phone, placePx, null, margin).y, 0f)
        // Over the keyboard the place just above it is stored (BallPlace.homeAboveKeyboard), never a height the keyboard hides.
        val keyboardTop = 1500f
        val over = LinePlace.dropped(LineEdge.LEFT, 1800f, phone, placePx, keyboardTop, margin)
        assertTrue(LinePlace.centreY(over, phone, placePx, boxPx, null, margin) <= keyboardTop - margin)
        assertEquals(BallPlace.homeAboveKeyboard(0f, 1800f, phone, placePx, keyboardTop, margin).y, over.y, 0.0001f)
    }
}
