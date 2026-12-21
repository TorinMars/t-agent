package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LineFadeTest {
    @Test
    fun theLineIsFullUntilItHasRestedThreeSeconds() {
        assertEquals(1f, LineFade.target(1000, 1000, touching = false, ballOut = false), 0f)
        assertEquals(1f, LineFade.target(1000, 3999, touching = false, ballOut = false), 0f)
        assertEquals(0.35f, LineFade.target(1000, 4000, touching = false, ballOut = false), 0f)
        assertEquals(0.35f, LineFade.target(1000, 90000, touching = false, ballOut = false), 0f)
    }

    @Test
    fun aTouchOrAChangeOfStateMakesItFullAgain() {
        assertEquals(1f, LineFade.target(1000, 90000, touching = true, ballOut = false), 0f)
        assertEquals(1f, LineFade.target(89000, 90000, touching = false, ballOut = false), 0f)
    }

    @Test
    fun itIsNotDrawnWhileTheBallIsOut() {
        assertEquals(0f, LineFade.target(1000, 1000, touching = false, ballOut = true), 0f)
        assertEquals(0f, LineFade.target(1000, 90000, touching = true, ballOut = true), 0f)
    }

    @Test
    fun theTimerRunsOnlyWhileTheLineIsBrightAndResting() {
        assertEquals(3000L, LineFade.fadeDelayMs(1000, 1000, touching = false, ballOut = false))
        assertEquals(500L, LineFade.fadeDelayMs(1000, 3500, touching = false, ballOut = false))
        assertNull(LineFade.fadeDelayMs(1000, 4000, touching = false, ballOut = false))
        assertNull(LineFade.fadeDelayMs(1000, 1000, touching = true, ballOut = false))
        assertNull(LineFade.fadeDelayMs(1000, 1000, touching = false, ballOut = true))
    }

    @Test
    fun theNumbers() {
        assertEquals(3000L, LineFade.IDLE_MS)
        assertEquals(300L, LineFade.FADE_MS)
    }
}
