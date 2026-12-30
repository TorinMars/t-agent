package local.tagent.android.rime

import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * The download of the pinned rime-ice release from its own GitHub page, over HTTPS, sending nothing about the person: the keyboard's fallback when the
 * person's T-Agent cannot deliver it (test/input-app.test.js). What arrives is checked against the pinned SHA-256 by [Dictionary.install] before anything reads it.
 */
object DictionaryDownload {
    val VERSION: String = BuildConfig.DICTIONARY_VERSION
    val SHA256: String = BuildConfig.DICTIONARY_SHA256
    private val ADDRESS: String = BuildConfig.DICTIONARY_URL

    /** Writes [input] into [target], reporting the bytes read of [total]; more than the release can be is refused. */
    fun copy(input: InputStream, target: File, total: Long, progress: (Long, Long) -> Unit) {
        target.parentFile?.mkdirs()
        target.outputStream().use { out ->
            val buffer = ByteArray(1 shl 16)
            var read = 0L
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                read += n
                check(read <= MOST_BYTES) { "the download is too large" }
                out.write(buffer, 0, n)
                progress(read, total)
            }
        }
    }

    private const val MOST_BYTES = 64L * 1024 * 1024

    /** Downloads from GitHub into [target]; [progress] gets the bytes read and the whole size (-1 when the server does not say). */
    fun fetch(target: File, progress: (Long, Long) -> Unit) {
        require(ADDRESS.startsWith("https://")) { "the download must use HTTPS" }
        val connection = URL(ADDRESS).openConnection() as HttpURLConnection
        connection.connectTimeout = 30_000
        connection.readTimeout = 60_000
        connection.instanceFollowRedirects = true
        try {
            check(connection.responseCode == HttpURLConnection.HTTP_OK) { "HTTP ${connection.responseCode}" }
            val total = connection.contentLengthLong
            target.parentFile?.mkdirs()
            connection.inputStream.use { copy(it, target, total, progress) }
        } finally {
            connection.disconnect()
        }
    }
}
