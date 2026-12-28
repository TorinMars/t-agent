package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechMessagesTest {
    private fun speak(extra: String = "") = """{"type":"speak","id":"n1","text":"hello"$extra}"""

    @Test
    fun commandsAreRead() {
        assertEquals(SpeechCommand.Status(), SpeechMessages.parse("""{"type":"status"}"""))
        assertEquals(SpeechCommand.Stop, SpeechMessages.parse("""{"type":"stop"}"""))
        assertEquals(SpeechCommand.Settings, SpeechMessages.parse("""{"type":"settings"}"""))
        assertEquals(SpeechCommand.Speak("n1", "hello", "en-US", 1.0), SpeechMessages.parse(speak(""","lang":"en-US","rate":1""")))
        assertEquals(SpeechCommand.Speak("n2", "slow words", "en-GB", 0.7), SpeechMessages.parse("""{"type":"speak","id":"n2","text":" slow words ","lang":"en-GB","rate":0.7}"""))
    }

    @Test
    fun chineseCommandsAndNamedQuestions() {
        assertEquals(SpeechCommand.Speak("n1", "\u4f60\u597d OK", "zh-CN", 1.0), SpeechMessages.parse("""{"type":"speak","id":"n1","text":"\u4f60\u597d OK","lang":"zh-CN"}"""))
        assertEquals(SpeechCommand.Status("zh-CN"), SpeechMessages.parse("""{"type":"status","lang":"zh-CN"}"""))
        assertEquals(SpeechCommand.Status("en-US"), SpeechMessages.parse("""{"type":"status","lang":"en-US"}"""))
        assertEquals(SpeechCommand.Status("en-GB"), SpeechMessages.parse("""{"type":"status","lang":"en-GB"}"""))
        // An unknown language is en-US, as for a reading; a "lang" that is no text names none.
        assertEquals(SpeechCommand.Status("en-US"), SpeechMessages.parse("""{"type":"status","lang":"fr-FR"}"""))
        assertEquals(SpeechCommand.Status(), SpeechMessages.parse("""{"type":"status","lang":5}"""))
        assertEquals(SpeechCommand.Status(), SpeechMessages.parse("""{"type":"status","lang":null}"""))
    }

    @Test
    fun malformedMessagesAreRefused() {
        val refused = listOf(
            "", "   ", "status", "{", "[]", "null", "42", """{"type":"unknown"}""", """{"type":5}""", """{"id":"n1"}""",
            """{"type":"speak","text":"x"}""", """{"type":"speak","id":"n1"}""", """{"type":"speak","id":"","text":"x"}""",
            """{"type":"speak","id":"a b","text":"x"}""", """{"type":"speak","id":${"\"" + "a".repeat(65) + "\""},"text":"x"}""",
            """{"type":"speak","id":"n1","text":5}""", """{"type":"speak","id":7,"text":"x"}""", """{"type":"status"} trailing""",
        )
        for (body in refused) assertNull("refused: $body", SpeechMessages.parse(body))
        assertNull(SpeechMessages.parse(null))
        assertNull(SpeechMessages.parse(speak() + " ".repeat(SpeechMessages.MAX_BODY)))
    }

    @Test
    fun textIsTrimmedAndCut() {
        val long = "a".repeat(SpeechMessages.MAX_TEXT + 100)
        val command = SpeechMessages.parse("""{"type":"speak","id":"n1","text":"$long"}""") as SpeechCommand.Speak
        assertEquals(SpeechMessages.MAX_TEXT, command.text.length)
        // An empty text is a command too (the controller answers it with an error event, so the page never waits).
        assertEquals("", (SpeechMessages.parse("""{"type":"speak","id":"n1","text":"  "}""") as SpeechCommand.Speak).text)
        // Text of any language and escapes survive.
        assertEquals("caf\u00e9 \"x\"", (SpeechMessages.parse("""{"type":"speak","id":"n1","text":"caf\u00e9 \"x\""}""") as SpeechCommand.Speak).text)
    }

    @Test
    fun languageAndRate() {
        assertEquals("en-US", SpeechMessages.lang("en-US"))
        assertEquals("en-GB", SpeechMessages.lang("en-GB"))
        assertEquals("en-GB", SpeechMessages.lang("en_gb"))
        assertEquals("zh-CN", SpeechMessages.lang("zh-CN"))
        assertEquals("zh-CN", SpeechMessages.lang("zh_cn"))
        for (value in listOf("fr-FR", "", null, 5, "en", "zh", "zh-TW", "zh-HK")) assertEquals("en-US", SpeechMessages.lang(value))
        assertEquals(1.0, SpeechMessages.rate(null), 0.0)
        assertEquals(1.0, SpeechMessages.rate("fast"), 0.0)
        assertEquals(1.0, SpeechMessages.rate(Double.NaN), 0.0)
        assertEquals(1.0, SpeechMessages.rate(Double.POSITIVE_INFINITY), 0.0)
        assertEquals(0.7, SpeechMessages.rate(0.7), 0.0)
        assertEquals(0.5, SpeechMessages.rate(0.1), 0.0)
        assertEquals(0.5, SpeechMessages.rate(-3), 0.0)
        assertEquals(2.0, SpeechMessages.rate(9), 0.0)
        assertEquals(1.5, SpeechMessages.rate(1.5), 0.0)
    }

    @Test
    fun localeChoiceFallsBackToTheOtherEnglish() {
        assertEquals(listOf("en-US", "en-GB"), SpeechMessages.localeOrder("en-US"))
        assertEquals(listOf("en-GB", "en-US"), SpeechMessages.localeOrder("en-GB"))
        val both = { _: String -> 0 }
        assertEquals("en-US", SpeechMessages.chooseLocale("en-US", both))
        assertEquals("en-GB", SpeechMessages.chooseLocale("en-GB", both))
        val onlyBritish = { tag: String -> if (tag == "en-GB") 1 else -1 }
        assertEquals("en-GB", SpeechMessages.chooseLocale("en-US", onlyBritish))
        val onlyAmerican = { tag: String -> if (tag == "en-US") 2 else -2 }
        assertEquals("en-US", SpeechMessages.chooseLocale("en-GB", onlyAmerican))
        assertNull(SpeechMessages.chooseLocale("en-US") { -1 })
        assertNull(SpeechMessages.chooseLocale("en-GB") { -2 })
        assertTrue(SpeechMessages.usable(0))
        assertTrue(SpeechMessages.usable(2))
        assertFalse(SpeechMessages.usable(-1))
        assertFalse(SpeechMessages.usable(-2))
    }

    @Test
    fun chineseLocaleChoiceStaysChinese() {
        assertEquals(listOf("zh-CN", "zh", "zh-TW"), SpeechMessages.localeOrder("zh-CN"))
        fun choose(vararg tags: Pair<String, Int>) = SpeechMessages.chooseLocale("zh-CN") { mapOf(*tags)[it] ?: -2 }
        assertEquals("zh-CN", choose("zh-CN" to 1, "zh" to 0, "zh-TW" to 1))
        // Only Taiwan: the engine calls zh-CN "language available" (0).
        assertEquals("zh-TW", choose("zh-CN" to 0, "zh" to 0, "zh-TW" to 1))
        assertEquals("zh-TW", choose("zh-CN" to -1, "zh-TW" to 1))
        assertEquals("zh-CN", choose("zh-CN" to 0, "zh" to 0, "zh-TW" to 0))
        assertEquals("zh", choose("zh" to 0))
        assertNull(choose("en-US" to 1, "en-GB" to 1, "zh-HK" to 1))
        assertNull(choose("zh-CN" to -1, "zh" to -1, "zh-TW" to -2))
        assertNull(SpeechMessages.chooseLocale("en-US") { if (it.startsWith("zh")) 1 else -2 })
    }

    @Test
    fun statusDecision() {
        assertEquals(SpeechStatus(false, "no-engine", ""), SpeechMessages.decide(false, true, true, "x"))
        assertEquals(SpeechStatus(false, "init-failed", ""), SpeechMessages.decide(true, false, true, "x"))
        assertEquals(SpeechStatus(false, "no-english", ""), SpeechMessages.decide(true, true, false, "x"))
        assertEquals(SpeechStatus(true, null, "en-us-x-tpf-local"), SpeechMessages.decide(true, true, true, "en-us-x-tpf-local"))
        assertEquals(SpeechStatus(false, "no-voice", "", "zh-CN"), SpeechMessages.decide(true, true, false, "x", "zh-CN"))
        assertEquals(SpeechStatus(false, "no-engine", "", "zh-CN"), SpeechMessages.decide(false, false, false, "", "zh-CN"))
        assertEquals(SpeechStatus(false, "init-failed", "", "zh-CN"), SpeechMessages.decide(true, false, false, "", "zh-CN"))
        assertEquals(SpeechStatus(true, null, "v", "zh-CN"), SpeechMessages.decide(true, true, true, "v", "zh-CN"))
    }

    @Test
    fun answersAreJson() {
        assertEquals("""{"type":"status","available":true,"reason":null,"voice":"v"}""", SpeechMessages.status(SpeechStatus(true, null, "v")))
        assertEquals("""{"type":"status","available":false,"reason":"no-english","voice":""}""", SpeechMessages.status(SpeechStatus(false, "no-english", "")))
        assertEquals("""{"type":"status","lang":"zh-CN","available":true,"reason":null,"voice":"v"}""", SpeechMessages.status(SpeechStatus(true, null, "v", "zh-CN")))
        assertEquals("""{"type":"status","lang":"zh-CN","available":false,"reason":"no-voice","voice":""}""", SpeechMessages.status(SpeechStatus(false, "no-voice", "", "zh-CN")))
        assertEquals("""{"type":"event","id":"n1","event":"start","code":""}""", SpeechMessages.event("n1", "start"))
        assertEquals("""{"type":"event","id":"n1","event":"error","code":"interrupted"}""", SpeechMessages.event("n1", "error", "interrupted"))
    }
}
