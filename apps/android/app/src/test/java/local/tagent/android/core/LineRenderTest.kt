package local.tagent.android.core

import java.io.File
import local.tagent.android.core.RenderSupport.Back
import local.tagent.android.core.RenderSupport.Picture
import local.tagent.android.core.RenderSupport.background
import local.tagent.android.core.RenderSupport.close
import local.tagent.android.core.RenderSupport.colour
import local.tagent.android.core.RenderSupport.coverage
import local.tagent.android.core.RenderSupport.inside
import local.tagent.android.core.RenderSupport.luma
import local.tagent.android.core.RenderSupport.mix
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The line rasterised from the numbers BallView draws with ([LineLook]: the box, the bar, the segments, the radius, the outline, the alphas; BallView.drawLine
 * fills a round rect (an off one: the dark tint and a thin light line just inside its edge) and strokes a round rect grown by half the outline, which covers
 * the band of one outline width just outside the segment): the same shapes on a pixel grid of this file's own (RenderSupport), so the picture is checked pixel
 * by pixel. With the environment variable BALL_LINE_PNG_DIR set it also writes the pictures there (the look at 2.75x and 8x on a dark, a white and a
 * colourful background, at both edges, in the plain look and in six states of the three parts); they are not device screenshots.
 */
class LineRenderTest {
    private fun working() = EdgeParts.all(PartLook.WORKING)
    private fun off() = EdgeParts.all(PartLook.OFF)
    private fun mixed() = EdgeParts(mapOf(BallPart.VPN to PartLook.TRYING, BallPart.NOTIFICATIONS to PartLook.NEEDS_YOU, BallPart.SKIP_ADS to PartLook.WORKING))

    /** The pictures' scenarios: the plain look (the status off, or no part chosen) and the states of the parts. */
    private val scenarios: List<Pair<String, EdgeParts?>> = listOf(
        "plain" to null,
        "working" to working(),
        "off" to off(),
        "mixed" to mixed(),
        "two-shown" to EdgeParts(mapOf(BallPart.NOTIFICATIONS to PartLook.WORKING, BallPart.SKIP_ADS to PartLook.OFF)),
        "one-shown" to EdgeParts.only(BallPart.NOTIFICATIONS, PartLook.NEEDS_YOU),
    )

    private fun tint(look: PartLook): Int = when (look) {
        PartLook.OFF, PartLook.WORKING -> LineLook.LIGHT_RGB
        PartLook.TRYING -> colour("ball_edge_orange")
        PartLook.NEEDS_YOU -> colour("ball_edge_red")
    }

    /** A strip of screen [widthDp] wide and [heightDp] tall at [d] px per dp, with the line at its [dock] edge, on [back]. */
    private fun render(dock: EdgeDock, parts: EdgeParts?, back: Back, d: Float, widthDp: Float = 40f, heightDp: Float = 96f): Picture {
        val w = Math.round(widthDp * d)
        val h = Math.round(heightDp * d)
        val picture = background(back, w, h)
        val box = LineLook.box(dock, h / 2f, Area(0f, 0f, w.toFloat(), h.toFloat()), d)
        val bar = LineLook.bar(dock, h / 2f, box, d)
        val shown = parts?.shown.orEmpty()
        val cells: List<Pair<Area, PartLook>> =
            if (parts == null || shown.isEmpty()) listOf(bar to PartLook.WORKING) else LineLook.segments(shown.size, bar, d).zip(shown.map { parts.look(it) })
        val rad = LineLook.radiusPx(d).toDouble()
        val grow = (LineLook.OUTLINE_DP * d).toDouble()
        val lineWidth = (LineLook.OFF_LINE_DP * d).toDouble()
        for ((cell, look) in cells) {
            val l = (box.left + cell.left).toDouble()
            val t = (box.top + cell.top).toDouble()
            val r = l + cell.width
            val b = t + cell.height
            for (y in 0 until h) for (x in 0 until w) {
                if (look == PartLook.OFF) {
                    picture.blend(x, y, LineLook.OUTLINE_RGB, coverage(x, y) { sx, sy -> inside(sx, sy, l, t, r, b, rad) } * LineLook.OFF_TINT_ALPHA)
                    // The thin light line just inside the edge: the band between the segment and the segment drawn in by the line's width.
                    picture.blend(x, y, LineLook.LIGHT_RGB, coverage(x, y) { sx, sy ->
                        inside(sx, sy, l, t, r, b, rad) && !inside(sx, sy, l + lineWidth, t + lineWidth, r - lineWidth, b - lineWidth, rad - lineWidth)
                    } * LineLook.OFF_LINE_ALPHA)
                } else {
                    picture.blend(x, y, tint(look), coverage(x, y) { sx, sy -> inside(sx, sy, l, t, r, b, rad) } * LineLook.fillAlpha(look))
                }
                // The outline: the band just outside the segment, one outline wide.
                picture.blend(x, y, LineLook.OUTLINE_RGB, coverage(x, y) { sx, sy ->
                    inside(sx, sy, l - grow, t - grow, r + grow, b + grow, rad + grow) && !inside(sx, sy, l, t, r, b, rad)
                })
            }
        }
        return picture
    }

    /** The column [dp] from the screen's edge, in the middle of a pixel. */
    private fun col(image: Picture, dock: EdgeDock, d: Float, dp: Float): Int = if (dock == EdgeDock.LEFT) Math.round(dp * d) else image.width - 1 - Math.round(dp * d)

    private fun red(c: Int) = (c shr 16) and 0xFF

    private val docks = listOf(EdgeDock.LEFT, EdgeDock.RIGHT)

    @Test
    fun theLineIsDrawnInsideItsBoxWithADarkOutlineAndTheFillInTheMiddle() {
        val d = 8f
        for (dock in docks) for (back in listOf(Back.WHITE, Back.DARK)) {
            val image = render(dock, null, back, d)
            val bg = background(back, image.width, image.height)
            fun col(dp: Float) = col(image, dock, d, dp)
            val mid = image.height / 2
            val tag = "$dock $back"
            assertTrue("$tag: nothing between the edge and the outline", close(image.get(col(0.5f), mid), bg.get(col(0.5f), mid), 2))
            assertTrue("$tag: the outline is dark", close(image.get(col(1.5f), mid), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: the outline is dark on the inner side too", close(image.get(col(6.5f), mid), LineLook.OUTLINE_RGB, 3))
            val expectedBack = if (back == Back.WHITE) 0xFF else 0x12
            assertEquals("$tag: the light fill at 85%", 0.85 * 0xE3 + 0.15 * expectedBack, red(image.get(col(4f), mid)).toDouble(), 2.0)
            assertTrue("$tag: nothing beyond the outline", close(image.get(col(8f), mid), bg.get(col(8f), mid), 2))
            assertTrue("$tag: nothing in the box's far part (16 dp from the edge)", close(image.get(col(15.5f), mid), bg.get(col(15.5f), mid), 0))
            // Along the bar: it is 40 dp tall, centred, with the outline above it, then the page. No gap in the plain look.
            assertTrue("$tag: 19.5 dp above the centre is still the fill", luma(image.get(col(4f), mid - Math.round(19.5f * d))) > 150)
            assertTrue("$tag: where a gap would be, the plain bar is whole", luma(image.get(col(4f), mid - Math.round(7f * d))) > 150)
            assertTrue("$tag: the outline above the bar", close(image.get(col(4f), mid - Math.round(20.5f * d)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: above the outline", close(image.get(col(4f), mid - Math.round(22f * d)), bg.get(col(4f), mid), 2))
            assertTrue("$tag: below the outline", close(image.get(col(4f), mid + Math.round(22f * d)), bg.get(col(4f), mid), 2))
        }
    }

    @Test
    fun threeWorkingSegmentsAreThreeLightCellsInOneDarkCapsule() {
        val d = 8f
        for (dock in docks) for (back in listOf(Back.WHITE, Back.DARK, Back.PHOTO)) {
            val image = render(dock, working(), back, d)
            val bg = background(back, image.width, image.height)
            fun col(dp: Float) = col(image, dock, d, dp)
            fun row(dp: Float) = image.height / 2 + Math.round(dp * d)
            val tag = "$dock $back"
            // The segments: 12 dp each from -20 (the top), centres at -14, 0 and 14 dp from the middle.
            for (centre in listOf(-14f, 0f, 14f)) {
                val here = bg.get(col(4f), row(centre))
                assertEquals("$tag: the light fill at 85% at $centre", 0.85 * 0xE3 + 0.15 * red(here), red(image.get(col(4f), row(centre))).toDouble(), 2.0)
                assertTrue("$tag: the outline at the segment's side", close(image.get(col(1.5f), row(centre)), LineLook.OUTLINE_RGB, 3))
            }
            // The gaps are 2 dp bands: the two outlines meet, so the band is dark across the segment (at the middle of its width).
            for (gap in listOf(-7f, 7f)) {
                assertTrue("$tag: the gap at $gap is dark (upper half)", close(image.get(col(4f), row(gap - 0.5f)), LineLook.OUTLINE_RGB, 3))
                assertTrue("$tag: the gap at $gap is dark (lower half)", close(image.get(col(4f), row(gap + 0.5f)), LineLook.OUTLINE_RGB, 3))
            }
            // The top and the bottom of the line.
            assertTrue("$tag: the outline above the top segment", close(image.get(col(4f), row(-20.5f)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: the outline below the bottom segment", close(image.get(col(4f), row(20.5f)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: the page above", close(image.get(col(4f), row(-22f)), bg.get(col(4f), row(-22f)), 2))
            assertTrue("$tag: the page below", close(image.get(col(4f), row(22f)), bg.get(col(4f), row(22f)), 2))
            // A segment is 12 dp: light to 0.5 dp from its end (the top one spans -20 to -8), dark in the gap after it.
            assertTrue("$tag: light just inside the segment's end", close(image.get(col(4f), row(-8.5f)), mix(bg.get(col(4f), row(-8.5f)), LineLook.LIGHT_RGB, 0.85), 3))
        }
    }

    @Test
    fun eachPartTakesItsOwnColourOpaqueAndTheLightOneStaysSeeThrough() {
        val d = 8f
        for (dock in docks) for (back in listOf(Back.WHITE, Back.DARK, Back.PHOTO)) {
            val image = render(dock, mixed(), back, d)
            val bg = background(back, image.width, image.height)
            val x = col(image, dock, d, 4f)
            val mid = image.height / 2
            assertTrue("$dock $back: the VPN is trying: orange", close(image.get(x, mid - Math.round(14f * d)), colour("ball_edge_orange"), 1))
            assertTrue("$dock $back: the notifications need you: red", close(image.get(x, mid), colour("ball_edge_red"), 1))
            val here = bg.get(x, mid + Math.round(14f * d))
            assertEquals("$dock $back: skipping ads works: the light fill at 85%", 0.85 * 0xE3 + 0.15 * red(here), red(image.get(x, mid + Math.round(14f * d))).toDouble(), 2.0)
        }
    }

    @Test
    fun anOffSegmentIsADarkTintWithAThinLightLineInsideItsEdge() {
        val d = 8f
        for (dock in docks) for (back in listOf(Back.WHITE, Back.DARK, Back.PHOTO)) {
            val image = render(dock, off(), back, d)
            val bg = background(back, image.width, image.height)
            val tag = "$dock $back"
            val mid = image.height / 2
            fun col(dp: Float) = col(image, dock, d, dp)
            for (centre in listOf(-14f, 0f, 14f)) {
                val y = mid + Math.round(centre * d)
                // The middle (2 x 10 dp) is the dark tint at 55% over the page.
                val tinted = mix(bg.get(col(4f), y), LineLook.OUTLINE_RGB, 0.55)
                assertTrue("$tag: the tint at $centre", close(image.get(col(4f), y), tinted, 3))
                // The thin line, 1 dp wide just inside the segment's edge (2 to 3 dp from the screen's edge): the light at 65% over the tint.
                val line = mix(bg.get(col(2.5f), y), LineLook.OUTLINE_RGB, 0.55).let { mix(it, LineLook.LIGHT_RGB, 0.65) }
                assertTrue("$tag: the inner line at $centre", close(image.get(col(2.5f), y), line, 4))
                assertTrue("$tag: the line is lighter than the tint", luma(image.get(col(2.5f), y)) > luma(image.get(col(4f), y)) + 25)
                assertTrue("$tag: the outline outside it is dark", close(image.get(col(1.5f), y), LineLook.OUTLINE_RGB, 3))
            }
            // The top line of the first segment (just inside its top edge) is light too.
            val top = mix(bg.get(col(4f), mid - Math.round(19.5f * d)), LineLook.OUTLINE_RGB, 0.55).let { mix(it, LineLook.LIGHT_RGB, 0.65) }
            assertTrue("$tag: the inner line along the top", close(image.get(col(4f), mid - Math.round(19.5f * d)), top, 4))
            if (back == Back.WHITE) {
                // A fully see-through hollow could not be told from the filled one on white: the tint can.
                val working = render(dock, working(), back, d)
                assertTrue("$tag: an off segment is far darker than a working one", luma(working.get(col(4f), mid)) - luma(image.get(col(4f), mid)) > 60)
                assertTrue("$tag: and far darker than the page", luma(0xFFFFFF) - luma(image.get(col(4f), mid)) > 80)
            }
        }
    }

    @Test
    fun hiddenPartsLeaveTheOthersAtTheirSizeCentredOnTheBall() {
        val d = 8f
        for (dock in docks) for (back in listOf(Back.WHITE, Back.DARK)) {
            val bg = background(back, Math.round(40f * d), Math.round(96f * d))
            // Two shown: a 26 dp block (12 + 2 + 12), 7 dp in from each end of the 40.
            val two = render(dock, EdgeParts.of(BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.OFF, null, SkipAdsState.OFF),
                setOf(BallPart.NOTIFICATIONS, BallPart.SKIP_ADS)), back, d)
            val x = col(two, dock, d, 4f)
            val mid = two.height / 2
            fun row(dp: Float) = mid + Math.round(dp * d)
            assertTrue("$dock $back: the page where the VPN's segment would be", close(two.get(x, row(-17f)), bg.get(x, row(-17f)), 2))
            assertTrue("$dock $back: the outline of the block's top (13 to 14 dp above the middle)", close(two.get(x, row(-13.5f)), LineLook.OUTLINE_RGB, 3))
            assertEquals("$dock $back: the notifications' segment is light", 0.85 * 0xE3 + 0.15 * red(bg.get(x, row(-7f))), red(two.get(x, row(-7f))).toDouble(), 2.0)
            assertTrue("$dock $back: skipping ads is off: the tint", close(two.get(x, row(7f)), mix(bg.get(x, row(7f)), LineLook.OUTLINE_RGB, 0.55), 3))
            assertTrue("$dock $back: the outline of the block's bottom", close(two.get(x, row(13.5f)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$dock $back: the page below the block", close(two.get(x, row(17f)), bg.get(x, row(17f)), 2))
            // One shown: 12 dp on the middle.
            val one = render(dock, EdgeParts.only(BallPart.NOTIFICATIONS, PartLook.NEEDS_YOU), back, d)
            assertTrue("$dock $back: the one segment is red on the middle", close(one.get(x, mid), colour("ball_edge_red"), 1))
            assertTrue("$dock $back: its outline", close(one.get(x, row(6.5f)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$dock $back: nothing 8 dp from the middle", close(one.get(x, row(8f)), bg.get(x, row(8f)), 2))
            assertTrue("$dock $back: nothing at the bar's old top", close(one.get(x, row(-19.5f)), bg.get(x, row(-19.5f)), 2))
        }
    }

    @Test
    fun withEveryPartHiddenTheLineIsTheSinglePlainBar() {
        assertNull(EdgeParts.of(BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null, SkipAdsState.SERVICE_OFF), emptySet()))
        val d = 8f
        for (dock in docks) for (back in Back.values()) {
            val plain = render(dock, null, back, d)
            val hidden = render(dock, EdgeParts.of(null, emptySet()), back, d)
            assertTrue("$dock $back: the same picture", plain.px.contentEquals(hidden.px))
            assertTrue("$dock $back: no gap in it", close(plain.get(col(plain, dock, d, 4f), plain.height / 2 - Math.round(7f * d)), mix(background(back, plain.width, plain.height).get(col(plain, dock, d, 4f), plain.height / 2 - Math.round(7f * d)), LineLook.LIGHT_RGB, 0.85), 3))
        }
    }

    @Test
    fun nothingChangesOutsideTheTouchBox() {
        val d = 8f
        for ((name, parts) in scenarios) for (dock in docks) for (back in Back.values()) {
            val image = render(dock, parts, back, d)
            val bg = background(back, image.width, image.height)
            val box = LineLook.box(dock, image.height / 2f, Area(0f, 0f, image.width.toFloat(), image.height.toFloat()), d)
            for (y in 0 until image.height) for (x in 0 until image.width) {
                if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) assertEquals("$name $dock $back: outside the box at $x,$y", bg.get(x, y), image.get(x, y))
            }
        }
    }

    @Test
    fun theLineIsReadableOnEveryBackgroundAtTheRealDensity() {
        // At 2.75x the 4 dp bar is 11 px wide, a segment 33 px tall, the gap 5.5 px, the outline 2.75 px. The fill differs from a dark page by a clear margin and
        // the dark outline from a white page: that outline is what shows the line there, where the light fill alone would not. An off segment shows on both.
        val d = 2.75f
        val white = render(EdgeDock.LEFT, working(), Back.WHITE, d)
        val dark = render(EdgeDock.LEFT, working(), Back.DARK, d)
        val mid = white.height / 2
        val x = Math.round(4f * d)
        assertTrue("on dark the fill is much lighter than the page", luma(dark.get(x, mid)) - luma(0x121212) > 150)
        val outlineX = Math.round(1.5f * d)
        assertTrue("on white the outline is much darker than the page", luma(0xFFFFFF) - luma(white.get(outlineX, mid)) > 150)
        assertTrue("the outline is darker than the fill on white", luma(white.get(x, mid)) - luma(white.get(outlineX, mid)) > 100)
        val gapY = mid - Math.round(7f * d)
        assertTrue("the gap between two segments is a dark band on white", luma(0xFFFFFF) - luma(white.get(x, gapY)) > 150)
        assertTrue("and the segments beside it are light", luma(white.get(x, gapY - Math.round(3f * d))) > 150 && luma(white.get(x, gapY + Math.round(3f * d))) > 150)
        assertEquals("the line is 11 px wide", 11, Math.round(LineLook.WIDTH_DP * d))
        for (back in listOf(Back.WHITE, Back.DARK)) {
            val off = render(EdgeDock.LEFT, off(), back, d)
            val bg = background(back, off.width, off.height)
            if (back == Back.WHITE) assertTrue("$back: an off segment is not the page", luma(bg.get(x, mid)) - luma(off.get(x, mid)) > 80)
            assertTrue("$back: an off segment's inner line is told from its middle", Math.abs(luma(off.get(Math.round(2.5f * d), mid)) - luma(off.get(x, mid))) > 25)
        }
    }

    // ---- The pictures ----

    @Test
    fun writesThePicturesWhenAskedTo() {
        val dir = System.getenv("BALL_LINE_PNG_DIR") ?: return
        val out = File(dir).also { it.mkdirs() }
        for (d in listOf(2.75f, 8f)) {
            val label = if (d == 2.75f) "real-2.75x" else "8x"
            val tiles = ArrayList<Picture>()
            for (back in Back.values()) for (dock in docks) for ((name, parts) in scenarios) {
                val image = render(dock, parts, back, d)
                tiles += image
                File(out, "line-${back.file}-${dock.name.lowercase()}-$name-$label.png").writeBytes(RenderSupport.png(image))
            }
            File(out, "line-sheet-$label.png").writeBytes(RenderSupport.png(RenderSupport.sheet(tiles, scenarios.size * docks.size, Math.round(6f * d))))
        }
    }
}
