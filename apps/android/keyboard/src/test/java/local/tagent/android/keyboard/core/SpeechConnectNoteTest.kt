package local.tagent.android.keyboard.core

import local.tagent.android.core.WsException
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException

/** The technical note after the sentence of a connection that did not work: the status or kind of error and the host, never the address or its token. */
class SpeechConnectNoteTest {
    private val url = "wss://speech.example/asr/v2/1?secretid=SECRET&signature=SIGNATURE"

    @Test
    fun aRefusedUpgradeSaysTheStatusAndIsNotANetworkProblem() {
        for (status in listOf(401, 403)) {
            val failure = connectFailure(WsException("The engine answered $status", status), url)
            assertEquals(SpeechFailure(SpeechFailure.Kind.REFUSED, "HTTP $status, speech.example"), failure)
        }
    }

    @Test
    fun anErrorSaysItsKindAndNeverItsMessage() {
        assertEquals("UnknownHostException, speech.example", connectFailure(UnknownHostException(url), url).detail)
        assertEquals("SSLHandshakeException, speech.example", connectFailure(SSLHandshakeException(url), url).detail)
        assertEquals(SpeechFailure.Kind.CONNECT, connectFailure(IllegalArgumentException(url), url).kind)
        assertEquals("The certificate does not match the address, speech.example", connectFailure(WsException("The certificate does not match the address"), url).detail)
        assertEquals("IllegalArgumentException", connectFailure(IllegalArgumentException("x"), "not an address").detail)
    }

    @Test
    fun aClosedConnectionSaysItsCodeAndTheHost() {
        var heard: SpeechFailure? = null
        val socket = object : SpeechSocket {
            override fun sendText(text: String) {}
            override fun sendBinary(bytes: ByteArray) {}
            override fun close() {}
        }
        val listener = object : SpeechListener {
            override fun onReady() {}
            override fun onResult(text: String, sentenceId: Long, final: Boolean) {}
            override fun onDone() {}
            override fun onError(failure: SpeechFailure) { heard = failure }
        }
        SpeechRecognizer(SpeechConfig("tencent", url), socket, { _, _ -> {} }, listener).onClosed(1006)
        assertEquals(SpeechFailure(SpeechFailure.Kind.CLOSED, "close 1006, speech.example"), heard)
    }
}
