package local.tagent.android.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.security.MessageDigest
import java.util.zip.CRC32
import java.util.zip.Deflater

/** Delta updates ("Delta updates" in docs/design/android-app-delta.md): the planner and the download on small zip files shaped like the app. */
class ApkDeltaTest {
    private class Entry(
        val name: String, val data: ByteArray, val store: Boolean = false, val align: Int = 0, val extraPad: Int = 0, val dataDescriptor: Boolean = false,
    )

    private fun le16(out: ByteArrayOutputStream, value: Int) { out.write(value and 0xff); out.write((value shr 8) and 0xff) }
    private fun le32(out: ByteArrayOutputStream, value: Long) { le16(out, (value and 0xffff).toInt()); le16(out, ((value shr 16) and 0xffff).toInt()) }

    private fun deflate(data: ByteArray): ByteArray {
        val deflater = Deflater(6, true)
        deflater.setInput(data)
        deflater.finish()
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (!deflater.finished()) out.write(buffer, 0, deflater.deflate(buffer))
        deflater.end()
        return out.toByteArray()
    }

    /** A zip like an APK: aligned entries, an optional signing block before the central directory, zip64 markers on request. */
    private fun zip(entries: List<Entry>, signingBlock: ByteArray? = null, zip64: Boolean = false): ByteArray {
        val out = ByteArrayOutputStream()
        val central = ByteArrayOutputStream()
        for (entry in entries) {
            val name = entry.name.toByteArray()
            val compressed = if (entry.store) entry.data else deflate(entry.data)
            val crc = CRC32().apply { update(entry.data) }.value
            val offset = out.size().toLong()
            var extra = 0
            if (entry.align > 0) extra = ((entry.align - ((out.size() + 30 + name.size) % entry.align)) % entry.align)
            extra += entry.extraPad
            val flags = if (entry.dataDescriptor) 8 else 0
            val method = if (entry.store) 0 else 8
            le32(out, 0x04034b50); le16(out, 20); le16(out, flags); le16(out, method); le32(out, 0)
            le32(out, if (entry.dataDescriptor) 0 else crc); le32(out, if (entry.dataDescriptor) 0 else compressed.size.toLong())
            le32(out, if (entry.dataDescriptor) 0 else entry.data.size.toLong()); le16(out, name.size); le16(out, extra)
            out.write(name); out.write(ByteArray(extra)); out.write(compressed)
            if (entry.dataDescriptor) { le32(out, 0x08074b50); le32(out, crc); le32(out, compressed.size.toLong()); le32(out, entry.data.size.toLong()) }
            le32(central, 0x02014b50); le16(central, 20); le16(central, 20); le16(central, flags); le16(central, method); le32(central, 0)
            le32(central, crc); le32(central, compressed.size.toLong()); le32(central, entry.data.size.toLong()); le16(central, name.size)
            le16(central, 0); le16(central, 0); le16(central, 0); le16(central, 0); le32(central, 0); le32(central, offset); central.write(name)
        }
        signingBlock?.let { out.write(it) }
        val cdOffset = out.size().toLong()
        val cd = central.toByteArray()
        out.write(cd)
        le32(out, 0x06054b50); le16(out, 0); le16(out, 0); le16(out, entries.size); le16(out, entries.size)
        le32(out, cd.size.toLong()); le32(out, if (zip64) 0xffffffffL else cdOffset); le16(out, 0)
        return out.toByteArray()
    }

    private fun noise(length: Int, seed: Int): ByteArray {
        val random = java.util.Random(seed.toLong())
        return ByteArray(length).also { random.nextBytes(it) }
    }

    private val core = noise(400 * 1024, 7)
    private val arsc = noise(300 * 1024, 9)

    private fun file(bytes: ByteArray): File = Files.createTempFile("apk-delta", ".apk").toFile().apply { writeBytes(bytes); deleteOnExit() }

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun offer(bytes: ByteArray) = UpdateOffer("2.241.0", bytes.size.toLong(), sha256(bytes))

    /** The engine's file from memory. `breakAfter`: the total bytes served (over all answers) before a connection breaks; `ranges`: whether it answers Range. */
    private class Engine(val bytes: ByteArray, var breakAfter: Long = -1, var ranges: Boolean = true, var shortRange: Boolean = false) : ApkSource {
        val asked = ArrayList<String>()
        var served = 0L

        private fun stream(data: ByteArray): InputStream = object : InputStream() {
            var at = 0
            override fun read(): Int = throw UnsupportedOperationException()
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (at >= data.size) return -1
                if (breakAfter >= 0 && served >= breakAfter) throw IOException("connection reset")
                var count = minOf(length, data.size - at)
                if (breakAfter >= 0) count = minOf(count.toLong(), breakAfter - served).toInt()
                System.arraycopy(data, at, buffer, offset, count)
                at += count
                served += count
                return count
            }
        }

        override fun range(start: Long, end: Long): InputStream {
            asked.add("range $start-$end")
            if (!ranges) throw DeltaRefused("range answer 200")
            val slice = bytes.copyOfRange(start.toInt(), end.toInt())
            return stream(if (shortRange) slice.copyOf(slice.size / 2) else slice)
        }

        override fun from(start: Long): Pair<Long, InputStream> {
            asked.add("from $start")
            return if (ranges) start to stream(bytes.copyOfRange(start.toInt(), bytes.size)) else 0L to stream(bytes)
        }
    }

    private fun parts(): Pair<File, File> {
        val dir = Files.createTempDirectory("apk-delta-part").toFile().apply { deleteOnExit() }
        return File(dir, "t-agent-2.241.0.apk.part") to File(dir, "t-agent-2.241.0.apk.part.info")
    }

    private val oldApk = zip(
        listOf(Entry("AndroidManifest.xml", "<manifest 2.240.0/>".toByteArray()), Entry("classes.dex", noise(40 * 1024, 1)), Entry("resources.arsc", arsc, store = true, align = 4),
            Entry("lib/arm64-v8a/libtagentcore.so", core, align = 4096)),
        signingBlock = noise(4096, 2),
    )
    private val newApk = zip(
        listOf(Entry("AndroidManifest.xml", "<manifest 2.241.0/>".toByteArray()), Entry("classes.dex", noise(48 * 1024, 3)), Entry("res/added.png", noise(2000, 5), store = true),
            Entry("resources.arsc", arsc, store = true, align = 4), Entry("lib/arm64-v8a/libtagentcore.so", core, align = 4096, extraPad = 12)),
        signingBlock = noise(4096, 4),
    )

    private fun rebuild(plan: DeltaPlan, old: ByteArray, next: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        for (segment in plan.segments) {
            if (segment.reused) out.write(old, segment.from.toInt(), (segment.end - segment.start).toInt())
            else out.write(next, segment.start.toInt(), (segment.end - segment.start).toInt())
        }
        return out.toByteArray()
    }

    private fun ranges(bytes: ByteArray) = ByteRanges { start, end -> bytes.copyOfRange(start.toInt(), end.toInt()) }

    @Test
    fun plansTheReusedEntriesWithOtherPaddingAndRebuildsTheFileByteForByte() {
        val plan = ApkDelta.plan(newApk.size.toLong(), ranges(newApk), file(oldApk))
        assertEquals(listOf("resources.arsc", "lib/arm64-v8a/libtagentcore.so"), plan.entries)
        assertArrayEquals(newApk, rebuild(plan, oldApk, newApk))
        assertTrue("the core and the resources are not fetched", plan.fetch < newApk.size - core.size - arsc.size + 1000)
        var at = 0L
        for (segment in plan.segments) { assertEquals(at, segment.start); at = segment.end }
        assertEquals(newApk.size.toLong(), at)
    }

    @Test
    fun refusesZip64AndNeverReusesAnEntryWithADataDescriptor() {
        val zip64 = zip(listOf(Entry("lib/core.so", core)), zip64 = true)
        try { ApkDelta.plan(zip64.size.toLong(), ranges(zip64), file(zip(listOf(Entry("lib/core.so", core))))); fail("zip64") } catch (e: DeltaRefused) { }
        val described = listOf(Entry("lib/core.so", core, dataDescriptor = true), Entry("resources.arsc", arsc, store = true))
        val old = zip(described)
        val next = zip(listOf(Entry("x", "new".toByteArray())) + described)
        val plan = ApkDelta.plan(next.size.toLong(), ranges(next), file(old))
        assertEquals(listOf("resources.arsc"), plan.entries)
        assertArrayEquals(next, rebuild(plan, old, next))
        val only = zip(listOf(described[0]))
        try { ApkDelta.plan(only.size.toLong(), ranges(only), file(only)); fail("nothing to reuse") } catch (e: DeltaRefused) { assertEquals("nothing to reuse", e.message) }
    }

    @Test
    fun refusesWhatIsOutOfBounds() {
        val old = file(oldApk)
        // A remote that sends fewer bytes than asked, a wrong size, a local header naming another entry, a directory after the end record.
        try { ApkDelta.plan(newApk.size.toLong(), ByteRanges { s, e -> newApk.copyOfRange(s.toInt(), e.toInt() - 3) }, old); fail("short") } catch (e: DeltaRefused) { }
        val longer = newApk + ByteArray(10)
        try { ApkDelta.plan(longer.size.toLong(), ranges(longer), old); fail("size") } catch (e: DeltaRefused) { }
        val spoiled = newApk.copyOf()
        val at = String(spoiled, Charsets.ISO_8859_1).indexOf("lib/arm64-v8a/libtagentcore.so")
        spoiled[at + 4] = 'X'.code.toByte()
        try { ApkDelta.plan(spoiled.size.toLong(), ranges(spoiled), old); fail("name") } catch (e: DeltaRefused) { assertEquals("local header name", e.message) }
        try { ApkDelta.segments(100, 80, listOf(ApkDelta.Reuse(10, 20, 0), ApkDelta.Reuse(20, 5, 0))); fail("overlap") } catch (e: DeltaRefused) { }
        try { ApkDelta.segments(100, 80, listOf(ApkDelta.Reuse(70, 20, 0))); fail("past the directory") } catch (e: DeltaRefused) { }
    }

    @Test
    fun downloadsByDeltaAndCountsOnlyTheFetchedBytes() {
        val (part, record) = parts()
        val engine = Engine(newApk)
        val seen = ArrayList<Triple<Long, Long, Long>>()
        val result = ApkDownload(part, record).run(offer(newApk), file(oldApk), engine, { fetched, total, size -> seen.add(Triple(fetched, total, size)) })!!
        assertArrayEquals(newApk, part.readBytes())
        assertTrue(result.delta)
        assertEquals(newApk.size.toLong(), result.size)
        assertTrue("fetched ${result.fetched} of ${newApk.size}", result.fetched < newApk.size / 4)
        assertTrue("never the whole file", engine.asked.none { it.startsWith("from") })
        val last = seen.last()
        assertEquals(last.second, last.first)
        assertEquals(newApk.size.toLong(), last.third)
    }

    @Test
    fun fallsBackToTheWholeFileWithoutRangeOrWithoutTheInstalledApp() {
        val (part, record) = parts()
        val engine = Engine(newApk, ranges = false)
        val result = ApkDownload(part, record).run(offer(newApk), file(oldApk), engine)!!
        assertFalse(result.delta)
        assertEquals(newApk.size.toLong(), result.fetched)
        assertArrayEquals(newApk, part.readBytes())
        val (part2, record2) = parts()
        val result2 = ApkDownload(part2, record2).run(offer(newApk), File("/nonexistent/base.apk"), Engine(newApk))!!
        assertFalse(result2.delta)
        assertArrayEquals(newApk, part2.readBytes())
    }

    @Test
    fun aRebuiltFileWithTheWrongHashIsFetchedWholeOnce() {
        // The installed core's bytes are spoiled but its directory still names the same CRC and sizes.
        val spoiled = oldApk.copyOf()
        val at = String(spoiled, Charsets.ISO_8859_1).indexOf("lib/arm64-v8a/libtagentcore.so") + 6000
        for (index in at until at + 1000) spoiled[index] = 0x55
        val (part, record) = parts()
        val engine = Engine(newApk)
        val result = ApkDownload(part, record).run(offer(newApk), file(spoiled), engine)!!
        assertFalse(result.delta)
        assertEquals("from 0", engine.asked.last())
        assertArrayEquals(newApk, part.readBytes())
        // An offer whose hash nothing matches: the whole file fails too, and nothing is kept.
        val (part2, record2) = parts()
        assertNull(ApkDownload(part2, record2).run(UpdateOffer("2.241.0", newApk.size.toLong(), "0".repeat(64)), file(oldApk), Engine(newApk)))
        assertFalse(part2.exists())
        assertFalse(record2.exists())
    }

    @Test
    fun aTruncatedRangeKeepsThePrefixAndResumesInTheMiddleOfEachRange() {
        val plan = ApkDelta.plan(newApk.size.toLong(), ranges(newApk), file(oldApk))
        val old = file(oldApk)
        // Each fetched segment is broken in its middle once: the bytes before stay, the next run continues there.
        for (segment in plan.segments.filter { !it.reused }) {
            val (part, record) = parts()
            val probe = Engine(newApk)
            // The planning reads the tail and the local headers first; count them to break inside this segment's own range.
            ApkDelta.plan(newApk.size.toLong(), ByteRanges { s, e -> probe.range(s, e).readBytes() }, old)
            val planning = probe.served
            val before = plan.segments.filter { !it.reused && it.end <= segment.start }.sumOf { it.end - it.start }
            val cut = planning + before + (segment.end - segment.start) / 2
            val engine = Engine(newApk, breakAfter = cut)
            try { ApkDownload(part, record).run(offer(newApk), old, engine); fail("it breaks") } catch (e: IOException) { }
            val have = part.length()
            assertTrue("bytes were written into segment ${segment.start}-${segment.end}", have > segment.start && have < segment.end)
            assertArrayEquals("the part is a prefix", newApk.copyOf(have.toInt()), part.readBytes())
            val again = Engine(newApk)
            val result = ApkDownload(part, record).run(offer(newApk), old, again)!!
            assertTrue(result.delta)
            assertTrue("continued at $have: ${again.asked}", again.asked.contains("range $have-${segment.end}"))
            assertArrayEquals(newApk, part.readBytes())
        }
    }

    @Test
    fun aShortAnswerBreaksOffAndAWholeDownloadResumesFromThePart() {
        // A short answer while planning refuses the delta (the whole file is fetched); one while writing breaks off and keeps the part.
        val (part0, record0) = parts()
        assertFalse(ApkDownload(part0, record0).run(offer(newApk), file(oldApk), Engine(newApk, shortRange = true))!!.delta)
        assertArrayEquals(newApk, part0.readBytes())
        val (part, record) = parts()
        val tail = minOf(newApk.size, ApkDelta.TAIL_BYTES)
        try { ApkDownload(part, record).run(offer(newApk), file(oldApk), Engine(newApk, breakAfter = tail + 200L + 500L)); fail("it breaks") } catch (e: IOException) { }
        assertTrue(part.length() > 0)
        // Without the installed app the next run continues the same part as a whole download (a Range from its end).
        val engine = Engine(newApk)
        val have = part.length()
        val result = ApkDownload(part, record).run(offer(newApk), null, engine)!!
        assertEquals("from $have", engine.asked.single())
        assertEquals(newApk.size - have, result.fetched)
        assertArrayEquals(newApk, part.readBytes())
    }

    @Test
    fun aPartOfAnotherUpdateIsDropped() {
        val (part, record) = parts()
        part.writeBytes(ByteArray(1234) { 7 })
        record.writeText("2.240.9 ${newApk.size} ${sha256(newApk)} delta")
        val result = ApkDownload(part, record).run(offer(newApk), null, Engine(newApk))!!
        assertEquals(newApk.size.toLong(), result.fetched)
        assertArrayEquals(newApk, part.readBytes())
        // A record that says a delta failed before: no delta again.
        val (part2, record2) = parts()
        record2.writeText("2.241.0 ${newApk.size} ${sha256(newApk)} full")
        val engine = Engine(newApk)
        ApkDownload(part2, record2).run(offer(newApk), file(oldApk), engine)!!
        assertEquals(listOf("from 0"), engine.asked)
    }

    @Test
    fun readsTheEndRecordWithAComment() {
        val bytes = zip(listOf(Entry("a", core)))
        val withComment = bytes.copyOf(bytes.size + 5).also { it[bytes.size - 2] = 5 }
        val end = ApkDelta.readEnd(withComment.copyOfRange(0, withComment.size), 0, withComment.size.toLong())
        assertEquals(1, end.count)
        assertTrue(ByteArrayInputStream(withComment).readBytes().isNotEmpty())
    }
}
