package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SharedClipboardTest {
    private val now = 1_000_000_000L
    private fun entry(id: String, at: Long, source: String = "engine", sourceId: String = "tm1", deleted: Boolean = false) =
        ClipEntry(id, "text", id, false, "text/plain", at, source, sourceId, deleted)

    // ---- The receive rule ----

    @Test
    fun theNewestFreshEntryOfAnotherDeviceIsTaken() {
        val entries = listOf(entry("b", now - 1000), entry("a", now - 5000, "web"))
        assertEquals("b", SharedClipboard.pick(entries, "me", now, 0)?.id)
        // Another phone is another device.
        assertEquals("c", SharedClipboard.pick(listOf(entry("c", now, "phone", "other")), "me", now, 0)?.id)
    }

    @Test
    fun oldDeletedAndAlreadyTakenEntriesAreNot() {
        assertNull(SharedClipboard.pick(listOf(entry("a", now - SharedClipboard.FRESH_MS - 1)), "me", now, 0))
        assertNull(SharedClipboard.pick(listOf(entry("a", now - 1000, deleted = true)), "me", now, 0))
        assertNull(SharedClipboard.pick(listOf(entry("a", now - 1000)), "me", now, now - 1000))
        assertNull(SharedClipboard.pick(emptyList(), "me", now, 0))
    }

    @Test
    fun thisPhonesOwnEntryIsNeverTakenAndNothingOlderThanIt() {
        val own = entry("mine", now - 1000, "phone", "me")
        assertNull(SharedClipboard.pick(listOf(own), "me", now, 0))
        // What another device copied before this phone sent does not replace what is on the phone now.
        assertNull(SharedClipboard.pick(listOf(own, entry("older", now - 2000)), "me", now, 0))
        assertEquals("newer", SharedClipboard.pick(listOf(entry("newer", now - 500), own), "me", now, 0)?.id)
    }

    // ---- Sizes and types ----

    @Test
    fun theSizeLimitsOfTheEngine() {
        assertFalse(SharedClipboard.textTooLarge("a".repeat(SharedClipboard.MAX_TEXT_BYTES)))
        assertTrue(SharedClipboard.textTooLarge("a".repeat(SharedClipboard.MAX_TEXT_BYTES + 1)))
        // Counted in UTF-8 bytes, not in characters.
        assertTrue(SharedClipboard.textTooLarge("\u4e2d".repeat(400_000)))
        assertFalse(SharedClipboard.imageTooLarge(SharedClipboard.MAX_IMAGE_BYTES))
        assertTrue(SharedClipboard.imageTooLarge(SharedClipboard.MAX_IMAGE_BYTES + 1))
    }

    @Test
    fun pngAndJpegGoAsTheyAre() {
        assertEquals("image/png", SharedClipboard.imageType(byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)))
        assertEquals("image/jpeg", SharedClipboard.imageType(byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0)))
        assertNull(SharedClipboard.imageType("GIF89a123456".toByteArray()))
    }

    // ---- Requests ----

    @Test
    fun theRequestsOfThePhone() {
        assertEquals("https://e.example/api/android-app/clipboard?limit=10", SharedClipboard.listUrl("https://e.example/"))
        assertEquals("https://e.example/api/android-app/clipboard/entries/a-1/image", SharedClipboard.imageUrl("https://e.example", "a-1"))
        assertEquals("https://e.example/api/android-app/clipboard/devices/phone:ab12", SharedClipboard.deviceUrl("https://e.example", "ab12"))
        assertEquals(mapOf("X-TA-Device" to "ab12", "X-TA-Device-Name" to "Pixel 8", "X-Requested-With" to "XMLHttpRequest"), SharedClipboard.headers("ab12", "Pixel 8"))
        assertEquals("""{"kind":"text","text":"a \"b\"","source":{"kind":"phone","name":"Pixel 8"}}""", SharedClipboard.textBody("a \"b\"", "Pixel 8"))
        assertEquals("""{"kind":"image","data":"QUJD","source":{"kind":"phone","name":"P"}}""", SharedClipboard.imageBody("QUJD", "P"))
        assertEquals("""{"share":false}""", SharedClipboard.shareBody(false))
    }

    @Test
    fun theListAnswer() {
        val list = SharedClipboard.parseList(
            """{"enabled":true,"phone":{"share":false},"seq":3,"entries":[
               {"id":"a-1","kind":"text","text":"hi","truncated":true,"mime":"text/plain","size":2,"created_at":1700000000000,"deleted":false,"source":{"kind":"engine","id":"tm1","name":"TM1"}},
               {"id":"../x","kind":"text","text":"no","created_at":1,"source":{"kind":"web","id":"a"}}]}""",
        )!!
        assertTrue(list.enabled)
        assertFalse(list.share)
        assertEquals(listOf(ClipEntry("a-1", "text", "hi", true, "text/plain", 1_700_000_000_000L, "engine", "tm1", sourceName = "TM1")), list.entries)
        assertNull(SharedClipboard.parseList("""{"error":"APP_MAIN_ENGINE_ONLY"}"""))
        assertNull(SharedClipboard.parseList("<html>"))
    }

    @Test
    fun howASendEnded() {
        assertEquals(ClipSend.SENT, SharedClipboard.sendResult(200, "{}"))
        assertEquals(ClipSend.OFF, SharedClipboard.sendResult(409, """{"error":"CLIPBOARD_OFF"}"""))
        assertEquals(ClipSend.PAUSED, SharedClipboard.sendResult(409, """{"error":"CLIPBOARD_PAUSED"}"""))
        assertEquals(ClipSend.TOO_LARGE, SharedClipboard.sendResult(413, """{"error":"CLIPBOARD_TOO_LARGE"}"""))
        assertEquals(ClipSend.UNSUPPORTED, SharedClipboard.sendResult(400, """{"error":"CLIPBOARD_INVALID"}"""))
        assertEquals(ClipSend.NOT_SIGNED_IN, SharedClipboard.sendResult(401, ""))
        assertEquals(ClipSend.FAILED, SharedClipboard.sendResult(null, null))
        assertEquals(ClipSend.FAILED, SharedClipboard.sendResult(502, "bad gateway"))
    }

    // ---- The event and the row ----

    @Test
    fun theEventAndTheRowsButton() {
        assertEquals(EventAction.FETCH_CLIPBOARD, EngineEvents.actionFor("clipboard"))
        val alone = OngoingRows.of(NotifyConnection.CONNECTED, "TM1", VpnPhase.OFF, clipboard = true)!!
        assertEquals(listOf(RowAction.SEND_CLIPBOARD, RowAction.TURN_OFF), alone.actions)
        // Three buttons at most: the connection's own makes room.
        val all = OngoingRows.of(NotifyConnection.CONNECTED, "TM1", VpnPhase.ON, adb = true, clipboard = true)!!
        assertEquals(listOf(RowAction.SEND_CLIPBOARD, RowAction.TURN_OFF_VPN, RowAction.TURN_OFF_ADB), all.actions)
        assertEquals(listOf(RowAction.TURN_OFF_VPN), OngoingRows.of(NotifyConnection.OFF, "", VpnPhase.ON, clipboard = true)!!.actions)
    }
}
