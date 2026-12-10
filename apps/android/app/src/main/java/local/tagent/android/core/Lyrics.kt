package local.tagent.android.core

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction

// Lyrics of T-Music ("Lyrics" in docs/design/android-music.md): the LRC format with its time tags, plain text, and the decoding of a lyrics file's bytes
// (UTF-8, UTF-16 with or without a byte order mark, GBK / GB18030). Never fetched from the network: the text comes from the song's own file
// (EmbeddedLyrics.kt) or from a .lrc file beside it (LyricsFinder.kt). Pure.

/** One line of timed lyrics: the time it starts (milliseconds into the song) and its text ("" for an instrumental pause). */
data class LyricLine(val timeMs: Long, val text: String)

sealed class Lyrics {
    /** Lines with times: the current one is highlighted and a tap seeks to it. */
    data class Timed(val lines: List<LyricLine>) : Lyrics()

    /** Text without times: it scrolls freely. */
    data class Plain(val text: String) : Lyrics()

    object None : Lyrics()
}

object LrcParser {
    private val TAG = Regex("^\\[([^\\[\\]]*)]")
    private val TIME = Regex("^\\s*(\\d{1,3}):(\\d{1,2})(?:[.:](\\d{1,3}))?\\s*$")
    private val OFFSET = Regex("^\\s*offset\\s*:\\s*([+-]?\\d{1,7})\\s*$", RegexOption.IGNORE_CASE)
    private val META = Regex("^\\s*[A-Za-z#]+\\s*:.*$")

    /** Word times of the "enhanced" LRC format inside a line: `<00:12.34>`. */
    private val WORD_TIME = Regex("<\\d{1,3}:\\d{1,2}(?:[.:]\\d{1,3})?>")

    /**
     * Lyrics from a text: timed when at least one line has a time tag (`[mm:ss]`, `[mm:ss.x]`, `[mm:ss.xx]`, `[mm:ss.xxx]`, also with ":" before the
     * fraction), else plain text; [Lyrics.None] when nothing is left. A line may carry several time tags (a chorus); `[offset:+/-ms]` moves every line
     * (a positive offset shows the lines earlier, as LRC editors write it); other tags (`[ar:...]`, `[ti:...]`, `[by:...]`) are dropped; untimed lines of a
     * timed file and malformed tags are ignored. Lines with the same time are joined (a line and its translation).
     */
    fun parse(text: String): Lyrics {
        var offset = 0L
        val timed = ArrayList<Pair<Long, String>>()
        val plain = ArrayList<String>()
        var order = 0
        val orderOf = ArrayList<Int>()
        for (raw in text.replace("﻿", "").split(Regex("\r\n|\n|\r"))) {
            var rest = raw
            val times = ArrayList<Long>()
            var onlyTags = false
            var hadTag = false
            while (true) {
                val match = TAG.find(rest.trimStart()) ?: break
                val inside = match.groupValues[1]
                val time = TIME.find(inside)
                val offsetMatch = OFFSET.find(inside)
                when {
                    time != null -> times.add(timeMs(time))
                    offsetMatch != null -> offset = offsetMatch.groupValues[1].toLong()
                    META.matches(inside) -> Unit
                    else -> break
                }
                hadTag = true
                rest = rest.trimStart().substring(match.value.length)
                onlyTags = rest.isBlank()
            }
            val line = WORD_TIME.replace(rest, "").trim()
            if (times.isNotEmpty()) {
                for (time in times) {
                    timed.add(time to line)
                    orderOf.add(order++)
                }
            } else if (!(hadTag && onlyTags)) {
                plain.add(line)
            }
        }
        if (timed.isNotEmpty()) {
            val indexed = timed.mapIndexed { index, pair -> Triple(pair.first, orderOf[index], pair.second) }
                .sortedWith(compareBy<Triple<Long, Int, String>> { it.first }.thenBy { it.second })
            val lines = ArrayList<LyricLine>()
            for ((time, _, line) in indexed) {
                val at = (time - offset).coerceAtLeast(0)
                val last = lines.lastOrNull()
                if (last != null && last.timeMs == at) {
                    lines[lines.size - 1] = when {
                        line.isEmpty() -> last
                        last.text.isEmpty() -> LyricLine(at, line)
                        else -> LyricLine(at, last.text + "\n" + line)
                    }
                } else {
                    lines.add(LyricLine(at, line))
                }
            }
            if (lines.any { it.text.isNotEmpty() }) return Lyrics.Timed(lines)
            return Lyrics.None
        }
        val body = plain.dropWhile { it.isEmpty() }.dropLastWhile { it.isEmpty() }
        return if (body.isEmpty()) Lyrics.None else Lyrics.Plain(body.joinToString("\n"))
    }

    private fun timeMs(match: MatchResult): Long {
        val minutes = match.groupValues[1].toLong()
        val seconds = match.groupValues[2].toLong()
        val fraction = match.groupValues[3]
        val ms = when (fraction.length) {
            0 -> 0L
            1 -> fraction.toLong() * 100
            2 -> fraction.toLong() * 10
            else -> fraction.toLong()
        }
        return minutes * 60_000 + seconds * 1000 + ms
    }

    /** The line that is sung at [positionMs]: the last line that started at or before it, or -1 before the first. */
    fun lineAt(lines: List<LyricLine>, positionMs: Long): Int {
        var low = 0
        var high = lines.size - 1
        var found = -1
        while (low <= high) {
            val mid = (low + high) ushr 1
            if (lines[mid].timeMs <= positionMs) {
                found = mid
                low = mid + 1
            } else {
                high = mid - 1
            }
        }
        return found
    }

    /** Timed lines (from an ID3 SYLT frame) as lyrics, sorted, with lines of the same time joined; [Lyrics.None] when none has text. */
    fun fromLines(lines: List<LyricLine>): Lyrics {
        val text = lines.sortedBy { it.timeMs }.joinToString("\n") { line ->
            "[" + LyricsText.lrcTime(line.timeMs) + "]" + line.text.replace(Regex("[\r\n]+"), " ").trim()
        }
        return parse(text)
    }
}

/** The text of a lyrics file or tag from its bytes, with the encoding found rather than guessed. */
object LyricsText {
    /** The most bytes of a lyrics file that are read (a real one is a few kilobytes). */
    const val MAX_BYTES = 512 * 1024

    enum class Encoding { UTF8, UTF16LE, UTF16BE, GB18030, LATIN1 }

    /**
     * The encoding of [bytes], in this order: a byte order mark (UTF-8, UTF-16 LE, UTF-16 BE); UTF-16 without a mark when one byte of each pair is almost
     * always zero (text that is mostly ASCII, such as the time tags); valid UTF-8 (strict: a GBK file is practically never valid UTF-8, since GBK's lead bytes
     * 0x81-0xFE are followed by bytes that break UTF-8's continuation rules); valid GB18030 (strict, the superset of GBK and GB2312, common for Chinese lyrics);
     * else Latin-1, which accepts any bytes.
     */
    fun detect(bytes: ByteArray): Encoding {
        if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) return Encoding.UTF8
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) return Encoding.UTF16LE
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) return Encoding.UTF16BE
        utf16WithoutMark(bytes)?.let { return it }
        if (decodes(bytes, Charsets.UTF_8)) return Encoding.UTF8
        val gb = gb18030()
        if (gb != null && decodes(bytes, gb)) return Encoding.GB18030
        return Encoding.LATIN1
    }

    /** The text of [bytes] in the encoding [detect] finds, without its byte order mark. */
    fun decode(bytes: ByteArray): String = decode(bytes, detect(bytes))

    fun decode(bytes: ByteArray, encoding: Encoding): String {
        val text = when (encoding) {
            Encoding.UTF8 -> String(bytes, Charsets.UTF_8)
            Encoding.UTF16LE -> String(bytes, Charsets.UTF_16LE)
            Encoding.UTF16BE -> String(bytes, Charsets.UTF_16BE)
            Encoding.GB18030 -> String(bytes, gb18030() ?: Charsets.ISO_8859_1)
            Encoding.LATIN1 -> String(bytes, Charsets.ISO_8859_1)
        }
        return text.removePrefix("﻿")
    }

    /**
     * An ID3 text in its "ISO-8859-1" encoding (0): many Chinese files carry GBK bytes there. Pure ASCII and text that is not valid GB18030 stay Latin-1; valid
     * UTF-8 with bytes above 127 is UTF-8 (some taggers write that too); else GB18030.
     */
    fun decodeLatin1Tag(bytes: ByteArray): String {
        if (bytes.all { it >= 0 }) return String(bytes, Charsets.ISO_8859_1)
        if (decodes(bytes, Charsets.UTF_8)) return String(bytes, Charsets.UTF_8)
        val gb = gb18030()
        if (gb != null && decodes(bytes, gb)) return String(bytes, gb)
        return String(bytes, Charsets.ISO_8859_1)
    }

    private fun utf16WithoutMark(bytes: ByteArray): Encoding? {
        val pairs = minOf(bytes.size, 4096) / 2
        if (pairs < 4) return null
        var evenZero = 0
        var oddZero = 0
        for (i in 0 until pairs) {
            if (bytes[2 * i] == 0.toByte()) evenZero++
            if (bytes[2 * i + 1] == 0.toByte()) oddZero++
        }
        return when {
            oddZero * 10 >= pairs * 4 && evenZero * 20 < pairs -> Encoding.UTF16LE
            evenZero * 10 >= pairs * 4 && oddZero * 20 < pairs -> Encoding.UTF16BE
            else -> null
        }
    }

    private fun decodes(bytes: ByteArray, charset: Charset): Boolean = try {
        charset.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
        true
    } catch (e: CharacterCodingException) {
        false
    }

    private fun gb18030(): Charset? = try {
        Charset.forName("GB18030")
    } catch (e: Exception) {
        try {
            Charset.forName("GBK")
        } catch (e2: Exception) {
            null
        }
    }

    /** A time as an LRC tag's inside: `01:02.50`. */
    fun lrcTime(ms: Long): String {
        val total = ms.coerceAtLeast(0)
        val minutes = total / 60_000
        val seconds = (total % 60_000) / 1000
        val hundredths = (total % 1000) / 10
        return String.format(java.util.Locale.ROOT, "%02d:%02d.%02d", minutes, seconds, hundredths)
    }

    /**
     * The names a lyrics file beside the song may have: the song's file name with the extension `.lrc` (any case). [candidate] matches when its name without
     * the extension equals the song's without its own (case-insensitive) and its extension is lrc.
     */
    fun isLrcFor(songFileName: String, candidate: String): Boolean {
        val base = songFileName.substringBeforeLast('.', songFileName)
        if (!candidate.endsWith(".lrc", ignoreCase = true)) return false
        return candidate.substring(0, candidate.length - 4).equals(base, ignoreCase = true)
    }

    /** The exact name to try first: `<song base name>.lrc`. */
    fun lrcName(songFileName: String): String = songFileName.substringBeforeLast('.', songFileName) + ".lrc"
}
