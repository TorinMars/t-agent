package local.tagent.android.core

import local.tagent.android.core.NavigationDecision.ALLOW
import local.tagent.android.core.NavigationDecision.CANCEL
import local.tagent.android.core.NavigationDecision.OPEN_EXTERNALLY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {
    private val server = "https://t01.example.com"
    private val local = "http://192.168.1.20:3000"

    private data class Case(val name: String, val url: String?, val main: Boolean, val window: Boolean, val expected: NavigationDecision)

    @Test
    fun navigationTable() {
        val table = listOf(
            Case("own origin in the main frame", "https://t01.example.com/h5", true, false, ALLOW),
            Case("own origin with default port written", "https://t01.example.com:443/x", true, false, ALLOW),
            Case("own origin upper case", "HTTPS://T01.EXAMPLE.COM/x", true, false, ALLOW),
            Case("own origin in an iframe", "https://t01.example.com/x", false, false, ALLOW),
            Case("own origin as a new window", "https://t01.example.com/x", true, true, OPEN_EXTERNALLY),
            Case("another host in the main frame", "https://other.example.com/", true, false, OPEN_EXTERNALLY),
            Case("another port in the main frame", "https://t01.example.com:8443/", true, false, OPEN_EXTERNALLY),
            Case("another scheme in the main frame", "http://t01.example.com/", true, false, OPEN_EXTERNALLY),
            Case("another origin in an iframe", "https://youtube.com/embed/x", false, false, ALLOW),
            Case("another origin as a new window", "https://other.example.com/", false, true, OPEN_EXTERNALLY),
            Case("about:blank", "about:blank", true, false, ALLOW),
            Case("about:blank in an iframe", "about:blank", false, false, ALLOW),
            Case("about:srcdoc", "about:srcdoc", false, false, ALLOW),
            Case("about:blank as a new window", "about:blank", true, true, CANCEL),
            Case("about:config", "about:config", true, false, CANCEL),
            Case("blob in the main frame", "blob:https://t01.example.com/abc", true, false, ALLOW),
            Case("blob in an iframe", "blob:https://t01.example.com/abc", false, false, ALLOW),
            Case("blob as a new window", "blob:https://t01.example.com/abc", true, true, CANCEL),
            Case("data in an iframe", "data:text/html,hi", false, false, ALLOW),
            Case("data in the main frame", "data:text/html,hi", true, false, CANCEL),
            Case("data as a new window", "data:text/html,hi", false, true, CANCEL),
            Case("mailto", "mailto:a@b.com", true, false, OPEN_EXTERNALLY),
            Case("tel", "tel:+1234", true, false, OPEN_EXTERNALLY),
            Case("sms", "sms:+1234", true, false, OPEN_EXTERNALLY),
            Case("mailto as a new window", "mailto:a@b.com", true, true, OPEN_EXTERNALLY),
            Case("mailto in an iframe", "mailto:a@b.com", false, false, CANCEL),
            Case("tel in an iframe", "tel:+1234", false, false, CANCEL),
            Case("file", "file:///etc/passwd", true, false, CANCEL),
            Case("javascript", "javascript:alert(1)", true, false, CANCEL),
            Case("t-agent", "t-agent://pair?d=x", true, false, CANCEL),
            Case("intent", "intent://scan/#Intent;scheme=zxing;end", true, false, CANCEL),
            Case("market", "market://details?id=x", true, false, CANCEL),
            Case("ftp", "ftp://example.com/x", true, false, CANCEL),
            Case("custom scheme in an iframe", "weird://x", false, false, CANCEL),
            Case("no url", null, true, false, CANCEL),
            Case("no scheme", "just text", true, false, CANCEL),
        )
        for (case in table) {
            assertEquals("navigation: ${case.name}", case.expected, UrlPolicy.navigationDecision(case.url, server, case.main, case.window))
        }
    }

    @Test
    fun navigationOnALocalServer() {
        assertEquals(ALLOW, UrlPolicy.navigationDecision("http://192.168.1.20:3000/", local, true, false))
        assertEquals(OPEN_EXTERNALLY, UrlPolicy.navigationDecision("https://t01.example.com/", local, true, false))
        assertEquals(OPEN_EXTERNALLY, UrlPolicy.navigationDecision("http://192.168.1.20:3001/", local, true, false))
    }

    private fun message(name: String, body: String?, main: Boolean = true, origin: String = "https://t01.example.com") =
        UrlPolicy.pageMessage(name, body, main, origin, server)

    @Test
    fun bridgeNamesAreExact() {
        assertEquals(listOf("tagentOpen", "tagentHaptic", "tagentKeyboard", "tagentApp", "tagentGesture", "tagentShot", "tagentSpeech", "tagentMic"), UrlPolicy.MESSAGE_NAMES)
    }

    @Test
    fun ballMessage() {
        // The ball's bridge is gone (2026-12-10): the old page's words are no messages of the app.
        assertNull(message("tagentBall", "terminal"))
        assertNull(message("tagentBall", "0,56,390,600"))
        assertNull(message("tagentCopy", "hello"))
        // The page asks for the ball's picture by its single-use id.
        val id = "0123456789abcdef0123456789abcdef"
        assertEquals(PageMessage.Shot(id), message("tagentShot", id))
        for (body in listOf("", "0123", id.uppercase(), "$id ", "../etc", "${id}0")) assertNull("shot refused: \"$body\"", message("tagentShot", body))
        assertNull(message("tagentShot", id, main = false))
        assertNull(message("tagentShot", id, origin = "https://evil.example.com"))
    }

    @Test
    fun speechMessage() {
        assertEquals(PageMessage.Speech(SpeechCommand.Status()), message("tagentSpeech", """{"type":"status"}"""))
        assertEquals(PageMessage.Speech(SpeechCommand.Stop), message("tagentSpeech", """{"type":"stop"}"""))
        assertEquals(PageMessage.Speech(SpeechCommand.Speak("n1", "hello", "en-US", 1.0)), message("tagentSpeech", """{"type":"speak","id":"n1","text":"hello","lang":"en-US","rate":1}"""))
        // Only the main frame of the engine's own origin may talk, and only with a well-formed command.
        val status = """{"type":"status"}"""
        assertNull(message("tagentSpeech", status, main = false))
        assertNull(message("tagentSpeech", status, origin = "https://evil.example.com"))
        assertNull(message("tagentSpeech", null))
        assertEquals(PageMessage.Microphone(true), message("tagentMic", "hold"))
        assertEquals(PageMessage.Microphone(false), message("tagentMic", "release"))
        assertNull(message("tagentMic", "on"))
        assertNull(message("tagentMic", "hold", main = false))
        assertNull(message("tagentMic", "hold", origin = "https://evil.example.com"))
        for (body in listOf("", "status", "{}", """{"type":"open"}""", "[1]")) assertNull("speech refused: $body", message("tagentSpeech", body))
    }

    @Test
    fun openMessage() {
        assertEquals(PageMessage.Open("https://example.com/a?b=1"), message("tagentOpen", "https://example.com/a?b=1"))
        assertEquals(PageMessage.Open("http://example.com"), message("tagentOpen", "http://example.com"))
        val refused = listOf(
            "javascript:alert(1)", "file:///etc/passwd", "tel:+1", "mailto:a@b.com", "t-agent://pair?d=x", "", "https://example.com/a b",
            "https://example.com/\n", "https://u@example.com/", "https://u:p@example.com/", "https:///x", "https://example.com/" + "a".repeat(4100),
        )
        for (body in refused) assertNull("open refused: $body", message("tagentOpen", body))
        assertNull(message("tagentOpen", null))
        assertTrue(message("tagentOpen", "https://example.com/" + "a".repeat(4096 - 20)) != null)
        assertNull(message("tagentOpen", "https://example.com/" + "a".repeat(4097 - 20)))
    }

    @Test
    fun hapticMessage() {
        assertEquals(PageMessage.Haptic(HapticStyle.LIGHT), message("tagentHaptic", "light"))
        assertEquals(PageMessage.Haptic(HapticStyle.MEDIUM), message("tagentHaptic", "medium"))
        assertEquals(PageMessage.Haptic(HapticStyle.STRONG), message("tagentHaptic", "strong"))
        for (body in listOf("heavy", "Light", "", "light ", "success", "1")) assertNull("haptic refused: \"$body\"", message("tagentHaptic", body))
        assertNull(message("tagentHaptic", null))
    }

    @Test
    fun keyboardAndAppMessages() {
        assertEquals(PageMessage.HideKeyboard, message("tagentKeyboard", "hide"))
        assertNull(message("tagentKeyboard", "show"))
        assertNull(message("tagentKeyboard", "Hide"))
        assertEquals(PageMessage.AppSettings, message("tagentApp", "settings"))
        assertNull(message("tagentApp", "reset"))
        assertEquals(PageMessage.OpenApp("vpn"), message("tagentApp", "openApp:vpn"))
        assertEquals(PageMessage.OpenApp("floating-ball"), message("tagentApp", "openApp:floating-ball"))
        // A well-formed id this version does not know still arrives (the app ignores it); a malformed body does not.
        assertEquals(PageMessage.OpenApp("future-app"), message("tagentApp", "openApp:future-app"))
        for (body in listOf("openApp:", "openApp", "openApp:VPN", "openApp:vpn ", "openApp:a/b", "OpenApp:vpn")) assertNull("openApp refused: \"$body\"", message("tagentApp", body))
        assertNull("only the main frame of the server", message("tagentApp", "openApp:vpn", main = false))
        assertNull("not on another listener", message("tagentOpen", "openApp:vpn"))
        assertEquals(PageMessage.Language(AppLanguage.CHINESE), message("tagentApp", "lang:zh"))
        assertEquals(PageMessage.Language(AppLanguage.ENGLISH), message("tagentApp", "lang:en"))
        for (body in listOf("lang:", "lang:fr", "lang:ZH", "lang:zh ", "lang:zh-CN", "zh")) assertNull("language refused: \"$body\"", message("tagentApp", body))
        assertNull("only the main frame of the server", message("tagentApp", "lang:zh", main = false))
        assertNull(message("tagentApp", null))
        assertNull(message("tagentOther", "hide"))
    }

    @Test
    fun onlyTheMainFrameOfTheServersOriginMaySend() {
        assertNull(message("tagentKeyboard", "hide", main = false))
        assertNull(message("tagentKeyboard", "hide", origin = "https://evil.com"))
        assertNull(message("tagentApp", "settings", origin = "http://t01.example.com"))
        assertNull(message("tagentHaptic", "light", origin = "https://t01.example.com:8080"))
        assertEquals(PageMessage.Haptic(HapticStyle.LIGHT), message("tagentHaptic", "light", origin = "https://t01.example.com:443"))
        assertNull(message("tagentOpen", "https://example.com", main = false))
        assertNull(message("tagentApp", "settings", origin = "null"))
        assertNull(message("tagentApp", "settings", origin = ""))
        assertNull(message("tagentApp", "settings", origin = "https://t01.example.com.evil.com"))
    }

    @Test
    fun mediaCapture() {
        assertTrue(UrlPolicy.grantsMediaCapture("https://t01.example.com/", server))
        assertTrue(!UrlPolicy.grantsMediaCapture("https://evil.com", server))
        assertTrue(!UrlPolicy.grantsMediaCapture("http://t01.example.com", server))
        assertTrue(!UrlPolicy.grantsMediaCapture("https://t01.example.com:9", server))
    }

    @Test
    fun downloadNames() {
        assertEquals("report.pdf", UrlPolicy.safeDownloadName("report.pdf"))
        assertEquals("b.txt", UrlPolicy.safeDownloadName("a/b.txt"))
        assertEquals("passwd", UrlPolicy.safeDownloadName("../../etc/passwd"))
        assertEquals("a_b.txt", UrlPolicy.safeDownloadName("a:b.txt"))
        assertEquals("a_b", UrlPolicy.safeDownloadName("a\\b"))
        assertEquals("a_b", UrlPolicy.safeDownloadName("a\nb"))
        assertEquals("hidden", UrlPolicy.safeDownloadName(".hidden"))
        assertEquals("download", UrlPolicy.safeDownloadName(null))
        assertEquals("download", UrlPolicy.safeDownloadName(""))
        assertEquals("download", UrlPolicy.safeDownloadName("..."))
        assertEquals("a_b_c.txt", UrlPolicy.safeDownloadName("a*b?c.txt"))
        val long = UrlPolicy.safeDownloadName("a".repeat(300) + ".txt")
        assertEquals(200, long.length)
        assertTrue(long.endsWith(".txt"))
        assertEquals(200, UrlPolicy.safeDownloadName("a".repeat(300)).length)
    }
}
