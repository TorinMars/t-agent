package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.charset.Charset
import java.util.zip.Deflater

// Lyrics inside a song's file ("Lyrics" in docs/design/android-music.md): ID3v2 USLT and SYLT, FLAC and Ogg Vorbis comments, MP4 (c)lyr. The files are a few
// bytes built here, never real music.
class EmbeddedLyricsTest {
    private val niHao = "\u4f60\u597d"
    private val qingTian = "\u6674\u5929"

    private fun read(bytes: ByteArray) = EmbeddedLyrics.read(ArraySource(bytes))

    private fun bytes(vararg parts: Any): ByteArray {
        val out = ByteArrayOutputStream()
        for (part in parts) when (part) {
            is ByteArray -> out.write(part)
            is String -> out.write(part.toByteArray(Charsets.ISO_8859_1))
            is Int -> out.write(part)
            else -> error("part")
        }
        return out.toByteArray()
    }

    private fun be32(value: Int) = byteArrayOf((value ushr 24).toByte(), (value ushr 16).toByte(), (value ushr 8).toByte(), value.toByte())
    private fun le32(value: Int) = byteArrayOf(value.toByte(), (value ushr 8).toByte(), (value ushr 16).toByte(), (value ushr 24).toByte())
    private fun syncsafe(value: Int) = byteArrayOf((value ushr 21 and 0x7F).toByte(), (value ushr 14 and 0x7F).toByte(), (value ushr 7 and 0x7F).toByte(), (value and 0x7F).toByte())

    /** An ID3v2 tag of [major] with [frames], followed by a few bytes of "audio". */
    private fun id3(major: Int, frames: ByteArray, flags: Int = 0): ByteArray =
        bytes("ID3", major, 0, flags, syncsafe(frames.size), frames, byteArrayOf(0xFF.toByte(), 0xFB.toByte(), 0x90.toByte(), 0x00))

    private fun frame23(id: String, body: ByteArray, flags: Int = 0) = bytes(id, be32(body.size), 0, flags, body)
    private fun frame24(id: String, body: ByteArray, flags: Int = 0) = bytes(id, syncsafe(body.size), 0, flags, body)

    private fun uslt(encoding: Int, text: ByteArray, descriptor: ByteArray = byteArrayOf(0)) = bytes(encoding, "eng", descriptor, text)

    @Test
    fun id3v23UnsynchronisedLyricsInUtf16() {
        val text = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + "$niHao\nline two".toByteArray(Charsets.UTF_16LE)
        val frames = frame23("TIT2", bytes(0, "Title")) + frame23("USLT", uslt(1, text, byteArrayOf(0, 0)))
        assertEquals(Lyrics.Plain("$niHao\nline two"), read(id3(3, frames)))
    }

    @Test
    fun id3v24LyricsHoldingAnLrcBecomeTimed() {
        val frames = frame24("USLT", uslt(3, "[00:01.00]$qingTian\n[00:02.00]two".toByteArray(Charsets.UTF_8)))
        val lyrics = read(id3(4, bytes(frames, ByteArray(64)))) as Lyrics.Timed
        assertEquals(listOf(1000L to qingTian, 2000L to "two"), lyrics.lines.map { it.timeMs to it.text })
    }

    @Test
    fun gbkInALatinFrameAndAV22Tag() {
        val frames = frame23("USLT", uslt(0, "[00:03.00]$niHao".toByteArray(Charset.forName("GBK"))))
        assertEquals(listOf(LyricLine(3000, niHao)), (read(id3(3, frames)) as Lyrics.Timed).lines)
        val body = uslt(0, "old tag".toByteArray())
        val v22 = bytes("ULT", (body.size ushr 16) and 0xFF, (body.size ushr 8) and 0xFF, body.size and 0xFF, body)
        assertEquals(Lyrics.Plain("old tag"), read(id3(2, v22)))
    }

    @Test
    fun synchronisedLyricsWithMilliseconds() {
        val sylt = bytes(3, "eng", 2, 1, 0, "first", 0, be32(1500), "second", 0, be32(4000))
        val lyrics = read(id3(3, frame23("SYLT", sylt))) as Lyrics.Timed
        assertEquals(listOf(1500L to "first", 4000L to "second"), lyrics.lines.map { it.timeMs to it.text })
        val frames = bytes(3, "eng", 1, 1, 0, "frame based", 0, be32(10))
        assertEquals("MPEG frame times are not used", Lyrics.None, read(id3(3, frame23("SYLT", frames))))
    }

    @Test
    fun unsynchronisationAndCompression() {
        // A whole-tag unsynchronisation (v2.3): every 0xFF is followed by an added 0x00 in the stored tag.
        val plain = frame23("USLT", uslt(0, byteArrayOf(0x41, 0xFF.toByte(), 0x42)))
        val stored = ByteArrayOutputStream()
        for (b in plain) {
            stored.write(b.toInt())
            if (b == 0xFF.toByte()) stored.write(0)
        }
        assertEquals(Lyrics.Plain("AÿB"), read(id3(3, stored.toByteArray(), flags = 0x80)))
        // A zlib-compressed v2.4 frame with a data length indicator.
        val raw = uslt(3, "packed words".toByteArray())
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val packed = ByteArray(256)
        val packedLength = deflater.deflate(packed)
        val body = bytes(syncsafe(raw.size), packed.copyOf(packedLength))
        assertEquals(Lyrics.Plain("packed words"), read(id3(4, frame24("USLT", body, flags = 0x08 or 0x01))))
        // An encrypted frame is skipped.
        assertEquals(Lyrics.None, read(id3(4, frame24("USLT", uslt(3, "secret".toByteArray()), flags = 0x04))))
    }

    /** A Vorbis comment list (vendor, count, KEY=value). */
    private fun comments(vararg entries: String): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(le32(6))
        out.write("vendor".toByteArray())
        out.write(le32(entries.size))
        for (entry in entries) {
            val data = entry.toByteArray(Charsets.UTF_8)
            out.write(le32(data.size))
            out.write(data)
        }
        return out.toByteArray()
    }

    @Test
    fun flacVorbisComments() {
        val streamInfo = bytes(0x00, 0, 0, 34, ByteArray(34))
        val block = comments("TITLE=$qingTian", "unsyncedlyrics=[00:01.00]$niHao")
        val file = bytes("fLaC", streamInfo, 0x84, (block.size ushr 16) and 0xFF, (block.size ushr 8) and 0xFF, block.size and 0xFF, block, ByteArray(16))
        assertEquals(listOf(LyricLine(1000, niHao)), (read(file) as Lyrics.Timed).lines)
        val noLyrics = comments("TITLE=x")
        val file2 = bytes("fLaC", 0x84, 0, 0, noLyrics.size, noLyrics)
        assertEquals(Lyrics.None, read(file2))
        // A FLAC file that starts with an ID3 tag without lyrics.
        assertEquals(listOf(LyricLine(1000, niHao)), (read(id3(3, frame23("TIT2", bytes(0, "T"))).dropLast(4).toByteArray() + file) as Lyrics.Timed).lines)
    }

    /** Ogg pages of one stream carrying [packets]; each page holds at most [perPage] segments, so a long packet spans pages. */
    private fun ogg(packets: List<ByteArray>, perPage: Int = 4): ByteArray {
        val segments = ArrayList<ByteArray>()
        for (packet in packets) {
            var at = 0
            while (true) {
                val length = minOf(255, packet.size - at)
                segments.add(packet.copyOfRange(at, at + length))
                at += length
                if (length < 255) break
            }
        }
        val out = ByteArrayOutputStream()
        var sequence = 0
        for (page in segments.chunked(perPage)) {
            out.write(bytes("OggS", 0, 0, ByteArray(8), le32(77), le32(sequence++), ByteArray(4), page.size))
            for (segment in page) out.write(segment.size)
            for (segment in page) out.write(segment)
        }
        return out.toByteArray()
    }

    @Test
    fun oggVorbisAndOpusComments() {
        val longLyrics = (1..40).joinToString("\n") { "line $it of the song" }
        val vorbis = ogg(listOf(bytes(1, "vorbis", ByteArray(23)), bytes(3, "vorbis", comments("LYRICS=$longLyrics"), 1), bytes(5, "vorbis", ByteArray(10))), perPage = 2)
        assertEquals(Lyrics.Plain(longLyrics), read(vorbis))
        val opus = ogg(listOf(bytes("OpusHead", ByteArray(11)), bytes("OpusTags", comments("LYRICS=$niHao"))))
        assertEquals(Lyrics.Plain(niHao), read(opus))
    }

    private fun box(type: String, vararg content: ByteArray): ByteArray {
        val body = content.fold(ByteArray(0)) { acc, part -> acc + part }
        return be32(8 + body.size) + type.toByteArray(Charsets.ISO_8859_1) + body
    }

    @Test
    fun mp4Lyrics() {
        val data = box("data", be32(1), be32(0), "[00:02.00]$qingTian".toByteArray(Charsets.UTF_8))
        val ilst = box("ilst", box("©nam", box("data", be32(1), be32(0), "T".toByteArray())), box("©lyr", data))
        val meta = box("meta", be32(0), box("hdlr", ByteArray(25)), ilst)
        val file = box("ftyp", "M4A ".toByteArray(), be32(0)) + box("mdat", ByteArray(100)) + box("moov", box("mvhd", ByteArray(20)), box("udta", meta))
        assertEquals(listOf(LyricLine(2000, qingTian)), (read(file) as Lyrics.Timed).lines)
        val quickTime = box("ftyp", "M4A ".toByteArray(), be32(0)) + box("moov", box("udta", box("meta", box("hdlr", ByteArray(25)), ilst)))
        assertEquals("the QuickTime form of meta (no version field)", listOf(LyricLine(2000, qingTian)), (read(quickTime) as Lyrics.Timed).lines)
    }

    @Test
    fun damagedAndUnknownFilesHaveNoLyrics() {
        assertEquals(Lyrics.None, read(ByteArray(0)))
        assertEquals(Lyrics.None, read("RIFF....WAVEfmt ".toByteArray()))
        assertEquals(Lyrics.None, read(ByteArray(4096) { it.toByte() }))
        val frames = frame23("USLT", uslt(3, "words".toByteArray()))
        val tag = id3(3, frames)
        assertEquals("a tag cut short", Lyrics.None, read(tag.copyOf(14)))
        val lying = bytes("ID3", 3, 0, 0, syncsafe(9999), frame23("USLT", uslt(3, "x".toByteArray())))
        assertEquals("a tag whose size runs past the file still reads what is there", Lyrics.Plain("x"), read(lying))
        assertEquals(Lyrics.None, read(bytes("fLaC", 0x84, 0x7F, 0, 0, "x")))
        assertEquals(Lyrics.None, read(bytes("OggS", ByteArray(40))))
        assertEquals(Lyrics.None, read(box("ftyp", "M4A ".toByteArray()) + be32(9999) + "moov".toByteArray()))
    }
}
