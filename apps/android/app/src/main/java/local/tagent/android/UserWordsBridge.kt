package local.tagent.android

import android.content.Context
import android.os.Bundle
import android.webkit.CookieManager
import local.tagent.android.core.ImeBridge
import local.tagent.android.core.Json
import local.tagent.android.core.WordsTransport
import java.io.File

/**
 * The keyboard's word sync with T-Agent ("Learned words" in docs/design/input.md): the keyboard has no login, so the request is made here. A snapshot is
 * far too large for a call's Bundle, so it passes in a file of the app's private storage. Nothing of a word is logged.
 */
object UserWordsBridge {
    private const val MAX_ANSWER = 12 * 1024 * 1024

    fun call(app: Context, extras: Bundle?): Bundle {
        val op = extras?.getString(ImeBridge.EXTRA_OP).orEmpty()
        val device = extras?.getString(ImeBridge.EXTRA_DEVICE).orEmpty()
        val base = ClipboardSync.baseOf(app) ?: return answer(ImeBridge.NOT_SIGNED_IN, "")
        if (!WordsTransport.allowed(base, MeshStore(app).registration?.subnet)) return answer(ImeBridge.INSECURE, "")
        if (device.isNotEmpty() && !Regex("[a-f0-9]{16,64}").matches(device)) return answer(0, "")
        val root = base.trimEnd('/') + "/api/android-app/words"
        val folder = File(app.filesDir, ImeBridge.WORDS_FOLDER)
        val (method, url, body) = when (op) {
            "list" -> Triple("GET", root, null)
            "register" -> Triple("PUT", "$root/devices/$device", Json.write(linkedMapOf("name" to extras?.getString(ImeBridge.EXTRA_DEVICE_NAME).orEmpty(), "platform" to "android")))
            "get" -> Triple("GET", "$root/devices/$device/snapshot", null)
            "put" -> Triple("PUT", "$root/devices/$device/snapshot", Json.write(linkedMapOf("epoch" to extras?.getInt(ImeBridge.EXTRA_EPOCH), "words" to File(folder, ImeBridge.WORDS_SEND).readText())))
            "remove" -> Triple("DELETE", "$root/devices/$device", null)
            "remove-all" -> Triple("DELETE", root, null)
            else -> return answer(0, "")
        }
        val cookie = try { CookieManager.getInstance().getCookie(url) } catch (e: Exception) { null }
        val reply = HttpCall(
            method, url, cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 60_000, maxBytes = MAX_ANSWER, jsonBody = body,
        ).execute()
        MainEngineFlag.note(app, reply)
        if (op == "get" && reply?.status == 200) {
            val words = (Json.parse(reply.body) as? Map<*, *>)?.get("words") as? String ?: return answer(0, "")
            folder.mkdirs()
            File(folder, ImeBridge.WORDS_RECEIVED).writeText(words)
            return answer(200, "")
        }
        return answer(reply?.status ?: 0, reply?.body.orEmpty())
    }

    private fun answer(status: Int, body: String) = Bundle().apply {
        putInt(ImeBridge.RESULT, status)
        putString(ImeBridge.BODY, body)
    }
}
