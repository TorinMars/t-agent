package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.Charset

// Lyrics ("Lyrics" in docs/design/android-music.md): the LRC parser and the decoding of a lyrics file. Chinese lines are written with \u escapes (user content).
class LyricsTest {
    // "ni hao" (hello), "shi jie" (world), "qing tian" (a sunny day: a song title), "gu shi de xiao huang hua" (a lyric line).
    private val niHao = "\u4f60\u597d"
    private val shiJie = "\u4e16\u754c"
    private val qingTian = "\u6674\u5929"
    private val line = "\u6545\u4e8b\u7684\u5c0f\u9ec4\u82b1"

    private fun timed(text: String): List<LyricLine> = (LrcParser.parse(text) as Lyrics.Timed).lines

    @Test
    fun timeTagsInEveryForm() {
        val lines = timed("[00:01]one\n[00:02.5]two\n[00:03.25]three\n[00:04.125]four\n[01:05:50]five\n[100:00.00]late")
        assertEquals(listOf(1000L, 2500L, 3250L, 4125L, 65500L, 6_000_000L), lines.map { it.timeMs })
        assertEquals(listOf("one", "two", "three", "four", "five", "late"), lines.map { it.text })
    }

    @Test
    fun severalTagsOnOneLineAndTheLinesSorted() {
        val lines = timed("[00:30.00][00:10.00]chorus\n[00:20.00]verse")
        assertEquals(listOf(10_000L to "chorus", 20_000L to "verse", 30_000L to "chorus"), lines.map { it.timeMs to it.text })
    }

    @Test
    fun theOffsetTagMovesEveryLine() {
        assertEquals(listOf(500L, 1500L), timed("[offset:+500]\n[00:01.00]a\n[00:02.00]b").map { it.timeMs })
        assertEquals(listOf(1250L), timed("[00:01.00]a\n[offset:-250]").map { it.timeMs })
        assertEquals("never before the start", listOf(0L), timed("[offset:5000]\n[00:01.00]a").map { it.timeMs })
    }

    @Test
    fun metadataWordTimesAndMalformedLines() {
        val lyrics = LrcParser.parse(
            "[ti:$qingTian]\n[ar:Someone]\n[by:x]\n[length: 04:29]\n" +
                "[00:01.00]<00:01.00>$line <00:02.00>end\n" +
                "a line without a time\n" +
                "[xx:yy]broken tag\n" +
                "[00:05.00]\n" +
                "[00:06.00]$niHao\n" +
                "[00:06.00]$shiJie",
        )
        val lines = (lyrics as Lyrics.Timed).lines
        assertEquals("$line end", lines[0].text)
        assertEquals("an empty timed line is a pause", "", lines[1].text)
        assertEquals("the same time: a line and its translation", "$niHao\n$shiJie", lines[2].text)
        assertEquals(3, lines.size)
    }

    @Test
    fun plainTextAndNothing() {
        assertEquals(Lyrics.Plain("$niHao\n\n$shiJie"), LrcParser.parse("\n$niHao\r\n\r\n$shiJie\n\n"))
        assertEquals("tags alone are not lyrics", Lyrics.Plain("words"), LrcParser.parse("[ar:Someone]\n[ti:Title]\nwords"))
        assertEquals(Lyrics.None, LrcParser.parse(""))
        assertEquals(Lyrics.None, LrcParser.parse("[ar:Someone]\n[ti:Title]\n  \n"))
        assertEquals(Lyrics.None, LrcParser.parse("[00:01.00]\n[00:02.00]"))
        assertEquals("a byte order mark inside the text", Lyrics.Plain("a"), LrcParser.parse("﻿a"))
    }

    @Test
    fun theLineAtATime() {
        val lines = timed("[00:01]a\n[00:03]b\n[00:05]c")
        assertEquals(-1, LrcParser.lineAt(lines, 500))
        assertEquals(0, LrcParser.lineAt(lines, 1000))
        assertEquals(1, LrcParser.lineAt(lines, 4999))
        assertEquals(2, LrcParser.lineAt(lines, 99_000))
        assertEquals(-1, LrcParser.lineAt(emptyList(), 0))
    }

    @Test
    fun encodingsAreFoundNotGuessed() {
        val text = "[00:01.00]$niHao $shiJie\n[00:02.00]$line"
        val gbk = text.toByteArray(Charset.forName("GBK"))
        assertEquals(LyricsText.Encoding.GB18030, LyricsText.detect(gbk))
        assertEquals(text, LyricsText.decode(gbk))
        val utf8 = text.toByteArray(Charsets.UTF_8)
        assertEquals(LyricsText.Encoding.UTF8, LyricsText.detect(utf8))
        assertEquals(text, LyricsText.decode(utf8))
        val utf8Bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + utf8
        assertEquals(text, LyricsText.decode(utf8Bom))
        val le = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + text.toByteArray(Charsets.UTF_16LE)
        assertEquals(LyricsText.Encoding.UTF16LE, LyricsText.detect(le))
        assertEquals(text, LyricsText.decode(le))
        val be = byteArrayOf(0xFE.toByte(), 0xFF.toByte()) + text.toByteArray(Charsets.UTF_16BE)
        assertEquals(text, LyricsText.decode(be))
        assertEquals("UTF-16 without a mark, from its zero bytes", text, LyricsText.decode(text.toByteArray(Charsets.UTF_16LE)))
        assertEquals(text, LyricsText.decode(text.toByteArray(Charsets.UTF_16BE)))
        assertEquals("plain ASCII", "[00:01]hello", LyricsText.decode("[00:01]hello".toByteArray()))
        // Bytes that are neither UTF-8 nor GB18030 fall back to Latin-1, which takes any byte.
        val odd = byteArrayOf(0x41, 0xFF.toByte(), 0x42)
        assertEquals(LyricsText.Encoding.LATIN1, LyricsText.detect(odd))
        assertEquals("AÿB", LyricsText.decode(odd))
        // A GBK file parses to the same lyrics as its UTF-8 twin.
        assertEquals(LrcParser.parse(LyricsText.decode(utf8)), LrcParser.parse(LyricsText.decode(gbk)))
    }

    @Test
    fun id3LatinTextMayHoldGbk() {
        assertEquals(qingTian, LyricsText.decodeLatin1Tag(qingTian.toByteArray(Charset.forName("GBK"))))
        assertEquals("plain", LyricsText.decodeLatin1Tag("plain".toByteArray()))
        assertEquals(qingTian, LyricsText.decodeLatin1Tag(qingTian.toByteArray(Charsets.UTF_8)))
        assertEquals("café ", LyricsText.decodeLatin1Tag(byteArrayOf(0x63, 0x61, 0x66, 0xE9.toByte(), 0x20)))
    }

    @Test
    fun lrcFileNames() {
        assertEquals("01 Song.lrc", LyricsText.lrcName("01 Song.mp3"))
        assertTrue(LyricsText.isLrcFor("01 Song.mp3", "01 song.LRC"))
        assertTrue(LyricsText.isLrcFor("$qingTian.flac", "$qingTian.lrc"))
        assertFalse(LyricsText.isLrcFor("01 Song.mp3", "01 Song.txt"))
        assertFalse(LyricsText.isLrcFor("01 Song.mp3", "01 Song 2.lrc"))
        assertEquals("01:02.50", LyricsText.lrcTime(62_500))
    }
}
