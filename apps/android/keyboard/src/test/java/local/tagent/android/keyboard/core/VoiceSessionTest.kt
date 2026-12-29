package local.tagent.android.keyboard.core

import local.tagent.android.core.ImeBridge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceSessionTest {
    @Test
    fun theWordsAreTheFinishedSentencesAndTheOneBeingSaid() {
        val session = VoiceSession(0)
        session.result("ni", final = false)
        session.result("ni hao", final = true)
        session.result(" shi", final = false)
        assertEquals("ni hao shi", session.text)
    }

    @Test
    fun releaseCommitsCancelsOrIsTooShort() {
        assertEquals(VoiceSession.Release.COMMIT, VoiceSession(0).release(1000))
        assertEquals(VoiceSession.Release.TOO_SHORT, VoiceSession(0).release(100))
        val up = VoiceSession(0).apply { slid(VoiceSession.CANCEL_DP) }
        assertTrue(up.cancelling)
        assertEquals(VoiceSession.Release.CANCEL, up.release(1000))
        // Sliding back down takes the cancel back.
        up.slid(10f)
        assertFalse(up.cancelling)
        assertEquals(VoiceSession.Release.COMMIT, up.release(1000))
    }

    @Test
    fun theTokenAnswerSaysWhyItCannotWork() {
        assertEquals(VoiceProblem.NOT_SIGNED_IN, TokenAnswer.of(ImeBridge.NOT_SIGNED_IN, "").problem)
        assertEquals(VoiceProblem.NOT_SIGNED_IN, TokenAnswer.of(401, "{}").problem)
        assertEquals(VoiceProblem.OFFLINE, TokenAnswer.of(0, "").problem)
        assertEquals(VoiceProblem.UNAVAILABLE, TokenAnswer.of(404, "<html>").problem)
        assertEquals(VoiceProblem.MAIN_ENGINE_ONLY, TokenAnswer.of(409, "{\"error\":\"APP_MAIN_ENGINE_ONLY\"}").problem)
        assertEquals(VoiceProblem.NOT_CONFIGURED, TokenAnswer.of(409, "{\"error\":\"Voice input not configured yet\"}").problem)
        val other = TokenAnswer.of(502, "{\"error\":\"The speech recognition service timed out; please retry\"}")
        assertEquals(VoiceProblem.ENGINE, other.problem)
        assertEquals("The speech recognition service timed out; please retry", other.detail)
    }

    @Test
    fun onlySecureAddressesAreAccepted() {
        val good = TokenAnswer.of(200, "{\"provider\":\"tencent\",\"url\":\"wss://asr.cloud.tencent.com/x?signature=s\",\"model\":\"16k_zh_en\"}")
        assertNull(good.problem)
        assertTrue(good.config!!.tencent)
        assertEquals(VoiceProblem.ENGINE, TokenAnswer.of(200, "{\"provider\":\"tencent\",\"url\":\"ws://x/y\"}").problem)
        assertEquals(VoiceProblem.ENGINE, TokenAnswer.of(200, "{\"url\":\"wss://x/y\"}").problem)
        assertEquals("t", TokenAnswer.of(200, "{\"url\":\"wss://x/y\",\"token\":\"t\"}").config!!.token)
    }
}
