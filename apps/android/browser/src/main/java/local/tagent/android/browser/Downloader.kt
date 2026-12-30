package local.tagent.android.browser

import android.annotation.TargetApi
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.MimeTypeMap
import local.tagent.android.browser.core.fileNameFor
import local.tagent.android.browser.core.hostOf
import local.tagent.android.browser.core.isWebUrl
import local.tagent.android.browser.core.originOf
import local.tagent.android.browser.data.Store
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.util.concurrent.Executors

private const val MAX_REDIRECTS = 10

/**
 * Saves a page's download into the public Downloads folder through MediaStore, with the tab's cookies. A file is never replaced: MediaStore
 * gives a taken name a number. [cookies] is asked again for every redirect, so that a cookie only goes to its own site.
 */
@TargetApi(29) // Used by BrowserActivity only, which is disabled below Android 10.
class Downloader(private val context: Context, private val store: Store) {
    private val worker = Executors.newFixedThreadPool(3)
    private val main = Handler(Looper.getMainLooper())

    class Request(
        val url: String, val userAgent: String, val disposition: String?, val mime: String?, val referrer: String,
        val private: Boolean, val cookies: (String) -> String?,
    )

    /** True when the address can be saved: a web address, or a data: address the page holds itself. */
    fun supports(url: String) = isWebUrl(url) || url.startsWith("data:")

    fun nameOf(request: Request): String {
        val type = request.mime?.substringBefore(';')?.trim()
        val extension = type?.takeIf { it != "application/octet-stream" }?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
        return fileNameFor(request.url, request.disposition, extension)
    }

    /** [done] gets the name the file was saved under, or null when it failed. A private tab's download is not listed. */
    fun start(request: Request, done: (String?) -> Unit) {
        val name = nameOf(request)
        val mime = request.mime?.substringBefore(';')?.trim().orEmpty().ifEmpty { "application/octet-stream" }
        val row = if (request.private) null else store.addDownload(name, hostOf(request.url), mime)
        worker.execute {
            val saved = runCatching { save(request, name, mime) }.getOrNull()
            main.post {
                if (row != null) {
                    if (saved == null) store.updateDownload(row, "failed") else store.updateDownload(row, "done", saved.size, saved.uri.toString(), saved.name)
                }
                done(saved?.name)
            }
        }
    }

    private class Saved(val uri: Uri, val name: String, val size: Long)

    private fun save(request: Request, name: String, mime: String): Saved {
        val (input, connection) = open(request)
        try {
            input.use {
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("no place for the file")
                try {
                    val size = resolver.openOutputStream(uri)!!.use { out -> input.copyTo(out) }
                    val expected = connection?.contentLengthLong ?: -1
                    if (expected >= 0 && connection?.contentEncoding == null && size != expected) error("the file is incomplete")
                    resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                    val kept = resolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
                    return Saved(uri, kept ?: name, size)
                } catch (error: Throwable) {
                    resolver.delete(uri, null, null)
                    throw error
                }
            }
        } finally {
            connection?.disconnect()
        }
    }

    private fun open(request: Request): Pair<InputStream, HttpURLConnection?> {
        if (request.url.startsWith("data:")) {
            val head = request.url.substringBefore(',')
            val body = request.url.substringAfter(',')
            val bytes = if (head.endsWith(";base64")) Base64.decode(body, Base64.DEFAULT) else URLDecoder.decode(body.replace("+", "%2B"), "UTF-8").toByteArray()
            return bytes.inputStream() to null
        }
        var address = request.url
        repeat(MAX_REDIRECTS) {
            require(isWebUrl(address)) { "not a web address" }
            val connection = URL(address).openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("User-Agent", request.userAgent)
            request.cookies(address)?.let { connection.setRequestProperty("Cookie", it) }
            originOf(request.referrer)?.let { connection.setRequestProperty("Referer", "$it/") }
            val status = connection.responseCode
            if (status in listOf(301, 302, 303, 307, 308)) {
                address = URL(URL(address), connection.getHeaderField("Location") ?: error("redirect without a place")).toString()
                connection.disconnect()
            } else {
                if (status !in 200..299) error("status $status")
                return connection.inputStream to connection
            }
        }
        error("too many redirects")
    }
}
