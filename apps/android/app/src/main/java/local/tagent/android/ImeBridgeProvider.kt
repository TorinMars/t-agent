package local.tagent.android

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import local.tagent.android.core.ClipSend
import local.tagent.android.core.ImeBridge
import local.tagent.android.core.KeyboardSettings

/**
 * The keyboard's door to the main process ("Processes" in docs/design/app-merge.md): its process has no login cookie and no WebView, so it asks here for
 * a short-lived speech token, hands over copied text, and reads and writes its two switches. Not exported: only this app's own processes reach it.
 * Calls run on binder threads and may block until the engine answered. Nothing of a text or a token is logged.
 */
class ImeBridgeProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        val app = context?.applicationContext ?: return null
        val settings = KeyboardSettings(PrefsStore(app, KeyboardSettings.PREFS))
        return try {
            when (method) {
                ImeBridge.METHOD_SETTINGS -> Bundle().apply {
                    putBoolean(ImeBridge.SETTING_VOICE, settings.voice)
                    putBoolean(ImeBridge.SETTING_CLIP_SEND, settings.clipSend)
                }
                ImeBridge.METHOD_SET_SETTING ->
                    if (settings.set(extras?.getString(ImeBridge.EXTRA_NAME), extras?.getBoolean(ImeBridge.EXTRA_ON) == true)) Bundle() else null
                ImeBridge.METHOD_SPEECH_TOKEN -> speechToken(app)
                ImeBridge.METHOD_CLIP -> {
                    val result = if (!settings.clipSend) ClipSend.PAUSED else ClipboardSync.sendCopied(app, extras?.getString(ImeBridge.EXTRA_TEXT).orEmpty())
                    Bundle().apply { putString(ImeBridge.RESULT, result.name) }
                }
                else -> null
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun speechToken(app: android.content.Context): Bundle {
        val base = ClipboardSync.baseOf(app)
        if (base == null) return answer(ImeBridge.NOT_SIGNED_IN, "")
        val url = base.trimEnd('/') + "/api/android-app/speech/token"
        val cookie = try { CookieManager.getInstance().getCookie(url) } catch (e: Exception) { null }
        val reply = HttpCall(
            "POST", url, cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 15_000, maxBytes = 64 * 1024, jsonBody = "{}",
        ).execute()
        MainEngineFlag.note(app, reply)
        return answer(reply?.status ?: 0, reply?.body.orEmpty())
    }

    private fun answer(status: Int, body: String) = Bundle().apply {
        putInt(ImeBridge.RESULT, status)
        putString(ImeBridge.BODY, body)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
