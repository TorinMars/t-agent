package local.tagent.android

import android.content.Context
import android.webkit.CookieManager
import local.tagent.android.core.SkipRules

/**
 * The rules from the engine ("Rule files" in docs/design/android-skip-ads.md). Used by the app (MainActivity, App settings), never by the accessibility service:
 * the service reads the copy on the phone (SkipRulesFile) and has no network code at all.
 * - [fetch]: GET /api/android-app/skip-rules with the login cookie of the web view, like Updater.kt does, when the app opens and at most every 30 minutes;
 *   a valid answer becomes the copy, any other answer leaves the copy as it is.
 * - [setOffApp]: switches skipping off (or on) for one app in the shared list on the engine, from the list of apps in App settings.
 */
object SkipRulesSync {
    private const val MAX_BYTES = 4 * 1024 * 1024 + 1

    /** `then` runs on the main thread with true when a new copy was kept. Without `force` the engine is asked at most every 30 minutes. */
    fun fetch(context: Context, base: String, force: Boolean = false, then: ((Boolean) -> Unit)? = null) {
        val app = context.applicationContext
        val file = SkipRulesFile(app)
        val now = System.currentTimeMillis()
        if (!force && !SkipRules.shouldFetch(file.lastFetchMs, now)) {
            then?.let { done -> Live.post { done(false) } }
            return
        }
        file.lastFetchMs = now
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall("GET", SkipRules.rulesUrl(base), cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, readTimeoutMs = 20_000, maxBytes = MAX_BYTES).execute()
            MainEngineFlag.note(app, answer)
            val kept = answer != null && answer.status == 200 && file.save(answer.body)
            then?.let { done -> Live.post { done(kept) } }
        }
    }

    /** `then` runs on the main thread with true when the engine took the change (the next [fetch] brings it back into the copy). */
    fun setOffApp(base: String, packageName: String, off: Boolean, then: (Boolean) -> Unit) {
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall(
                "POST", SkipRules.offAppsUrl(base), cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = 15_000, maxBytes = 64 * 1024, jsonBody = SkipRules.offAppsBody(packageName, off),
            ).execute()
            Live.post { then(answer != null && answer.status == 200) }
        }
    }
}
