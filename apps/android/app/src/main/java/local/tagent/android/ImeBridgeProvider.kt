package local.tagent.android

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.webkit.CookieManager
import local.tagent.android.core.ClipSend
import local.tagent.android.core.ImeBridge
import local.tagent.android.core.KeyboardSettings
import org.json.JSONObject
import java.io.FileNotFoundException
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * The keyboard's door to the main process ("Processes" in docs/design/app-merge.md): its process has no login cookie and no WebView, so it asks here for
 * a short-lived speech token and the dictionary, hands over copied text, and reads and writes its two switches. Not exported: only this app's own processes reach it.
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
                    putString(ImeBridge.SETTING_START, settings.start)
                    putBoolean(ImeBridge.SETTING_WORD_SYNC, settings.wordSync)
                }
                ImeBridge.METHOD_SET_SETTING ->
                    if (extras?.getString(ImeBridge.EXTRA_NAME) == ImeBridge.SETTING_START) {
                        settings.start = extras.getString(ImeBridge.EXTRA_VALUE).orEmpty()
                        Bundle()
                    } else if (settings.set(extras?.getString(ImeBridge.EXTRA_NAME), extras?.getBoolean(ImeBridge.EXTRA_ON) == true)) Bundle() else null
                ImeBridge.METHOD_SPEECH_TOKEN -> speechToken(app)
                ImeBridge.METHOD_USER_WORDS -> UserWordsBridge.call(app, extras)
                ImeBridge.METHOD_DICTIONARY -> dictionary(dictionaryUrl(app), app)
                ImeBridge.METHOD_WORDS -> dictionary(wordsUrl(app), app)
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

    private fun dictionary(url: String?, app: android.content.Context): Bundle? {
        if (url == null) return null
        val reply = HttpCall("GET", url, cookie(url), agent(), readTimeoutMs = 15_000, maxBytes = 64 * 1024).execute()
        MainEngineFlag.note(app, reply)
        if (reply?.status != 200) return null
        val body = JSONObject(reply.body)
        return Bundle().apply {
            putString(ImeBridge.DICTIONARY_STATE, body.optString("state"))
            putString(ImeBridge.DICTIONARY_SHA256, body.optString("sha256"))
            putLong(ImeBridge.DICTIONARY_SIZE, body.optLong("size"))
        }
    }

    /** The dictionary's bytes from the engine, through a pipe: far too large for a call's Bundle. Anything but a 200 is "not found". */
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val app = context?.applicationContext
        if (app == null || mode != "r") throw FileNotFoundException()
        val base = when (uri.path) {
            "/" + ImeBridge.DICTIONARY_PATH -> dictionaryUrl(app)
            "/" + ImeBridge.WORDS_PATH -> wordsUrl(app)
            else -> null
        }
        val url = base?.plus("/file") ?: throw FileNotFoundException()
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 6_000
        connection.readTimeout = 60_000
        connection.useCaches = false
        connection.instanceFollowRedirects = false
        cookie(url)?.let { connection.setRequestProperty("Cookie", it) }
        connection.setRequestProperty("User-Agent", agent())
        val input = try {
            if (connection.responseCode != HttpURLConnection.HTTP_OK) throw FileNotFoundException()
            connection.inputStream
        } catch (e: IOException) {
            connection.disconnect()
            throw FileNotFoundException()
        }
        val (read, write) = ParcelFileDescriptor.createPipe()
        Thread {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(write).use { out -> input.use { it.copyTo(out, 1 shl 16) } }
            } catch (e: IOException) {
                // A file that is cut short fails the keyboard's SHA-256 check.
            } finally {
                connection.disconnect()
            }
        }.start()
        return read
    }

    private fun dictionaryUrl(app: android.content.Context) = ClipboardSync.baseOf(app)?.let { it.trimEnd('/') + "/api/android-app/dictionary" }

    private fun wordsUrl(app: android.content.Context) = dictionaryUrl(app)?.plus("/words")

    private fun cookie(url: String): String? = try { CookieManager.getInstance().getCookie(url) } catch (e: Exception) { null }

    private fun agent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME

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
