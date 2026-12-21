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
        assertTrue(stack.lines().count { it.startsWith("  at ") } <= CrashReport.STACK_FRAMES)
    }

    @Test
    fun aDeepTraceIsCutToFramesAndCharacters() {
        fun deep(n: Int): Throwable = if (n == 0) IllegalStateException("x") else try { deep(n - 1) } catch (e: IllegalStateException) { e }
        val stack = CrashReport.stackText(deep(200))
        assertTrue(stack.lines().count { it.startsWith("  at ") } <= CrashReport.STACK_FRAMES)
        assertTrue(stack.length <= CrashReport.STACK_CHARS)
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
    }
}
