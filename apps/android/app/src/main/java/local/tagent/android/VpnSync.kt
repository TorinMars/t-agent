package local.tagent.android

import android.content.Context
import android.webkit.CookieManager
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Subscriptions
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnConfig
import local.tagent.android.core.VpnConfigException
import local.tagent.android.core.VpnEngine

/**
 * The VPN's calls to the engine ("The app's route" in docs/design/android-vpn.md), with the login cookie of the web view like SkipRulesSync.kt:
 * - [fetchProfile]: the subscription's profile with an ETag (the engine fetches and caches it);
 * - [fetchApps] and [saveApps]: the apps the VPN carries, shared by every device through the engine;
 * - [config]: the subscription itself (`/api/android-app/vpn-config`, "The subscription" in docs/design/android-vpn.md): read, save, refresh, and the profile
 *   address for other Clash apps. Its answers carry the subscription address: they are never logged, and nothing here keeps them.
 * Every `then` runs on the main thread.
 */
object VpnSync {
    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME

    /** The engine's address for a call made without a screen: the live connection's, else the VPN screen's last, else the saved engine's. */
    fun engineBase(context: Context): String? {
        val engines = EngineStore(PrefsStore(context.applicationContext))
        return engines.notifyBase ?: VpnStore(context).base ?: engines.engine?.primaryUrl
    }

    /** The web view's login cookie of [base]; a WebView problem is "no cookie", not a crash. */
    fun cookieOf(base: String): String? = try { CookieManager.getInstance().getCookie(base) } catch (e: Throwable) { null }

    /** `refresh`: the engine asks the subscription first (Update); otherwise it answers from its copy. A new profile the core cannot use is not kept. */
    fun fetchProfile(context: Context, base: String, refresh: Boolean = false, then: (VpnEngine.ProfileResult) -> Unit) {
        Live.background {
            val result = fetchProfileNow(context, base, refresh)
            Live.post { then(result) }
        }
    }

    /** The fetch of [fetchProfile] on the calling thread (blocking, at most [timeoutMs] of reading); the answer is kept the same way. */
    fun fetchProfileNow(context: Context, base: String, refresh: Boolean = false, timeoutMs: Int = 40_000): VpnEngine.ProfileResult {
        val store = VpnStore(context)
        val cookie = cookieOf(base)
        val headers = store.etag?.let { mapOf("If-None-Match" to it) } ?: emptyMap()
        val answer = HttpCall("GET", VpnEngine.profileUrl(base, refresh), cookie, userAgent(), headers, readTimeoutMs = timeoutMs, maxBytes = VpnEngine.PROFILE_MAX_BYTES).execute()
        MainEngineFlag.note(context, answer)
        var result = VpnEngine.profileResult(answer?.status ?: 0, answer?.etag, answer?.body ?: "")
        if (result is VpnEngine.ProfileResult.Updated) {
            // A profile the core could not use is not kept: the last good copy stays.
            result = try {
                VpnConfig.build(result.text, VpnConfig.Options(controllerPort = 1, secret = "check", tunFd = 3))
                store.saveProfile(result.text, result.etag)
                store.profileSubscription = Subscriptions.idOfHeader(answer?.subscription)
                result
            } catch (e: VpnConfigException) {
                store.refusedMs = System.currentTimeMillis()
                MihomoVpnService.appLog(store, "warning", "The new profile cannot be read on this phone; the last one stays")
                VpnEngine.ProfileResult.Failed(VpnEngine.Failure.UNREADABLE)
            }
        } else if (result is VpnEngine.ProfileResult.NotModified) {
            store.fetchedMs = System.currentTimeMillis()
            store.refusedMs = null
            store.profileSubscription = Subscriptions.idOfHeader(answer?.subscription) // two subscriptions may hold the same text
        }
        return result
    }

    /** Asks the engine for the apps; a change that is waiting to be sent goes first and wins. `then(true)` when the phone's copy changed. */
    fun fetchApps(context: Context, base: String, then: (Boolean) -> Unit) {
        val store = VpnStore(context)
        if (store.appsDirty) {
            saveApps(context, base, store.apps) { Live.post { then(false) } }
            return
        }
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall("GET", VpnEngine.appsUrl(base), cookie, userAgent(), readTimeoutMs = 15_000, maxBytes = 256 * 1024).execute()
            MainEngineFlag.note(context, answer)
            val parsed = if (answer != null && answer.status == 200) VpnApps.parse(answer.body) else null
            val changed = parsed != null && parsed != store.apps
            if (parsed != null && changed) store.apps = parsed
            Live.post { then(changed) }
        }
    }

    /** Keeps the choice on the phone at once and sends it to the engine; `then(true)` when the engine took it (otherwise it is sent again the next time). */
    fun saveApps(context: Context, base: String?, selection: VpnApps.Selection, then: (Boolean) -> Unit = {}) {
        val store = VpnStore(context)
        store.apps = selection
        store.appsDirty = true
        if (base == null) {
            then(false)
            return
        }
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall(
                "PUT", VpnEngine.appsUrl(base), cookie, userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = 15_000, maxBytes = 256 * 1024, jsonBody = VpnApps.toJson(selection),
            ).execute()
            MainEngineFlag.note(context, answer)
            val taken = answer != null && answer.status == 200
            // Only the latest choice clears the flag: a newer one may have been made while this call ran.
            if (taken && store.apps == selection) store.appsDirty = false
            Live.post { then(taken) }
        }
    }

    /** One call of the subscription's route (`method` GET, PUT or POST, `url` from core/Subscription.kt); `then` gets the answer, null without one. */
    fun config(context: Context, base: String, method: String, url: String, body: String?, then: (HttpAnswer?) -> Unit) {
        val app = context.applicationContext
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall(
                method, url, cookie, userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = 45_000, maxBytes = 64 * 1024, jsonBody = body,
            ).execute()
            MainEngineFlag.note(app, answer)
            Live.post { then(answer) }
        }
    }
}
