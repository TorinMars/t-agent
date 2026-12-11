package local.tagent.android.core

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.util.zip.CRC32
import java.util.zip.Deflater

/**
 * What the render tests of the floating ball's look share (LineRenderTest, BallRenderTest): a pixel picture of opaque pixels with alpha blending, a coverage
 * sampler (4 x 4 samples a pixel, no AWT: the unit tests' classpath has none), the three backgrounds the pictures are checked and written on, the colours of
 * res/values/colors.xml and a PNG writer. The same numbers as BallView draws with, so the pictures are checked pixel by pixel; they are not device screenshots.
 */
internal object RenderSupport {
    enum class Back(val file: String) { DARK("dark"), WHITE("white"), PHOTO("photo") }

    /** A picture of opaque pixels, 0xRRGGBB. */
    class Picture(val width: Int, val height: Int) {
        val px = IntArray(width * height)
        fun get(x: Int, y: Int) = px[y * width + x]
        fun blend(x: Int, y: Int, rgb: Int, alpha: Double) {
            if (alpha <= 0.0) return
            px[y * width + x] = mix(px[y * width + x], rgb, alpha)
        }
    }

    /** [over] with [rgb] on top at [alpha]. */
    fun mix(over: Int, rgb: Int, alpha: Double): Int {
        fun channel(shift: Int) = Math.round(((rgb shr shift) and 0xFF) * alpha + ((over shr shift) and 0xFF) * (1.0 - alpha)).toInt()
        return (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
    }

    /** The colour [name] of res/values/colors.xml (run from the app module's folder, as the unit tests are). */
    fun colour(name: String): Int {
        val colors = File("src/main/res/values/colors.xml").readText()
        return Regex("""<color name="$name">#([0-9A-Fa-f]{6})</color>""").find(colors)!!.groupValues[1].toInt(16)
    }

    fun background(back: Back, w: Int, h: Int): Picture {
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

    /** Whether (x, y) is inside the rounded rectangle [l, r) x [t, b) with corner radius [rad]. */
    fun inside(x: Double, y: Double, l: Double, t: Double, r: Double, b: Double, rad: Double): Boolean {
        if (x < l || x >= r || y < t || y >= b) return false
        val cx = x.coerceIn(l + rad, r - rad)
        val cy = y.coerceIn(t + rad, b - rad)
        return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= rad * rad
    }

    /** The share of the pixel (px, py) that [shape] covers, from 4 x 4 samples. */
    fun coverage(px: Int, py: Int, shape: (Double, Double) -> Boolean): Double {
        var n = 0
        for (i in 0 until 4) for (j in 0 until 4) if (shape(px + (i + 0.5) / 4.0, py + (j + 0.5) / 4.0)) n++
        return n / 16.0
    }

    fun luma(c: Int) = 0.299 * ((c shr 16) and 0xFF) + 0.587 * ((c shr 8) and 0xFF) + 0.114 * (c and 0xFF)

    fun close(a: Int, b: Int, tolerance: Int): Boolean =
        Math.abs(((a shr 16) and 0xFF) - ((b shr 16) and 0xFF)) <= tolerance && Math.abs(((a shr 8) and 0xFF) - ((b shr 8) and 0xFF)) <= tolerance &&
            Math.abs((a and 0xFF) - (b and 0xFF)) <= tolerance

    fun png(p: Picture): ByteArray {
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

    /** Lays [tiles] (same size) out in a grid of [columns] on grey with a [gap] px margin; the tile at index i goes to column i % columns. */
    fun sheet(tiles: List<Picture>, columns: Int, gap: Int): Picture {
        val tw = tiles.first().width
        val th = tiles.first().height
        val rows = (tiles.size + columns - 1) / columns
        val sheet = Picture(columns * (tw + gap) + gap, rows * (th + gap) + gap)
        sheet.px.fill(0x808080)
        for ((i, tile) in tiles.withIndex()) {
            val col = i % columns
            val row = i / columns
            for (y in 0 until th) for (x in 0 until tw) sheet.px[(gap + row * (th + gap) + y) * sheet.width + gap + col * (tw + gap) + x] = tile.get(x, y)
        }
        return sheet
    }
}
