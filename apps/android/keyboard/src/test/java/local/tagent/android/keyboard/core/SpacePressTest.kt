package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpacePressTest {
    @Test
    fun aDragTypesNoSpaceAndNeverEndsVoice() {
        val press = SpacePress()
        press.down()
        assertTrue(press.drag())
        assertFalse(press.held(true))
        assertEquals(SpacePress.End.NOTHING, press.end(true))
        press.down()
        press.held(true)
        assertFalse(press.drag())
        assertEquals(SpacePress.End.VOICE_RELEASE, press.end(true))
    }

    private val press = SpacePress()

    @Test
    fun aTapTypesWhenTheFingerLifts() {
        press.down()
        assertFalse(press.speaking)
        assertEquals(SpacePress.End.SPACE, press.end(lifted = true))
        assertEquals(SpacePress.End.NOTHING, press.end(lifted = true))
    }

    @Test
    fun anotherKeyTypesTheSpaceFirstAndOnlyOnce() {
        press.down()
        assertTrue(press.otherKey())
        assertFalse(press.otherKey())
        // The long press that would still come does nothing, and lifting types nothing more.
        assertFalse(press.held(offered = true))
        assertEquals(SpacePress.End.NOTHING, press.end(lifted = true))
    }

    @Test
    fun aHoldSpeaksAndTypesNoSpace() {
        press.down()
        assertTrue(press.held(offered = true))
        assertTrue(press.speaking)
        // A second finger on another key neither types a space nor ends the recording.
        assertFalse(press.otherKey())
        assertTrue(press.speaking)
        assertEquals(SpacePress.End.VOICE_RELEASE, press.end(lifted = true))
        assertFalse(press.speaking)
    }

    @Test
    fun aTouchTakenAwayCancels() {
        press.down()
        assertEquals(SpacePress.End.NOTHING, press.end(lifted = false))
        press.down()
        press.held(offered = true)
        assertEquals(SpacePress.End.VOICE_CANCEL, press.end(lifted = false))
    }

    @Test
    fun whereVoiceIsOffAHoldIsOnlyASpace() {
        press.down()
        assertFalse(press.held(offered = false))
        assertEquals(SpacePress.End.SPACE, press.end(lifted = true))
    }

    @Test
    fun voiceIsOfferedOnlyWhereItMayBeUsed() {
        assertTrue(voiceOffered(Field(), switchedOn = true))
        assertFalse(voiceOffered(Field(), switchedOn = false))
        assertFalse(voiceOffered(Field(secure = true), switchedOn = true))
        assertFalse(voiceOffered(Field(noLearning = true), switchedOn = true))
    }
}
