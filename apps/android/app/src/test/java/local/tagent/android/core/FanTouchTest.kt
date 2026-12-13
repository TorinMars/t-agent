package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// The touch of the fan itself (the long press, its stay-down hand-overs) is LineTouch's: LineTouchTest. What is left here is the fan's two switches and the counter.
class FanTouchTest {
    @Test
    fun theFanSettingsAreOnByDefaultAndTheCounterStopsAtThree() {
        val settings = FloatBallSettings(MemoryStore())
        assertTrue(settings.fanOnLongPress)
        assertTrue(settings.fanHints)
        assertEquals(0, settings.fanOpened)
        settings.fanOnLongPress = false
        settings.fanHints = false
        assertFalse(settings.fanOnLongPress)
        assertFalse(settings.fanHints)
        for (i in 1..6) settings.fanOpened = settings.fanOpened + 1
        assertEquals(FanRules.TEACH_OPENINGS, settings.fanOpened)
        val store = MemoryStore()
        store.putString(FloatBallSettings.KEY_FAN_OPENED, "junk")
        assertEquals(0, FloatBallSettings(store).fanOpened)
        store.putString(FloatBallSettings.KEY_FAN_OPENED, "-4")
        assertEquals(0, FloatBallSettings(store).fanOpened)
        assertEquals("tagent.floatball.fan", FloatBallSettings.KEY_FAN)
        assertEquals("tagent.floatball.fanHints", FloatBallSettings.KEY_FAN_HINTS)
    }
}
