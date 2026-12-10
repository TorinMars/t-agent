package local.tagent.android.core

import java.io.ByteArrayOutputStream
import java.util.zip.Inflater

// Lyrics stored inside a song's file ("Lyrics" in docs/design/android-music.md), read by a small parser of our own rather than the player's metadata:
// Media3 1.9.4 gives ID3 USLT and SYLT frames only as undecoded binary frames (Id3Decoder.decodeBinaryFrame), reports metadata only for the song being played,
// and a parser of our own runs for any song and in the JVM tests. What is read:
//   ID3v2.2 / 2.3 / 2.4 at the start of the file (MP3, and FLAC files that carry one): USLT / ULT (unsynchronised lyrics) and SYLT / SLT with millisecond
//   times (synchronised lyrics); unsynchronisation, the extended header, grouping, data length and zlib compression are handled, encrypted frames skipped.
//   FLAC: the VORBIS_COMMENT block. Ogg Vorbis and Ogg Opus: the comment header. Fields LYRICS, UNSYNCEDLYRICS, UNSYNCED LYRICS, SYNCEDLYRICS.
//   MP4 / M4A: moov / udta / meta / ilst / ©lyr.
// Nothing else (WAV and AIFF chunks, APE tags, WMA) is read. Pure: the phone reads the file through a ByteSource over its file descriptor.

/** Random access to a file's bytes (a file descriptor on the phone, an array in the tests). */
interface ByteSource {
    val size: Long

    /** Reads up to [length] bytes at [position] into [buffer]; the count read, or -1 at the end. */
    fun read(position: Long, buffer: ByteArray, offset: Int, length: Int): Int
}

class ArraySource(private val bytes: ByteArray) : ByteSource {
    override val size: Long get() = bytes.size.toLong()
    override fun read(position: Long, buffer: ByteArray, offset: Int, length: Int): Int {
        if (position >= bytes.size) return -1
        val count = minOf(length.toLong(), bytes.size - position).toInt()
        System.arraycopy(bytes, position.toInt(), buffer, offset, count)
        return count
    }
}

object EmbeddedLyrics {
    /** The most bytes one tag, block or box is read into memory for (a tag with a large cover is skipped frame by frame instead). */
    private const val MAX_READ = 24 * 1024 * 1024

    /** The most bytes of one lyrics frame or field. */
    private const val MAX_TEXT = 1024 * 1024

    private val VORBIS_KEYS = listOf("LYRICS", "UNSYNCEDLYRICS", "UNSYNCED LYRICS", "SYNCEDLYRICS", "LYRIC")

    /** The lyrics of a file, or [Lyrics.None]. A damaged or unknown file is [Lyrics.None], never an error. */
    fun read(source: ByteSource): Lyrics = try {
        readOrNull(source) ?: Lyrics.None
    } catch (e: Exception) {
        Lyrics.None
    }

    private fun readOrNull(source: ByteSource): Lyrics? {
        val head = bytes(source, 0, 12) ?: return null
        var start = 0L
        if (head.size >= 10 && head[0] == 'I'.code.toByte() && head[1] == 'D'.code.toByte() && head[2] == '3'.code.toByte()) {
            val found = id3(source)
            if (found != null && found != Lyrics.None) return found
            start = 10 + syncsafe(head, 6) + if (head[5].toInt() and 0x10 != 0) 10 else 0
        }
        val magic = bytes(source, start, 12) ?: return null
        return when {
            ascii(magic, 0, 4) == "fLaC" -> flac(source, start + 4)
            ascii(magic, 0, 4) == "OggS" -> ogg(source, start)
            magic.size >= 8 && ascii(magic, 4, 4) == "ftyp" -> mp4(source)
            else -> null
        }
    }

    // ---- ID3v2 ----

    private fun id3(source: ByteSource): Lyrics? {
        val header = bytes(source, 0, 10) ?: return null
        val major = header[3].toInt()
        if (major !in 2..4) return null
        val flags = header[5].toInt() and 0xFF
        val size = syncsafe(header, 6)
        if (size <= 0) return null
        if (major == 2 && flags and 0x40 != 0) return null // ID3v2.2 compression: no defined scheme
        val unsyncAll = flags and 0x80 != 0 && major < 4
        // A whole-tag unsynchronisation (v2.2, v2.3) changes every offset: such a tag is read whole and decoded first; others are walked frame by frame.
        val tag: ByteSource
        var position: Long
        val end: Long
        if (unsyncAll) {
            if (size > MAX_READ) return null
            val raw = bytes(source, 10, size.toInt()) ?: return null
            tag = ArraySource(resync(raw))
            position = 0
            end = tag.size
        } else {
            tag = source
            position = 10
            end = minOf(10L + size, source.size)
        }
        if (flags and 0x40 != 0 && major >= 3) {
            val ext = bytes(tag, position, 4) ?: return null
            position += if (major == 4) syncsafe(ext, 0) else int32(ext, 0) + 4
        }
        val idLength = if (major == 2) 3 else 4
        val headerLength = if (major == 2) 6 else 10
        var plain: String? = null
        var timed: Lyrics? = null
        while (position + headerLength <= end) {
            val frame = bytes(tag, position, headerLength) ?: break
            val id = ascii(frame, 0, idLength)
            if (!id.all { it in 'A'..'Z' || it in '0'..'9' }) break // padding
            val frameSize: Long = when (major) {
                2 -> ((frame[3].toInt() and 0xFF) shl 16 or ((frame[4].toInt() and 0xFF) shl 8) or (frame[5].toInt() and 0xFF)).toLong()
                3 -> int32(frame, 4)
                else -> if ((4..7).any { frame[it].toInt() and 0x80 != 0 }) int32(frame, 4) else syncsafe(frame, 4)
            }
            val bodyStart = position + headerLength
            if (frameSize <= 0 || bodyStart + frameSize > end) break
            val wanted = id == "USLT" || id == "ULT" || id == "SYLT" || id == "SLT"
            if (wanted && frameSize <= MAX_TEXT) {
                val formatFlags = if (major == 2) 0 else frame[9].toInt() and 0xFF
                val body = bytes(tag, bodyStart, frameSize.toInt())?.let { frameBody(it, major, formatFlags) }
                if (body != null) {
                    if (id == "USLT" || id == "ULT") {
                        if (plain.isNullOrBlank()) plain = uslt(body)
                    } else if (timed == null) {
                        timed = sylt(body)
                    }
                }
            }
            position = bodyStart + frameSize
        }
        timed?.let { if (it != Lyrics.None) return it }
        // USLT text is often a whole LRC file: the parser makes it timed when it has time tags.
        return plain?.let { LrcParser.parse(it) }
    }

    /** A frame's body without its format: grouping byte, data length, per-frame unsynchronisation (v2.4), zlib compression. Null for an encrypted frame. */
    private fun frameBody(raw: ByteArray, major: Int, flags: Int): ByteArray? {
        var body = raw
        if (major == 3) {
            if (flags and 0x40 != 0) return null
            var skip = 0
            if (flags and 0x80 != 0) skip += 4
            if (flags and 0x20 != 0) skip += 1
            body = body.copyOfRange(minOf(skip, body.size), body.size)
            if (flags and 0x80 != 0) body = inflate(body) ?: return null
        } else if (major == 4) {
            if (flags and 0x04 != 0) return null
            var skip = 0
            if (flags and 0x40 != 0) skip += 1
            if (flags and 0x01 != 0) skip += 4
            body = body.copyOfRange(minOf(skip, body.size), body.size)
            if (flags and 0x02 != 0) body = resync(body)
            if (flags and 0x08 != 0) body = inflate(body) ?: return null
        }
        return body
    }

    private fun uslt(body: ByteArray): String? {
        if (body.size < 4) return null
        val encoding = body[0].toInt()
        val descriptorEnd = terminator(body, 4, encoding)
        val textStart = descriptorEnd + terminatorLength(encoding)
        if (textStart > body.size) return null
        return text(body.copyOfRange(textStart, body.size), encoding).trim().ifEmpty { null }
    }

    private fun sylt(body: ByteArray): Lyrics? {
        if (body.size < 6) return null
        val encoding = body[0].toInt()
        val timeFormat = body[4].toInt()
        if (timeFormat != 2) return null // 1 counts MPEG frames, which needs the stream; only milliseconds are used
        var position = terminator(body, 6, encoding) + terminatorLength(encoding)
        val lines = ArrayList<LyricLine>()
        while (position < body.size) {
            val end = terminator(body, position, encoding)
            val after = end + terminatorLength(encoding)
            if (after + 4 > body.size) break
            val line = text(body.copyOfRange(position, end), encoding)
            val time = int32(body, after)
            lines.add(LyricLine(time, line))
            position = after + 4
        }
        if (lines.isEmpty()) return null
        return LrcParser.fromLines(lines)
    }

    /** The index of the terminator of a text that starts at [start] (the end of the array when there is none). */
    private fun terminator(body: ByteArray, start: Int, encoding: Int): Int {
        if (encoding == 1 || encoding == 2) {
            var i = start
            while (i + 1 < body.size) {
                if (body[i] == 0.toByte() && body[i + 1] == 0.toByte()) return i
                i += 2
            }
            return body.size
        }
        var i = start
        while (i < body.size) {
            if (body[i] == 0.toByte()) return i
            i++
        }
        return body.size
    }

    private fun terminatorLength(encoding: Int) = if (encoding == 1 || encoding == 2) 2 else 1

    private fun text(bytes: ByteArray, encoding: Int): String {
        val trimmed = trimTerminators(bytes, encoding)
        return when (encoding) {
            1 -> when {
                trimmed.size >= 2 && trimmed[0] == 0xFE.toByte() && trimmed[1] == 0xFF.toByte() -> String(trimmed, 2, trimmed.size - 2, Charsets.UTF_16BE)
                trimmed.size >= 2 && trimmed[0] == 0xFF.toByte() && trimmed[1] == 0xFE.toByte() -> String(trimmed, 2, trimmed.size - 2, Charsets.UTF_16LE)
                else -> String(trimmed, Charsets.UTF_16LE)
            }
            2 -> String(trimmed, Charsets.UTF_16BE)
            3 -> String(trimmed, Charsets.UTF_8)
            else -> LyricsText.decodeLatin1Tag(trimmed)
        }.removePrefix("﻿")
    }

    private fun trimTerminators(bytes: ByteArray, encoding: Int): ByteArray {
        var end = bytes.size
        if (encoding == 1 || encoding == 2) {
            while (end >= 2 && bytes[end - 1] == 0.toByte() && bytes[end - 2] == 0.toByte()) end -= 2
        } else {
            while (end >= 1 && bytes[end - 1] == 0.toByte()) end -= 1
        }
        return if (end == bytes.size) bytes else bytes.copyOf(end)
    }

    /** Undoes ID3's unsynchronisation: every 0xFF 0x00 becomes 0xFF. */
    private fun resync(bytes: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(bytes.size)
        var i = 0
        while (i < bytes.size) {
            out.write(bytes[i].toInt())
            if (bytes[i] == 0xFF.toByte() && i + 1 < bytes.size && bytes[i + 1] == 0.toByte()) i++
            i++
        }
        return out.toByteArray()
    }

    private fun inflate(bytes: ByteArray): ByteArray? {
        val inflater = Inflater()
        return try {
            inflater.setInput(bytes)
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (!inflater.finished()) {
                val count = inflater.inflate(buffer)
                if (count == 0 && (inflater.needsInput() || inflater.needsDictionary())) break
                out.write(buffer, 0, count)
                if (out.size() > MAX_TEXT) return null
            }
            out.toByteArray()
        } catch (e: Exception) {
            null
        } finally {
            inflater.end()
        }
    }

    // ---- FLAC ----

    private fun flac(source: ByteSource, start: Long): Lyrics? {
        var position = start
        while (true) {
            val header = bytes(source, position, 4) ?: return null
            val last = header[0].toInt() and 0x80 != 0
            val type = header[0].toInt() and 0x7F
            val length = ((header[1].toInt() and 0xFF) shl 16) or ((header[2].toInt() and 0xFF) shl 8) or (header[3].toInt() and 0xFF)
            if (type == 4) {
                val block = bytes(source, position + 4, length) ?: return null
                return vorbisComments(block, 0)
            }
            if (type == 127 || last) return null
            position += 4 + length
        }
    }

    /** The lyrics field of a Vorbis comment list that starts at [start] (vendor string, count, then `KEY=value` strings, little-endian lengths). */
    private fun vorbisComments(block: ByteArray, start: Int): Lyrics? {
        var position = start
        if (position + 4 > block.size) return null
        val vendor = int32le(block, position)
        if (vendor > block.size - position - 8) return null
        position += 4 + vendor.toInt()
        val count = int32le(block, position)
        position += 4
        val found = HashMap<String, String>()
        var i = 0L
        while (i < count && position + 4 <= block.size) {
            val length = int32le(block, position)
            position += 4
            if (length > block.size - position) return null
            val entry = String(block, position, length.toInt(), Charsets.UTF_8)
            position += length.toInt()
            val equals = entry.indexOf('=')
            if (equals > 0) {
                val key = entry.substring(0, equals).uppercase()
                if (key in VORBIS_KEYS && !found.containsKey(key)) found[key] = entry.substring(equals + 1)
            }
            i++
        }
        for (key in VORBIS_KEYS) {
            val value = found[key]?.trim()
            if (!value.isNullOrEmpty()) {
                val lyrics = LrcParser.parse(value)
                if (lyrics != Lyrics.None) return lyrics
            }
        }
        return null
    }

    // ---- Ogg (Vorbis, Opus) ----

    private fun ogg(source: ByteSource, start: Long): Lyrics? {
        var position = start
        var serial: Long? = null
        val packet = ByteArrayOutputStream()
        var packets = 0
        var read = 0L
        while (read < MAX_READ) {
            val header = bytes(source, position, 27) ?: return null
            if (ascii(header, 0, 4) != "OggS") return null
            val pageSerial = int32le(header, 14)
            val segments = header[26].toInt() and 0xFF
            val table = bytes(source, position + 27, segments) ?: return null
            val bodyLength = table.sumOf { it.toInt() and 0xFF }
            val body = bytes(source, position + 27 + segments, bodyLength) ?: return null
            position += 27 + segments + bodyLength
            read += 27 + segments + bodyLength
            if (serial == null) serial = pageSerial
            if (pageSerial != serial) continue
            var offset = 0
            for (segment in table) {
                val length = segment.toInt() and 0xFF
                packet.write(body, offset, length)
                offset += length
                if (packet.size() > MAX_READ) return null
                if (length < 255) {
                    packets++
                    if (packets == 2) return oggComment(packet.toByteArray())
                    packet.reset()
                }
            }
        }
        return null
    }

    private fun oggComment(packet: ByteArray): Lyrics? = when {
        packet.size > 7 && packet[0] == 3.toByte() && ascii(packet, 1, 6) == "vorbis" -> vorbisComments(packet, 7)
        packet.size > 8 && ascii(packet, 0, 8) == "OpusTags" -> vorbisComments(packet, 8)
        else -> null
    }

    // ---- MP4 ----

    private fun mp4(source: ByteSource): Lyrics? {
        val moov = findBox(source, 0, source.size, "moov") ?: return null
        val udta = findBox(source, moov.first, moov.second, "udta") ?: return null
        val meta = findBox(source, udta.first, udta.second, "meta") ?: return null
        // "meta" is a full box (four bytes of version and flags) in the ISO form; the QuickTime form starts with its children.
        val metaStart = bytes(source, meta.first + 4, 4)?.let { if (ascii(it, 0, 4) == "hdlr") meta.first else meta.first + 4 } ?: return null
        val ilst = findBox(source, metaStart, meta.second, "ilst") ?: return null
        val lyr = findBox(source, ilst.first, ilst.second, "©lyr") ?: return null
        val data = findBox(source, lyr.first, lyr.second, "data") ?: return null
        val length = data.second - data.first - 8
        if (length <= 0 || length > MAX_TEXT) return null
        val text = bytes(source, data.first + 8, length.toInt()) ?: return null
        return LrcParser.parse(String(text, Charsets.UTF_8))
    }

    /** The content (start, end) of the first box of [type] between [from] and [to]. */
    private fun findBox(source: ByteSource, from: Long, to: Long, type: String): Pair<Long, Long>? {
        var position = from
        while (position + 8 <= to) {
            val header = bytes(source, position, 16) ?: bytes(source, position, 8) ?: return null
            var size = int32(header, 0)
            val name = String(header, 4, 4, Charsets.ISO_8859_1)
            var headerLength = 8L
            if (size == 1L) {
                if (header.size < 16) return null
                size = (int32(header, 8) shl 32) or int32(header, 12)
                headerLength = 16
            } else if (size == 0L) {
                size = to - position
            }
            if (size < headerLength || position + size > to) return null
            if (name == type) return (position + headerLength) to (position + size)
            position += size
        }
        return null
    }

    // ---- Bytes ----

    /** Exactly [length] bytes at [position], or null when the file is shorter. */
    private fun bytes(source: ByteSource, position: Long, length: Int): ByteArray? {
        if (length < 0 || position < 0 || position + length > source.size) return null
        val out = ByteArray(length)
        var done = 0
        while (done < length) {
            val count = source.read(position + done, out, done, length - done)
            if (count <= 0) return null
            done += count
        }
        return out
    }

    private fun ascii(bytes: ByteArray, at: Int, length: Int): String =
        if (at + length > bytes.size) "" else String(bytes, at, length, Charsets.ISO_8859_1)

    private fun syncsafe(bytes: ByteArray, at: Int): Long =
        ((bytes[at].toLong() and 0x7F) shl 21) or ((bytes[at + 1].toLong() and 0x7F) shl 14) or ((bytes[at + 2].toLong() and 0x7F) shl 7) or (bytes[at + 3].toLong() and 0x7F)

    private fun int32(bytes: ByteArray, at: Int): Long =
        ((bytes[at].toLong() and 0xFF) shl 24) or ((bytes[at + 1].toLong() and 0xFF) shl 16) or ((bytes[at + 2].toLong() and 0xFF) shl 8) or (bytes[at + 3].toLong() and 0xFF)

    private fun int32le(bytes: ByteArray, at: Int): Long =
        ((bytes[at + 3].toLong() and 0xFF) shl 24) or ((bytes[at + 2].toLong() and 0xFF) shl 16) or ((bytes[at + 1].toLong() and 0xFF) shl 8) or (bytes[at].toLong() and 0xFF)
}
