package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateTest {
    private val hash = "ab019e86cba51b88f5c4f2a01a33cae081e2ff572db534a67affec38069f09b9"

    private fun info(vararg pairs: Pair<String, Any?>): Map<String, Any?> =
        mapOf<String, Any?>("available" to true, "version" to "2.215.0", "size" to 5124197.0, "sha256" to hash) + pairs

    @Test
    fun addresses() {
        assertEquals("https://t01.example.com/api/system/android-app", AppUpdate.infoUrl("https://t01.example.com/"))
        assertEquals("http://10.0.0.2:3000/t/api/system/android-app/apk", AppUpdate.apkUrl("http://10.0.0.2:3000/t"))
    }

    @Test
    fun checksAtMostEveryThirtyMinutes() {
        assertTrue(AppUpdate.shouldCheck(null, 1000))
        assertFalse(AppUpdate.shouldCheck(1000, 1000 + AppUpdate.CHECK_INTERVAL_MS - 1))
        assertTrue(AppUpdate.shouldCheck(1000, 1000 + AppUpdate.CHECK_INTERVAL_MS))
        assertTrue("the clock went back", AppUpdate.shouldCheck(5000, 1000))
    }

    @Test
    fun offersOnlyACheckedNewerVersion() {
        assertEquals(UpdateOffer("2.215.0", 5124197, hash), AppUpdate.offer(info(), "2.214.0", null))
        assertNull("the same version", AppUpdate.offer(info(), "2.215.0", null))
        assertNull("an older version", AppUpdate.offer(info(), "2.216.0", null))
        assertNull("refused before", AppUpdate.offer(info(), "2.214.0", "2.215.0"))
        assertEquals("another version than the refused one", "2.215.0", AppUpdate.offer(info(), "2.214.0", "2.214.5")?.version)
        assertNull("not available", AppUpdate.offer(info("available" to false), "2.214.0", null))
        assertNull("no hash", AppUpdate.offer(info("sha256" to null), "2.214.0", null))
        assertNull("a short hash", AppUpdate.offer(info("sha256" to "abc"), "2.214.0", null))
        assertNull("an upper-case hash", AppUpdate.offer(info("sha256" to hash.uppercase()), "2.214.0", null))
        assertNull("no size", AppUpdate.offer(info("size" to null), "2.214.0", null))
        assertNull("an empty file", AppUpdate.offer(info("size" to 0.0), "2.214.0", null))
        assertNull("too large", AppUpdate.offer(info("size" to (AppUpdate.MAX_SIZE + 1).toDouble()), "2.214.0", null))
        assertNull("a fraction", AppUpdate.offer(info("size" to 10.5), "2.214.0", null))
        assertNull("a path in the version", AppUpdate.offer(info("version" to "../2.215.0"), "2.214.0", null))
        assertNull("a fourth part", AppUpdate.offer(info("version" to "2.215.0.1"), "2.214.0", null))
        assertNull("not a map", AppUpdate.offer(listOf(1), "2.214.0", null))
        assertNull(AppUpdate.offer(null, "2.214.0", null))
    }

    @Test
    fun gestureRects() {
        assertEquals(GestureRect(346, 632, 44, 88), GestureRect.parse("346,632,44,88"))
        assertTrue(GestureRect(346, 632, 44, 88).contains(389.5f, 700f))
        assertFalse(GestureRect(346, 632, 44, 88).contains(345f, 700f))
        assertFalse(GestureRect(346, 632, 44, 88).contains(360f, 720f))
        for (bad in listOf("", "none", "1,2,3", "1,2,3,4,5", "-1,2,3,4", "1.5,2,3,4", "1,2,0,4", "1,2,3,401", " 1,2,3,4", "1,2,3,4\n", "123456,1,1,1")) {
            assertNull(bad, GestureRect.parse(bad))
        }
    }

    @Test
    fun backGuard() {
        val guard = BackGuard()
        assertFalse(guard.blocks(0))
        guard.touchDown(onHandle = true)
        assertTrue("while the finger is on the handle", guard.blocks(10))
        guard.touchUp(100)
        assertTrue(guard.blocks(100 + BackGuard.UP_MS - 1))
        assertFalse(guard.blocks(100 + BackGuard.UP_MS))

        guard.touchDown(onHandle = true)
        guard.touchCancel(1000)
        assertTrue("the system took the touch", guard.blocks(1000 + BackGuard.CANCEL_MS - 1))
        assertFalse(guard.blocks(1000 + BackGuard.CANCEL_MS))

        guard.touchDown(onHandle = true)
        guard.touchCancel(5000)
        guard.touchDown(onHandle = false)
        assertFalse("a touch elsewhere ends the guard", guard.blocks(5001))
        guard.touchCancel(5002)
        assertFalse("a touch elsewhere that the system takes is a real Back", guard.blocks(5003))
    }

    @Test
    fun gestureMessages() {
        val server = "https://t01.example.com"
        assertEquals(PageMessage.GestureArea(GestureRect(1, 2, 3, 4)), UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", true, server, server))
        assertEquals(PageMessage.GestureArea(null), UrlPolicy.pageMessage("tagentGesture", "none", true, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", false, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", true, "https://other.example.com", server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "all", true, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", null, true, server, server))
    }
}
