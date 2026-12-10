package local.tagent.android.core

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.util.zip.CRC32
import java.util.zip.Deflater
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The line rasterised from the numbers BallView draws with ([LineLook]: the box, the bar, the radius, the outline, the alpha; BallView.drawLine fills a
 * round rect and strokes a round rect grown by half the outline, which covers the band of one outline width just outside the bar): the same shapes on a
 * pixel grid of this file's own (4 x 4 samples a pixel, no AWT: the unit tests' classpath has none), so the picture is checked pixel by pixel. With the
 * environment variable BALL_LINE_PNG_DIR set it also writes the pictures there (the look at 2.75x and 8x on a dark, a white and a colourful background, at
 * both edges, plain, orange and red); they are not device screenshots.
 */
class LineRenderTest {
    private val colors = File("src/main/res/values/colors.xml").readText()
    private fun colour(name: String): Int = Regex("""<color name="$name">#([0-9A-Fa-f]{6})</color>""").find(colors)!!.groupValues[1].toInt(16)

    private enum class Back(val file: String) { DARK("dark"), WHITE("white"), PHOTO("photo") }

    /** A picture of opaque pixels, 0xRRGGBB. */
    private class Picture(val width: Int, val height: Int) {
        val px = IntArray(width * height)
        fun get(x: Int, y: Int) = px[y * width + x]
        fun blend(x: Int, y: Int, rgb: Int, alpha: Double) {
            if (alpha <= 0.0) return
            val old = px[y * width + x]
            fun mix(shift: Int) = Math.round(((rgb shr shift) and 0xFF) * alpha + ((old shr shift) and 0xFF) * (1.0 - alpha)).toInt()
            px[y * width + x] = (mix(16) shl 16) or (mix(8) shl 8) or mix(0)
        }
    }

    /** Whether (x, y) is inside the rounded rectangle [l, r) x [t, b) with corner radius [rad]. */
    private fun inside(x: Double, y: Double, l: Double, t: Double, r: Double, b: Double, rad: Double): Boolean {
        if (x < l || x >= r || y < t || y >= b) return false
        val cx = x.coerceIn(l + rad, r - rad)
        val cy = y.coerceIn(t + rad, b - rad)
        return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= rad * rad
    }

    /** The share of the pixel (px, py) that [shape] covers, from 4 x 4 samples. */
    private fun coverage(px: Int, py: Int, shape: (Double, Double) -> Boolean): Double {
        var n = 0
        for (i in 0 until 4) for (j in 0 until 4) if (shape(px + (i + 0.5) / 4.0, py + (j + 0.5) / 4.0)) n++
        return n / 16.0
    }

    private fun tint(edge: BallEdge): Int = when (edge) {
        BallEdge.NONE -> LineLook.LIGHT_RGB
        BallEdge.ORANGE -> colour("ball_edge_orange")
        BallEdge.RED -> colour("ball_edge_red")
    }

    private fun background(back: Back, w: Int, h: Int): Picture {
        val p = Picture(w, h)
        for (y in 0 until h) for (x in 0 until w) {
            p.px[y * w + x] = when (back) {
                Back.DARK -> 0x121212
                Back.WHITE -> 0xFFFFFF
                Back.PHOTO -> {
                    // Colourful on purpose: pinks, oranges and blues.
                    val u = x / w.toDouble()
                    val v = y / h.toDouble()
                    val r = (128 + 127 * Math.sin(v * 9.0 + u * 3.0)).toInt().coerceIn(0, 255)
                    val g = (110 + 100 * Math.sin(v * 5.0 - 1.0)).toInt().coerceIn(0, 255)
                    val b = (120 + 120 * Math.cos(v * 7.0 + u * 5.0)).toInt().coerceIn(0, 255)
                    (r shl 16) or (g shl 8) or b
                }
            }
        }
        return p
    }

    /** A strip of screen [widthDp] wide and [heightDp] tall at [d] px per dp, with the line at its [dock] edge, on [back]. */
    private fun render(dock: EdgeDock, edge: BallEdge, back: Back, d: Float, widthDp: Float = 40f, heightDp: Float = 96f): Picture {
        val w = Math.round(widthDp * d)
        val h = Math.round(heightDp * d)
        val picture = background(back, w, h)
        val box = LineLook.box(dock, h / 2f, Area(0f, 0f, w.toFloat(), h.toFloat()), d)
        val bar = LineLook.bar(dock, h / 2f, box, d)
        val l = (box.left + bar.left).toDouble()
        val t = (box.top + bar.top).toDouble()
        val r = l + bar.width
        val b = t + bar.height
        val rad = LineLook.radiusPx(d).toDouble()
        val grow = (LineLook.OUTLINE_DP * d).toDouble()
        val fillAlpha = LineLook.fillAlpha(edge).toDouble()
        for (y in 0 until h) for (x in 0 until w) {
            picture.blend(x, y, tint(edge), coverage(x, y) { sx, sy -> inside(sx, sy, l, t, r, b, rad) } * fillAlpha)
            // The outline: the band just outside the bar, one outline wide.
            picture.blend(x, y, LineLook.OUTLINE_RGB, coverage(x, y) { sx, sy ->
                inside(sx, sy, l - grow, t - grow, r + grow, b + grow, rad + grow) && !inside(sx, sy, l, t, r, b, rad)
            })
        }
        return picture
    }

    private fun luma(c: Int) = 0.299 * ((c shr 16) and 0xFF) + 0.587 * ((c shr 8) and 0xFF) + 0.114 * (c and 0xFF)

    private fun close(a: Int, b: Int, tolerance: Int): Boolean =
        Math.abs(((a shr 16) and 0xFF) - ((b shr 16) and 0xFF)) <= tolerance && Math.abs(((a shr 8) and 0xFF) - ((b shr 8) and 0xFF)) <= tolerance &&
            Math.abs((a and 0xFF) - (b and 0xFF)) <= tolerance

    @Test
    fun theLineIsDrawnInsideItsBoxWithADarkOutlineAndTheFillInTheMiddle() {
        val d = 8f
        for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) for (back in listOf(Back.WHITE, Back.DARK)) {
            val image = render(dock, BallEdge.NONE, back, d)
            val bg = background(back, image.width, image.height)
            // The columns of the line in px from the screen's edge: the outline from 1 to 2 dp, the fill from 2 to 6 dp, the outline again from 6 to 7 dp.
            fun col(dp: Float): Int = if (dock == EdgeDock.LEFT) Math.round(dp * d) else image.width - 1 - Math.round(dp * d)
            val mid = image.height / 2
            val tag = "$dock $back"
            assertTrue("$tag: nothing between the edge and the outline", close(image.get(col(0.5f), mid), bg.get(col(0.5f), mid), 2))
            assertTrue("$tag: the outline is dark", close(image.get(col(1.5f), mid), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: the outline is dark on the inner side too", close(image.get(col(6.5f), mid), LineLook.OUTLINE_RGB, 3))
            val expectedBack = if (back == Back.WHITE) 0xFF else 0x12
            assertEquals("$tag: the light fill at 85%", 0.85 * 0xE3 + 0.15 * expectedBack, ((image.get(col(4f), mid) shr 16) and 0xFF).toDouble(), 2.0)
            assertTrue("$tag: nothing beyond the outline", close(image.get(col(8f), mid), bg.get(col(8f), mid), 2))
            assertTrue("$tag: nothing in the box's far part (16 dp from the edge)", close(image.get(col(15.5f), mid), bg.get(col(15.5f), mid), 0))
            // Along the bar: it is 40 dp tall, centred, with the outline above it, then the page.
            assertTrue("$tag: 19.5 dp above the centre is still the fill", luma(image.get(col(4f), mid - Math.round(19.5f * d))) > 150)
            assertTrue("$tag: the outline above the bar", close(image.get(col(4f), mid - Math.round(20.5f * d)), LineLook.OUTLINE_RGB, 3))
            assertTrue("$tag: above the outline", close(image.get(col(4f), mid - Math.round(22f * d)), bg.get(col(4f), mid), 2))
            assertTrue("$tag: below the outline", close(image.get(col(4f), mid + Math.round(22f * d)), bg.get(col(4f), mid), 2))
            // Not a single pixel changed outside the touch box (16 x 64 dp).
            val box = LineLook.box(dock, image.height / 2f, Area(0f, 0f, image.width.toFloat(), image.height.toFloat()), d)
            for (y in 0 until image.height) for (x in 0 until image.width) {
                if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) assertEquals("$tag: outside the box at $x,$y", bg.get(x, y), image.get(x, y))
            }
        }
    }

    @Test
    fun aStateTakesTheOrangeOrTheRedOpaque() {
        val d = 8f
        for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) for (back in listOf(Back.WHITE, Back.DARK, Back.PHOTO)) {
            for ((edge, name) in listOf(BallEdge.ORANGE to "ball_edge_orange", BallEdge.RED to "ball_edge_red")) {
                val image = render(dock, edge, back, d)
                val x = if (dock == EdgeDock.LEFT) Math.round(4f * d) else image.width - 1 - Math.round(4f * d)
                assertTrue("$dock $back $edge", close(image.get(x, image.height / 2), colour(name), 1))
            }
        }
    }

    @Test
    fun theLineIsReadableOnEveryBackgroundAtTheRealDensity() {
        // At 2.75x the 4 dp bar is 11 px wide and 110 px tall, the outline 2.75 px. The fill differs from a dark page by a clear margin and the dark
        // outline from a white page: that outline is what shows the line there, where the light fill alone would not.
        val d = 2.75f
        val white = render(EdgeDock.LEFT, BallEdge.NONE, Back.WHITE, d)
        val dark = render(EdgeDock.LEFT, BallEdge.NONE, Back.DARK, d)
        val mid = white.height / 2
        val x = Math.round(4f * d)
        assertTrue("on dark the fill is much lighter than the page", luma(dark.get(x, mid)) - luma(0x121212) > 150)
        val outlineX = Math.round(1.5f * d)
        assertTrue("on white the outline is much darker than the page", luma(0xFFFFFF) - luma(white.get(outlineX, mid)) > 150)
        assertTrue("the outline is darker than the fill on white", luma(white.get(x, mid)) - luma(white.get(outlineX, mid)) > 100)
        assertEquals("the line is 11 px wide", 11, Math.round(LineLook.WIDTH_DP * d))
    }

    // ---- The pictures ----

    private fun png(p: Picture): ByteArray {
        fun chunk(out: DataOutputStream, type: String, data: ByteArray) {
            out.writeInt(data.size)
            val body = type.toByteArray(Charsets.US_ASCII) + data
            out.write(body)
            out.writeInt(CRC32().also { it.update(body) }.value.toInt())
        }
        val out = ByteArrayOutputStream()
        val s = DataOutputStream(out)
        s.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        val header = ByteArrayOutputStream().also {
            DataOutputStream(it).apply { writeInt(p.width); writeInt(p.height); writeByte(8); writeByte(2); writeByte(0); writeByte(0); writeByte(0) }
        }.toByteArray()
        chunk(s, "IHDR", header)
        val raw = ByteArray(p.height * (1 + p.width * 3))
        var i = 0
        for (y in 0 until p.height) {
            raw[i++] = 0
            for (x in 0 until p.width) {
                val c = p.get(x, y)
                raw[i++] = (c shr 16).toByte(); raw[i++] = (c shr 8).toByte(); raw[i++] = c.toByte()
            }
        }
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val z = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (!deflater.finished()) z.write(buf, 0, deflater.deflate(buf))
        chunk(s, "IDAT", z.toByteArray())
        chunk(s, "IEND", ByteArray(0))
        return out.toByteArray()
    }

    @Test
    fun writesThePicturesWhenAskedTo() {
        val dir = System.getenv("BALL_LINE_PNG_DIR") ?: return
        val out = File(dir).also { it.mkdirs() }
        for (d in listOf(2.75f, 8f)) {
            val label = if (d == 2.75f) "real-2.75x" else "8x"
            val gap = Math.round(6f * d)
            val tile = render(EdgeDock.LEFT, BallEdge.NONE, Back.DARK, d)
            val cols = BallEdge.values().size * 2
            val sheet = Picture(cols * (tile.width + gap) + gap, Back.values().size * (tile.height + gap) + gap)
            sheet.px.fill(0x808080)
            for ((row, back) in Back.values().withIndex()) {
                var col = 0
                for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) for (edge in BallEdge.values()) {
                    val image = render(dock, edge, back, d)
                    for (y in 0 until image.height) for (x in 0 until image.width) {
                        sheet.px[(gap + row * (tile.height + gap) + y) * sheet.width + gap + col * (tile.width + gap) + x] = image.get(x, y)
                    }
                    File(out, "line-${back.file}-${dock.name.lowercase()}-${edge.name.lowercase()}-$label.png").writeBytes(png(image))
                    col++
                }
            }
            File(out, "line-sheet-$label.png").writeBytes(png(sheet))
        }
    }
}
