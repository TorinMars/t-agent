package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BubbleHoldTest {
    private val first = Any()
    private val second = Any()

    @Test
    fun aFastTapStaysSeenAndALongOneGoesAtOnce() {
        val hold = BubbleHold()
        hold.show(first, 1000)
        assertEquals(BubbleHold.MIN_MS - 10, hold.lift(first, 1010))
        assertEquals(0L, hold.lift(first, 1500))
    }

    @Test
    fun aNewPressTakesTheBubbleAndTheOldKeyChangesNothing() {
        val hold = BubbleHold()
        hold.show(first, 1000)
        hold.show(second, 1005)
        assertNull(hold.lift(first, 1010))
        assertFalse(hold.remove(first))
        assertTrue(hold.remove(second))
        assertNull(hold.lift(second, 1020))
    }

    @Test
    fun aPasswordFieldFollowsTheSystemSetting() {
        assertTrue(bubbleAllowed(secure = false) { error("not read") })
        assertTrue(bubbleAllowed(secure = true) { true })
        assertFalse(bubbleAllowed(secure = true) { false })
    }
}
