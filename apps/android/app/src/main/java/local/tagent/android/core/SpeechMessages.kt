package local.tagent.android.core

// The messages of the page's own reading aloud (`window.tagentSpeech`, "The phone's own voice" in docs/design/android-app.md): what the page asks of the phone's
// text-to-speech engine and what the app answers, the choice of the voice's language, the speech rate and the status of the engine. Pure Kotlin (no android.*), covered
// by SpeechMessagesTest. The page's side is scripts/h5-shell/learn-speech.mjs; the contract is in "The phone's own voice" in docs/design/learn-english-voice.md.
//
// Page to app (a JSON object in a string): {"type":"status"}, {"type":"speak","id":"n1","text":"hello","lang":"en-US","rate":1},
// {"type":"stop"}, {"type":"settings"}.
// App to page: {"type":"status","available":true,"reason":null,"voice":"..."} and {"type":"event","id":"n1","event":"start"|"end"|"error","code":""}.

/** What the page can ask of the text-to-speech engine. */
sealed class SpeechCommand {
    /** Whether the phone can read English aloud. */
    object Status : SpeechCommand()

    /** Read [text] aloud in [lang] (en-US or en-GB) at [rate] (1.0 is normal); [id] names this reading in the events. A new one replaces the one being read. */
    data class Speak(val id: String, val text: String, val lang: String, val rate: Double) : SpeechCommand()

    /** Stop what is being read. */
    object Stop : SpeechCommand()

    /** Open the phone's text-to-speech settings. */
    object Settings : SpeechCommand()
}

/** Why the phone cannot read English aloud (the words of the `reason` field of a status). */
object SpeechReason {
    /** No text-to-speech engine is installed. */
    const val NO_ENGINE = "no-engine"

    /** An engine is there but it has no English voice (or its data is missing). */
    const val NO_ENGLISH = "no-english"

    /** The engine did not start. */
    const val INIT_FAILED = "init-failed"
}

/** The answer to a status question. [reason] is null when [available]. */
data class SpeechStatus(val available: Boolean, val reason: String?, val voice: String)

object SpeechMessages {
    /** A longer text is cut (Android's own limit is 4000 characters). */
    const val MAX_TEXT = 4000

    /** The largest message taken at all (a text of 4000 characters escaped as \uXXXX is about 24000 characters). */
    const val MAX_BODY = 32768
    const val LANG_US = "en-US"
    const val LANG_GB = "en-GB"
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
            "status" -> SpeechCommand.Status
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

    /** The language of a reading: en-GB when the page asks for it, else en-US (also for anything unknown). */
    fun lang(value: Any?): String = if (value is String && value.replace('_', '-').equals(LANG_GB, ignoreCase = true)) LANG_GB else LANG_US

    /** The speech rate: a number kept between [RATE_MIN] and [RATE_MAX]; 1.0 for anything else. */
    fun rate(value: Any?): Double {
        val number = (value as? Number)?.toDouble() ?: return RATE_NORMAL
        if (number.isNaN() || number.isInfinite()) return RATE_NORMAL
        return number.coerceIn(RATE_MIN, RATE_MAX)
    }

    /** The status as the page reads it. */
    fun status(status: SpeechStatus): String =
        Json.write(linkedMapOf("type" to "status", "available" to status.available, "reason" to status.reason, "voice" to status.voice))

    /** One event of the reading [id]: [event] is start, end or error; [code] says more for an error ("interrupted", "empty", ...). */
    fun event(id: String, event: String, code: String = ""): String =
        Json.write(linkedMapOf("type" to "event", "id" to id, "event" to event, "code" to code))

    /** What the status is: no engine, no start, no English voice, or a voice that reads. */
    fun decide(hasEngine: Boolean, started: Boolean, englishUsable: Boolean, voice: String): SpeechStatus = when {
        !hasEngine -> SpeechStatus(false, SpeechReason.NO_ENGINE, "")
        !started -> SpeechStatus(false, SpeechReason.INIT_FAILED, "")
        !englishUsable -> SpeechStatus(false, SpeechReason.NO_ENGLISH, "")
        else -> SpeechStatus(true, null, voice)
    }

    /** The languages to try, the page's first and then the other English one (a phone with only British data still reads). */
    fun localeOrder(lang: String): List<String> = if (lang == LANG_GB) listOf(LANG_GB, LANG_US) else listOf(LANG_US, LANG_GB)

    /** Whether the engine's answer of `isLanguageAvailable` can read (LANG_AVAILABLE is 0; missing data is -1 and not supported -2). */
    fun usable(availability: Int): Boolean = availability >= 0

    /** The first usable language of [localeOrder], or null when the engine reads neither. */
    fun chooseLocale(lang: String, availability: (String) -> Int): String? = localeOrder(lang).firstOrNull { usable(availability(it)) }
}
