package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UnreachableReasonTest {
    @Test
    fun timeoutsAreToldApart() {
        assertEquals(UnreachableReason.READ_TIMEOUT, UnreachableReason.of(java.net.SocketTimeoutException("Read timed out")))
        assertEquals(UnreachableReason.CONNECT_TIMEOUT, UnreachableReason.of(java.net.SocketTimeoutException("failed to connect to /1.2.3.4 (port 443) after 6000ms")))
        assertEquals(UnreachableReason.CONNECT_TIMEOUT, UnreachableReason.of(java.net.ConnectException("Connection timed out")))
    }

    @Test
    fun connectionFailuresAreToldApart() {
        assertEquals(UnreachableReason.NO_HOST, UnreachableReason.of(java.net.UnknownHostException("Unable to resolve host: No address associated with hostname")))
        assertEquals(UnreachableReason.REFUSED, UnreachableReason.of(java.net.ConnectException("Connection refused")))
        assertEquals(UnreachableReason.REFUSED, UnreachableReason.of(java.net.ConnectException("failed to connect to /1.2.3.4 (port 443) after 6000ms: isConnected failed: ECONNREFUSED (Connection refused)")))
        assertEquals(UnreachableReason.NO_ROUTE, UnreachableReason.of(java.net.ConnectException("Network is unreachable")))
        assertEquals(UnreachableReason.NO_ROUTE, UnreachableReason.of(java.net.NoRouteToHostException("No route to host")))
        assertEquals(UnreachableReason.CONNECT_FAILED, UnreachableReason.of(java.net.ConnectException("something else")))
    }

    @Test
    fun resetAndSecureConnection() {
        assertEquals(UnreachableReason.RESET, UnreachableReason.of(java.net.SocketException("Connection reset")))
        assertEquals(UnreachableReason.RESET, UnreachableReason.of(java.io.EOFException("unexpected end of stream")))
        assertEquals(UnreachableReason.RESET, UnreachableReason.of(javax.net.ssl.SSLException("Read error")))
        assertEquals(UnreachableReason.TLS, UnreachableReason.of(javax.net.ssl.SSLHandshakeException("Handshake failed")))
        assertEquals(UnreachableReason.RESET, UnreachableReason.of(javax.net.ssl.SSLHandshakeException("cut").also { it.initCause(java.net.SocketException("Connection reset")) }))
        val cert = javax.net.ssl.SSLHandshakeException("validation failed").also { it.initCause(java.security.cert.CertificateException("expired")) }
        assertEquals(UnreachableReason.CERTIFICATE, UnreachableReason.of(cert))
        assertEquals(UnreachableReason.CERTIFICATE, UnreachableReason.of(javax.net.ssl.SSLPeerUnverifiedException("no certificate")))
        assertEquals(UnreachableReason.OTHER, UnreachableReason.of(IllegalStateException("x")))
    }

    @Test
    fun aReasonCarriesNoAddress() {
        val reason = UnreachableReason.of(java.net.ConnectException("failed to connect to /10.0.0.7 (port 443): ECONNREFUSED"))
        assertEquals("UnreachableReason(REFUSED)", reason.toString())
        assertEquals("UnreachableReason(HTTP 502)", UnreachableReason.http(502).toString())
        assertEquals(UnreachableReason.http(504), UnreachableReason.http(504))
    }

    @Test
    fun theLineSaysHowLongAgo() {
        assertNull(UnreachableLine.of(null, 1_000L))
        val last = LastFailure(UnreachableReason.http(502), 1_000_000L)
        assertEquals(UnreachableLine(EngineNodes.Ago(EngineNodes.AgoUnit.NOW, 0), UnreachableReason.http(502)), UnreachableLine.of(last, 1_030_000L))
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.MINUTES, 2), UnreachableLine.of(last, 1_000_000L + 125_000L)?.ago)
        assertEquals(EngineNodes.Ago(EngineNodes.AgoUnit.HOURS, 3), UnreachableLine.of(last, 1_000_000L + 3 * 3_600_000L)?.ago)
        // A clock that went back does not give a negative time.
        assertEquals(EngineNodes.AgoUnit.NOW, UnreachableLine.of(last, 500_000L)?.ago?.unit)
    }
}
