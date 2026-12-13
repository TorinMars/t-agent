package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatBallTest {
    private val screen = Area(0f, 100f, 1080f, 2300f)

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
    /** The home of a ball dropped with its centre at (x, y), as the service stores it. */
    private fun dropped(x: Float, y: Float = 1200f) = BallPlace.home(x, y, phone, placePx)
}
