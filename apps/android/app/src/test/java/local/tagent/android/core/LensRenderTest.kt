package local.tagent.android.core

import java.io.File
import local.tagent.android.core.RenderSupport.Back
import local.tagent.android.core.RenderSupport.Picture
import local.tagent.android.core.RenderSupport.background
import local.tagent.android.core.RenderSupport.close
import local.tagent.android.core.RenderSupport.coverage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The lens rasterised from the numbers LensView draws with ([LensLook.profile] filled, [LensLook.chevron] stroked with round caps and joins), on the pixel
 * grid of RenderSupport (4 x 4 samples a pixel), so the picture is checked pixel by pixel: the right-edge armed lens at 3 px per dp, the scale of the owner's
 * reference picture (a real phone screenshot of the system Back indicator, 1080 x 1101 px), against the depths measured in that picture. With the
 * environment variable BALL_LINE_PNG_DIR set it also writes the pictures there (the stages on a dark, a white and a colourful background at both edges);
 * they are not device screenshots, and the icons are not drawn (they are Android drawables).
 */
class LensRenderTest {
    private val d = 3f

    /** The reference picture's outline: px from the edge at s px from the lens centre (3 px = 1 dp), as measured from the picture. */
    private val measured = listOf(0 to 72.8, 50 to 69.6, 90 to 61.1, 130 to 48.9, 170 to 35.6, 210 to 24.5, 250 to 15.9, 290 to 9.6, 330 to 5.4, 370 to 2.7, 410 to 1.2)

    /** Whether (x, y) is inside the closed polygon of [p] (x, y pairs), by the even-odd rule. */
    private fun inside(p: FloatArray, x: Double, y: Double): Boolean {
        var inside = false
        val n = p.size / 2
        var j = n - 1
        for (i in 0 until n) {
            val xi = p[i * 2] * 1.0
            val yi = p[i * 2 + 1] * 1.0
            val xj = p[j * 2] * 1.0
            val yj = p[j * 2 + 1] * 1.0
            if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
            j = i
        }
        return inside
    }

    /** The distance from (x, y) to the segment (ax, ay)-(bx, by). */
    private fun distance(x: Double, y: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
        val dx = bx - ax
        val dy = by - ay
        val t = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)).coerceIn(0.0, 1.0)
        return Math.hypot(x - (ax + t * dx), y - (ay + t * dy))
    }

    /** A strip [widthDp] wide and [heightDp] tall at [d] px per dp, on [back], with the lens of [spec] (the outline in px: the profile scaled by [d]). The mark is stroked when [marks]. */
    private fun render(spec: LensSpec, back: Back, d: Float, widthDp: Float = 40f, heightDp: Float = 320f, marks: Boolean = true): Picture {
        val w = Math.round(widthDp * d)
        val h = Math.round(heightDp * d)
        val picture = background(back, w, h)
        val edge = if (spec.side == LensSide.RIGHT) widthDp else 0f
        val outline = LensLook.profile(spec.side, edge, spec.centreY, spec.depthDp, spec.sigmaDp, 0f, heightDp)
        val px = FloatArray(outline.size) { outline[it] * d }
        // Only the columns the lens can reach are tested.
        val reach = Math.ceil(spec.depthDp * d.toDouble()).toInt() + 1
        val xs = if (spec.side == LensSide.RIGHT) (w - reach until w) else (0 until reach)
        for (y in 0 until h) for (x in xs) {
            picture.blend(x, y, LensLook.FILL and 0xFFFFFF, coverage(x, y) { sx, sy -> inside(px, sx, sy) })
        }
        if (marks && spec.mark == LensMark.Chevron) {
            val c = LensLook.chevron(spec.side, edge, spec.centreY, spec.depthDp, spec.markWay, spec.markScale).map { it * d.toDouble() }
            val r = LensLook.CHEVRON_STROKE_DP * spec.markScale * d / 2.0
            val colour = spec.markColour and 0xFFFFFF
            for (y in 0 until h) for (x in 0 until w) {
                picture.blend(x, y, colour, coverage(x, y) { sx, sy ->
                    distance(sx, sy, c[0], c[1], c[2], c[3]) <= r || distance(sx, sy, c[2], c[3], c[4], c[5]) <= r
                })
            }
        }
        return picture
    }

    private fun armedRight() = LensLook.spec(LensSide.RIGHT, 160f, LensWay.SIDEWAYS, LensPull(24f), LensMark.Chevron, LensMark.Icon(1))!!

    /** The lens's depth in px in pixel row [row] of a picture with the lens at the right edge (the share of the row's pixels the fill covers; the picture is the lens alone). */
    private fun depthPx(image: Picture, row: Int, fill: Int, bg: Int): Double {
        var sum = 0.0
        for (x in 0 until image.width) {
            val c = image.get(x, row)
            // The share of the fill in the pixel, from the red channel (fill and background grey are far apart).
            sum += ((((bg shr 16) and 0xFF) - ((c shr 16) and 0xFF)).toDouble() / (((bg shr 16) and 0xFF) - ((fill shr 16) and 0xFF)).toDouble()).coerceIn(0.0, 1.0)
        }
        return sum
    }

    @Test
    fun theArmedLensAtTheRightEdgeHasTheDepthsOfTheReferencePicture() {
        val spec = armedRight()
        val image = render(spec, Back.WHITE, d, marks = false)
        val rowOfCentre = Math.round(spec.centreY * d) // the centre is on the border of two pixel rows
        for ((s, expected) in measured) {
            // The pixel row s px below the centre and the one s px above it (the picture is symmetric): the picture's number is the depth at s from the centre.
            val below = depthPx(image, rowOfCentre + s, 0x313131, 0xFFFFFF)
            val above = depthPx(image, rowOfCentre - 1 - s, 0x313131, 0xFFFFFF)
            assertEquals("depth at s = $s px (below), picture: $expected px", expected, below, 1.5)
            assertEquals("depth at s = $s px (above), picture: $expected px", expected, above, 1.5)
            // The raster matches the formula it is drawn from (the row's middle is half a pixel past s) to a fraction of a pixel.
            val formula = LensLook.depth((s + 0.5f) / d, LensLook.PEAK_DP, LensLook.SIGMA_DP) * d
            assertEquals("raster against the formula at s = $s px", formula.toDouble(), below, 0.3)
            assertEquals(formula.toDouble(), above, 0.3)
        }
        // No outline and no shadow: the pixels are the fill or the page, nothing else.
        for (y in 0 until image.height) for (x in 0 until image.width) {
            val c = image.get(x, y)
            assertTrue("pixel $x,$y is the page or the fill or a mix of the two", ((c shr 16) and 0xFF) in 0x31..0xFF && (c and 0xFF) == ((c shr 16) and 0xFF))
        }
        assertEquals("the fill of the picture, #313131, opaque", 0x313131, image.get(image.width - 1, rowOfCentre))
        assertEquals("the fill at the deepest place is 72.8 px wide", 0x313131, image.get(image.width - 72, rowOfCentre))
        assertEquals("and the page just beyond it", 0xFFFFFF, image.get(image.width - 74, rowOfCentre))
    }

    @Test
    fun theLeftEdgeIsThePixelMirrorOfTheRightEdge() {
        val right = render(armedRight(), Back.PHOTO, d)
        val left = render(armedRight().copy(side = LensSide.LEFT), Back.PHOTO, d)
        // The page is the same colourful picture, so compare the changes the lens makes: on the left, where the lens is, and on the right, mirrored.
        val page = background(Back.PHOTO, right.width, right.height)
        var lensPixels = 0
        for (y in 0 until right.height) for (x in 0 until right.width) {
            val mirrored = left.get(right.width - 1 - x, y)
            val pageHere = page.get(right.width - 1 - x, y)
            val changedRight = right.get(x, y) != page.get(x, y)
            val changedLeft = mirrored != pageHere
            assertEquals("the lens covers the same pixels at $x,$y", changedRight, changedLeft)
            if (changedRight) lensPixels++
        }
        assertTrue("the lens is there", lensPixels > 5000)
        // And on a plain page, the mirror is exact in colour.
        val plainRight = render(armedRight(), Back.DARK, d)
        val plainLeft = render(armedRight().copy(side = LensSide.LEFT), Back.DARK, d)
        for (y in 0 until plainRight.height) for (x in 0 until plainRight.width) assertEquals("$x,$y", plainRight.get(x, y), plainLeft.get(plainLeft.width - 1 - x, y))
    }

    @Test
    fun theChevronIsWhiteInsideTheLensWithTheMeasuredTipAndEnds() {
        val spec = armedRight()
        val image = render(spec, Back.DARK, d)
        val bg = background(Back.DARK, image.width, image.height)
        val cy = Math.round(spec.centreY * d)
        // The white ink of the chevron: the pixels more than half white, as a box from the edge.
        var minX = Int.MAX_VALUE
        var maxX = Int.MIN_VALUE
        var minY = Int.MAX_VALUE
        var maxY = Int.MIN_VALUE
        for (y in 0 until image.height) for (x in 0 until image.width) {
            val red = (image.get(x, y) shr 16) and 0xFF
            if (red > (0x31 + 0xFF) / 2) {
                minX = minOf(minX, x); maxX = maxOf(maxX, x); minY = minOf(minY, y); maxY = maxOf(maxY, y)
            }
        }
        // The edge of the picture is x = width; a pixel x covers [x, x + 1).
        val tip = (image.width - minX) / d
        val ends = (image.width - (maxX + 1)) / d
        val height = (maxY + 1 - minY) / d
        assertEquals("tip, 15.3 dp from the edge (to a pixel)", 15.3f, tip, 0.35f)
        assertEquals("open ends, 9.7 dp from the edge (to a pixel)", 9.7f, ends, 0.35f)
        assertEquals("13 dp tall (to a pixel)", 13f, height, 0.35f)
        assertEquals("centred on the lens", cy.toFloat(), (minY + maxY + 1) / 2f, 1f)
        assertTrue("the chevron is white at its tip's inside and the lens grey just left of it",
            close(image.get(image.width - Math.round(14.2f * d), cy), 0xFFFFFF, 2) && close(image.get(image.width - Math.round(17f * d), cy), 0x313131, 2))
        assertTrue("the page past the lens is untouched", close(image.get(0, 0), bg.get(0, 0), 0))
    }

    @Test
    fun aLensNearTheTopOfTheScreenIsCutThereAndKeepsItsPlace() {
        val spec = LensLook.spec(LensSide.RIGHT, 20f, LensWay.SIDEWAYS, LensPull(24f), LensMark.Chevron, LensMark.Chevron)!!
        val image = render(spec, Back.WHITE, d, marks = false)
        // At the very top row the bell is still 20 dp from its centre: depth(-20 dp) = 22.5 dp deep, cut flat by the screen's edge.
        assertEquals(LensLook.depth(-20f + 0.5f / d, 24.3f) * d.toDouble(), depthPx(image, 0, 0x313131, 0xFFFFFF), 0.5)
        // 150 dp below the centre it is almost nothing, and below that nothing.
        assertTrue(depthPx(image, Math.round(165f * d) , 0x313131, 0xFFFFFF) < 1.0)
        assertEquals(0.0, depthPx(image, Math.round(175f * d), 0x313131, 0xFFFFFF), 0.01)
        assertEquals("no outline, no shadow: the page is the page", 0xFFFFFF, image.get(0, 0))
    }

    // ---- The pictures ----

    @Test
    fun writesThePicturesWhenAskedTo() {
        val dir = System.getenv("BALL_LINE_PNG_DIR") ?: return
        val out = File(dir).also { it.mkdirs() }
        val stages = listOf(
            "early-14dp" to { s: LensSide -> LensLook.spec(s, 160f, LensWay.SIDEWAYS, LensPull(14f), LensMark.Chevron, LensMark.Chevron)!! },
            "armed-back" to { s: LensSide -> LensLook.spec(s, 160f, LensWay.SIDEWAYS, LensPull(24f), LensMark.Chevron, LensMark.Chevron)!! },
            "long-30dp" to { s: LensSide -> LensLook.spec(s, 160f, LensWay.SIDEWAYS, LensPull(72f), LensMark.Chevron, LensMark.Chevron)!! },
            "early-up" to { s: LensSide -> LensLook.spec(s, 220f, LensWay.UP, LensPull(14f), LensMark.Chevron, LensMark.Chevron)!! },
            "early-down" to { s: LensSide -> LensLook.spec(s, 100f, LensWay.DOWN, LensPull(14f), LensMark.Chevron, LensMark.Chevron)!! },
        )
        for (scale in listOf(3f, 6f)) {
            val tiles = ArrayList<Picture>()
            for (back in Back.values()) for ((name, make) in stages) for (side in LensSide.values()) {
                val image = render(make(side), back, scale)
                tiles += image
                File(out, "lens-${back.file}-$name-${side.name.lowercase()}-${scale.toInt()}x.png").writeBytes(RenderSupport.png(image))
            }
            File(out, "lens-sheet-${scale.toInt()}x.png").writeBytes(RenderSupport.png(RenderSupport.sheet(tiles, stages.size * 2, Math.round(4f * scale))))
        }
    }
}
