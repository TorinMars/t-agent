package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.hypot

class FanGeometryTest {
    // A 360 x 800 dp phone at 1 px per dp unless a test says otherwise: the usable area under a 24 dp status bar and above a 48 dp navigation bar.
    private fun area(width: Float = 360f, height: Float = 800f, top: Float = 24f, bottom: Float = 48f) = Area(0f, top, width, height - bottom)

    private fun layout(
        x: Float,
        y: Float,
        dock: EdgeDock = EdgeDock.NONE,
        fan: Int = 13,
        column: Int = 4,
        area: Area = area(),
        keyboardTop: Float? = null,
        density: Float = 1f,
    ) = FanGeometry.layout(x, y, dock, fan, column, area, keyboardTop, density)

    private fun distance(a: FanPoint, b: FanPoint) = hypot((a.x - b.x).toDouble(), (a.y - b.y).toDouble())

    @Test
    fun theNumbersAreThePrototypesMeasuredOnTheReferencePicture() {
        assertEquals(74.75, FanRules.radiusDp(0), 1e-9)
        assertEquals(120.45, FanRules.radiusDp(1), 1e-4)
        assertEquals(166.15, FanRules.radiusDp(2), 1e-4)
        assertEquals("35.1 degrees between neighbours on the inner arc", 35.1, FanRules.stepDeg(0), 0.05)
        assertEquals("21.6 degrees on the outer arc", 21.6, FanRules.stepDeg(1), 0.05)
        assertEquals(5, FanRules.capacity(0))
        assertEquals(8, FanRules.capacity(1))
        assertEquals(11, FanRules.capacity(2))
        assertEquals(36f, FanRules.BUTTON_DP)
        assertEquals(48f, FanRules.HOVER_DP)
        assertEquals(33f, FanRules.COLUMN_X_DP)
        assertEquals(46.2f, FanRules.COLUMN_STEP_DP)
    }

    @Test
    fun thirteenActionsFillTwoArcsFiveAndEight() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        assertEquals(listOf(5, 8), l.arcs.map { it.count })
        assertEquals(13, l.fan.size)
        assertEquals(4, l.column.size)
        assertFalse(l.squeezed)
        for (p in l.fan) {
            val r = hypot((p.x - l.centreX).toDouble(), (p.y - l.centreY).toDouble())
            assertEquals("button on arc ${p.arc}", FanRules.radiusDp(p.arc), r, 0.01)
        }
    }

    @Test
    fun theInnerArcsAnglesAreZeroAndPlusMinusTheStep() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        val inner = l.fan.filter { it.arc == 0 }.map { it.angle }
        val step = FanRules.stepDeg(0)
        assertEquals(5, inner.size)
        for ((i, expected) in listOf(2 * step, step, 0.0, -step, -2 * step).withIndex()) assertEquals(expected, inner[i], 1e-9)
        val outer = l.fan.filter { it.arc == 1 }.map { it.angle }
        val s = FanRules.stepDeg(1)
        assertEquals(8, outer.size)
        for ((i, a) in outer.withIndex()) assertEquals((3.5 - i) * s, a, 1e-9)
        // The first button is the top one: Back, the inner arc's highest.
        assertTrue(l.fan[0].y < l.fan[1].y)
    }

    @Test
    fun neighboursAreAboutFortyFiveDpApartOnTheArcsAndBetweenThem() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        for (arc in 0..1) {
            val ring = l.fan.filter { it.arc == arc }
            for (i in 0 until ring.size - 1) assertEquals("arc $arc neighbours", 45.1, distance(ring[i], ring[i + 1]), 0.2)
        }
        // The middle buttons of the two arcs (angle 0 and the nearest of the outer arc) are one arc step apart radially.
        assertEquals(45.7, FanRules.radiusDp(1) - FanRules.radiusDp(0), 1e-4)
        // No two buttons of the fan are closer than a button and a gap (36 + 9, less rounding).
        for (i in l.fan.indices) for (j in i + 1 until l.fan.size) assertTrue("buttons $i and $j: ${distance(l.fan[i], l.fan[j])}", distance(l.fan[i], l.fan[j]) > 43.5)
    }

    @Test
    fun theFanOpensTowardTheSideWithMoreRoomAndTheColumnIsOnTheOppositeEdge() {
        val atLeft = layout(20f, 400f, EdgeDock.LEFT)
        assertFalse(atLeft.opensLeft)
        assertEquals("centred on the screen's edge", 0f, atLeft.centreX, 0f)
        assertTrue(atLeft.fan.all { it.x >= atLeft.centreX })
        assertTrue("the column is on the right edge, 33 dp in", atLeft.column.all { it.x == 360f - 33f })
        val atRight = layout(340f, 400f, EdgeDock.RIGHT)
        assertTrue(atRight.opensLeft)
        assertEquals(360f, atRight.centreX, 0f)
        assertTrue(atRight.fan.all { it.x <= atRight.centreX })
        assertTrue(atRight.column.all { it.x == 33f })
        // The mirror image: the same heights.
        for (i in atLeft.fan.indices) {
            assertEquals(atLeft.fan[i].y, atRight.fan[i].y, 0.001f)
            assertEquals(atLeft.fan[i].x, 360f - atRight.fan[i].x, 0.001f)
        }
    }

    @Test
    fun aBallAwayFromAnEdgeCentresTheArcsOnItselfAndOpensTowardTheBiggerHalf() {
        val right = layout(250f, 400f)
        assertTrue(right.opensLeft)
        assertEquals(250f, right.centreX, 0f)
        val left = layout(110f, 400f)
        assertFalse(left.opensLeft)
        assertEquals(110f, left.centreX, 0f)
        // Exactly in the middle goes to the left half's way (opens right): the rule is a strict "right of the middle".
        assertFalse(layout(180f, 400f).opensLeft)
    }

    @Test
    fun aBallAwayFromAnEdgeKeepsTheFanClearOfTheColumnAndInsideTheScreen() {
        for (x in listOf(120f, 150f, 180f, 181f, 210f, 240f)) {
            val l = layout(x, 400f)
            val hover = 24f
            for (p in l.fan) {
                assertTrue("x=$x: button at ${p.x} inside the screen", p.x - hover >= 0f && p.x + hover <= 360f)
                for (c in l.column) assertTrue("x=$x: fan button ${p.x},${p.y} clear of column ${c.x},${c.y}", distance(p, c) >= 2 * hover)
            }
        }
    }

    @Test
    fun theFanSlidesAlongTheEdgeWithItsShapeUnchangedWhenTheBallIsNearTheBottom() {
        val middle = layout(0f, 400f, EdgeDock.LEFT)
        assertEquals(0f, middle.shiftY, 0f)
        val low = layout(0f, 740f, EdgeDock.LEFT)
        assertTrue("slid up", low.shiftY < 0f)
        val free = area()
        val lowest = low.fan.maxOf { it.y }
        assertEquals("the lowest button's edge 8 dp above the navigation area", free.bottom - 8f - 24f, lowest, 0.01f)
        // The shape is the same: every button keeps its offset from the centre.
        for (i in middle.fan.indices) {
            assertEquals(middle.fan[i].x - middle.centreX, low.fan[i].x - low.centreX, 0.001f)
            assertEquals(middle.fan[i].y - middle.centreY, low.fan[i].y - low.centreY, 0.001f)
        }
        // And near the top: slid down to 8 dp under the status bar.
        val high = layout(0f, 30f, EdgeDock.LEFT)
        assertTrue(high.shiftY > 0f)
        assertEquals(free.top + 8f + 24f, high.fan.minOf { it.y }, 0.01f)
    }

    @Test
    fun theKeyboardKeepsEveryButtonEightDpAboveItsTop() {
        val l = layout(0f, 700f, EdgeDock.LEFT, keyboardTop = 500f)
        assertEquals(500f - 8f - 24f, l.fan.maxOf { it.y }, 0.01f)
        assertTrue("the fan slid up with it", l.shiftY < 0f)
        // The column slides up with it too: its last button 8 dp above the keyboard.
        assertTrue(l.column.maxOf { it.y } <= 500f - 8f - 24f + 0.01f)
        // A keyboard that does not reach the fan changes nothing.
        val calm = layout(0f, 300f, EdgeDock.LEFT, keyboardTop = 560f)
        assertEquals(layout(0f, 300f, EdgeDock.LEFT).fan.map { it.y }, calm.fan.map { it.y })
    }

    @Test
    fun theColumnIsFourButtonsFortySixPointTwoApartCentredOnTheScreensMiddleHeight() {
        val l = layout(0f, 300f, EdgeDock.LEFT)
        val mid = (area().top + area().bottom) / 2f
        assertEquals(mid, l.column.map { it.y }.average().toFloat(), 0.01f)
        for (i in 0 until 3) assertEquals(46.2f, l.column[i + 1].y - l.column[i].y, 0.001f)
        assertTrue(l.column.all { it.x == 327f })
        // With the keyboard open its middle moves up so the last button stays above it.
        val k = layout(0f, 300f, EdgeDock.LEFT, keyboardTop = 450f)
        assertTrue(k.column.maxOf { it.y } + 24f + 8f <= 450f + 0.01f)
        assertTrue(k.column.first().y > area().top)
        assertEquals("still the same spacing", 46.2f, k.column[1].y - k.column[0].y, 0.001f)
    }

    @Test
    fun fewerActionsFillTheInnerArcFirstAndCentreTheOuterOne() {
        val l = layout(0f, 400f, EdgeDock.LEFT, fan = 11)
        assertEquals(listOf(5, 6), l.arcs.map { it.count })
        val outer = l.fan.filter { it.arc == 1 }
        assertEquals("centred on the middle line", 0.0, outer.sumOf { it.angle }, 1e-9)
        val one = layout(0f, 400f, EdgeDock.LEFT, fan = 3)
        assertEquals(listOf(3), one.arcs.map { it.count })
        assertEquals(0.0, one.fan.sumOf { it.angle }, 1e-9)
        assertEquals(0, layout(0f, 400f, EdgeDock.LEFT, fan = 0).fan.size)
    }

    @Test
    fun moreThanThirteenGoToAThirdArcOfEleven() {
        val l = layout(0f, 400f, EdgeDock.LEFT, fan = 20)
        assertEquals(listOf(5, 8, 7), l.arcs.map { it.count })
        assertEquals(24, layout(0f, 400f, EdgeDock.LEFT, fan = 24).fan.size)
        assertEquals(listOf(5, 8, 11), layout(0f, 400f, EdgeDock.LEFT, fan = 24).arcs.map { it.count })
    }

    @Test
    fun aShortFreeHeightSqueezesTheArcsAndEveryButtonStaysInTheFreeHeight() {
        // A landscape phone with the keyboard open: 360 dp tall, the keyboard's top at 180.
        val a = Area(0f, 24f, 740f, 360f)
        val l = layout(0f, 150f, EdgeDock.LEFT, area = a, keyboardTop = 180f)
        assertTrue(l.squeezed)
        assertEquals(13, l.fan.size)
        assertTrue("more arcs than the unsqueezed two", l.arcs.size > 2)
        for (p in l.fan) assertTrue("button at ${p.y} inside 24+32..180-32", p.y >= 24f + 32f - 0.01f && p.y <= 180f - 32f + 0.01f)
        // The same phone without the keyboard needs no squeeze.
        assertFalse(layout(0f, 150f, EdgeDock.LEFT, area = a).squeezed)
    }

    @Test
    fun aFreeHeightTooSmallForAnythingStillPlacesEveryButton() {
        val a = Area(0f, 24f, 740f, 100f)
        val l = layout(0f, 60f, EdgeDock.LEFT, area = a)
        assertEquals(13, l.fan.size)
        assertEquals(4, l.column.size)
        assertTrue(l.fan.all { it.x.isFinite() && it.y.isFinite() })
        assertTrue(l.squeezed)
    }

    @Test
    fun everyBallPositionOnAPhoneGivesAFanInsideTheUsableArea() {
        val a = area()
        val hover = 24f
        for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) {
            var y = a.top
            while (y <= a.bottom) {
                for (keyboard in listOf<Float?>(null, 540f)) {
                    val x = if (dock == EdgeDock.LEFT) 20f else 340f
                    val l = layout(x, y, dock, keyboardTop = keyboard)
                    val bottom = keyboard ?: a.bottom
                    for (p in l.fan + l.column) {
                        assertTrue("dock $dock y=$y keyboard=$keyboard: button at (${p.x}, ${p.y}) in the free height", p.y - hover >= a.top + 8f - 0.01f && p.y + hover <= bottom - 8f + 0.01f)
                        assertTrue("dock $dock y=$y: button x=${p.x} on the screen", p.x - hover >= 0f && p.x + hover <= 360f)
                    }
                }
                y += 20f
            }
        }
        // A ball away from the edges too.
        var x = 60f
        while (x <= 300f) {
            var y = a.top
            while (y <= a.bottom) {
                val l = layout(x, y)
                for (p in l.fan + l.column) assertTrue("x=$x y=$y: (${p.x}, ${p.y})", p.x - hover >= 0f && p.x + hover <= 360f && p.y - hover >= a.top && p.y + hover <= a.bottom)
                y += 40f
            }
            x += 20f
        }
    }

    @Test
    fun aSmallPhoneStillFitsTheWholeFan() {
        val a = Area(0f, 24f, 320f, 568f - 48f)
        for (y in listOf(30f, 200f, 300f, 500f)) {
            val l = layout(0f, y, EdgeDock.LEFT, area = a)
            assertFalse(l.squeezed)
            assertEquals(13, l.fan.size)
            for (p in l.fan) assertTrue(p.y - 24f >= a.top && p.y + 24f <= a.bottom)
            for (p in l.fan) for (c in l.column) assertTrue(distance(p, c) >= 48.0)
        }
    }

    @Test
    fun rotationGivesALandscapeFanThatFitsTheShortScreen() {
        val a = Area(0f, 24f, 780f, 360f)
        val l = layout(0f, 330f, EdgeDock.LEFT, area = a)
        assertFalse("a 336 dp tall area holds the fan", l.squeezed)
        for (p in l.fan + l.column) assertTrue(p.y - 24f >= a.top && p.y + 24f <= a.bottom)
    }

    @Test
    fun theSizesScaleWithTheDensityAndTheShapeStaysTheSameInDp() {
        val one = layout(0f, 400f, EdgeDock.LEFT)
        val big = layout(0f, 400f * 2.75f, EdgeDock.LEFT, area = Area(0f, 24f * 2.75f, 360f * 2.75f, (800f - 48f) * 2.75f), density = 2.75f)
        for (i in one.fan.indices) {
            assertEquals(one.fan[i].x * 2.75f, big.fan[i].x, 0.05f)
            assertEquals(one.fan[i].y * 2.75f, big.fan[i].y, 0.05f)
        }
        for (i in one.column.indices) assertEquals(one.column[i].y * 2.75f, big.column[i].y, 0.05f)
        assertEquals(one.column[0].x * 2.75f, big.column[0].x, 0.05f)
    }

    // ---- Which button the finger is over ----

    @Test
    fun theFingerOnACentreIsOverThatButtonAndFarFromAllIsOverNone() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        for (target in l.targets) {
            val p = l.point(target)
            assertEquals(target, FanGeometry.nearest(l, p.x, p.y, null, 1f))
            assertEquals("a few dp off still", target, FanGeometry.nearest(l, p.x + 5f, p.y - 5f, null, 1f))
        }
        assertNull("on the ball", FanGeometry.nearest(l, 20f, 400f, null, 1f))
        assertNull(FanGeometry.nearest(l, 180f, 400f, null, 1f))
        assertNull(FanGeometry.nearest(l, 180f, 100f, null, 1f))
    }

    @Test
    fun theNearestCentreWinsOverTheFanAndTheColumnTogether() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        val c = l.column[1]
        assertEquals(FanTarget(true, 1), FanGeometry.nearest(l, c.x, c.y + 3f, null, 1f))
        val f = l.fan[7]
        assertEquals(FanTarget(false, 7), FanGeometry.nearest(l, f.x, f.y, FanTarget(true, 1), 1f))
    }

    @Test
    fun theHighlightIsStickyByFourDpBetweenTwoButtons() {
        val l = layout(0f, 400f, EdgeDock.LEFT)
        val a = l.point(FanTarget(false, 0))
        val b = l.point(FanTarget(false, 1))
        val midX = (a.x + b.x) / 2f
        val midY = (a.y + b.y) / 2f
        // Exactly between: the current one stays.
        assertEquals(FanTarget(false, 0), FanGeometry.nearest(l, midX, midY, FanTarget(false, 0), 1f))
        assertEquals(FanTarget(false, 1), FanGeometry.nearest(l, midX, midY, FanTarget(false, 1), 1f))
        // Well on the other's side: it moves.
        val ux = (b.x - a.x) / distance(a, b).toFloat()
        val uy = (b.y - a.y) / distance(a, b).toFloat()
        assertEquals(FanTarget(false, 1), FanGeometry.nearest(l, midX + ux * 6f, midY + uy * 6f, FanTarget(false, 0), 1f))
    }

    @Test
    fun theReachScalesWithTheDensity() {
        val l = layout(0f, 400f * 2f, EdgeDock.LEFT, area = Area(0f, 48f, 720f, 1504f), density = 2f)
        val c = l.column[1]
        val target = FanTarget(true, 1)
        assertEquals("30 dp from the centre, toward the middle of the screen", target, FanGeometry.nearest(l, c.x - 60f, c.y, null, 2f))
        assertNull("40 dp is past the 36 dp reach", FanGeometry.nearest(l, c.x - 80f, c.y, null, 2f))
    }
}
