package local.tagent.android.core

// The language of the app's native screens ("The Android app" in docs/design/interface-language.md): the person's choice of the page (its `ta-lang`, kept in
// the shared page state of the engines) is the app's per-app language. The app learns it from the page it shows (`tagentApp` with `lang:en` / `lang:zh`)
// and from each answer of the notifications' poll (`lang`), remembers it on the phone, and follows the system's language while the person never chose.
// No android.* import: covered by AppLanguageTest.

/** A language of the app: its word on the page and in the engine's answers, and the locale the app asks Android for. */
enum class AppLanguage(val word: String, val tag: String) {
    ENGLISH("en", "en"),
    CHINESE("zh", "zh-CN");

    companion object {
        /** The language of a word of the page or the engine ("en", "zh"); null for anything else (no choice, an unknown word). */
        fun parse(word: String?): AppLanguage? = entries.firstOrNull { it.word == word }

        /**
         * The language of a locale list as Android gives it ("zh-CN", "zh-Hans-CN,en-US", "en"): its first locale's language; null for an empty list or a
         * language the app does not have.
         */
        fun ofTags(tags: String?): AppLanguage? {
            val first = tags?.substringBefore(',')?.trim().orEmpty()
            val language = first.substringBefore('-').substringBefore('_').lowercase()
            return entries.firstOrNull { it.word == language }
        }
    }
}

object AppLanguages {
    /** The app's own record of the language (its own preferences file, AppLocale.PREFS): the word of the last choice it applied; absent while the person never chose. */
    const val KEY = "tagent.appLanguage"

    /**
     * What to apply when the app learns the person's choice. [stored] is the app's record, [applied] the per-app language Android has now (null: the system's),
     * [learned] what the page or the engine said (null: no choice there, an engine that is not reachable or older, an answer without it). Returns the language
     * to apply, or null to keep everything as it is: nothing learned keeps the phone's language (the remembered choice, or the system's when there is none);
     * a choice equal to the record and to what Android has changes nothing; anything else is applied, also when only Android's per-app setting differs (the
     * person changed it in the system's screen: the page's choice is the person's one choice, the same on every device).
     */
    fun decide(stored: AppLanguage?, applied: AppLanguage?, learned: AppLanguage?): AppLanguage? = when {
        learned == null -> null
        learned == stored && learned == applied -> null
        else -> learned
    }

    /** The page's message body for [language] (`tagentApp`): fixed words only. */
    fun pageBody(language: AppLanguage): String = PAGE_PREFIX + language.word

    /** The language of a `tagentApp` body ("lang:en", "lang:zh"); null for any other body. */
    fun parsePageBody(body: String): AppLanguage? = if (body.startsWith(PAGE_PREFIX)) AppLanguage.parse(body.removePrefix(PAGE_PREFIX)) else null

    private const val PAGE_PREFIX = "lang:"
}
