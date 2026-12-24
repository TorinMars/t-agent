package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EdgeDrawerTest {
    @Test
    fun edgeZone() {
        assertTrue(EdgeDrawer.atLeftEdge(0f, 79, 2.625f))
        assertTrue(EdgeDrawer.atLeftEdge(78f, 79, 2.625f))
        assertFalse(EdgeDrawer.atLeftEdge(79f, 79, 2.625f))
        assertFalse("the right side of the screen", EdgeDrawer.atLeftEdge(1079f, 79, 2.625f))
        // No inset reported: 24 dp.
        assertTrue(EdgeDrawer.atLeftEdge(62f, 0, 2.625f))
        assertFalse(EdgeDrawer.atLeftEdge(63f, 0, 2.625f))
    }

    @Test
    fun oneSwipeIsOneThing() {
        assertEquals(BackChoice.DRAWER, EdgeDrawer.choose(true, BackEdge.LEFT, false))
        assertEquals("the system says right: the guard is not asked", BackChoice.BACK, EdgeDrawer.choose(true, BackEdge.RIGHT, true))
        assertEquals(BackChoice.DRAWER, EdgeDrawer.choose(true, BackEdge.NONE, true))
        assertEquals("a Back key or button with no touch at the edge", BackChoice.BACK, EdgeDrawer.choose(true, BackEdge.NONE, false))
        for (edge in BackEdge.values()) assertEquals("the switch off", BackChoice.BACK, EdgeDrawer.choose(false, edge, true))
    }

    @Test
    fun aKeyIsNoEdge() {
        assertEquals("Android 15 says left for a Back key, with no point", BackEdge.NONE, EdgeDrawer.edgeOf(BackEdge.LEFT, 0f, 0f))
        assertEquals("a finger at x 0", BackEdge.LEFT, EdgeDrawer.edgeOf(BackEdge.LEFT, 0f, 500f))
        assertEquals(BackEdge.RIGHT, EdgeDrawer.edgeOf(BackEdge.RIGHT, 1079f, 500f))
    }

    @Test
    fun guardOfTheLeftEdge() {
        // The same rule as the handle's: down, shortly after the lift, and longer after the system took the touch.
        val guard = BackGuard()
        guard.touchDown(onHandle = EdgeDrawer.atLeftEdge(5f, 79, 2.625f))
        assertTrue(guard.blocks(10))
        guard.touchCancel(100)
        assertTrue(guard.blocks(100 + BackGuard.CANCEL_MS - 1))
        assertFalse(guard.blocks(100 + BackGuard.CANCEL_MS))
        guard.touchDown(onHandle = EdgeDrawer.atLeftEdge(5f, 79, 2.625f))
        guard.touchUp(200)
        assertTrue(guard.blocks(200 + BackGuard.UP_MS - 1))
        assertFalse(guard.blocks(200 + BackGuard.UP_MS))
        guard.touchDown(onHandle = EdgeDrawer.atLeftEdge(1070f, 79, 2.625f))
        guard.touchCancel(300)
        assertFalse("a right edge swipe", guard.blocks(301))
    }

    @Test
    fun strip() {
        assertEquals(GestureRect(0, 423, 64, 200), EdgeDrawer.strip(844, null))
        assertEquals("a short page: all of it", GestureRect(0, 0, 64, 150), EdgeDrawer.strip(150, null))
        assertEquals("a handle on the right edge takes nothing from the left", GestureRect(0, 423, 64, 200), EdgeDrawer.strip(844, GestureRect(340, 500, 50, 72)))
        // A handle at the left edge, inside the preferred part: the rest of the budget, beside it.
        val handle = GestureRect(0, 500, 44, 72)
        val strip = EdgeDrawer.strip(844, handle)!!
        assertEquals(128, strip.height)
        assertTrue(strip.y + strip.height <= handle.y || strip.y >= handle.y + handle.height)
        // Elsewhere on the edge: the preferred place, shorter.
        assertEquals(GestureRect(0, 459, 64, 128), EdgeDrawer.strip(844, GestureRect(0, 100, 44, 72)))
        // Near the bottom: the strip goes above it and never past the page.
        val low = EdgeDrawer.strip(400, GestureRect(0, 300, 44, 72))!!
        assertTrue(low.y >= 0 && low.y + low.height <= 300)
        assertNull(EdgeDrawer.strip(0, null))
    }

    @Test
    fun scripts() {
        assertEquals("window.tagentEdge={on:true,keyboard:false};", EdgeDrawer.stateScript(true, false))
        assertEquals("window.h5EdgeDrawer&&window.h5EdgeDrawer('move',120,300,0.400)", EdgeDrawer.driveScript(EdgeDrawer.Step.MOVE, 120, 300, 0.4f))
        assertEquals("window.h5EdgeDrawer&&window.h5EdgeDrawer('open',0,0,0.000)", EdgeDrawer.driveScript(EdgeDrawer.Step.OPEN))
    }

    @Test
    fun readyMessage() {
        val server = "https://t01.example.com"
        assertEquals(PageMessage.EdgeReady, UrlPolicy.pageMessage("tagentApp", "edge:ready", true, server, server))
        assertNull(UrlPolicy.pageMessage("tagentApp", "edge:ready", false, server, server))
    }
}
