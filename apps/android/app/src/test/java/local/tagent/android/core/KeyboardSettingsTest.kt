package local.tagent.android.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyboardSettingsTest {
    @Test
    fun bothSwitchesAreOnUntilTheyAreTurnedOff() {
        val settings = KeyboardSettings(MemoryStore())
        assertTrue(settings.voice)
        assertTrue(settings.clipSend)
        assertTrue(settings.set(ImeBridge.SETTING_CLIP_SEND, false))
        assertFalse(settings.clipSend)
        assertTrue(settings.voice)
        assertFalse(settings.set("other", false))
    }
}
