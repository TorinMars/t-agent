package local.tagent.android.core

import org.junit.Assert.assertEquals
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

    @Test
    fun wordSyncIsOffUntilItIsTurnedOn() {
        val settings = KeyboardSettings(MemoryStore())
        assertFalse(settings.wordSync)
        assertTrue(settings.set(ImeBridge.SETTING_WORD_SYNC, true))
        assertTrue(settings.wordSync)
    }

    @Test
    fun itStartsInEnglishUntilAnotherChoiceIsMade() {
        val settings = KeyboardSettings(MemoryStore())
        assertEquals("english", settings.start)
        settings.start = "last"
        assertEquals("last", settings.start)
        settings.start = "other"
        assertEquals("last", settings.start)
    }
}
