package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechControllerTest {
    private class Fake : SpeechDriver {
        var engine = true
        var initOk = true
        var initNow = true
        var pending: ((Boolean) -> Unit)? = null
        var tags = mapOf("en-US" to 0, "en-GB" to 0)
        var voice = "voice-1"
        var acceptSpeak = true
        var refused = emptySet<String>()
        var creates = 0
        var shutdowns = 0
        var stops = 0
        var focus = 0
        var settings = 0
        val spoken = ArrayList<List<Any>>()
        val timers = ArrayList<() -> Unit>()
        val lines = ArrayList<String>()

        override fun hasEngine() = engine
        override fun create(done: (Boolean) -> Unit) {
            creates += 1
            if (initNow) done(initOk) else pending = done
        }
        override fun availability(tag: String) = tags[tag] ?: -2
        override fun voiceName() = voice
        override fun voiceFor(tag: String): String? {
            if (tag in refused) return null
            voice = "voice-$tag"
            return voice
        }
        override fun speak(id: String, text: String, tag: String, rate: Double): Boolean {
            spoken.add(listOf(id, text, tag, rate))
            voice = "voice-$tag"
            return acceptSpeak
        }
        override fun stopSpeaking() { stops += 1 }
        override fun shutdown() { shutdowns += 1 }
        override fun requestFocus() { focus = 1 } // one request, held until it is abandoned
        override fun abandonFocus() { focus = 0 }
        override fun openSettings() { settings += 1 }
        override fun schedule(delayMs: Long, run: () -> Unit) { timers.add(run) }
        override fun log(line: String) { lines.add(line) }
    }

    private val driver = Fake()
    private val sent = ArrayList<String>()
    private val controller = SpeechController(driver) { sent.add(it) }

    private fun status() = controller.onMessage("""{"type":"status"}""")
    private fun speak(id: String, text: String = "hello", extra: String = "") = controller.onMessage("""{"type":"speak","id":"$id","text":"$text"$extra}""")
    private fun event(id: String, event: String, code: String = "") = SpeechMessages.event(id, event, code)

    @Test
    fun noEngineIsAnswerWithoutMakingOne() {
        driver.engine = false
        status()
        assertEquals(listOf(SpeechMessages.status(SpeechStatus(false, "no-engine", ""))), sent)
        assertEquals(0, driver.creates)
        speak("n1")
        assertEquals(event("n1", "error", "no-engine"), sent.last())
        assertEquals(0, driver.creates)
    }

    @Test
    fun theEngineIsMadeAtTheFirstQuestionOnly() {
        assertEquals(0, driver.creates)
        status()
        assertEquals(1, driver.creates)
        assertEquals(listOf(SpeechMessages.status(SpeechStatus(true, null, "voice-1"))), sent)
        status()
        speak("n1")
        assertEquals(1, driver.creates)
    }

    @Test
    fun questionsDuringStartAreAnsweredWhenItIsReady() {
        driver.initNow = false
        status()
        status()
        speak("n1")
        assertTrue(sent.isEmpty())
        assertEquals(1, driver.creates)
        driver.pending!!(true)
        assertEquals(2, sent.count { it.contains("\"type\":\"status\"") })
        assertEquals(1, driver.spoken.size)
    }

    @Test
    fun statusWithoutEnglish() {
        driver.tags = mapOf("en-US" to -1, "en-GB" to -2)
        status()
        assertEquals(SpeechMessages.status(SpeechStatus(false, "no-english", "")), sent.single())
        speak("n1")
        assertEquals(event("n1", "error", "no-english"), sent.last())
        assertTrue(driver.spoken.isEmpty())
    }

    @Test
    fun britishOnlyStillReads() {
        driver.tags = mapOf("en-US" to -1, "en-GB" to 1)
        status()
        assertTrue(sent.single().contains("\"available\":true"))
        speak("n1")
        assertEquals("en-GB", driver.spoken.single()[2])
    }

    private val chineseTags = mapOf("en-US" to 1, "en-GB" to 1, "zh-CN" to 1)
    private fun statusOf(lang: String) = controller.onMessage("""{"type":"status","lang":"$lang"}""")

    @Test
    fun aQuestionThatNamesChinese() {
        driver.tags = chineseTags
        statusOf("zh-CN")
        assertEquals(SpeechMessages.status(SpeechStatus(true, null, "voice-zh-CN", "zh-CN")), sent.last())
        // The question without a language is about English and names an English voice again.
        status()
        assertEquals(SpeechMessages.status(SpeechStatus(true, null, "voice-en-US")), sent.last())
    }

    @Test
    fun noChineseVoiceAndNeverAnEnglishOne() {
        statusOf("zh-CN")
        assertEquals(SpeechMessages.status(SpeechStatus(false, "no-voice", "", "zh-CN")), sent.last())
        speak("n1", "ni hao", ""","lang":"zh-CN"""")
        assertEquals(event("n1", "error", "no-voice"), sent.last())
        assertTrue(driver.spoken.isEmpty())
        assertEquals(0, driver.focus)
        status()
        assertEquals(SpeechMessages.status(SpeechStatus(true, null, "voice-1")), sent.last())
    }

    @Test
    fun aVoiceTheEngineDoesNotTakeIsNoVoice() {
        driver.tags = chineseTags
        driver.refused = setOf("zh-CN")
        statusOf("zh-CN")
        assertEquals(SpeechMessages.status(SpeechStatus(false, "no-voice", "", "zh-CN")), sent.single())
    }

    @Test
    fun namedQuestionsWithoutAnEngineOrAStart() {
        driver.engine = false
        statusOf("zh-CN")
        assertEquals(SpeechMessages.status(SpeechStatus(false, "no-engine", "", "zh-CN")), sent.last())
        driver.engine = true
        driver.initOk = false
        statusOf("zh-CN")
        assertEquals(SpeechMessages.status(SpeechStatus(false, "init-failed", "", "zh-CN")), sent.last())
    }

    @Test
    fun englishAndChineseReadingsFollowEachOther() {
        driver.tags = chineseTags
        speak("n1")
        speak("n2", "ni hao", ""","lang":"zh-CN","rate":1.2""")
        assertEquals(event("n1", "error", "interrupted"), sent.last())
        controller.onDone("n2")
        speak("n3", "hello", ""","lang":"en-GB"""")
        controller.onDone("n3")
        assertEquals(listOf("en-US", "zh-CN", "en-GB"), driver.spoken.map { it[2] })
        assertEquals(1.2, driver.spoken[1][3])
        assertEquals(0, driver.focus)
    }

    @Test
    fun anEnglishStatusAfterAChineseReading() {
        driver.tags = chineseTags
        speak("n1", "ni hao", ""","lang":"zh-CN"""")
        controller.onDone("n1")
        status()
        assertEquals(SpeechMessages.status(SpeechStatus(true, null, "voice-en-US")), sent.last())
    }

    @Test
    fun failedStartAnswersAllAndTriesAgainLater() {
        driver.initOk = false
        status()
        speak("n1")
        assertEquals(SpeechMessages.status(SpeechStatus(false, "init-failed", "")), sent.first())
        assertEquals(event("n1", "error", "init-failed"), sent.last())
        assertEquals(2, driver.creates)
        assertTrue(driver.shutdowns >= 2)
        // The person came back: asked again, the engine is made again.
        driver.initOk = true
        sent.clear()
        status()
        assertEquals(3, driver.creates)
        assertTrue(sent.single().contains("\"available\":true"))
    }

    @Test
    fun aStartThatNeverAnswersIsGivenUp() {
        driver.initNow = false
        status()
        assertEquals(1, driver.timers.size)
        driver.timers[0]()
        assertEquals(SpeechMessages.status(SpeechStatus(false, "init-failed", "")), sent.single())
        // A late answer of the dropped attempt changes nothing.
        driver.pending!!(true)
        assertEquals(1, sent.size)
    }

    @Test
    fun aReadingRunsStartToEndWithFocus() {
        speak("n1", "hello", ""","lang":"en-GB","rate":0.7""")
        assertEquals(listOf<Any>("n1", "hello", "en-GB", 0.7), driver.spoken.single())
        assertEquals(1, driver.focus)
        controller.onStarted("n1")
        controller.onDone("n1")
        assertEquals(listOf(event("n1", "start"), event("n1", "end")), sent)
        assertEquals(0, driver.focus)
        // Nothing twice.
        controller.onDone("n1")
        controller.onFailed("n1", "error")
        assertEquals(2, sent.size)
    }

    @Test
    fun aNewReadingReplacesTheOldOneWhichGetsOneEventOnly() {
        speak("n1")
        controller.onStarted("n1")
        speak("n2")
        assertEquals(1, driver.stops)
        assertEquals(event("n1", "error", "interrupted"), sent.last())
        // The engine reports the stop of the old one too: ignored.
        controller.onFailed("n1", "interrupted")
        controller.onDone("n1")
        controller.onStarted("n2")
        controller.onDone("n2")
        assertEquals(listOf(event("n1", "start"), event("n1", "error", "interrupted"), event("n2", "start"), event("n2", "end")), sent)
        assertEquals(0, driver.focus)
    }

    @Test
    fun stopEndsTheReadingOnceAndIgnoresWhatIsLate() {
        speak("n1")
        controller.onStarted("n1")
        controller.onMessage("""{"type":"stop"}""")
        assertEquals(event("n1", "error", "interrupted"), sent.last())
        assertEquals(0, driver.focus)
        controller.onFailed("n1", "interrupted")
        controller.onMessage("""{"type":"stop"}""")
        assertEquals(2, sent.size)
    }

    @Test
    fun stopDuringStartDropsTheWaitingReading() {
        driver.initNow = false
        speak("n1")
        controller.onMessage("""{"type":"stop"}""")
        assertEquals(event("n1", "error", "interrupted"), sent.single())
        driver.pending!!(true)
        assertTrue(driver.spoken.isEmpty())
    }

    @Test
    fun aSecondWaitingReadingReplacesTheFirst() {
        driver.initNow = false
        speak("n1")
        speak("n2")
        assertEquals(event("n1", "error", "interrupted"), sent.single())
        driver.pending!!(true)
        assertEquals("n2", driver.spoken.single()[0])
    }

    @Test
    fun anEngineThatRefusesAndAnEmptyText() {
        driver.acceptSpeak = false
        speak("n1")
        assertEquals(event("n1", "error", "error"), sent.last())
        assertEquals(0, driver.focus)
        driver.acceptSpeak = true
        speak("n2", "   ")
        assertEquals(event("n2", "error", "empty"), sent.last())
        assertEquals(1, driver.spoken.size)
        // The engine still reads afterwards.
        speak("n3")
        controller.onDone("n3")
        assertEquals(event("n3", "end"), sent.last())
    }

    @Test
    fun errorsOfTheEngineAreForwardedOnce() {
        speak("n1")
        controller.onFailed("n1", "error")
        controller.onFailed("n1", "error")
        assertEquals(listOf(event("n1", "error", "error")), sent)
    }

    @Test
    fun pageChangedStopsWithoutTellingThePage() {
        speak("n1")
        controller.pageChanged()
        assertEquals(1, driver.stops)
        assertTrue(sent.isEmpty())
        assertEquals(0, driver.focus)
    }

    @Test
    fun shutdownLetsTheEngineGoAndAQuestionMakesItAgain() {
        status()
        speak("n1")
        controller.shutdown()
        assertEquals(1, driver.stops)
        assertTrue(driver.shutdowns >= 1)
        sent.clear()
        status()
        assertEquals(2, driver.creates)
        assertEquals(1, sent.size)
    }

    @Test
    fun theSettingsScreenAndMalformedMessages() {
        controller.onMessage("""{"type":"settings"}""")
        assertEquals(1, driver.settings)
        controller.onMessage("not json")
        controller.onMessage(null)
        assertTrue(sent.isEmpty())
        assertEquals(0, driver.creates)
    }

    @Test
    fun theLogNeverHoldsTheText() {
        speak("n1", "secretword")
        controller.onStarted("n1")
        controller.onDone("n1")
        assertTrue(driver.lines.any { it.startsWith("speak id=n1 length=10 ") })
        assertFalse(driver.lines.any { it.contains("secretword") })
    }
}
