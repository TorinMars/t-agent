package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LogTailTest {
    @Test
    fun keepsTheLastLinesWithoutEmptyOnes() {
        val text = (1..10).joinToString("\n") { "line $it\n" }
        assertEquals(listOf("line 8", "line 9", "line 10"), LogTail.lines(text, 3))
    }

    @Test
    fun dropsTheColourCodesAndCarriageReturns() {
        assertEquals(listOf("time=1 level=info msg=\"x\""), LogTail.lines("\u001B[36mtime=1\u001B[0m level=info msg=\"x\"\r\n"))
    }

    @Test
    fun aFilesEndMayStartInTheMiddleOfALine() {
        assertEquals(listOf("whole one", "whole two"), LogTail.lines("rtial line\nwhole one\nwhole two\n", 10, partialStart = true))
        assertEquals(listOf("only"), LogTail.lines("only", 10, partialStart = true))
    }

    @Test
    fun longLinesAreCut() {
        val line = LogTail.lines("x".repeat(1000)).single()
        assertEquals(403, line.length)
    }

    @Test
    fun geoDownloadsAreNoticed() {
        val start = "time=\"2026-12-09T10:00:00Z\" level=info msg=\"Can't find MMDB, start download\"\n"
        assertTrue(LogTail.downloading(start))
        assertTrue(LogTail.downloading(start + "level=info msg=\"Download GeoSite.dat finish\"\n"))
        assertTrue(LogTail.downloading("level=warning msg=\"GeoIP.dat invalid, remove and download: bad\"\n"))
        assertFalse(LogTail.downloading(start + "level=fatal msg=\"Parse config error: can't download MMDB: timeout\"\n"))
        assertFalse(LogTail.downloading("level=info msg=\"Start initial configuration in progress\"\n"))
        assertFalse(LogTail.downloading(""))
    }

    @Test
    fun theAppsLinesReadLikeTheCores() {
        val line = LogTail.appLine("warning", "protect: a \"quoted\" path\\x\nnext", "2026-12-09T10:00:00+08:00")
        assertEquals("time=\"2026-12-09T10:00:00+08:00\" level=warning msg=\"app: protect: a \\\"quoted\\\" path\\\\x next\"\n", line)
        assertEquals(listOf(line.trimEnd()), LogTail.lines(line))
    }
}
