package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CrashReportTest {
    private val at = 1_766_224_800_000L

    @Test
    fun redactDropsQueryStringsAndSecretValues() {
        val text = CrashReport.redact("GET https://a.example/x?token=abc&b=1 failed; Cookie: sid=XYZ; password=hunter2 and session ended")
        assertTrue(text, text.contains("https://a.example/x "))
        assertFalse(text, text.contains("abc"))
        assertFalse(text, text.contains("XYZ"))
        assertFalse(text, text.contains("hunter2"))
        assertTrue("a plain word is kept", text.contains("session ended"))
    }

    @Test
    fun crashEventHasTheFieldsAndIsCut() {
        val error = IllegalStateException("m".repeat(1000), RuntimeException("cause https://h/p?secret=1"))
        val event = CrashReport.crash(at, "main", "2.274.0", error)
        assertEquals("crash", event.kind)
        assertEquals("handler", event.fields["source"])
        assertEquals("java.lang.IllegalStateException", event.fields["exc"])
        assertEquals(300, (event.fields["msg"] as String).length)
        assertEquals("2.274.0", event.fields["app"])
        val stack = event.fields["stack"] as String
        assertTrue(stack.length <= 8000)
        assertTrue(stack.contains("Caused by: java.lang.RuntimeException"))
        assertFalse(stack.contains("secret=1"))
        assertEquals("java.lang.RuntimeException", event.fields["root"])
    }

    @Test
    fun theEventCarriesTheVersionCodeAndTheAndroidVersion() {
        val event = CrashReport.crash(at, "main", "2.276.0", IllegalStateException("x"), 2276000, CrashReport.osText("14", 34))
        assertEquals(2276000, event.fields["code"])
        assertEquals("14 (34)", event.fields["os"])
        val bare = CrashReport.crash(at, "main", "2.276.0", IllegalStateException("x"))
        assertFalse("no code and no os when unknown", bare.fields.containsKey("code") || bare.fields.containsKey("os"))
    }

    /** A chain of [depth] throwables, each made at its own depth so that it has frames of its own; the last one is the root cause. */
    private fun chain(depth: Int, message: (Int) -> String = { "level $it" }): Throwable {
        fun make(level: Int): Throwable = if (level == depth) IllegalStateException(message(level)) else RuntimeException(message(level), make(level + 1))
        return make(0)
    }

    @Test
    fun everyThrowableOfTheChainKeepsItsClassAndMessageAndTheRootKeepsItsFrames() {
        val text = CrashReport.stackText(chain(3))
        val headers = text.lines().filter { !it.startsWith("  ") && it.isNotEmpty() }
        assertEquals(4, headers.size)
        assertTrue(headers[0], headers[0].startsWith("java.lang.RuntimeException: level 0"))
        assertTrue(headers[1], headers[1].startsWith("Caused by: java.lang.RuntimeException: level 1"))
        assertTrue(headers[3], headers[3].startsWith("Caused by: java.lang.IllegalStateException: level 3"))
        // The root cause is the last section and has frames.
        val root = text.substringAfter("Caused by: java.lang.IllegalStateException: level 3")
        assertTrue(root.contains("  at "))
    }

    @Test
    fun theMiddleOfALongChainIsShortButTheRootCauseKeepsMoreFrames() {
        val root = IllegalStateException("root")
        val error = RuntimeException("outer", RuntimeException("middle", root))
        val text = CrashReport.stackText(error)
        fun framesOf(header: String): Int = text.substringAfter(header).lines().drop(1).takeWhile { it.startsWith("  ") }.count { it.startsWith("  at ") }
        assertTrue(framesOf("java.lang.RuntimeException: outer") <= CrashReport.OUTER_FRAMES)
        assertTrue(framesOf("Caused by: java.lang.RuntimeException: middle") <= CrashReport.CAUSE_FRAMES)
        assertTrue(framesOf("Caused by: java.lang.IllegalStateException: root") <= CrashReport.ROOT_FRAMES)
        assertTrue(framesOf("Caused by: java.lang.IllegalStateException: root") > 0)
    }

    @Test
    fun aCycleOfCausesEndsAndSuppressedOnesAreKept() {
        val a = RuntimeException("a")
        val b = RuntimeException("b", a)
        a.initCause(b)
        val text = CrashReport.stackText(a)
        assertEquals(2, text.lines().count { it.contains("RuntimeException: ") })
        val outer = IllegalStateException("outer")
        outer.addSuppressed(IllegalArgumentException("closing failed"))
        val withSuppressed = CrashReport.stackText(outer)
        assertTrue(withSuppressed, withSuppressed.contains("Suppressed: java.lang.IllegalArgumentException: closing failed"))
        assertEquals("java.lang.RuntimeException", CrashReport.rootClass(a))
    }

    @Test
    fun aVeryLongChainStaysWithinTheBoundAndKeepsTheRootCause() {
        val error = chain(30) { "m".repeat(300) + it }
        val text = CrashReport.stackText(error)
        assertTrue(text.length <= CrashReport.STACK_CHARS)
        assertTrue("the throwables are at most " + CrashReport.MAX_THROWABLES, text.lines().count { it.startsWith("Caused by: ") } < CrashReport.MAX_THROWABLES)
        val cut = CrashReport.stackText(RuntimeException("outer " + "x".repeat(5000), IllegalStateException("root cause message")))
        assertTrue(cut.contains("root cause message"))
        assertEquals("java.lang.IllegalStateException", CrashReport.rootClass(RuntimeException(IllegalStateException())))
    }

    @Test
    fun aDeepRootCauseIsNotCutOffWhenTheOuterOnesAreLong() {
        // A root cause deep in a long chain with long messages: 8 throwables of 300 characters and 16 frames each is more than the bound.
        val root = IllegalStateException("the real reason")
        var current: Throwable = root
        for (i in 0 until 7) current = RuntimeException("w".repeat(300) + i, current)
        val text = CrashReport.stackText(current)
        assertTrue(text.length <= CrashReport.STACK_CHARS)
        assertTrue(text, text.contains("Caused by: java.lang.IllegalStateException: the real reason"))
    }

    @Test
    fun secretsInEveryMessageOfTheChainAreHidden() {
        val text = CrashReport.stackText(RuntimeException("a", IllegalStateException("fail https://h/p?token=zzz password=hunter2")))
        assertFalse(text, text.contains("zzz"))
        assertFalse(text, text.contains("hunter2"))
    }

    @Test
    fun theMinimalRecordHasOnlyTheClassAndTheMessage() {
        val event = CrashReport.minimal(at, "main", "2.276.0", StackOverflowError("deep"))
        assertEquals("java.lang.StackOverflowError", event.fields["exc"])
        assertFalse(event.fields.containsKey("stack"))
        assertEquals("handler", event.fields["source"])
    }

    @Test
    fun anExitIsHandledWhenARecordOfTheHandlerIsNearIt() {
        assertTrue(CrashReport.handled(100_000, listOf(99_000)))
        assertTrue(CrashReport.handled(100_000, listOf(101_000)))
        assertFalse(CrashReport.handled(100_000, listOf(50_000)))
        assertFalse(CrashReport.handled(100_000, listOf(110_000)))
        assertFalse(CrashReport.handled(100_000, emptyList()))
    }

    @Test
    fun shortNamesAndTheAndroidVersion() {
        assertEquals("IllegalStateException", CrashReport.shortName("java.lang.IllegalStateException"))
        assertEquals("Plain", CrashReport.shortName("Plain"))
        assertEquals("(35)", CrashReport.osText(null, 35))
    }

    @Test
    fun theLineSurvivesAFileAndParsesBack() {
        val line = VpnLogEvents.line(CrashReport.crash(at, "t".repeat(200), "2.274.0", NullPointerException("boom")))
        assertFalse(line.contains('\n'))
        val back = VpnLogEvents.parse(line)!!
        assertEquals("crash", back.kind)
        assertEquals(CrashReport.THREAD_CHARS, (back.fields["thread"] as String).length)
        assertTrue(line.toByteArray().size < 16 * 1024)
    }

    @Test
    fun exitsAreFilteredByReasonAndTimeAndOrdered() {
        val exits = listOf(
            CrashReport.Exit(300, "anr", "a", "trace"),
            CrashReport.Exit(100, "crash", "old", null),
            CrashReport.Exit(200, "other", "x", null),
            CrashReport.Exit(250, "crash-native", "n", "t"),
        )
        assertEquals(listOf(250L, 300L), CrashReport.newExits(exits, 100).map { it.atMs })
        assertEquals(listOf(100L, 250L, 300L), CrashReport.newExits(exits, 0).map { it.atMs })
    }

    @Test
    fun exitEventKeepsTheTraceOnlyForNativeAndAnr() {
        val anr = CrashReport.exitEvent(CrashReport.Exit(at, "anr", "d".repeat(500), "x".repeat(9000)), "2.274.0")
        assertEquals("exit", anr.fields["source"])
        assertEquals(300, (anr.fields["description"] as String).length)
        assertEquals(4096, (anr.fields["trace"] as String).length)
        val java = CrashReport.exitEvent(CrashReport.Exit(at, "crash", "d", "ignored"), "2.274.0")
        assertFalse(java.fields.containsKey("trace"))
        assertEquals(at, java.atMs)
        val seen = CrashReport.exitEvent(CrashReport.Exit(at, "crash", "d", null), "2.276.0", 2276000, "14 (34)", bare = true)
        assertEquals(true, seen.fields["bare"])
        assertEquals(2276000, seen.fields["code"])
        assertFalse(CrashReport.exitEvent(CrashReport.Exit(at, "anr", "d", "t"), "2.276.0").fields.containsKey("bare"))
    }
}
