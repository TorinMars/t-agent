package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlsTest {
    @Test
    fun typedAddresses() {
        val cases = listOf(
            "192.168.1.20:3000" to "http://192.168.1.20:3000",
            "t01.example.com" to "https://t01.example.com",
            "localhost:3000" to "http://localhost:3000",
            "http://t01.local:3000/h5?x=1#y" to "http://t01.local:3000",
            "https://a.com/" to "https://a.com",
            "https://a.com/some/page" to "https://a.com",
            "HTTPS://EXAMPLE.com" to "https://example.com",
            "mac-mini.local" to "http://mac-mini.local",
            "mac-mini" to "http://mac-mini",
            "[::1]:3000" to "http://[::1]:3000",
            "  https://a.com  " to "https://a.com",
            "a.com:8443" to "https://a.com:8443",
            "10.0.0.5" to "http://10.0.0.5",
            "https://a.com:443" to "https://a.com:443",
            "http://a.com:80/x" to "http://a.com:80",
            "192.168.1.20:3000/h5" to "http://192.168.1.20:3000",
        )
        for ((typed, expected) in cases) assertEquals("typed \"$typed\"", expected, Urls.manualAddress(typed))
    }

    @Test
    fun typedAddressesThatAreRefused() {
        val refused = listOf(
            "", "   ", "a b", "ftp://a.com", "https://user:pw@a.com", "https://user@a.com", "user@host.com", "https://a.com:99999",
            "https://", "t-agent://pair?d=x", "javascript:alert(1)", "file:///etc/passwd", "https://a.com:0", "https://a.com:",
        )
        for (typed in refused) assertNull("typed \"$typed\"", Urls.manualAddress(typed))
        assertNull(Urls.manualAddress("https://" + "a".repeat(300) + ".com"))
    }

    @Test
    fun validatedBase() {
        assertEquals("https://a.com", Urls.validatedBase("https://a.com/"))
        assertEquals("http://a.com:3000", Urls.validatedBase("http://a.com:3000"))
        assertNull(Urls.validatedBase("https://a.com/a b"))
        assertNull(Urls.validatedBase("https://a.com/\u0007"))
        assertNull(Urls.validatedBase("https://a.com/a//b"))
        assertNull(Urls.validatedBase("https://a.com/a/../b"))
        assertNull(Urls.validatedBase("https://a.com/<script>"))
        assertEquals("https://a.com/t01", Urls.validatedBase("https://a.com/t01/"))
        assertEquals("http://[::1]:3000", Urls.validatedBase("http://[::1]:3000"))
        assertNull(Urls.validatedBase("http://[zz]:3000"))
        assertNull(Urls.validatedBase("https://ex\u00E9mple.com"))
    }

    @Test
    fun schemeOf() {
        assertEquals("mailto", Urls.schemeOf("mailto:a@b.com"))
        assertEquals("https", Urls.schemeOf("HTTPS://a.com"))
        assertNull(Urls.schemeOf("no scheme"))
        assertNull(Urls.schemeOf(":x"))
        assertNull(Urls.schemeOf("1abc:x"))
        assertNull(Urls.schemeOf("a b:x"))
    }

    @Test
    fun parseKeepsTheParts() {
        val parsed = Urls.parse("https://user@Example.com:8443/a/b?x=1#frag")!!
        assertEquals("https", parsed.scheme)
        assertEquals("Example.com", parsed.host)
        assertEquals(8443, parsed.port)
        assertTrue(parsed.hasUserInfo)
        assertEquals("/a/b", parsed.path)
        assertEquals("x=1", parsed.query)
        assertEquals("frag", parsed.fragment)
        assertEquals(443, Urls.parse("https://a.com")!!.effectivePort)
        assertEquals(80, Urls.parse("http://a.com")!!.effectivePort)
        assertNull(Urls.parse("https:/a.com"))
        assertNull(Urls.parse("mailto:a@b.com"))
        assertNull(Urls.parse("http://[::1"))
    }

    @Test
    fun sameOrigin() {
        assertTrue(Urls.sameOrigin("https://a.com/x", "https://a.com/y"))
        assertFalse(Urls.sameOrigin("https://a.com:444/x", "https://a.com/y"))
        assertFalse(Urls.sameOrigin("http://a.com/x", "https://a.com/y"))
        assertFalse(Urls.sameOrigin("https://b.com/x", "https://a.com/y"))
        assertTrue(Urls.sameOrigin("http://a.com:80/", "http://a.com/"))
        assertFalse(Urls.sameOrigin("https://x.a.com/", "https://a.com/"))
        assertFalse(Urls.sameOrigin("https://a.com.evil.com/", "https://a.com/"))
        assertFalse(Urls.sameOrigin("file:///x", "https://a.com/"))
        assertTrue(Urls.sameOrigin("HTTPS://A.COM", "https://a.com"))
        assertTrue(Urls.sameOrigin("http://[::1]:3000", "http://[::1]:3000/x"))
        assertFalse(Urls.sameOrigin("null", "https://a.com"))
    }

    @Test
    fun originRuleForTheWebView() {
        assertEquals("https://t01.example.com", Urls.originRule("https://t01.example.com/h5"))
        assertEquals("https://t01.example.com", Urls.originRule("https://T01.example.com:443"))
        assertEquals("http://192.168.1.20:3000", Urls.originRule("http://192.168.1.20:3000/prefix"))
        assertEquals("http://a.com", Urls.originRule("http://a.com:80"))
        assertEquals("http://[::1]:3000", Urls.originRule("http://[::1]:3000"))
        assertNull(Urls.originRule("ftp://a.com"))
    }

    @Test
    fun pageAddresses() {
        val server = "https://t01.example.com"
        assertEquals("/h5?a=1#b", Urls.pagePath("https://t01.example.com/h5?a=1#b", server))
        assertEquals("/", Urls.pagePath("https://t01.example.com", server))
        assertNull(Urls.pagePath("https://x.com/h5", server))
        assertNull(Urls.pagePath(null, server))
        assertEquals("http://192.168.1.20:3000/h5?a=1", Urls.serverPageUrl("http://192.168.1.20:3000/", "/h5?a=1"))
        assertNull(Urls.serverPageUrl(server, "//evil.com/x"))
        assertNull(Urls.serverPageUrl(server, "h5"))
        assertEquals("https://t01.example.com/api/system/version", Urls.healthUrl("https://t01.example.com"))
        assertEquals("http://a.com:3000/api/system/version", Urls.healthUrl("http://a.com:3000/"))
    }

    @Test
    fun theSignedInPage() {
        val server = "https://t01.example.com"
        assertTrue(Urls.isSignedInPage("https://t01.example.com/", server))
        assertTrue(Urls.isSignedInPage("https://t01.example.com", server))
        assertTrue(Urls.isSignedInPage("https://t01.example.com/h5", server))
        assertFalse(Urls.isSignedInPage("https://t01.example.com/a/app-pair#code=x", server))
        assertFalse(Urls.isSignedInPage("https://t01.example.com/login", server))
        assertFalse(Urls.isSignedInPage("https://evil.com/", server))
        assertFalse(Urls.isSignedInPage(null, server))
    }

    @Test
    fun localNetworkOrRemote() {
        for (url in listOf("http://192.168.1.20:3000", "http://10.0.0.5", "http://172.16.0.1", "http://172.31.255.1", "http://t01.local:3000", "http://localhost:3000", "http://mac-mini", "http://[::1]:3000", "http://169.254.1.1")) {
            assertTrue(url, Urls.isLocalNetworkAddress(url))
        }
        for (url in listOf("https://t01.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://172.15.0.1", "http://192.169.1.1", "not an address")) {
            assertFalse(url, Urls.isLocalNetworkAddress(url))
        }
    }

    @Test
    fun unsafeCharacters() {
        assertTrue(Urls.hasUnsafeCharacters("a\nb"))
        assertTrue(Urls.hasUnsafeCharacters("a\u202Eb"))
        assertTrue(Urls.hasUnsafeCharacters("a\u0085b"))
        assertFalse(Urls.hasUnsafeCharacters("plain name 1"))
        assertNotNull(Urls.manualAddress("a.com"))
    }
}
