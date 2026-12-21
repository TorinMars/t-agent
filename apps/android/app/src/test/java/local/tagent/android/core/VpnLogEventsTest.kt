package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnLogEventsTest {
    private val at = 1_766_224_800_000L // 2025-12-20T10:00:00Z

    @Test
    fun anEventIsOneJsonLineWithTimeKindAndItsFields() {
        val line = VpnLogEvents.line(VpnLogEvents.start(at, "engine", "engine-fresh", 42L, "fresh"))
        val map = Json.parse(line) as Map<*, *>
        assertEquals("start", map["kind"])
        assertEquals("engine", map["mode"])
        assertEquals("engine-fresh", map["reason"])
        assertEquals(42.0, map["engine_age_s"])
        assertEquals("fresh", map["test_now"])
        assertTrue((map["t"] as String).endsWith("Z"))
        assertFalse("one line", line.contains('\n'))
        val back = VpnLogEvents.parse(line)!!
        assertEquals(at, back.atMs)
        assertEquals("start", back.kind)
    }

    @Test
    fun fieldsAreCleanedStringsCutNumbersFiniteNullsLeftOut() {
        val long = "n".repeat(500)
        val event = VpnLogEvents.dialFail(at, long, 3, "fail", null)
        assertEquals(200, (event.fields["node"] as String).length)
        assertFalse("a null is left out", event.fields.containsKey("ms"))
        val poll = VpnLogEvents.clean(mapOf("a" to Double.NaN, "b" to Double.POSITIVE_INFINITY, "c" to 1.5, "d" to listOf(1, 2), "e" to mapOf("x" to 1)))
        assertEquals(mapOf("c" to 1.5, "d" to emptyList<Any>()), poll)
        val changed = VpnLogEvents.apply(at, 2, (1..40).map { Triple("G$it", "a", "b") })
        assertEquals("the list of changes is cut", VpnLogEvents.CHANGED_MAX, (changed.fields["changed"] as List<*>).size)
    }

    @Test
    fun theNetworkTypeIsOnlyAWord() {
        assertEquals("wifi", VpnLogEvents.netType("wifi"))
        assertEquals("wifi", VpnLogEvents.netType("vpn+wifi"))
        assertEquals("cell", VpnLogEvents.netType("cellular"))
        assertEquals("other", VpnLogEvents.netType("ethernet"))
        assertEquals("other", VpnLogEvents.netType("other"))
        assertEquals("none", VpnLogEvents.netType(null))
    }

    @Test
    fun thePendingListKeepsAtMost500EventsAndOneMegabyteAndDropsTheOldest() {
        var lines = emptyList<String>()
        for (index in 0 until 520) lines = VpnLogEvents.appended(lines, VpnLogEvents.line(VpnLogEvents.net(at + index, "wifi")))
        assertEquals(500, lines.size)
        assertEquals(at + 20, VpnLogEvents.parse(lines.first())!!.atMs)
        assertEquals(at + 519, VpnLogEvents.parse(lines.last())!!.atMs)
        // The byte cap: five lines of about 100 bytes under a 350-byte cap leave the newest ones.
        val small = (0 until 5).map { VpnLogEvents.line(VpnLogEvents.net(at + it * 1000, "wifi")) } // whole seconds: the lines are equally long
        val one = small[0].toByteArray().size + 1
        val kept = VpnLogEvents.trimmed(small, one * 3 + 1)
        assertEquals(3, kept.size)
        assertEquals(small.takeLast(3), kept)
        assertEquals("a line that is far too long is never kept", lines, VpnLogEvents.appended(lines, "x".repeat(17000)))
        assertEquals(lines, VpnLogEvents.appended(lines, ""))
    }

    @Test
    fun aFileIsReadLineByLineAndABrokenLastLineIsLeftOut() {
        val a = VpnLogEvents.line(VpnLogEvents.stop(at, "off", 120))
        val b = VpnLogEvents.line(VpnLogEvents.modeSwitch(at + 1, false))
        val text = "$a\n\n$b\n{\"t\":\"2025-12-20T10"
        assertEquals(listOf(a, b), VpnLogEvents.readLines(text))
        assertNull(VpnLogEvents.parse("not json"))
        assertNull(VpnLogEvents.parse("""{"kind":"net"}"""))
    }

    @Test
    fun uploadsAreCutAt500EventsAnd200KbAndTheBodyIsOneJsonObject() {
        val lines = (0 until 1200).map { VpnLogEvents.line(VpnLogEvents.net(at + it, "wifi")) }
        val batches = VpnLogEvents.batches(lines)
        assertEquals(listOf(500, 500, 200), batches.map { it.size })
        assertEquals(lines, batches.flatten())
        val body = Json.parse(VpnLogEvents.body(batches[2])) as Map<*, *>
        assertEquals(200, (body["events"] as List<*>).size)
        // Fat lines: the byte limit cuts first.
        val fat = (0 until 10).map { """{"t":"2025-12-20T10:00:00Z","kind":"net","type":"${"w".repeat(100_000)}"}""" }
        val cut = VpnLogEvents.batches(fat)
        assertTrue(cut.all { batch -> batch.sumOf { it.toByteArray().size + 1 } <= VpnLogEvents.MAX_UPLOAD_BYTES || batch.size == 1 })
        assertEquals(fat, cut.flatten())
        assertEquals(emptyList<List<String>>(), VpnLogEvents.batches(emptyList()))
    }

    @Test
    fun anUploadIsDueWhenSomethingWaitsAndTheGapPassedOrItIsForced() {
        assertFalse("nothing waits", VpnLogEvents.uploadDue(0, null, at, true))
        assertTrue("never uploaded", VpnLogEvents.uploadDue(3, null, at, false))
        assertFalse("10 s ago", VpnLogEvents.uploadDue(3, at - 10_000, at, false))
        assertTrue("20 s ago", VpnLogEvents.uploadDue(3, at - 20_000, at, false))
        assertTrue("a start or stop ignores the gap", VpnLogEvents.uploadDue(3, at - 1_000, at, true))
    }

    @Test
    fun theHintTrackerSaysWhenItTurnsOnAndOffAndForHowLong() {
        val tracker = VpnLogEvents.HintTracker()
        assertTrue(tracker.update(null, at).isEmpty())
        val on = tracker.update(EngineMode.Hint(EngineMode.Reason.UNREACHABLE, at), at + 1_000)
        assertEquals(1, on.size)
        assertEquals(true, on[0].fields["shown"])
        assertEquals("unreachable", on[0].fields["reason"])
        assertTrue("still on: nothing new", tracker.update(EngineMode.Hint(EngineMode.Reason.UNREACHABLE, at), at + 5_000).isEmpty())
        val changed = tracker.update(EngineMode.Hint(EngineMode.Reason.STALE, at), at + 61_000)
        assertEquals(listOf(false, true), changed.map { it.fields["shown"] })
        assertEquals(60L, changed[0].fields["for_s"])
        val off = tracker.update(null, at + 121_000)
        assertEquals(1, off.size)
        assertEquals(false, off[0].fields["shown"])
        assertEquals("stale", off[0].fields["reason"])
        assertEquals(60L, off[0].fields["for_s"])
    }

    @Test
    fun theHourlySummaryIsTheDifferenceOfTheBatteryCounters() {
        assertFalse(VpnLogEvents.pollSummaryDue(null, at))
        assertFalse(VpnLogEvents.pollSummaryDue(at, at + 59 * 60_000L))
        assertTrue(VpnLogEvents.pollSummaryDue(at, at + 60 * 60_000L))
        val before = PowerCounts(polls = 10, pollHeldMs = 100_000, pollCuts = 1, events = mapOf("vpn-nodes" to 4L))
        val after = PowerCounts(polls = 18, pollHeldMs = 3_700_000, pollCuts = 3, events = mapOf("vpn-nodes" to 6L, "vpn-files" to 1L))
        val event = VpnLogEvents.pollSummary(at, before, after)
        assertEquals("poll", event.kind)
        assertEquals(8L, event.fields["polls"])
        assertEquals(3L, event.fields["events"])
        assertEquals(3600L, event.fields["wait_s"])
        assertEquals(2L, event.fields["cuts"])
        assertNotNull(VpnLogEvents.line(event))
    }

    @Test
    fun theOtherEventsHaveTheFieldsTheEngineChecks() {
        assertEquals(mapOf("group" to "Proxy", "from" to "A", "to" to "B", "why" to "dial-failure"), VpnLogEvents.selectSwitch(at, "Proxy", "A", "B", "dial-failure").fields)
        assertEquals(mapOf("node" to "A", "retest" to "ok"), VpnLogEvents.badExpire(at, "A", true).fields)
        assertEquals(mapOf("to" to "self"), VpnLogEvents.modeSwitch(at, false).fields)
        assertEquals(mapOf("why" to "dial-failure", "changed" to true, "applied" to "reload"), VpnLogEvents.profile(at, "dial-failure", true, "reload").fields)
        assertEquals(mapOf("reason" to "off", "run_s" to 5L), VpnLogEvents.stop(at, "off", 5).fields)
        assertEquals(mapOf("type" to "cell"), VpnLogEvents.net(at, "cell").fields)
    }
}
