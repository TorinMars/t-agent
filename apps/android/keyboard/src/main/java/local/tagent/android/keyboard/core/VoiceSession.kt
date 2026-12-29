package local.tagent.android.keyboard.core

import local.tagent.android.core.ImeBridge
import local.tagent.android.core.Json
import local.tagent.android.core.JsonException

// The rules of holding the mic key: the words so far, sliding up to cancel, and what the answer to a token request means. No android.* import.

/** Why voice input cannot work. */
enum class VoiceProblem {
    PASSWORD,
    OFF_IN_FIELD,
    SWITCHED_OFF,
    NO_PERMISSION,
    MICROPHONE,
    NOT_SIGNED_IN,
    OFFLINE,
    /** The engine does not answer the request: too old, or the app is signed out. */
    UNAVAILABLE,
    MAIN_ENGINE_ONLY,
    NOT_CONFIGURED,
    ENGINE,
}

/** A token answer: the connection to open, or why not. [detail] is the engine's own message. */
data class TokenAnswer(val config: SpeechConfig? = null, val problem: VoiceProblem? = null, val detail: String = "") {
    companion object {
        /** [status] is the HTTP status, 0 for no answer and [ImeBridge.NOT_SIGNED_IN]. */
        fun of(status: Int, body: String?): TokenAnswer {
            val map = try { if (body.isNullOrEmpty()) null else Json.parse(body) as? Map<*, *> } catch (e: JsonException) { null }
            val error = map?.get("error") as? String ?: ""
            fun no(problem: VoiceProblem, detail: String = "") = TokenAnswer(problem = problem, detail = detail)
            return when {
                status == ImeBridge.NOT_SIGNED_IN || status == 401 || status == 403 -> no(VoiceProblem.NOT_SIGNED_IN)
                status == 0 -> no(VoiceProblem.OFFLINE)
                status == 404 -> no(VoiceProblem.UNAVAILABLE)
                status == 409 && error == "APP_MAIN_ENGINE_ONLY" -> no(VoiceProblem.MAIN_ENGINE_ONLY)
                status == 409 -> no(VoiceProblem.NOT_CONFIGURED, error)
                status != 200 || map == null -> no(VoiceProblem.ENGINE, error.take(200))
                else -> {
                    val config = SpeechConfig(
                        provider = map["provider"] as? String ?: "bailian",
                        url = map["url"] as? String ?: "",
                        token = map["token"] as? String ?: "",
                        model = map["model"] as? String ?: "",
                        language = map["language"] as? String ?: "",
                        noiseThreshold = (map["noiseThreshold"] as? Number)?.toDouble(),
                        vocabularyId = map["vocabularyId"] as? String ?: "",
                        hotwords = map["hotwords"] as? String ?: "",
                    )
                    // Only a secure WebSocket, and never a token-less Bailian one.
                    if (!config.url.startsWith("wss://") || (!config.tencent && config.token.isEmpty())) no(VoiceProblem.ENGINE) else TokenAnswer(config)
                }
            }
        }
    }
}

/** One press of the mic key. [now] is in milliseconds. */
class VoiceSession(private val startedAt: Long) {
    enum class Release { COMMIT, CANCEL, TOO_SHORT }

    private val committed = StringBuilder()
    private var partial = ""

    /** The finger has slid up far enough: a release now cancels. */
    var cancelling = false
        private set

    val text: String get() = committed.toString() + partial

    fun slid(upDp: Float) {
        cancelling = upDp >= CANCEL_DP
    }

    fun result(words: String, final: Boolean) {
        if (final) {
            committed.append(words)
            partial = ""
        } else {
            partial = words
        }
    }

    fun release(now: Long): Release = when {
        cancelling -> Release.CANCEL
        now - startedAt < MIN_MS -> Release.TOO_SHORT
        else -> Release.COMMIT
    }

    companion object {
        const val CANCEL_DP = 60f
        const val MIN_MS = 300L
        const val MAX_MS = 5 * 60 * 1000L
    }
}
