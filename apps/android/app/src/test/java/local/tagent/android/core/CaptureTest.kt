package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.GZIPOutputStream

class CaptureTest {
    private fun b64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)
    private fun gzip(text: String): ByteArray = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(text.toByteArray()) } }.toByteArray()

    @Test
    fun linesAreTrimmedWithoutBlanksOrRepeats() {
        assertEquals(listOf("example.com", "*.api.test"), Capture.lines(" example.com \n\n*.api.test\r\nexample.com\n"))
        assertEquals(emptyList<String>(), Capture.lines(""))
    }

    @Test
    fun theConfigurePayloadCarriesTheUidsOfInstalledApps() {
        val settings = Capture.Settings(enabled = true, https = true, domains = listOf("example.com"), paths = listOf("re:^/api"), packages = listOf("com.b", "com.a", "gone.app"))
        val sent = Json.parse(Capture.configurePayload(settings) { mapOf("com.a" to 10100, "com.b" to 10100)[it] }) as Map<*, *>
        assertEquals(true, sent["enabled"])
        assertEquals(true, sent["https"])
        assertEquals(false, sent["tls12Only"])
        assertEquals(listOf("com.b", "com.a", "gone.app"), sent["packages"])
        assertEquals(listOf(10100.0), sent["uids"]) // shared UIDs once, an app that is not installed has none
        assertEquals(listOf("re:^/api"), sent["paths"])
    }

    @Test
    fun requestsAndErrors() {
        assertEquals(mapOf("command" to "get", "payload" to "7"), Json.parse(Capture.request("get", "7")))
        assertEquals("The capture core did not answer", Capture.error(null))
        assertEquals("Invalid domain: x y", Capture.error(Capture.parse("""{"error":"Invalid domain: x y"}""")))
        assertNull(Capture.error(Capture.parse("""{"ok":true}""")))
        assertNull(Capture.parse("not json"))
    }

    @Test
    fun recordsAreRead() {
        val answer = Capture.parse("""{"records":[{"id":2,"time":1700000000000,"uid":10123,"method":"POST","url":"https://a.test/x","status":201,"durationMs":35},{"id":1,"uid":-1,"method":"GET","url":"http://b.test/","status":0,"error":"Upstream request failed"},{"nope":1}],"lastError":""}""")
        val records = Capture.records(answer)
        assertEquals(2, records.size)
        assertEquals(2L, records[0].id)
        assertEquals(10123, records[0].uid)
        assertEquals(201, records[0].status)
        assertEquals("Upstream request failed", records[1].error)
        assertEquals(-1, records[1].uid)
        assertEquals(emptyList<Capture.Record>(), Capture.records(null))
    }

    @Test
    fun bodiesArePreviewedAsTextGzipOrBase64() {
        assertEquals(Capture.Kind.EMPTY, Capture.preview("", "", false).kind)
        val text = Capture.preview(b64("{\"a\":1}\n".toByteArray()), "Content-Type: application/json", false)
        assertEquals(Capture.Kind.TEXT, text.kind)
        assertEquals("{\"a\":1}\n", text.text)
        val zipped = Capture.preview(b64(gzip("hello gzip")), "Content-Encoding: gzip\r\n", true)
        assertEquals(Capture.Kind.GZIP_TEXT, zipped.kind)
        assertEquals("hello gzip", zipped.text)
        assertTrue(zipped.truncated)
        val binary = byteArrayOf(0, 1, 2, 3, -1, -2)
        assertEquals(Capture.Kind.BASE64, Capture.preview(b64(binary), "", false).kind)
        assertEquals(b64(binary), Capture.preview(b64(binary), "", false).text)
        assertEquals(Capture.Kind.BASE64, Capture.preview("%%%", "", false).kind)
        // A body cut inside a character (the 8 KiB limit) still reads as text.
        val cut = "ééé".toByteArray().let { it.copyOf(it.size - 1) }
        assertEquals("éé", Capture.preview(b64(cut), "", true).text)
        // A cut gzip stream gives what came before the cut.
        val long = gzip("x".repeat(5000))
        assertTrue(Capture.gunzip(long.copyOf(long.size - 8))!!.isNotEmpty())
        assertNull(Capture.gunzip(byteArrayOf(1, 2, 3)))
    }

    @Test
    fun anExportKeepsTheRawBodies() {
        val record = Capture.Record(3, 1, 10000, "GET", "https://a.test/", 200, 5, requestBody = "AAE=", responseTruncated = true)
        val json = Json.parse(Capture.exportJson(record)) as Map<*, *>
        assertEquals("AAE=", json["requestBody"])
        assertEquals("base64", json["bodyEncoding"])
        assertEquals(true, json["responseTruncated"])
        assertFalse(json.containsKey("pem"))
    }

    @Test
    fun uidQuestionsAreParsedAsLiteralAddressesOnly() {
        val q = CaptureUid.parse("tcp 172.19.0.1:40000 93.184.216.34:443")!!
        assertEquals(CaptureUid.TCP, q.protocol)
        assertEquals("172.19.0.1", q.sourceHost)
        assertEquals(443, q.targetPort)
        val v6 = CaptureUid.parse("udp [fdfe:dcba:9876::1]:5353 [2001:db8::1]:443")!!
        assertEquals(CaptureUid.UDP, v6.protocol)
        assertEquals("2001:db8::1", v6.targetHost)
        for (bad in listOf("", "icmp 1.1.1.1:1 2.2.2.2:2", "tcp example.com:80 1.1.1.1:80", "tcp 1.1.1.1 2.2.2.2:2", "tcp 1.1.1.1:99999 2.2.2.2:2", "tcp 1.1.1.1:1 2.2.2.2:2 extra")) {
            assertNull(bad, CaptureUid.parse(bad))
        }
    }
}
