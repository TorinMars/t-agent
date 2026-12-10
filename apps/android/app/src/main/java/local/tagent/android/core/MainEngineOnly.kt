package local.tagent.android.core

/**
 * The phone apps work only with the main engine ("Phone apps" in "Main engine" of docs/design/settings-sync.md; "Signed in to another engine" in
 * docs/design/android-app.md). An engine that is not the main one answers every call of the app (the notification poll, the update check, the VPN
 * profile and apps, the skip rules) with 409 `{ error: "APP_MAIN_ENGINE_ONLY", main: { name } }`, and its page covers itself with a screen that asks
 * to sign in to the main engine. These are the pure rules of that answer; the app keeps the name in [EngineStore.mainEngineOnly].
 */
object MainEngineOnly {
    const val CODE = "APP_MAIN_ENGINE_ONLY"

    /**
     * The stand-in name of a refusal without a usable name: kept as the flag's name like any other (phones of earlier versions saved it too) and shown in the
     * app's language (Words.mainEngine).
     */
    const val UNNAMED = "the main engine"

    /** The main engine's name when the answer is that refusal, else null. A refusal without a usable name is [UNNAMED]. */
    fun nameOf(status: Int?, body: String?): String? {
        if (status != 409 || body.isNullOrEmpty() || body.length > 64 * 1024) return null
        val obj = try { Json.parse(body) as? Map<*, *> } catch (e: JsonException) { null } ?: return null
        if (obj["error"] != CODE) return null
        val main = obj["main"] as? Map<*, *>
        return Pairing.cleanName(main?.get("name")) ?: UNNAMED
    }

    /**
     * What an answer means for the saved flag: the main engine's name after a refusal, null after a 2xx or 304 answer (this engine serves the app
     * again, for example after the mark moved back), and `current` as it is for anything else (no answer, another error).
     */
    fun next(current: String?, status: Int?, body: String?): String? {
        nameOf(status, body)?.let { return it }
        return if (status != null && (status in 200..299 || status == 304)) null else current
    }
}
