package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AddressTest {
    private val template = searchTemplate("google", "")
    private fun url(input: String) = addressFor(input, template)?.url

    @Test fun aHostBecomesHttps() {
        assertEquals("https://example.com", url("example.com"))
        assertEquals("https://example.com/a?b=1", url(" example.com/a?b=1 "))
        assertEquals("https://example.com:8443", url("example.com:8443"))
    }

    @Test fun localNamesAndNumbersBecomeHttp() {
        assertEquals("http://localhost:3000", url("localhost:3000"))
        assertEquals("http://192.168.0.1/x", url("192.168.0.1/x"))
        assertEquals("http://[::1]:80", url("[::1]:80"))
    }

    @Test fun wordsAreSearched() {
        assertEquals("https://www.google.com/search?q=two%20words", url("two words"))
        assertEquals("https://www.google.com/search?q=word", url("word"))
        assertEquals("https://www.google.com/search?q=a%40b.com", url("a@b.com"))
        assertTrue(addressFor("word", template)!!.search)
    }

    @Test fun otherSchemesAreRefused() {
        for (input in listOf("javascript:alert(1)", "file:///etc/hosts", "data:text/html,x", "content://a/b", "intent://x", "", "  ", "a\u0001b")) assertNull(input, url(input))
        assertEquals(ABOUT_BLANK, url("about:blank"))
    }

    @Test fun linksFromOtherAppsAreWebAddressesOnly() {
        assertEquals("https://example.com/x", externalLink("https://example.com/x"))
        for (input in listOf(null, "about:blank", "javascript:alert(1)", "file:///x", "https://", "https:x", "https://a\nb", "https://" + "a".repeat(9000))) assertNull(externalLink(input))
    }

    @Test fun originsAndDisplay() {
        assertEquals("https://example.com", originOf("https://Example.com:443/a"))
        assertEquals("http://example.com:8080", originOf("http://user@example.com:8080/a"))
        assertNull(originOf("about:blank"))
        assertEquals("example.com" to "/a?q=1", displayParts("https://www.example.com/a?q=1"))
        assertEquals("example.com" to "", displayParts("https://example.com/"))
        assertFalse(isWebUrl("https:///path"))
    }

    @Test fun customSearchNeedsThePlaceholderAfterTheHost() {
        assertTrue(isValidTemplate("https://s.example.com/?q=%s"))
        for (bad in listOf("https://%s.example.com/", "https://example.com/", "ftp://example.com/%s", "https://u:p@example.com/%s")) assertFalse(bad, isValidTemplate(bad))
        assertEquals(SEARCH_ENGINES[0].template, searchTemplate(CUSTOM_ENGINE, "nonsense"))
    }
}
