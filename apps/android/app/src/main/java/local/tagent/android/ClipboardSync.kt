package local.tagent.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import android.webkit.CookieManager
import androidx.core.content.FileProvider
import local.tagent.android.core.ClipEntry
import local.tagent.android.core.ClipList
import local.tagent.android.core.ClipSend
import local.tagent.android.core.DeviceName
import local.tagent.android.core.EngineStore
import local.tagent.android.core.SharedClipboard
import java.io.File
import java.security.SecureRandom

/**
 * The shared clipboard on this phone ("Phase 2: the Android app" in docs/design/shared-clipboard.md). Receiving: the engine's event `clipboard` (and a
 * connection that comes back) makes one fetch of the newest entries, and the one [SharedClipboard.pick] names is written to the clipboard. Android lets
 * an app in the background write the clipboard, not read it, so sending is a tap (ClipboardSendActivity). Its preferences file holds this install's id
 * and what was last known; nothing of the clipboard's content is kept, except the newest received pictures in the cache (the clipboard points at them).
 */
object ClipboardSync {
    private const val PREFS = "tagent_clipboard"
    private const val KEY_DEVICE = "device"
    private const val KEY_MARK = "mark"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_SHARE = "share"
    private const val PICTURES = "clipboard"
    private const val PICTURES_KEPT = 3
    private val lock = Any()

    private fun prefs(context: Context) = PrefsStore(context, PREFS)

    /** Made once per install (the app's files are in no backup). */
    fun deviceId(context: Context): String = synchronized(lock) {
        val prefs = prefs(context)
        prefs.getString(KEY_DEVICE)
            ?: ByteArray(10).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }.also { prefs.putString(KEY_DEVICE, it) }
    }

    private fun deviceName() = DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    /** The app is on and this phone shares, as last heard from the engine: the ongoing row then has "Send clipboard". */
    fun active(context: Context): Boolean = prefs(context).let { it.getBoolean(KEY_ENABLED, false) && it.getBoolean(KEY_SHARE, true) }

    fun enabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

    fun shares(context: Context): Boolean = prefs(context).getBoolean(KEY_SHARE, true)

    fun baseOf(context: Context): String? {
        val store = EngineStore(PrefsStore(context))
        return store.notifyBase ?: store.engine?.primaryUrl
    }

    /** One request with the web view's login cookie; blocking. */
    private fun call(context: Context, method: String, url: String, body: String? = null, maxBytes: Int = 1024 * 1024, keepBytes: Boolean = false): HttpAnswer? {
        val cookie = try { CookieManager.getInstance().getCookie(url) } catch (e: Exception) { null }
        val answer = HttpCall(
            method, url, cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, SharedClipboard.headers(deviceId(context), deviceName()),
            readTimeoutMs = 60_000, maxBytes = maxBytes, jsonBody = body, keepBytes = keepBytes,
        ).execute()
        MainEngineFlag.note(context, answer)
        return answer
    }

    private fun remember(context: Context, list: ClipList) {
        val before = active(context)
        prefs(context).putBoolean(KEY_ENABLED, list.enabled)
        prefs(context).putBoolean(KEY_SHARE, list.share)
        if (active(context) != before) OngoingNotice.refresh(context)
    }

    private fun mark(context: Context): Long = prefs(context).getString(KEY_MARK)?.toLongOrNull() ?: 0L

    private fun raiseMark(context: Context, at: Long) {
        if (at > mark(context)) prefs(context).putString(KEY_MARK, at.toString())
    }

    /** The newest entries and the two switches; null when the engine does not answer them. Blocking. */
    private fun fetch(context: Context, base: String): ClipList? {
        val answer = call(context, "GET", SharedClipboard.listUrl(base), maxBytes = SharedClipboard.LIST_MAX_BYTES) ?: return null
        if (answer.status != 200) return null
        return SharedClipboard.parseList(answer.body)?.also { remember(context, it) }
    }

    /** Takes what another device copied; off the main thread. [done] gets the switches on the main thread (null: no answer). */
    fun receive(context: Context, base: String, done: ((ClipList?) -> Unit)? = null) {
        val app = context.applicationContext
        Live.background {
            val list = synchronized(lock) {
                val list = fetch(app, base)
                if (list != null && list.enabled && list.share) {
                    val entry = SharedClipboard.pick(list.entries, deviceId(app), System.currentTimeMillis(), mark(app))
                    if (entry != null && write(app, base, entry)) raiseMark(app, entry.createdAt)
                }
                list
            }
            if (done != null) Live.post { done(list) }
        }
    }

    private fun write(context: Context, base: String, entry: ClipEntry): Boolean = try {
        val clip = if (entry.kind == "image") pictureClip(context, base, entry) else textClip(context, base, entry)
        if (clip == null) {
            false
        } else {
            val extras = PersistableBundle()
            extras.putBoolean(SharedClipboard.RECEIVED_EXTRA, true)
            clip.description.extras = extras
            (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
            true
        }
    } catch (e: Exception) {
        // A clipboard or a cache that refuses: the entry is still in the history.
        false
    }

    private fun textClip(context: Context, base: String, entry: ClipEntry): ClipData? {
        val whole = if (!entry.truncated) entry.text else call(context, "GET", SharedClipboard.entryUrl(base, entry.id), maxBytes = 8 * 1024 * 1024)
            ?.takeIf { it.status == 200 }?.let { SharedClipboard.parseEntry(it.body)?.text } ?: return null
        return ClipData.newPlainText(SharedClipboard.CLIP_LABEL, whole)
    }

    private fun pictureClip(context: Context, base: String, entry: ClipEntry): ClipData? {
        val answer = call(context, "GET", SharedClipboard.imageUrl(base, entry.id), maxBytes = SharedClipboard.MAX_IMAGE_BYTES + 1, keepBytes = true) ?: return null
        val bytes = answer.bytes ?: return null
        if (answer.status != 200 || bytes.isEmpty() || SharedClipboard.imageTooLarge(bytes.size)) return null
        val folder = File(context.cacheDir, PICTURES).apply { mkdirs() }
        val file = File(folder, entry.id + "." + SharedClipboard.extensionOf(entry.mime))
        file.writeBytes(bytes)
        folder.listFiles()?.sortedByDescending { it.lastModified() }?.drop(PICTURES_KEPT)?.forEach { if (it != file) it.delete() }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        return ClipData.newUri(context.contentResolver, SharedClipboard.CLIP_LABEL, uri)
    }

    /** Posts an entry (a body of [SharedClipboard.textBody] or `imageBody`); blocking. */
    fun send(context: Context, body: (name: String) -> String): ClipSend {
        val base = baseOf(context) ?: return ClipSend.NOT_SIGNED_IN
        val answer = call(context, "POST", SharedClipboard.postUrl(base), body(deviceName()))
        val result = SharedClipboard.sendResult(answer?.status, answer?.body)
        if (result == ClipSend.SENT) {
            SharedClipboard.sentAt(answer?.body)?.let { raiseMark(context, it) }
            // A send that worked says the app is on: the row gets its button without waiting for an event.
            prefs(context).putBoolean(KEY_ENABLED, true)
            prefs(context).putBoolean(KEY_SHARE, true)
            OngoingNotice.refresh(context)
        }
        return result
    }

    /** Sets this phone's switch on the engine; [done] on the main thread with whether the engine took it. */
    fun setShare(context: Context, base: String, share: Boolean, done: (Boolean) -> Unit) {
        val app = context.applicationContext
        Live.background {
            val ok = call(app, "PUT", SharedClipboard.deviceUrl(base, deviceId(app)), SharedClipboard.shareBody(share))?.status == 200
            if (ok) {
                prefs(app).putBoolean(KEY_SHARE, share)
                OngoingNotice.refresh(app)
            }
            Live.post { done(ok) }
        }
    }
}
