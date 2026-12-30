package local.tagent.android.browser.data

import android.content.Context
import android.net.Uri
import android.os.Bundle
import local.tagent.android.browser.core.LinkResult
import local.tagent.android.browser.core.SyncAnswer
import local.tagent.android.browser.core.SyncLink
import local.tagent.android.browser.core.SyncStatus
import local.tagent.android.browser.core.SyncTransport
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

private const val MAX_ANSWER = 64 * 1024 * 1024

/**
 * The network side of the bookmark sync. The token and the engine's address come from the file the app's signed-in main process writes; this process never
 * reads the app's login cookie. It asks the main process to bring that file up to date through the app's provider (not exported), which only says how it
 * went. Nothing here is logged.
 */
class EngineTransport(private val context: Context) : SyncTransport {
    override fun link(renew: Boolean): LinkResult {
        val answer = try {
            context.contentResolver.call(Uri.parse("content://" + context.packageName + ".browsersync"), "link", null, Bundle().apply { putBoolean("renew", renew) })
        } catch (e: Exception) {
            null
        }
        val state = answer?.getString("state")
        if (state != "ok") {
            return LinkResult.Failed(
                when (state) {
                    "old" -> SyncStatus.OLD
                    "unreachable" -> SyncStatus.UNREACHABLE
                    else -> SyncStatus.SIGNED_OUT
                },
            )
        }
        return try {
            val value = JSONObject(File(context.filesDir, "browser_sync_link.json").readText())
            LinkResult.Ok(SyncLink(value.getString("base"), value.getString("token"), value.getString("engine")))
        } catch (e: Exception) {
            LinkResult.Failed(SyncStatus.SIGNED_OUT)
        }
    }

    override fun read(link: SyncLink) = request("GET", link, null)

    override fun send(link: SyncLink, body: String) = request("POST", link, body)

    private fun request(method: String, link: SyncLink, body: String?): SyncAnswer? {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(link.base.trimEnd('/') + "/api/phone-bookmarks").openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 8_000
                readTimeout = 60_000
                useCaches = false
                instanceFollowRedirects = false
                setRequestProperty("Authorization", "Bearer " + link.token)
                setRequestProperty("Accept", "application/json")
            }
            if (body != null) {
                val bytes = body.toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.use { input ->
                val bytes = input.readBytes()
                if (bytes.size > MAX_ANSWER) "" else bytes.toString(Charsets.UTF_8)
            } ?: ""
            SyncAnswer(status, text)
        } catch (e: Exception) {
            null
        } finally {
            connection?.disconnect()
        }
    }
}
