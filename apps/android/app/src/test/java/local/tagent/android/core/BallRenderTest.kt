package local.tagent.android.core

import java.io.File
import local.tagent.android.core.RenderSupport.Back
import local.tagent.android.core.RenderSupport.Picture
import local.tagent.android.core.RenderSupport.background
import local.tagent.android.core.RenderSupport.close
import local.tagent.android.core.RenderSupport.colour
import local.tagent.android.core.RenderSupport.coverage
import local.tagent.android.core.RenderSupport.mix
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The ball rasterised from the numbers BallView draws with ([BallLook]: the disc, the plain ring, the banded arcs with their widths, radii and gaps), on the
 * pixel grid of RenderSupport, so the picture is checked pixel by pixel. With the environment variable BALL_LINE_PNG_DIR set it also writes the pictures there
 * (the ball at 2.75x and 8x on a dark, a white and a colourful background in the plain look and in seven states of the three parts); they are not device
 * screenshots.
 */
class BallRenderTest {
    private val disc = 0x323946
    private val discAlpha = 0.8
    private val light = 0xE3E8F0

    private val scenarios: List<Pair<String, EdgeParts?>> = listOf(
        "plain" to null,
        "working" to EdgeParts.all(PartLook.WORKING),
        "off" to EdgeParts.all(PartLook.OFF),
        "mixed" to EdgeParts(mapOf(BallPart.VPN to PartLook.TRYING, BallPart.NOTIFICATIONS to PartLook.NEEDS_YOU, BallPart.SKIP_ADS to PartLook.WORKING)),
        "vpn-only" to EdgeParts(mapOf(BallPart.VPN to PartLook.WORKING, BallPart.NOTIFICATIONS to PartLook.OFF, BallPart.SKIP_ADS to PartLook.OFF)),
        "skip-needs-you" to EdgeParts(mapOf(BallPart.VPN to PartLook.WORKING, BallPart.NOTIFICATIONS to PartLook.WORKING, BallPart.SKIP_ADS to PartLook.NEEDS_YOU)),
        "no-vpn" to EdgeParts(mapOf(BallPart.NOTIFICATIONS to PartLook.TRYING, BallPart.SKIP_ADS to PartLook.WORKING)),
        "one-shown" to EdgeParts.only(BallPart.NOTIFICATIONS, PartLook.NEEDS_YOU),
    )

    private fun tint(look: PartLook): Int = when (look) {
        PartLook.OFF, PartLook.WORKING -> light
        PartLook.TRYING -> colour("ball_edge_orange")
        PartLook.NEEDS_YOU -> colour("ball_edge_red")
    }

    /** A square of [sizeDp] with the ball in its middle at [d] px per dp, on [back]. */
    private fun render(parts: EdgeParts?, back: Back, d: Float, sizeDp: Float = 40f): Picture {
        val size = Math.round(sizeDp * d)
        val picture = background(back, size, size)
        val c = size / 2.0
        val rim = (BallLook.RADIUS_DP * d).toDouble()
        for (y in 0 until size) for (x in 0 until size) {
            picture.blend(x, y, disc, coverage(x, y) { sx, sy -> Math.hypot(sx - c, sy - c) <= rim } * discAlpha)
        }
        if (parts == null || parts.shown.isEmpty()) {
            val mid = BallLook.ringRadius * d
            val half = BallLook.RING_DP * d / 2.0
            for (y in 0 until size) for (x in 0 until size) {
                picture.blend(x, y, light, coverage(x, y) { sx, sy -> Math.abs(Math.hypot(sx - c, sy - c) - mid) <= half })
            }
            return picture
        }
        for (part in parts.shown) {
            val look = parts.look(part)
            val mid = BallLook.arcRadius(look) * d
            val half = BallLook.arcWidth(look) * d / 2.0
            for (y in 0 until size) for (x in 0 until size) {
                val share = coverage(x, y) { sx, sy ->
                    val dx = sx - c
                    val dy = sy - c
                    val degrees = Math.toDegrees(Math.atan2(dy, dx))
                    Math.abs(Math.hypot(dx, dy) - mid) <= half && BallLook.arcs(part).any { (((degrees - it.startDeg) % 360.0) + 360.0) % 360.0 <= it.sweepDeg }
                }
                picture.blend(x, y, tint(look), share * BallLook.arcAlpha(look))
            }
        }
        return picture
    }

    /** The pixel at [radiusDp] from the centre at [degrees] (clockwise from 3 o'clock, as Canvas.drawArc). */
    private fun at(image: Picture, d: Float, radiusDp: Float, degrees: Float): Int {
        val c = image.width / 2.0
        val a = Math.toRadians(degrees.toDouble())
        return image.get(Math.floor(c + radiusDp * d * Math.cos(a)).toInt(), Math.floor(c + radiusDp * d * Math.sin(a)).toInt())
    }

    private val d = 8f

    @Test
    fun theThreeArcsHaveTheirOwnColoursAndTheGapsShowTheDisc() {
        // On a plain page: the disc is see-through, so on the colourful page its colour changes from pixel to pixel (the opaque arcs are checked there below).
        for (back in listOf(Back.DARK, Back.WHITE)) {
            val image = render(scenarios.first { it.first == "mixed" }.second, back, d)
            val c = background(back, image.width, image.height).get(image.width / 2, image.height / 2)
            val slate = mix(c, disc, discAlpha)
            val tag = "$back"
            assertTrue("$tag: the middle of the ball is the disc", close(image.get(image.width / 2, image.height / 2), slate, 1))
            assertTrue("$tag: the top arc is the VPN, trying: orange", close(at(image, d, 14.25f, -90f), colour("ball_edge_orange"), 1))
            assertTrue("$tag: the right arc belongs to the notifications, which need you: red", close(at(image, d, 14f, 0f), colour("ball_edge_red"), 1))
            assertTrue("$tag: so does the left arc", close(at(image, d, 14f, 180f), colour("ball_edge_red"), 1))
            assertTrue("$tag: the bottom arc is skipping ads, working: light, opaque", close(at(image, d, 14.25f, 90f), light, 1))
            for (gap in listOf(-30f, 30f, 150f, 210f)) assertTrue("$tag: the gap at $gap degrees shows the disc", close(at(image, d, 14.25f, gap), slate, 1))
            // The gap is 8 degrees: 3 degrees each side of its middle is still the gap, 7 degrees off is the arc.
            assertTrue("$tag: the VPN's arc ends 4 degrees before the middle of the gap", close(at(image, d, 14.25f, -37f), colour("ball_edge_orange"), 1))
            assertTrue("$tag: the gap is wider than 3 degrees each side of its middle", close(at(image, d, 14.25f, -27.5f), slate, 1) && close(at(image, d, 14.25f, -32.5f), slate, 1))
        }
    }

    @Test
    fun theOpaqueArcsKeepTheirColoursOnAColourfulPage() {
        val image = render(scenarios.first { it.first == "mixed" }.second, Back.PHOTO, d)
        assertTrue(close(at(image, d, 14.25f, -90f), colour("ball_edge_orange"), 1))
        assertTrue(close(at(image, d, 14f, 0f), colour("ball_edge_red"), 1))
        assertTrue(close(at(image, d, 14.25f, 90f), light, 1))
    }

    @Test
    fun aWorkingArcIsTwoDpWideAndANeedsYouArcGrowsInwardToTwoAndAHalf() {
        val working = render(EdgeParts.all(PartLook.WORKING), Back.DARK, d)
        val slate = mix(0x121212, disc, discAlpha)
        assertTrue("outer edge of the arc, just inside 15.25 dp", close(at(working, d, 15.1f, -90f), light, 1))
        assertTrue("middle", close(at(working, d, 14.25f, -90f), light, 1))
        assertTrue("inner edge, just inside 13.25 dp", close(at(working, d, 13.35f, -90f), light, 1))
        assertTrue("past the inner edge is the disc", close(at(working, d, 13.0f, -90f), slate, 1))
        assertTrue("the slate band outside the ring", close(at(working, d, 15.5f, -90f), slate, 1))
        val red = render(EdgeParts.all(PartLook.NEEDS_YOU), Back.DARK, d)
        assertTrue("red reaches the same outer edge", close(at(red, d, 15.1f, -90f), colour("ball_edge_red"), 1))
        assertTrue("and grows inward: 12.85 dp is red", close(at(red, d, 12.85f, -90f), colour("ball_edge_red"), 1))
        assertTrue("past 12.75 dp is the disc", close(at(red, d, 12.6f, -90f), slate, 1))
        assertTrue("the slate band outside the red arc", close(at(red, d, 15.5f, -90f), slate, 1))
        val orange = render(EdgeParts.all(PartLook.TRYING), Back.DARK, d)
        assertTrue("orange is 2 dp, like working", close(at(orange, d, 13.35f, 0f), colour("ball_edge_orange"), 1) && close(at(orange, d, 13.0f, 0f), slate, 1))
    }

    @Test
    fun anOffArcIsAThinHalfOpaqueLineOnTheMiddleOfTheBand() {
        for (back in listOf(Back.DARK, Back.WHITE)) {
            val image = render(EdgeParts.all(PartLook.OFF), back, d)
            val bg = background(back, image.width, image.height).get(image.width / 2, image.height / 2)
            val slate = mix(bg, disc, discAlpha)
            assertTrue("$back: the line at 14.25 dp is the light at 55% over the disc", close(at(image, d, 14.25f, -90f), mix(slate, light, 0.55), 2))
            assertTrue("$back: 0.6 dp outside it is the disc", close(at(image, d, 14.85f, -90f), slate, 1))
            assertTrue("$back: 0.6 dp inside it is the disc", close(at(image, d, 13.65f, -90f), slate, 1))
            assertTrue("$back: the line is thin: 0.75 dp, not the band's 2", close(at(image, d, 14.85f, 90f), slate, 1))
            for (gap in listOf(-30f, 30f, 150f, 210f)) assertTrue("$back: no line in the gap at $gap", close(at(image, d, 14.25f, gap), slate, 1))
            assertTrue("$back: the off line is told from a working arc", RenderSupport.luma(at(render(EdgeParts.all(PartLook.WORKING), back, d), d, 14.25f, -90f)) -
                RenderSupport.luma(at(image, d, 14.25f, -90f)) > 20)
        }
    }

    @Test
    fun aHiddenPartIsNotDrawnAndTheOthersKeepTheirArcs() {
        val image = render(scenarios.first { it.first == "no-vpn" }.second, Back.DARK, d)
        val slate = mix(0x121212, disc, discAlpha)
        assertTrue("no VPN arc at the top", close(at(image, d, 14.25f, -90f), slate, 1))
        assertTrue("no VPN arc anywhere along the top", close(at(image, d, 14.25f, -140f), slate, 1) && close(at(image, d, 14.25f, -40f), slate, 1))
        assertTrue("the notifications keep their side arcs", close(at(image, d, 14.25f, 0f), colour("ball_edge_orange"), 1) && close(at(image, d, 14.25f, 180f), colour("ball_edge_orange"), 1))
        assertTrue("skipping ads keeps its arc", close(at(image, d, 14.25f, 90f), light, 1))
        val one = render(EdgeParts.only(BallPart.NOTIFICATIONS, PartLook.NEEDS_YOU), Back.DARK, d)
        assertTrue("one shown: its sides", close(at(one, d, 14f, 0f), colour("ball_edge_red"), 1) && close(at(one, d, 14f, 180f), colour("ball_edge_red"), 1))
        assertTrue("one shown: nothing at the top or bottom", close(at(one, d, 14.25f, -90f), slate, 1) && close(at(one, d, 14.25f, 90f), slate, 1))
    }

    @Test
    fun withEveryPartHiddenTheRingIsTheSinglePlainOne() {
        val plain = render(null, Back.DARK, d)
        val hidden = render(EdgeParts.of(null, emptySet()), Back.DARK, d)
        assertTrue(plain.px.contentEquals(hidden.px))
        val slate = mix(0x121212, disc, discAlpha)
        for (degrees in listOf(-90f, -30f, 0f, 30f, 90f, 150f, 210f)) {
            assertTrue("the ring has no gap at $degrees", close(at(plain, d, 14.6f, degrees), light, 1))
            assertTrue("it is 1.25 dp wide: 1.4 dp in from the edge is the disc", close(at(plain, d, 13.8f, degrees), slate, 1))
        }
    }

    @Test
    fun nothingReachesPastTheRingsOuterEdgeOrTheDiscsRim() {
        for ((name, parts) in scenarios) for (back in Back.values()) {
            val image = render(parts, back, d)
            val bg = background(back, image.width, image.height)
            val slate = mix(bg.get(image.width / 2, image.height / 2), disc, discAlpha)
            val c = image.width / 2.0
            for (y in 0 until image.height) for (x in 0 until image.width) {
                val r = Math.hypot(x + 0.5 - c, y + 0.5 - c) / d
                if (r > BallLook.RADIUS_DP + 0.2) assertEquals("$name $back: outside the disc at $x,$y", bg.get(x, y), image.get(x, y))
                // The band between the ring's outer edge and the rim is the disc, whatever the state: it frames the ring on any background.
                if (r > BallLook.ringOuter + 0.2 && r < BallLook.RADIUS_DP - 0.2 && back != Back.PHOTO) assertEquals("$name $back: the band at $x,$y", slate, image.get(x, y))
            }
        }
    }

    // ---- The pictures ----

    @Test
    fun writesThePicturesWhenAskedTo() {
        val dir = System.getenv("BALL_LINE_PNG_DIR") ?: return
        val out = File(dir).also { it.mkdirs() }
        for (scale in listOf(2.75f, 8f)) {
            val label = if (scale == 2.75f) "real-2.75x" else "8x"
            val tiles = ArrayList<Picture>()
            for (back in Back.values()) for ((name, parts) in scenarios) {
                val image = render(parts, back, scale)
                tiles += image
                File(out, "ball-${back.file}-$name-$label.png").writeBytes(RenderSupport.png(image))
            }
            File(out, "ball-sheet-$label.png").writeBytes(RenderSupport.png(RenderSupport.sheet(tiles, scenarios.size, Math.round(6f * scale))))
        }
    }
}
