package local.tagent.android.core

// The messages of the page's own reading aloud (`window.tagentSpeech`, "The phone's own voice" in docs/design/android-app.md): what the page asks of the phone's
// text-to-speech engine and what the app answers (English and Mandarin Chinese), the choice of the voice's language, the speech rate and the status of the engine. Pure Kotlin (no android.*), covered
// by SpeechMessagesTest. The page's side is scripts/h5-shell/learn-speech.mjs; the contract is in "The phone's own voice" in docs/design/learn-english-voice.md.
//
// Page to app (a JSON object in a string): {"type":"status"}, {"type":"speak","id":"n1","text":"hello","lang":"en-US","rate":1},
// {"type":"stop"}, {"type":"settings"}. "lang" is en-US, en-GB or zh-CN; a status question may name one too: {"type":"status","lang":"zh-CN"}.
// App to page: {"type":"status","available":true,"reason":null,"voice":"..."} (with "lang" when the question named one) and {"type":"event","id":"n1","event":"start"|"end"|"error","code":""}.

/** What the page can ask of the text-to-speech engine. */
sealed class SpeechCommand {
    /** Whether the phone can read aloud in [lang]; null is the question of a page that names no language: about English, answered without "lang". */
    data class Status(val lang: String? = null) : SpeechCommand()

    /** Read [text] aloud in [lang] (en-US, en-GB or zh-CN) at [rate] (1.0 is normal); [id] names this reading in the events. A new one replaces the one being read. */
    data class Speak(val id: String, val text: String, val lang: String, val rate: Double) : SpeechCommand()

    /** Stop what is being read. */
    object Stop : SpeechCommand()

    /** Open the phone's text-to-speech settings. */
    object Settings : SpeechCommand()
}

/** Why the phone cannot read aloud (the words of the `reason` field of a status). */
object SpeechReason {
    /** No text-to-speech engine is installed. */
    const val NO_ENGINE = "no-engine"

    /** An engine is there but it has no English voice (or its data is missing). */
    const val NO_ENGLISH = "no-english"

    /** An engine is there but it has no voice (or no installed data) for the language: said for Chinese, and in every answer to a question that names a language. */
    const val NO_VOICE = "no-voice"

    /** The engine did not start. */
    const val INIT_FAILED = "init-failed"
}

/** The answer to a status question. [reason] is null when [available]; [lang] is the language the question named, null when it named none. */
data class SpeechStatus(val available: Boolean, val reason: String?, val voice: String, val lang: String? = null)

object SpeechMessages {
    /** A longer text is cut (Android's own limit is 4000 characters). */
    const val MAX_TEXT = 4000

    /** The largest message taken at all (a text of 4000 characters escaped as \uXXXX is about 24000 characters). */
    const val MAX_BODY = 32768
    const val LANG_US = "en-US"
    const val LANG_GB = "en-GB"
    const val LANG_ZH = "zh-CN"

    /** `TextToSpeech.LANG_COUNTRY_AVAILABLE`: the engine has the language of that country, not only the language. */
    private const val COUNTRY_AVAILABLE = 1
    const val RATE_NORMAL = 1.0
    const val RATE_MIN = 0.5
    const val RATE_MAX = 2.0
    val ID = Regex("[A-Za-z0-9_.:-]{1,64}")

    /** Reads one message of the page; null for anything that is not exactly one of the four commands. */
    fun parse(body: String?): SpeechCommand? {
        if (body == null || body.isEmpty() || body.length > MAX_BODY) return null
        val value = try {
            Json.parse(body)
        } catch (e: JsonException) {
            return null
        }
        val map = value as? Map<*, *> ?: return null
        return when (map["type"]) {
            "status" -> SpeechCommand.Status((map["lang"] as? String)?.let { lang(it) })
            "stop" -> SpeechCommand.Stop
            "settings" -> SpeechCommand.Settings
            "speak" -> {
                val id = map["id"] as? String ?: return null
                if (!ID.matches(id)) return null
                val text = (map["text"] as? String ?: return null).trim().take(MAX_TEXT)
                SpeechCommand.Speak(id, text, lang(map["lang"]), rate(map["rate"]))
            }
            else -> null
        }
    }

    /** The language of a reading or a question: en-GB or zh-CN when the page asks for it, else en-US (also for anything unknown). */
    fun lang(value: Any?): String {
        val tag = (value as? String)?.replace('_', '-') ?: return LANG_US
        return listOf(LANG_GB, LANG_ZH).firstOrNull { it.equals(tag, ignoreCase = true) } ?: LANG_US
    }

    fun isChinese(tag: String): Boolean = tag == "zh" || tag.startsWith("zh-")

    /** The speech rate: a number kept between [RATE_MIN] and [RATE_MAX]; 1.0 for anything else. */
    fun rate(value: Any?): Double {
        val number = (value as? Number)?.toDouble() ?: return RATE_NORMAL
        if (number.isNaN() || number.isInfinite()) return RATE_NORMAL
        return number.coerceIn(RATE_MIN, RATE_MAX)
    }

    /** The status as the page reads it. */
    fun status(status: SpeechStatus): String {
        val map = linkedMapOf<String, Any?>("type" to "status")
        if (status.lang != null) map["lang"] = status.lang
        map["available"] = status.available
        map["reason"] = status.reason
        map["voice"] = status.voice
        return Json.write(map)
    }

    /** One event of the reading [id]: [event] is start, end or error; [code] says more for an error ("interrupted", "empty", ...). */
    fun event(id: String, event: String, code: String = ""): String =
        Json.write(linkedMapOf("type" to "event", "id" to id, "event" to event, "code" to code))

    /** What the status is: no engine, no start, no voice for the language, or a voice that reads. [lang] is what the question named (null: English). */
    fun decide(hasEngine: Boolean, started: Boolean, usable: Boolean, voice: String, lang: String? = null): SpeechStatus = when {
        !hasEngine -> SpeechStatus(false, SpeechReason.NO_ENGINE, "", lang)
        !started -> SpeechStatus(false, SpeechReason.INIT_FAILED, "", lang)
        !usable -> SpeechStatus(false, if (lang == null) SpeechReason.NO_ENGLISH else SpeechReason.NO_VOICE, "", lang)
        else -> SpeechStatus(true, null, voice, lang)
    }

    /**
     * The languages to try, the page's first. English falls back to the other English (a phone with only British data still reads); Chinese to another
     * Mandarin one (never to English, and not to zh-HK, which engines use for Cantonese).
     */
    fun localeOrder(lang: String): List<String> = when (lang) {
        LANG_ZH -> listOf(LANG_ZH, "zh", "zh-TW")
        LANG_GB -> listOf(LANG_GB, LANG_US)
        else -> listOf(LANG_US, LANG_GB)
    }

    /** Whether the engine's answer of `isLanguageAvailable` can read (LANG_AVAILABLE is 0; missing data is -1 and not supported -2). */
    fun usable(availability: Int): Boolean = availability >= 0

    /**
     * The first usable language of [localeOrder], or null when the engine reads none of them. For Chinese a locale the engine has for its country goes
     * first: the engine also says "zh-CN is available" when it only has Chinese of another country.
     */
    fun chooseLocale(lang: String, availability: (String) -> Int): String? {
        val exact = if (lang == LANG_ZH) listOf(LANG_ZH, "zh-TW").firstOrNull { availability(it) >= COUNTRY_AVAILABLE } else null
        return exact ?: localeOrder(lang).firstOrNull { usable(availability(it)) }
    }
}
