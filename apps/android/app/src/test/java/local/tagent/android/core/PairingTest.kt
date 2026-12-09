package local.tagent.android.core

import local.tagent.android.core.Fixtures.entry
import local.tagent.android.core.Fixtures.goodCode
import local.tagent.android.core.Fixtures.json
import local.tagent.android.core.Fixtures.linkText
import local.tagent.android.core.Fixtures.parsed
import local.tagent.android.core.Fixtures.quoted
import local.tagent.android.core.Fixtures.refusal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingTest {
    private fun urlsJson(vararg urls: String) = urls.joinToString(",", "[", "]") { quoted(it) }

    @Test
    fun codeFixtureHas43Characters() = assertEquals(43, goodCode.length)

    @Test
    fun aGoodLinkParses() {
        val link = parsed()
        assertNotNull(link)
        link!!
        assertEquals("T01", link.name)
        assertEquals("abc-123", link.id)
        assertEquals(listOf("https://example.com", "http://192.168.1.20:3000"), link.urls)
        assertEquals("/torin/hide/login/app-pair", link.pairPath)
        assertEquals(goodCode, link.code)
        assertEquals(1_765_000_000_000.0, link.expiresAtMs, 0.0)
    }

    @Test
    fun surroundingSpacesAndANewlineAreAccepted() {
        assertTrue(Pairing.parse("  \n" + linkText(json()) + "\n ") is PairingParse.Success)
    }

    @Test
    fun schemeAndHostAreCaseInsensitive() {
        assertTrue(Pairing.parse(linkText(json()).replace("t-agent://pair", "T-AGENT://PAIR")) is PairingParse.Success)
    }

    @Test
    fun aFragmentAndOtherParametersAreIgnored() {
        assertTrue(Pairing.parse(linkText(json()) + "#x") is PairingParse.Success)
        assertTrue(Pairing.parse(linkText(json()) + "&x=1") is PairingParse.Success)
    }

    @Test
    fun everyBadFieldIsRefused() {
        val bad: List<Pair<String, Array<Pair<String, String?>>>> = listOf(
            "v is 2" to arrayOf("v" to "2"),
            "v is the string 1" to arrayOf("v" to "\"1\""),
            "v is true" to arrayOf("v" to "true"),
            "v is missing" to arrayOf("v" to null),
            "v is 1.5" to arrayOf("v" to "1.5"),
            "v is 0" to arrayOf("v" to "0"),
            "name is empty" to arrayOf("name" to "\"\""),
            "name is spaces" to arrayOf("name" to "\"   \""),
            "name has 81 characters" to arrayOf("name" to quoted("a".repeat(81))),
            "name has a newline" to arrayOf("name" to "\"a\\nb\""),
            "name has a tab" to arrayOf("name" to "\"a\\tb\""),
            "name is a number" to arrayOf("name" to "5"),
            "name has a right-to-left override" to arrayOf("name" to "\"a\\u202Eb\""),
            "name is missing" to arrayOf("name" to null),
            "id is empty" to arrayOf("id" to "\"\""),
            "id has a space" to arrayOf("id" to "\"a b\""),
            "id has 65 characters" to arrayOf("id" to quoted("a".repeat(65))),
            "id has an underscore" to arrayOf("id" to "\"a_b\""),
            "id has a slash" to arrayOf("id" to "\"a/b\""),
            "id is a number" to arrayOf("id" to "7"),
            "id is missing" to arrayOf("id" to null),
            "urls is empty" to arrayOf("urls" to "[]"),
            "urls has 7 entries" to arrayOf("urls" to urlsJson(*(1..7).map { "https://h$it.example.com" }.toTypedArray())),
            "urls is a string" to arrayOf("urls" to "\"https://example.com\""),
            "urls is missing" to arrayOf("urls" to null),
            "url is ftp" to arrayOf("urls" to urlsJson("ftp://example.com")),
            "url has a user" to arrayOf("urls" to urlsJson("https://user@example.com")),
            "url has a password" to arrayOf("urls" to urlsJson("https://user:pw@example.com")),
            "url has a query" to arrayOf("urls" to urlsJson("https://example.com?a=1")),
            "url has an empty query" to arrayOf("urls" to urlsJson("https://example.com?")),
            "url has a fragment" to arrayOf("urls" to urlsJson("https://example.com#f")),
            "url has no scheme" to arrayOf("urls" to urlsJson("example.com")),
            "url is empty" to arrayOf("urls" to urlsJson("")),
            "url has no host" to arrayOf("urls" to urlsJson("https://")),
            "url is a number" to arrayOf("urls" to "[5]"),
            "url has dot-dot in the path" to arrayOf("urls" to urlsJson("https://example.com/a/../b")),
            "url has a space" to arrayOf("urls" to urlsJson("https://exa mple.com")),
            "url has port 0" to arrayOf("urls" to urlsJson("https://example.com:0")),
            "url has port 70000" to arrayOf("urls" to urlsJson("https://example.com:70000")),
            "one bad url among good ones" to arrayOf("urls" to urlsJson("https://example.com", "file:///etc/passwd")),
            "url is javascript" to arrayOf("urls" to urlsJson("javascript:alert(1)")),
            "pair has no leading slash" to arrayOf("pair" to "\"login/app-pair\""),
            "pair has a trailing slash" to arrayOf("pair" to "\"/a/app-pair/\""),
            "pair has dot-dot" to arrayOf("pair" to "\"/a/../app-pair\""),
            "pair has a double slash" to arrayOf("pair" to "\"/a//app-pair\""),
            "pair has a space" to arrayOf("pair" to "\"/a b/app-pair\""),
            "pair has an underscore" to arrayOf("pair" to "\"/a_b/app-pair\""),
            "pair has 201 characters" to arrayOf("pair" to quoted("/" + "a".repeat(191) + "/app-pair")),
            "pair does not end with /app-pair" to arrayOf("pair" to "\"/a/app-pair2\""),
            "pair has a query" to arrayOf("pair" to "\"/a/app-pair?x=1\""),
            "pair is a number" to arrayOf("pair" to "1"),
            "pair is missing" to arrayOf("pair" to null),
            "pair is only app-pair" to arrayOf("pair" to "\"app-pair\""),
            "code has 42 characters" to arrayOf("code" to quoted(goodCode.dropLast(1))),
            "code has 44 characters" to arrayOf("code" to quoted(goodCode + "A")),
            "code has a plus" to arrayOf("code" to quoted(goodCode.dropLast(1) + "+")),
            "code has a space" to arrayOf("code" to quoted(goodCode.dropLast(1) + " ")),
            "code is a number" to arrayOf("code" to "5"),
            "code is missing" to arrayOf("code" to null),
            "exp is a string" to arrayOf("exp" to "\"1765000000000\""),
            "exp is missing" to arrayOf("exp" to null),
            "exp is true" to arrayOf("exp" to "true"),
            "exp is null" to arrayOf("exp" to "null"),
        )
        for ((name, changes) in bad) assertNull("refused: $name", parsed(*changes))
    }

    @Test
    fun changesThatAreStillGoodAreAccepted() {
        val fine: List<Pair<String, Array<Pair<String, String?>>>> = listOf(
            "name has 80 characters" to arrayOf("name" to quoted("a".repeat(80))),
            "id has 64 characters" to arrayOf("id" to quoted("a".repeat(64))),
            "id is digits and dashes" to arrayOf("id" to "\"0-9-A-z\""),
            "urls has 6 entries" to arrayOf("urls" to urlsJson(*(1..6).map { "https://h$it.example.com" }.toTypedArray())),
            "pair is only /app-pair" to arrayOf("pair" to "\"/app-pair\""),
            "pair has 200 characters" to arrayOf("pair" to quoted("/" + "a".repeat(190) + "/app-pair")),
            "pair has dots and tildes" to arrayOf("pair" to "\"/a.b/~c/app-pair\""),
            "exp is in the past" to arrayOf("exp" to "1"),
            "linked is missing" to arrayOf("linked" to null),
            "linked is null" to arrayOf("linked" to "null"),
            "linked is empty" to arrayOf("linked" to "[]"),
            "linked has 4 entries" to arrayOf("linked" to (1..4).joinToString(",", "[", "]") { entry("K$it", "k-$it", "[\"https://k$it.example.com\"]") }),
            // The `linked` list of an older engine is not read at all (the app knows one engine, the main engine): whatever it holds, the link parses.
            "linked is a string" to arrayOf("linked" to "\"K01\""),
            "linked has 5 entries" to arrayOf("linked" to (1..5).joinToString(",", "[", "]") { entry("K$it", "k-$it", "[\"https://k$it.example.com\"]") }),
            "linked entry has a bad name" to arrayOf("linked" to "[${entry("", "k-1", "[\"https://k.example.com\"]")}]"),
            "linked entry has a bad id" to arrayOf("linked" to "[${entry("K", "k_1", "[\"https://k.example.com\"]")}]"),
            "linked entry has urls that is not a list" to arrayOf("linked" to "[${entry("K", "k-1", "\"https://k.example.com\"")}]"),
            "linked entry has 7 urls" to arrayOf("linked" to "[${entry("K", "k-1", urlsJson(*(1..7).map { "https://k$it.example.com" }.toTypedArray()))}]"),
            "linked entry is a string" to arrayOf("linked" to "[\"K01\"]"),
            "name has user text of another script" to arrayOf("name" to "\"\\u4e2d\\u6587\""),
            "url has uppercase" to arrayOf("urls" to urlsJson("HTTPS://Example.COM")),
            "url has a path prefix" to arrayOf("urls" to urlsJson("https://example.com/t01/")),
            "url is an IPv6 address" to arrayOf("urls" to urlsJson("http://[::1]:3000")),
        )
        for ((name, changes) in fine) assertNotNull("accepted: $name", parsed(*changes))
    }

    @Test
    fun addressesAreNormalized() {
        assertEquals(listOf("https://example.com"), parsed("urls" to urlsJson("HTTPS://Example.COM/"))!!.urls)
        assertEquals(1, parsed("urls" to urlsJson("https://a.example.com", "https://a.example.com/"))!!.urls.size)
        assertEquals(listOf("https://example.com/t01"), parsed("urls" to urlsJson("https://example.com/t01/"))!!.urls)
    }

    @Test
    fun theLinkedEnginesOfAnOlderEngineAreIgnored() {
        // A link of an older engine names other engines to open while it is down; the app takes the engine of the link only.
        val old = parsed()!!
        val new = parsed("linked" to null)!!
        assertEquals(new, old)
        assertEquals(SavedEngine("T01", "abc-123", listOf("https://example.com", "http://192.168.1.20:3000")), SavedEngine.fromLink(old))
    }

    @Test
    fun theWrapperIsStrict() {
        assertNotNull(refusal("hello"))
        assertNotNull(refusal(""))
        assertNotNull(refusal("   "))
        assertEquals("This is not a T-Agent pairing link.", refusal("https://pair?d=abc"))
        assertEquals("This T-Agent link is not a pairing link.", refusal("t-agent://show"))
        assertEquals("This pairing link is damaged.", refusal("t-agent://pair?x=1"))
        assertEquals("This pairing link is damaged.", refusal("t-agent://pair?d="))
        assertEquals("This pairing link is damaged.", refusal(linkText(json()) + "&d=" + Fixtures.base64Url("{}")))
        assertNotNull(refusal("t-agent://pair?d=ab+c"))
        assertNotNull(refusal(linkText(json()) + "="))
        assertNotNull(refusal("t-agent://pair?d=!!!!"))
        assertNotNull(refusal("t-agent://pair?d=abcde"))
        assertNotNull(refusal("t-agent://pair?d=" + Fixtures.base64Url("hello")))
        assertNotNull(refusal("t-agent://pair?d=" + Fixtures.base64Url("[1,2]")))
        assertNotNull(refusal("t-agent://pair?d=" + Fixtures.base64Url("{}")))
        assertNotNull(refusal("t-agent://pair?d=" + Fixtures.base64Url("{\"v\":1} trailing")))
    }

    @Test
    fun theTextDoesNotDecodeToUtf8() {
        // 0xFF is never valid UTF-8.
        val bytes = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(byteArrayOf(0x7B, 0xFF.toByte(), 0x7D))
        assertEquals("This pairing link is damaged.", refusal("t-agent://pair?d=$bytes"))
    }

    @Test
    fun theLengthLimit() {
        assertEquals("This pairing link is too long.", refusal("t-agent://pair?d=" + "A".repeat(4100)))
        assertTrue(refusal("t-agent://pair?d=" + "A".repeat(4096 - "t-agent://pair?d=".length)) != "This pairing link is too long.")
    }

    @Test
    fun theVersionMessageNamesTheUpdate() {
        assertTrue(refusal(linkText(json("v" to "2")))!!.contains("different version"))
    }

    @Test
    fun expiryAndTimeLeft() {
        val link = parsed()!!
        val now = 1_764_999_000_000L
        assertFalse(link.isExpired(now))
        assertTrue(link.isExpired(1_765_000_000_000L))
        assertTrue(link.isExpired(1_765_000_001_000L))
        assertEquals(1000, link.secondsLeft(now))
        assertEquals(1, link.secondsLeft(1_764_999_999_400L))
        assertEquals(0, link.secondsLeft(1_800_000_000_000L))
        assertEquals("This code has expired. Make a new one on your computer.", Pairing.EXPIRED_MESSAGE)
    }

    @Test
    fun anExpiredCodeStillParses() {
        assertNotNull(parsed("exp" to "1"))
    }

    @Test
    fun countdownText() {
        assertEquals("0:00", Pairing.formatCountdown(0))
        assertEquals("0:07", Pairing.formatCountdown(7))
        assertEquals("4:07", Pairing.formatCountdown(247))
        assertEquals("10:00", Pairing.formatCountdown(600))
        assertEquals("0:00", Pairing.formatCountdown(-5))
    }

    @Test
    fun detailLineOfTheFoundCard() {
        val link = parsed()!!
        assertEquals("2 addresses · works once, 1:40 left", Pairing.detailLine(link, 1_764_999_900_000L))
        val single = parsed("urls" to urlsJson("https://example.com"))!!
        assertEquals("1 address · works once, 0:05 left", Pairing.detailLine(single, 1_764_999_995_000L))
    }

    @Test
    fun theLoadAddressKeepsTheCodeInTheFragment() {
        val link = parsed()!!
        assertEquals("https://example.com/torin/hide/login/app-pair#code=$goodCode", Pairing.loadUrl("https://example.com", link))
        assertEquals("http://192.168.1.20:3000/torin/hide/login/app-pair#code=$goodCode", Pairing.loadUrl("http://192.168.1.20:3000/", link))
        assertEquals("https://example.com/t01/torin/hide/login/app-pair#code=$goodCode", Pairing.loadUrl("https://example.com/t01", link))
    }

    @Test
    fun theBase64UrlDecoder() {
        assertNotNull(Pairing.decodeBase64Url("-_-_"))
        assertNull(Pairing.decodeBase64Url("abcde"))
        assertNull(Pairing.decodeBase64Url(""))
        assertNull(Pairing.decodeBase64Url("ab=="))
        assertNull(Pairing.decodeBase64Url("a+b/"))
    }

    @Test
    fun nameAndIdRules() {
        assertEquals("T01", Pairing.cleanName("  T01 "))
        assertNull(Pairing.cleanName(null))
        assertNull(Pairing.cleanName("a b"))
        assertTrue(Pairing.isValidEngineId("A-z-0"))
        assertFalse(Pairing.isValidEngineId(""))
        assertTrue(Pairing.isValidPairPath("/a/app-pair"))
        assertFalse(Pairing.isValidPairPath("/app-pair2"))
        assertTrue(Pairing.isValidCode(goodCode))
        assertFalse(Pairing.isValidCode("short"))
    }
}
