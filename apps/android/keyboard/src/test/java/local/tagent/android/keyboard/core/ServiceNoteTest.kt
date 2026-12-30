package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServiceNoteTest {
    private val signed = "wss://asr.cloud.tencent.com/asr/v2/1250000000?secretid=AKIDexampleexample&signature=c2lnbmF0dXJl%3D&voice_id=abc"
    private val tencent = SpeechConfig("tencent", signed)
    private val bailian = SpeechConfig("bailian", "wss://dashscope.example.com/api-ws/v1/inference", token = "st-0123456789abcdef")

    @Test
    fun theCodeAndTheReasonAreQuoted() {
        assertEquals("Tencent 4004: resource pack exhausted", serviceNote(tencent, "4004", "resource pack  exhausted\n"))
        assertEquals("Tencent 4005", serviceNote(tencent, "4005", ""))
        assertEquals("Bailian InvalidApiKey: Invalid API-key provided.", serviceNote(bailian, "InvalidApiKey", "Invalid API-key provided."))
        assertEquals("Bailian Throttling.RateQuota", serviceNote(bailian, "Throttling.RateQuota", ""))
    }

    @Test
    fun aLongReasonIsCut() {
        val note = serviceNote(tencent, "4004", "over ".repeat(60))
        assertTrue(note.endsWith("\u2026"))
        assertTrue(note.length <= "Tencent 4004: ".length + 81)
    }

    @Test
    fun noAddressTokenOrKeyIsEverPartOfIt() {
        val reasons = listOf(
            "request $signed was refused",
            "bad url asr.cloud.tencent.com/asr/v2/1250000000?secretid=AKIDexampleexample",
            "secretid: AKIDexampleexample is not authorized",
            "signature=c2lnbmF0dXJl%3D mismatch",
            "token st-0123456789abcdef expired, Authorization: Bearer abc123def456",
            "key sk-abcdef0123456789 rejected from 10.1.2.3",
            "value Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZg== and appid 1250000000",
        )
        val secrets = listOf("://", "tencent.com", "AKID", "c2lnbm", "st-0123", "sk-abc", "abc123def456", "Zm9vYmFy", "1250000000", "10.1.2.3")
        for (config in listOf(tencent, bailian)) for (reason in reasons) {
            val note = serviceNote(config, "4002", reason)
            for (secret in secrets) assertFalse("$secret in $note", note.contains(secret))
        }
        assertFalse(serviceNote(bailian, "st-0123456789abcdef", "").contains("0123"))
    }

    @Test
    fun aRefusalCarriesIt() {
        var failure: SpeechFailure? = null
        val listener = object : SpeechListener {
            override fun onReady() {}
            override fun onResult(text: String, sentenceId: Long, final: Boolean) {}
            override fun onDone() {}
            override fun onError(f: SpeechFailure) { failure = f }
        }
        val socket = object : SpeechSocket {
            override fun sendText(text: String) {}
            override fun sendBinary(bytes: ByteArray) {}
            override fun close() {}
        }
        val recognizer = SpeechRecognizer(tencent, socket, SpeechScheduler { _, _ -> {} }, listener)
        recognizer.onOpen()
        recognizer.onMessage("{\"code\":4005,\"message\":\"account is overdue\"}")
        assertEquals(SpeechFailure(SpeechFailure.Kind.QUOTA, "Tencent 4005: account is overdue"), failure)
    }
}
