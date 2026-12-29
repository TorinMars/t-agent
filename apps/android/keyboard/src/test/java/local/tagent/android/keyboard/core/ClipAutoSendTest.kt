package local.tagent.android.keyboard.core

import local.tagent.android.core.ClipMarks
import org.junit.Assert.assertEquals
import org.junit.Test

class ClipAutoSendTest {
    private fun clip(text: String? = "hello", label: String? = null, sensitive: Boolean = false, received: Boolean = false, at: Long = 1000) =
        CopiedClip(text, label, sensitive, received, at)

    private fun decide(clip: CopiedClip, enabled: Boolean = true, password: Boolean = false, late: Boolean = false, now: Long = 2000, rules: ClipAutoSend = ClipAutoSend()) =
        rules.decide(clip, now, enabled, password, late)

    @Test
    fun aNewTextIsSent() = assertEquals(ClipAutoSend.Decision.SEND, decide(clip()))

    @Test
    fun whatIsSkipped() {
        assertEquals(ClipAutoSend.Decision.OFF, decide(clip(), enabled = false))
        assertEquals(ClipAutoSend.Decision.SENSITIVE, decide(clip(sensitive = true)))
        assertEquals(ClipAutoSend.Decision.PASSWORD_FIELD, decide(clip(), password = true))
        assertEquals(ClipAutoSend.Decision.OWN, decide(clip(received = true)))
        assertEquals(ClipAutoSend.Decision.OWN, decide(clip(label = ClipMarks.LABEL)))
        assertEquals(ClipAutoSend.Decision.EMPTY, decide(clip(text = "")))
        assertEquals(ClipAutoSend.Decision.EMPTY, decide(clip(text = "  \n")))
        assertEquals(ClipAutoSend.Decision.EMPTY, decide(clip(text = null)))
        assertEquals(ClipAutoSend.Decision.TOO_LARGE, decide(clip(text = "x".repeat(ClipAutoSend.MAX_CHARS + 1))))
        assertEquals(ClipAutoSend.Decision.SEND, decide(clip(text = "x".repeat(ClipAutoSend.MAX_CHARS))))
    }

    @Test
    fun theSameTextIsNotSentTwice() {
        val rules = ClipAutoSend()
        assertEquals(ClipAutoSend.Decision.SEND, decide(clip(at = 1), rules = rules))
        assertEquals(ClipAutoSend.Decision.REPEATED, decide(clip(at = 2), rules = rules))
        assertEquals(ClipAutoSend.Decision.SEND, decide(clip(text = "other", at = 3), rules = rules))
    }

    @Test
    fun aClipSeenLateMustBeNewAndAtMostFiveMinutesOld() {
        assertEquals(ClipAutoSend.Decision.SEND, decide(clip(at = 10_000), late = true, now = 10_000 + ClipAutoSend.FRESH_MS))
        assertEquals(ClipAutoSend.Decision.OLD, decide(clip(at = 10_000), late = true, now = 10_001 + ClipAutoSend.FRESH_MS))
        assertEquals(ClipAutoSend.Decision.OLD, decide(clip(at = 0), late = true))
        // Decided before (kept across a restart): not again.
        assertEquals(ClipAutoSend.Decision.OLD, decide(clip(at = 1000), late = true, rules = ClipAutoSend(1000)))
    }

    @Test
    fun aCopyMadeInAPasswordFieldOrWhileOffIsNotSentLater() {
        for (first in listOf(true, false)) {
            val rules = ClipAutoSend()
            if (first) decide(clip(at = 1000), password = true, rules = rules) else decide(clip(at = 1000), enabled = false, rules = rules)
            assertEquals(ClipAutoSend.Decision.OLD, decide(clip(at = 1000), late = true, rules = rules))
        }
    }
}
