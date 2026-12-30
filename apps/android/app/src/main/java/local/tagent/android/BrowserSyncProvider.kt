package local.tagent.android

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.CookieManager
import local.tagent.android.core.BrowserSyncLink
import local.tagent.android.core.DeviceName
import local.tagent.android.core.EngineStore
import java.io.File

/**
 * The browser's door to the main process for bookmark sync (core/BrowserSyncLink.kt): the browser's process has no login cookie, so it asks here to have
 * the link file brought up to date and gets back only how that went. Not exported: only this app's own processes reach it. Calls run on binder threads and
 * may block until the engine answered. Nothing of the token is logged.
 */
class BrowserSyncProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        val app = context?.applicationContext ?: return null
        if (method != "link") return null
        val state = try {
            link(app, extras?.getBoolean("renew") == true)
        } catch (e: Exception) {
            BrowserSyncLink.UNREACHABLE
        }
        return Bundle().apply { putString("state", state) }
    }

    companion object {
        /** Signed out: the browser's link and token go. */
        fun forget(context: Context) {
            File(context.filesDir, BrowserSyncLink.FILE).delete()
        }

        @Synchronized
        private fun link(app: Context, renew: Boolean): String {
            val engine = EngineStore(PrefsStore(app)).engine
            val base = ClipboardSync.baseOf(app)
            if (engine == null || base == null) {
                forget(app)
                return BrowserSyncLink.SIGNED_OUT
            }
            val key = BrowserSyncLink.engineKey(engine)
            val file = File(app.filesDir, BrowserSyncLink.FILE)
            val kept = BrowserSyncLink.read(if (file.exists()) file.readText() else null)
            val unchanged = BrowserSyncLink.keep(kept, key, base, renew)
            if (unchanged != null) {
                if (unchanged != kept) store(file, unchanged)
                return BrowserSyncLink.OK
            }
            // Another engine's token is of no use and is not sent to this one.
            if (kept != null && kept.engine != key) file.delete()
            val url = BrowserSyncLink.tokenUrl(base)
            val cookie = try { CookieManager.getInstance().getCookie(url) } catch (e: Exception) { null }
            if (cookie.isNullOrEmpty()) return BrowserSyncLink.SIGNED_OUT
            val answer = HttpCall(
                "POST", url, cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = 15_000, maxBytes = 16 * 1024,
                jsonBody = BrowserSyncLink.tokenBody(ClipboardSync.deviceId(app), DeviceName.of(Build.MANUFACTURER, Build.MODEL)),
            ).execute()
            MainEngineFlag.note(app, answer)
            val token = if (answer?.status == 200) BrowserSyncLink.tokenOf(answer.body) else null
            if (token == null) return BrowserSyncLink.failure(answer?.status)
            store(file, BrowserSyncLink.Link(base, token, key))
            return BrowserSyncLink.OK
        }

        private fun store(file: File, link: BrowserSyncLink.Link) {
            val temp = File(file.path + ".tmp")
            temp.writeText(BrowserSyncLink.write(link))
            temp.renameTo(file)
        }
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
