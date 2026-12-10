package local.tagent.android.core

import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest

/** The delta cannot be used (an unexpected layout, a server without Range, nothing to reuse): the caller downloads the whole file instead. */
class DeltaRefused(reason: String) : Exception(reason)

/** One entry of a zip's central directory. `name` is its bytes as stored. */
class ZipEntryInfo(val name: ByteArray, val flags: Int, val method: Int, val crc: Long, val compressedSize: Long, val size: Long, val offset: Long) {
    /** Name, CRC-32, compressed and uncompressed size and method: two entries with the same key hold the same data. */
    val key: String = name.joinToString("") { "%02x".format(it) } + ":$crc:$compressedSize:$size:$method"
    val nameText: String get() = String(name, Charsets.UTF_8)
}

/** The end record: where the central directory starts, its length and its entry count. */
data class ZipEnd(val cdOffset: Long, val cdSize: Int, val count: Int)

/** A span [start, end) of the new file: the same bytes at `from` of the old file when `from` >= 0, else fetched. */
data class Segment(val start: Long, val end: Long, val from: Long = -1) {
    val reused: Boolean get() = from >= 0
}

/** The plan of a delta: the segments of the new file in order, and the names of the reused entries. */
class DeltaPlan(val segments: List<Segment>, val size: Long, val entries: List<String>) {
    /** The bytes the plan fetches from byte `have` of the new file on. */
    fun fetchFrom(have: Long): Long = segments.filter { !it.reused }.sumOf { maxOf(0L, it.end - maxOf(it.start, have)) }
    val fetch: Long get() = fetchFrom(0)
}

/** Bytes [start, end) of a file, exactly those (or it throws: DeltaRefused for a wrong answer, IOException for a break). */
fun interface ByteRanges {
    fun read(start: Long, end: Long): ByteArray
}

/**
 * Updates that fetch only what changed ("Delta updates" in docs/design/android-app-delta.md), the pure part. An APK is a zip: the new APK is rebuilt byte
 * for byte from the installed one plus the changed parts. Its end record and central directory are read by Range; each large entry whose name, CRC-32,
 * sizes and method equal an entry of the installed APK takes its compressed bytes from there; everything else (local headers with their alignment, the
 * other entries, the APK Signing Block, the central directory, the end record) is fetched. The engine does the same against GitHub
 * (services/apk-delta.js); the rules here are the same.
 */
object ApkDelta {
    private const val EOCD_SIG = 0x06054b50L
    private const val ZIP64_LOCATOR_SIG = 0x07064b50L
    private const val CENTRAL_SIG = 0x02014b50L
    private const val LOCAL_SIG = 0x04034b50L
    private const val EOCD_SIZE = 22
    private const val LOCAL_SIZE = 30
    private const val CENTRAL_SIZE = 46

    /** The end record is in the last 22 + 65535 bytes. */
    const val TAIL_BYTES = EOCD_SIZE + 0xffff

    /** A central directory larger than this is not an APK of this app (v2.240.0: 1,100 entries in 72 KB). */
    const val MAX_CENTRAL_BYTES = 4 * 1024 * 1024

    /** Only entries at least this large are taken from the installed app (the VPN core, resources.arsc). */
    const val MIN_REUSE_BYTES = 256L * 1024

    private fun u16(bytes: ByteArray, at: Int): Int = (bytes[at].toInt() and 0xff) or ((bytes[at + 1].toInt() and 0xff) shl 8)
    private fun u32(bytes: ByteArray, at: Int): Long = u16(bytes, at).toLong() or (u16(bytes, at + 2).toLong() shl 16)

    /** The end record in `tail` (the last bytes of a file of `size` bytes, from `tailStart`). Refused: none, zip64, several disks, a directory too large or not right before it. */
    fun readEnd(tail: ByteArray, tailStart: Long, size: Long): ZipEnd {
        if (tailStart < 0 || tailStart + tail.size != size) throw DeltaRefused("the tail is not the end of the file")
        var at = -1
        for (index in tail.size - EOCD_SIZE downTo 0) {
            if (u32(tail, index) == EOCD_SIG && u16(tail, index + 20) == tail.size - index - EOCD_SIZE) { at = index; break }
        }
        if (at < 0) throw DeltaRefused("no end of central directory")
        val count = u16(tail, at + 10)
        val cdSize = u32(tail, at + 12)
        val cdOffset = u32(tail, at + 16)
        if (count == 0xffff || cdSize == 0xffffffffL || cdOffset == 0xffffffffL) throw DeltaRefused("zip64")
        if (at >= 20 && u32(tail, at - 20) == ZIP64_LOCATOR_SIG) throw DeltaRefused("zip64")
        if (u16(tail, at + 4) != 0 || u16(tail, at + 6) != 0 || u16(tail, at + 8) != count) throw DeltaRefused("more than one disk")
        if (cdSize > MAX_CENTRAL_BYTES || count == 0) throw DeltaRefused("central directory size")
        if (cdOffset + cdSize != tailStart + at) throw DeltaRefused("the central directory does not end at the end record")
        return ZipEnd(cdOffset, cdSize.toInt(), count)
    }

    /** The entries of a central directory; every entry must lie before it. Zip64 and encrypted entries are refused. */
    fun readCentral(cd: ByteArray, end: ZipEnd): List<ZipEntryInfo> {
        if (cd.size != end.cdSize) throw DeltaRefused("central directory length")
        val entries = ArrayList<ZipEntryInfo>(end.count)
        var at = 0
        repeat(end.count) {
            if (at + CENTRAL_SIZE > cd.size || u32(cd, at) != CENTRAL_SIG) throw DeltaRefused("central directory entry")
            val flags = u16(cd, at + 8)
            val method = u16(cd, at + 10)
            val crc = u32(cd, at + 16)
            val compressed = u32(cd, at + 20)
            val size = u32(cd, at + 24)
            val nameLength = u16(cd, at + 28)
            val next = at + CENTRAL_SIZE + nameLength + u16(cd, at + 30) + u16(cd, at + 32)
            val disk = u16(cd, at + 34)
            val offset = u32(cd, at + 42)
            if (next > cd.size) throw DeltaRefused("central directory entry length")
            if (compressed == 0xffffffffL || size == 0xffffffffL || offset == 0xffffffffL || disk == 0xffff) throw DeltaRefused("zip64")
            if (flags and 1 != 0) throw DeltaRefused("encrypted entry")
            if (disk != 0) throw DeltaRefused("more than one disk")
            if (offset + LOCAL_SIZE + nameLength + compressed > end.cdOffset) throw DeltaRefused("entry outside the file")
            entries.add(ZipEntryInfo(cd.copyOfRange(at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength), flags, method, crc, compressed, size, offset))
            at = next
        }
        if (at != cd.size) throw DeltaRefused("central directory length")
        return entries
    }

    /** The number of bytes of `entry`'s local header that are read to find its data: the fixed part and the name. */
    fun headerLength(entry: ZipEntryInfo): Int = LOCAL_SIZE + entry.name.size

    /** Where `entry`'s data starts, from its local header. It must name the same entry with the same method, CRC and size, without a data descriptor. */
    fun dataStart(header: ByteArray, entry: ZipEntryInfo): Long {
        if (header.size < LOCAL_SIZE + entry.name.size) throw DeltaRefused("local header length")
        if (u32(header, 0) != LOCAL_SIG) throw DeltaRefused("local header signature")
        val nameLength = u16(header, 26)
        val extraLength = u16(header, 28)
        if (nameLength != entry.name.size || !header.copyOfRange(LOCAL_SIZE, LOCAL_SIZE + nameLength).contentEquals(entry.name)) throw DeltaRefused("local header name")
        if (u16(header, 8) != entry.method) throw DeltaRefused("local header method")
        if (u16(header, 6) and 8 != 0) throw DeltaRefused("data descriptor")
        if (u32(header, 14) != entry.crc || u32(header, 18) != entry.compressedSize) throw DeltaRefused("local header sizes")
        return entry.offset + LOCAL_SIZE + nameLength + extraLength
    }

    /**
     * The entries of the new file that can come from the old one: the same key, at least `minBytes` compressed, no data descriptor on either side, and a
     * name that appears once in the old file.
     */
    fun match(next: List<ZipEntryInfo>, old: List<ZipEntryInfo>, minBytes: Long = MIN_REUSE_BYTES): List<Pair<ZipEntryInfo, ZipEntryInfo>> {
        val names = old.groupingBy { it.name.contentHashCode() to it.nameText }.eachCount()
        val byKey = old.filter { names[it.name.contentHashCode() to it.nameText] == 1 }.associateBy { it.key }
        val seen = HashSet<String>()
        return next.mapNotNull { entry ->
            val found = byKey[entry.key] ?: return@mapNotNull null
            if (entry.compressedSize < minBytes || entry.flags and 8 != 0 || found.flags and 8 != 0 || !seen.add(entry.key)) null else entry to found
        }
    }

    /** One reused span of entry data: `length` bytes at `start` of the new file, at `from` of the old one. */
    data class Reuse(val start: Long, val length: Long, val from: Long)

    /** The segments of the new file in order: the reused spans (no overlap, before the central directory) and the fetched rest. */
    fun segments(size: Long, cdOffset: Long, reused: List<Reuse>): List<Segment> {
        val out = ArrayList<Segment>()
        var at = 0L
        for (span in reused.sortedBy { it.start }) {
            if (span.length <= 0 || span.start < at || span.start + span.length > cdOffset) throw DeltaRefused("overlapping data")
            if (span.start > at) out.add(Segment(at, span.start))
            out.add(Segment(span.start, span.start + span.length, span.from))
            at = span.start + span.length
        }
        if (at > size) throw DeltaRefused("data past the end")
        if (at < size) out.add(Segment(at, size))
        return out
    }

    /** A zip on disk (the installed APK): its entries, and where an entry's data starts (read when asked). */
    class LocalZip(private val file: File, val size: Long, val end: ZipEnd, val entries: List<ZipEntryInfo>) {
        fun dataStart(entry: ZipEntryInfo): Long = RandomAccessFile(file, "r").use { raf ->
            if (raf.length() != size) throw DeltaRefused("the file changed")
            val header = ByteArray(minOf(headerLength(entry).toLong(), end.cdOffset - entry.offset).toInt())
            raf.seek(entry.offset)
            raf.readFully(header)
            dataStart(header, entry).also { if (it + entry.compressedSize > end.cdOffset) throw DeltaRefused("entry outside the file") }
        }
    }

    fun readZip(file: File): LocalZip = RandomAccessFile(file, "r").use { raf ->
        val size = raf.length()
        if (size <= EOCD_SIZE) throw DeltaRefused("size")
        val tail = ByteArray(minOf(size, TAIL_BYTES.toLong()).toInt())
        raf.seek(size - tail.size)
        raf.readFully(tail)
        val end = readEnd(tail, size - tail.size, size)
        val cd = ByteArray(end.cdSize)
        raf.seek(end.cdOffset)
        raf.readFully(cd)
        LocalZip(file, size, end, readCentral(cd, end))
    }

    /**
     * Plans the delta of a remote file of `size` bytes against the zip `old`. `remote` reads exact ranges of the remote file. The tail and the central
     * directory are capped, every offset lies inside the file, the plan covers exactly `size` bytes; nothing to reuse is refused too.
     */
    fun plan(size: Long, remote: ByteRanges, old: File, minBytes: Long = MIN_REUSE_BYTES): DeltaPlan {
        if (size <= EOCD_SIZE) throw DeltaRefused("size")
        val local = try { readZip(old) } catch (e: IOException) { throw DeltaRefused("the installed app cannot be read") }
        val tailStart = size - minOf(size, TAIL_BYTES.toLong())
        val tail = remote.read(tailStart, size)
        val end = readEnd(tail, tailStart, size)
        val cd = if (end.cdOffset >= tailStart) {
            tail.copyOfRange((end.cdOffset - tailStart).toInt(), (end.cdOffset - tailStart).toInt() + end.cdSize)
        } else {
            remote.read(end.cdOffset, end.cdOffset + end.cdSize)
        }
        val pairs = match(readCentral(cd, end), local.entries, minBytes)
        if (pairs.isEmpty()) throw DeltaRefused("nothing to reuse")
        val reused = pairs.map { (next, before) ->
            val start = dataStart(remote.read(next.offset, minOf(next.offset + headerLength(next), end.cdOffset)), next)
            if (start + next.compressedSize > end.cdOffset) throw DeltaRefused("entry outside the file")
            Reuse(start, next.compressedSize, try { local.dataStart(before) } catch (e: IOException) { throw DeltaRefused("the installed app cannot be read") })
        }
        val segments = segments(size, end.cdOffset, reused)
        if (segments.sumOf { it.end - it.start } != size) throw DeltaRefused("plan size")
        return DeltaPlan(segments, size, pairs.map { it.first.nameText })
    }
}

/** The new file, from the engine: exact ranges, and the whole file from an offset. */
interface ApkSource {
    /** Bytes [start, end), exactly (a 206 with that Content-Range), else DeltaRefused; a break is an IOException. */
    fun range(start: Long, end: Long): InputStream

    /** The file from `start` on: the offset the answer really starts at (`start` for a 206, 0 for a 200) and the stream. */
    fun from(start: Long): Pair<Long, InputStream>
}

/** What a finished download fetched: the bytes over the network of the file's size, and whether a delta did it. */
data class DownloadResult(val fetched: Long, val size: Long, val delta: Boolean)

/**
 * The download of an update into `part`, by delta when `old` (the installed APK) allows it, else whole ("Delta updates" in
 * docs/design/android-app-delta.md). `part` is always a prefix of the new file, so an attempt that breaks off (an IOException) keeps it and the next one
 * continues it from its end, in either mode. `record` notes the update it belongs to and whether a delta failed its check (then it is not tried again).
 * [run] answers the result once `part` holds the file with the offer's size and SHA-256, or null when the whole file did not pass its check (both files
 * deleted); a delta whose result fails the check is fetched whole once, in the same run.
 */
class ApkDownload(private val part: File, private val record: File) {
    /** `fetched` of `total` bytes to fetch in this run; `size` is the whole file. */
    fun interface Progress {
        fun update(fetched: Long, total: Long, size: Long)
    }

    private fun recordText(offer: UpdateOffer, full: Boolean) = "${offer.version} ${offer.size} ${offer.sha256} ${if (full) "full" else "delta"}"

    private fun drop() {
        part.delete()
        record.delete()
    }

    fun run(offer: UpdateOffer, old: File?, source: ApkSource, progress: Progress = Progress { _, _, _ -> }, minBytes: Long = ApkDelta.MIN_REUSE_BYTES): DownloadResult? {
        val kept = runCatching { record.readText().trim().split(" ") }.getOrNull()
        val same = kept != null && kept.size == 4 && kept[0] == offer.version && kept[1] == offer.size.toString() && kept[2] == offer.sha256
        if (!same || part.length() > offer.size) drop()
        var full = same && kept!![3] == "full"
        record.writeText(recordText(offer, full))
        var fetched = 0L
        var usedDelta = false
        if (old != null && !full && part.length() < offer.size) {
            val plan = try { ApkDelta.plan(offer.size, ByteRanges { start, end -> readRange(source, start, end) }, old, minBytes) } catch (e: DeltaRefused) { null }
            if (plan != null) {
                usedDelta = true
                val total = plan.fetchFrom(part.length())
                progress.update(0, total, offer.size)
                val done = try {
                    write(plan, old, source) { bytes -> fetched += bytes; progress.update(fetched, total, offer.size) }
                    true
                } catch (e: DeltaRefused) { false }
                if (done) {
                    if (verified(offer)) return DownloadResult(fetched, offer.size, true)
                    // The rebuilt file is not the offer's: fetched whole, once.
                    drop()
                }
            }
            full = true
            record.writeText(recordText(offer, true))
        }
        val have = part.length()
        val total = offer.size - have
        var written = 0L
        progress.update(0, total, offer.size)
        if (have < offer.size) {
            val (startsAt, input) = source.from(have)
            input.use { stream ->
                if (startsAt != have && startsAt != 0L) throw IOException("the answer starts elsewhere")
                // A 200 (a server that ignores the Range) is the whole file again: the part starts over.
                FileOutputStream(part, startsAt > 0).use { out ->
                    val buffer = ByteArray(64 * 1024)
                    var at = startsAt
                    while (at < offer.size) {
                        val read = stream.read(buffer, 0, minOf(buffer.size.toLong(), offer.size - at).toInt())
                        if (read < 0) break
                        out.write(buffer, 0, read)
                        at += read
                        written += read
                        fetched += read
                        progress.update(written, total, offer.size)
                    }
                }
            }
        }
        if (verified(offer)) return DownloadResult(fetched, offer.size, usedDelta && !full)
        if (part.length() < offer.size) throw EOFException("the download broke off")
        drop()
        return null
    }

    private fun readRange(source: ApkSource, start: Long, end: Long): ByteArray {
        val length = (end - start).toInt()
        val bytes = ByteArray(length)
        source.range(start, end).use { input ->
            var got = 0
            while (got < length) {
                val read = input.read(bytes, got, length - got)
                if (read < 0) throw DeltaRefused("a short range")
                got += read
            }
        }
        return bytes
    }

    /** Writes the plan from the end of `part` on, in file order: reused spans from `old`, the rest from `source`. */
    private fun write(plan: DeltaPlan, old: File, source: ApkSource, onFetched: (Long) -> Unit) {
        var have = part.length()
        val buffer = ByteArray(64 * 1024)
        RandomAccessFile(old, "r").use { raf ->
            FileOutputStream(part, true).use { out ->
                for (segment in plan.segments) {
                    if (segment.end <= have) continue
                    val start = maxOf(segment.start, have)
                    if (segment.reused) {
                        raf.seek(segment.from + (start - segment.start))
                        var left = segment.end - start
                        while (left > 0) {
                            val read = raf.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
                            if (read < 0) throw DeltaRefused("the installed app is shorter")
                            out.write(buffer, 0, read)
                            left -= read
                        }
                    } else {
                        source.range(start, segment.end).use { input ->
                            var left = segment.end - start
                            while (left > 0) {
                                val read = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
                                if (read < 0) throw EOFException("a range broke off")
                                out.write(buffer, 0, read)
                                left -= read
                                onFetched(read.toLong())
                            }
                        }
                    }
                    have = segment.end
                }
            }
        }
    }

    private fun verified(offer: UpdateOffer): Boolean {
        if (part.length() != offer.size) return false
        val digest = MessageDigest.getInstance("SHA-256")
        part.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) } == offer.sha256
    }
}
