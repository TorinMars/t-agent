package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Touch and distances" in docs/design/android-floating-ball.md: the line's touch box and the long swipe's distance in each way. */
class BallSizesTest {
    private val d = 2.75f
    private val phone = Area(0f, 66f, 1080f, 2250f)
    private val screen = Area(0f, 0f, 1080f, 2400f)
    private val all = BallGestures.recognition(
        GestureAssignment(GestureSlot.entries.associateWith { if (it.name.endsWith("LONG")) GestureAction.HOME else if (it.name.endsWith("SHORT")) GestureAction.BACK else GestureAction.NONE }),
    )

    // ---- The values ----

    @Test
    fun theDefaultsAndRangesAreTheAgreedOnes() {
        assertEquals(Triple(16, 8, 40), Triple(BallSize.LINE_WIDTH.default, BallSize.LINE_WIDTH.min, BallSize.LINE_WIDTH.max))
        assertEquals(2, BallSize.LINE_WIDTH.step)
        assertEquals(Triple(64, 48, 160), Triple(BallSize.LINE_HEIGHT.default, BallSize.LINE_HEIGHT.min, BallSize.LINE_HEIGHT.max))
        assertEquals(8, BallSize.LINE_HEIGHT.step)
        for (size in listOf(BallSize.LONG_LEFT, BallSize.LONG_RIGHT, BallSize.LONG_UP, BallSize.LONG_DOWN)) {
            assertEquals(Triple(72, 32, 160), Triple(size.default, size.min, size.max))
            assertEquals(8, size.step)
        }
        assertEquals("the defaults are the earlier box", LineLook.BOX_WIDTH_DP.toInt(), BallSize.LINE_WIDTH.default)
        assertEquals(LineLook.BOX_HEIGHT_DP.toInt(), BallSize.LINE_HEIGHT.default)
        assertEquals("the default is the earlier long distance", SwipeRules.LONG_DP.toInt(), BallSize.LONG_LEFT.default)
        assertTrue("the tallest box stays under the system's limit for the Back gesture", BallSize.LINE_HEIGHT.max < LineLook.EXCLUSION_LIMIT_DP)
        assertTrue("the shortest box holds the 40 dp line and its outline", BallSize.LINE_HEIGHT.min >= LineLook.HEIGHT_DP + 2 * LineLook.OUTLINE_DP)
        assertTrue("the shortest long distance is the floor", BallSize.LONG_LEFT.min >= SwipeRules.MIN_LONG_DP)
    }

    @Test
    fun everyValueOfARangeIsOnTheSliderAndTheDefaultToo() {
        for (size in BallSize.entries) {
            assertEquals("${size.name}: the slider needs the range to be whole steps", 0, (size.max - size.min) % size.step)
            assertEquals("${size.name}: the default is on a step", 0, (size.default - size.min) % size.step)
            for (dp in size.min..size.max) {
                val fit = size.fit(dp)
                assertTrue("${size.name} $dp -> $fit", fit in size.min..size.max && (fit - size.min) % size.step == 0)
            }
        }
    }

    @Test
    fun aStoredValueIsClampedAndAMissingOneIsTheDefault() {
        for (size in BallSize.entries) {
            assertEquals(size.default, size.parse(null))
            assertEquals("not a number", size.default, size.parse("wide"))
            assertEquals(size.default, size.parse(""))
            assertEquals("a decimal is not a stored value", size.default, size.parse("20.5"))
            assertEquals("below the range: the lowest", size.min, size.parse("-5"))
            assertEquals(size.min, size.parse("0"))
            assertEquals("above the range: the highest", size.max, size.parse("100000"))
            assertEquals(size.max, size.parse(" ${size.max} "))
        }
        assertEquals("off the step: the nearest step", 64, BallSize.LINE_HEIGHT.fit(66))
        assertEquals(72, BallSize.LONG_UP.fit(75))
        assertEquals(80, BallSize.LONG_UP.fit(77))
    }

    @Test
    fun theSettingsKeepTheSizesPerDeviceAndTheDefaultIsNoKey() {
        val store = MemoryStore()
        val settings = FloatBallSettings(store)
        for (size in BallSize.entries) assertEquals(size.default, settings.size(size))
        assertEquals(LongDistances.DEFAULT, settings.longDistances)
        settings.setSize(BallSize.LINE_WIDTH, 24)
        settings.setSize(BallSize.LINE_HEIGHT, 120)
        settings.setSize(BallSize.LONG_LEFT, 40)
        settings.setSize(BallSize.LONG_RIGHT, 104)
        settings.setSize(BallSize.LONG_UP, 160)
        settings.setSize(BallSize.LONG_DOWN, 56)
        assertEquals("24", store.getString("tagent.floatball.lineWidth"))
        assertEquals("120", store.getString("tagent.floatball.lineHeight"))
        val again = FloatBallSettings(store)
        assertEquals(24, again.size(BallSize.LINE_WIDTH))
        assertEquals(120, again.size(BallSize.LINE_HEIGHT))
        assertEquals(LongDistances(left = 40, right = 104, up = 160, down = 56), again.longDistances)
        settings.setSize(BallSize.LINE_WIDTH, 16)
        assertNull("the default is stored as no key, so it follows a later change of the default", store.getString("tagent.floatball.lineWidth"))
        settings.setSize(BallSize.LONG_LEFT, 1000)
        assertEquals("a value off the range is stored valid", "160", store.getString("tagent.floatball.longLeft"))
        settings.setGesture(GestureSlot.TAP, GestureAction.LOCK_SCREEN)
        settings.resetSizes()
        for (size in BallSize.entries) assertNull(store.getString(size.key))
        assertEquals(LongDistances.DEFAULT, FloatBallSettings(store).longDistances)
        assertEquals("the gestures are not part of the sizes", GestureAction.LOCK_SCREEN, FloatBallSettings(store).gestures[GestureSlot.TAP])
        assertEquals(6, BallSize.entries.map { it.key }.toSet().size)
        assertTrue(BallSize.entries.all { it.key.startsWith("tagent.floatball.") })
    }

    // ---- The line's touch box ----

    @Test
    fun theBoxTakesTheChosenWidthAndHeightAtEitherEdge() {
        val cy = 1200f
        val left = LineLook.box(EdgeDock.LEFT, cy, phone, d, 30f, 120f)
        assertEquals(0f, left.left, 0f)
        assertEquals(30f * d, left.width, 0.001f)
        assertEquals(120f * d, left.height, 0.001f)
        assertEquals("centred on the ball's height", cy, (left.top + left.bottom) / 2f, 0.001f)
        val right = LineLook.box(EdgeDock.RIGHT, cy, phone, d, 30f, 120f)
        assertEquals(1080f, right.right, 0f)
        assertEquals(1080f - 30f * d, right.left, 0.001f)
        assertEquals("without sizes: the earlier 16 by 64 dp", LineLook.box(EdgeDock.LEFT, cy, phone, d), LineLook.box(EdgeDock.LEFT, cy, phone, d, 16f, 64f))
    }

    @Test
    fun theBoxStaysInsideTheAreaVerticallyAtEverySize() {
        for (h in BallSize.LINE_HEIGHT.min..BallSize.LINE_HEIGHT.max step BallSize.LINE_HEIGHT.step) {
            for (cy in listOf(phone.top, phone.top + 20f * d, 1200f, phone.bottom - 20f * d, phone.bottom)) {
                val box = LineLook.box(EdgeDock.LEFT, cy, phone, d, 16f, h.toFloat())
                assertEquals(h * d, box.height, 0.001f)
                assertTrue("$h at $cy", box.top >= phone.top - 0.001f && box.bottom <= phone.bottom + 0.001f)
            }
        }
    }

    @Test
    fun theLineAndItsOutlineFitEveryBoxSize() {
        for (w in BallSize.LINE_WIDTH.min..BallSize.LINE_WIDTH.max step BallSize.LINE_WIDTH.step) {
            for (h in BallSize.LINE_HEIGHT.min..BallSize.LINE_HEIGHT.max step BallSize.LINE_HEIGHT.step) {
                for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) {
                    for (cy in listOf(phone.top + 20f * d, 1200f, phone.bottom - 20f * d)) {
                        val box = LineLook.box(dock, cy, phone, d, w.toFloat(), h.toFloat())
                        val bar = LineLook.bar(dock, cy, box, d)
                        val out = LineLook.OUTLINE_DP * d
                        assertTrue("$w x $h $dock at $cy", bar.left - out >= -0.001f && bar.right + out <= box.width + 0.001f && bar.top - out >= -0.001f && bar.bottom + out <= box.height + 0.001f)
                        assertEquals("the drawn line stays 4 by 40 dp", 4f * d, bar.width, 0.001f)
                        assertEquals(40f * d, bar.height, 0.001f)
                    }
                }
            }
        }
    }

    @Test
    fun theBackGestureExclusionIsTheChosenBoxAndStaysUnderTheSystemsLimit() {
        for (h in listOf(BallSize.LINE_HEIGHT.min, 64, BallSize.LINE_HEIGHT.max)) {
            val box = LineLook.box(EdgeDock.RIGHT, 1200f, phone, d, 40f, h.toFloat())
            assertEquals("at rest the window is the box: all of it", Area(0f, 0f, box.width, box.height), LineLook.exclusion(box, box))
            assertTrue("$h dp is under the 200 dp the system allows", box.height / d < LineLook.EXCLUSION_LIMIT_DP)
            // The ball's larger window (48 dp) while it is out: only the strip of the box inside it.
            val window = Area(box.left - 20f * d, 1200f - 24f * d, box.right, 1200f + 24f * d)
            val part = LineLook.exclusion(box, window)!!
            assertEquals(box.width, part.width, 0.001f)
            assertEquals(48f * d, part.height, 0.001f)
        }
    }

    // ---- The long distances ----

    @Test
    fun theChosenDistanceReplacesTheBaseAndTheEdgeRuleStaysOnTop() {
        // Plenty of room: the chosen distance.
        assertEquals(40f * d, SwipeRules.longAt(1000f, d, 40f), 0.01f)
        assertEquals(160f * d, SwipeRules.longAt(1000f, d, 160f), 0.01f)
        assertEquals("the default base is the earlier 72 dp", SwipeRules.longAt(1000f, d, 72f), SwipeRules.longAt(1000f, d), 0f)
        // Near the edge: 12 dp inside it, whatever the base.
        assertEquals((100f - 12f) * d, SwipeRules.longAt(100f * d, d, 160f), 0.01f)
        assertEquals("a short base is not made longer by a room", 32f * d, SwipeRules.longAt(100f * d, d, 32f), 0.01f)
        assertEquals(60f * d, SwipeRules.longAt(72f * d, d, 120f), 0.01f)
        // Never under 32 dp.
        assertEquals(32f * d, SwipeRules.longAt(20f * d, d, 160f), 0.01f)
        assertEquals(32f * d, SwipeRules.longAt(0f, d, 80f), 0.01f)
        assertEquals("a base under the floor is the floor", 32f * d, SwipeRules.longAt(1000f, d, 10f), 0.01f)
    }

    @Test
    fun everyWayHasItsOwnDistanceAndItsOwnRoom() {
        val longs = LongDistances(left = 40, right = 120, up = 56, down = 160)
        val r = SwipeRules.reach(all, 540f, 1200f, screen, d, longs)
        assertEquals(40f * d, r.left!!, 0.01f)
        assertEquals(120f * d, r.right!!, 0.01f)
        assertEquals(56f * d, r.up!!, 0.01f)
        assertEquals(160f * d, r.down!!, 0.01f)
        // Near the left edge and the bottom: those ways shorten, the others keep their distance.
        val near = SwipeRules.reach(all, 60f * d, 2400f - 90f * d, screen, d, longs)
        assertEquals("left: 40 dp is under the room's 60 - 12", 40f * d, near.left!!, 0.01f)
        assertEquals("right keeps 120", 120f * d, near.right!!, 0.01f)
        assertEquals(56f * d, near.up!!, 0.01f)
        assertEquals("down: 90 dp of room, 12 before the glass", 78f * d, near.down!!, 0.01f)
        val corner = SwipeRules.reach(all, 10f * d, 10f * d, screen, d, LongDistances(160, 160, 160, 160))
        assertEquals("left and up have almost no room: the floor", 32f * d, corner.left!!, 0.01f)
        assertEquals(32f * d, corner.up!!, 0.01f)
        assertEquals(160f * d, corner.right!!, 0.01f)
    }

    @Test
    fun aWayWithOneActionHasNoThresholdWhateverItsDistance() {
        val sameSide = BallGestures.recognition(GestureAssignment.DEFAULT) // up: the same action short and long
        val longs = LongDistances(40, 120, 56, 160)
        val r = SwipeRules.reach(sameSide, 540f, 1200f, screen, d, longs)
        assertNull("up is one action", r.up)
        assertEquals(40f * d, r.left!!, 0.01f)
        assertEquals(120f * d, r.right!!, 0.01f)
        assertEquals(160f * d, r.down!!, 0.01f)
        val none = BallGestures.recognition(GestureAssignment(GestureSlot.entries.associateWith { GestureAction.NONE }))
        assertEquals(Reach.NONE, SwipeRules.reach(none, 540f, 1200f, screen, d, longs))
    }

    @Test
    fun theSlotChangesAtTheChosenDistanceOfThatWayOnly() {
        val r = SwipeRules.reach(all, 540f, 1200f, screen, d, LongDistances(left = 40, right = 120, up = 56, down = 160))
        val cancel = 20f
        // Left: long from 40 dp. Right: still short at 100 dp, long from 120 dp.
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.LEFT, -39f * d, 0f, cancel, r))
        assertEquals(GestureSlot.SIDE_LONG, SwipeRules.slotAt(Region.LEFT, -40f * d, 0f, cancel, r))
        assertEquals(GestureSlot.SIDE_SHORT, SwipeRules.slotAt(Region.RIGHT, 100f * d, 0f, cancel, r))
        assertEquals(GestureSlot.SIDE_LONG, SwipeRules.slotAt(Region.RIGHT, 120f * d, 0f, cancel, r))
        assertEquals(GestureSlot.UP_SHORT, SwipeRules.slotAt(Region.UP, 0f, -55f * d, cancel, r))
        assertEquals(GestureSlot.UP_LONG, SwipeRules.slotAt(Region.UP, 0f, -56f * d, cancel, r))
        assertEquals(GestureSlot.DOWN_SHORT, SwipeRules.slotAt(Region.DOWN, 0f, 159f * d, cancel, r))
        assertEquals(GestureSlot.DOWN_LONG, SwipeRules.slotAt(Region.DOWN, 0f, 160f * d, cancel, r))
        // The tick: crossing a way's own threshold, short to long, is felt; going the same distance in another way is not.
        assertTrue(SwipeRules.crossed(GestureSlot.SIDE_SHORT, GestureSlot.SIDE_LONG))
        assertFalse(SwipeRules.crossed(GestureSlot.SIDE_SHORT, GestureSlot.UP_SHORT))
        assertNotEquals(r.left, r.right)
    }

    @Test
    fun aTouchWithTheChosenDistancesDecidesTheSlotAtTheLift() {
        val longs = LongDistances(left = 40, right = 120, up = 72, down = 72)
        val plan = TouchPlan(all, SwipeRules.reach(all, 540f, 1200f, screen, d, longs))
        fun lift(dx: Float): GestureSlot? {
            val t = BallTouch(BallTouch.Config(slop = 16f, axis = 20f, holdSlop = 12f))
            t.down(540f, 1200f, 0, plan)
            t.move(540f + dx / 2f, 1200f, 20)
            t.move(540f + dx, 1200f, 40)
            return t.up(540f + dx, 1200f, 60).filterIsInstance<BallEvent.SwipeEnd>().single().slot
        }
        assertEquals("left: long from 40 dp", GestureSlot.SIDE_LONG, lift(-45f * d))
        assertEquals("right: 45 dp is still short", GestureSlot.SIDE_SHORT, lift(45f * d))
        assertEquals("right: long from 120 dp", GestureSlot.SIDE_LONG, lift(125f * d))
    }

    // ---- The measuring line of a long distance ----

    @Test
    fun onlyTheFourLongDistancesMeasureAWay() {
        assertEquals(Region.LEFT, BallSize.LONG_LEFT.way)
        assertEquals(Region.RIGHT, BallSize.LONG_RIGHT.way)
        assertEquals(Region.UP, BallSize.LONG_UP.way)
        assertEquals(Region.DOWN, BallSize.LONG_DOWN.way)
        assertNull(BallSize.LINE_WIDTH.way)
        assertNull(BallSize.LINE_HEIGHT.way)
    }

    @Test
    fun theLineStartsAtTheBallAndIsAsLongAsTheThreshold() {
        // Mid screen: the whole chosen distance, along the way's own direction, the tick across it.
        val x = 540f
        val y = 1200f
        for ((size, way) in listOf(BallSize.LONG_LEFT to Region.LEFT, BallSize.LONG_RIGHT to Region.RIGHT, BallSize.LONG_UP to Region.UP, BallSize.LONG_DOWN to Region.DOWN)) {
            val line = LongLine.at(way, 96, x, y, screen, d)
            assertEquals(size.name, x, line.startX, 0.01f)
            assertEquals(size.name, y, line.startY, 0.01f)
            assertEquals(size.name, x + way.dirX * 96f * d, line.endX, 0.01f)
            assertEquals(size.name, y + way.dirY * 96f * d, line.endY, 0.01f)
            assertEquals("the tick is 12 dp long", LongLine.TICK_DP * d, kotlin.math.hypot(line.tickBX - line.tickAX, line.tickBY - line.tickAY), 0.01f)
            assertEquals("the tick is centred on the end", line.endX, (line.tickAX + line.tickBX) / 2f, 0.01f)
            assertEquals(line.endY, (line.tickAY + line.tickBY) / 2f, 0.01f)
            val along = (line.endX - line.startX) * (line.tickBX - line.tickAX) + (line.endY - line.startY) * (line.tickBY - line.tickAY)
            assertEquals("the tick is across the line", 0f, along, 0.01f)
        }
    }

    @Test
    fun theLineIsTheThresholdASwipeReallyNeedsAtThatPlace() {
        // The ball at the left edge's home, 20 dp in: toward the edge the room is 20 dp, so the threshold is the 32 dp floor; the other way the whole 72.
        val x = 24f * d
        val y = 1500f
        assertEquals(32, LongLine.effectiveDp(Region.LEFT, 72, x, y, screen, d))
        assertEquals(72, LongLine.effectiveDp(Region.RIGHT, 72, x, y, screen, d))
        // The same number the touch uses.
        val r = SwipeRules.reach(all, x, y, screen, d, LongDistances.DEFAULT)
        assertEquals(r.left!!, LongLine.lengthPx(Region.LEFT, 72, x, y, screen, d), 0.01f)
        assertEquals(r.right!!, LongLine.lengthPx(Region.RIGHT, 72, x, y, screen, d), 0.01f)
        assertEquals(r.up!!, LongLine.lengthPx(Region.UP, 72, x, y, screen, d), 0.01f)
        assertEquals(r.down!!, LongLine.lengthPx(Region.DOWN, 72, x, y, screen, d), 0.01f)
        // Near an edge the room shortens it: 60 dp of room leaves 48 dp, a chosen 120 dp is cut to it; a chosen 40 dp is not.
        val near = 60f * d
        assertEquals(48, LongLine.effectiveDp(Region.LEFT, 120, near, y, screen, d))
        assertEquals(40, LongLine.effectiveDp(Region.LEFT, 40, near, y, screen, d))
        // It follows the chosen value.
        assertTrue(LongLine.lengthPx(Region.UP, 160, 540f, 1200f, screen, d) > LongLine.lengthPx(Region.UP, 80, 540f, 1200f, screen, d))
    }

    @Test
    fun theLineEndsInsideTheScreenEvenWhereThereIsNoRoom() {
        // A ball at the very edge: the threshold is the 32 dp floor, which the screen does not have; the line stops at the glass.
        val atEdge = LongLine.at(Region.LEFT, 160, 4f * d, 1200f, screen, d)
        assertEquals(0f, atEdge.endX, 0.01f)
        assertEquals(1200f, atEdge.endY, 0.01f)
        val atTop = LongLine.at(Region.UP, 160, 540f, 10f, screen, d)
        assertEquals(0f, atTop.endY, 0.01f)
        val atBottom = LongLine.at(Region.DOWN, 160, 540f, screen.bottom - 3f, screen, d)
        assertEquals(screen.bottom, atBottom.endY, 0.01f)
        val atRight = LongLine.at(Region.RIGHT, 160, screen.right - 3f, 1200f, screen, d)
        assertEquals(screen.right, atRight.endX, 0.01f)
    }
}
