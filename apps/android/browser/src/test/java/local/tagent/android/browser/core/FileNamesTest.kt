package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FileNamesTest {
    @Test fun namesAreMadeSafe() {
        assertEquals("passwd", safeName("../../etc/passwd"))
        assertEquals("bashrc", safeName(".bashrc"))
        assertEquals("a_b", safeName("a\u0000b"))
        assertEquals("invoice_fdp.exe", safeName("invoice\u202efdp.exe"))
        assertEquals("download", safeName("..."))
        val long = safeName("a".repeat(300) + ".pdf")
        assertEquals(200, long.length)
        assertTrue(long.endsWith(".pdf"))
    }

    @Test fun theServersNameWinsOverTheAddress() {
        val url = "https://example.com/files/report%20one.csv?x=1"
        assertEquals("report one.csv", fileNameFor(url, null, "csv"))
        assertEquals("given.txt", fileNameFor(url, "attachment; filename=\"given.txt\"", null))
        assertEquals("plain.txt", fileNameFor(url, "attachment; filename=plain.txt", null))
        assertEquals("né.txt", fileNameFor(url, "attachment; filename=\"x\"; filename*=UTF-8''n%C3%A9.txt", null))
        assertEquals("x.sh", fileNameFor(url, "attachment; filename=\"/tmp/x.sh\"", null))
        assertEquals("download.pdf", fileNameFor("https://example.com/", null, "pdf"))
    }

    @Test fun filesThatRunAreNotOpened() {
        for (name in listOf("a.apk", "a.APK", "a.zip", "a.sh", "noextension", ".hidden", "a.apk. ")) assertFalse(name, mayOpen(name))
        for (name in listOf("a.pdf", "a.png", "a.txt", "a.csv")) assertTrue(name, mayOpen(name))
    }
}
