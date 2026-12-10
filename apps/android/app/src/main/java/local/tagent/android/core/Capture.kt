package local.tagent.android.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.GZIPInputStream

/**
 * The HTTP/HTTPS capture of the VPN, the pure part ("HTTP/HTTPS capture" in docs/design/android-vpn.md): the settings the phone keeps, the commands to the core's
 * capture (a unix socket, CaptureClient.kt), the records it answers with, and the previews of their bodies. Capture data stays on this phone: nothing here is sent
 * to the engine or synced.
 */
object Capture {
    const val MAX_RULES = 100
    /** The most of a body the preview unpacks or shows. */
    const val PREVIEW_BYTES = 64 * 1024

    /** What the person set on the Capture screen. `packages` are the apps whose traffic is inspected (empty: every app in the tunnel). */
    data class Settings(
        val enabled: Boolean = false,
        val https: Boolean = false,
        val tls12Only: Boolean = false,
        val domains: List<String> = emptyList(),
        val paths: List<String> = emptyList(),
        val packages: List<String> = emptyList(),
    )

    /** One rule per line: trimmed, blank lines and repeats dropped. */
    fun lines(text: String): List<String> = text.split('\n').map { it.trim() }.filter { it.isNotEmpty() }.distinct()

    /** The payload of the core's `configure` command. A package that is not on the phone has no UID and is left out of `uids` (the core refuses a list of packages with no UID). */
    fun configurePayload(settings: Settings, uidOf: (String) -> Int?): String = Json.write(
        mapOf(
            "enabled" to settings.enabled,
            "https" to settings.https,
            "tls12Only" to settings.tls12Only,
            "domains" to settings.domains,
            "paths" to settings.paths,
            "packages" to settings.packages,
            "uids" to settings.packages.mapNotNull(uidOf).distinct().sorted(),
        ),
    )

    /** The core's request line for `command` with `payload`. */
    fun request(command: String, payload: String = ""): String = Json.write(mapOf("command" to command, "payload" to payload))

    /** The error of an answer (the core's own words), or null when it has none; no answer at all is Words.captureError's. */
    fun error(answer: Map<*, *>): String? = answer["error"] as? String

    fun parse(text: String?): Map<*, *>? = try { text?.let { Json.parse(it) as? Map<*, *> } } catch (e: JsonException) { null }

    /** One record of the list or its detail (bodies are base64 of the raw bytes, at most 8 KiB each). */
    data class Record(
        val id: Long,
        val time: Long,
        val uid: Int,
        val method: String,
        val url: String,
        val status: Int,
        val durationMs: Long,
        val requestHeaders: String = "",
        val responseHeaders: String = "",
        val requestBody: String = "",
        val responseBody: String = "",
        val requestTruncated: Boolean = false,
        val responseTruncated: Boolean = false,
        val error: String = "",
    )

    private fun num(value: Any?): Long = (value as? Double)?.toLong() ?: 0L

    fun record(value: Any?): Record? {
        val map = value as? Map<*, *> ?: return null
        val id = (map["id"] as? Double)?.toLong() ?: return null
        return Record(
            id = id, time = num(map["time"]), uid = (map["uid"] as? Double)?.toInt() ?: -1, method = map["method"] as? String ?: "", url = map["url"] as? String ?: "",
            status = (map["status"] as? Double)?.toInt() ?: 0, durationMs = num(map["durationMs"]),
            requestHeaders = map["requestHeaders"] as? String ?: "", responseHeaders = map["responseHeaders"] as? String ?: "",
            requestBody = map["requestBody"] as? String ?: "", responseBody = map["responseBody"] as? String ?: "",
            requestTruncated = map["requestTruncated"] == true, responseTruncated = map["responseTruncated"] == true, error = map["error"] as? String ?: "",
        )
    }

    /** The records of the `list` answer, newest first as the core gives them. */
    fun records(answer: Map<*, *>?): List<Record> = (answer?.get("records") as? List<*>)?.mapNotNull { record(it) } ?: emptyList()

    /** How a body is shown: as text (UTF-8, unpacked first when gzip), or as base64 when it is binary. */
    data class Preview(val text: String, val kind: Kind, val truncated: Boolean)
    enum class Kind { EMPTY, TEXT, GZIP_TEXT, BASE64 }

    fun preview(base64: String, headers: String, truncated: Boolean): Preview {
        if (base64.isEmpty()) return Preview("", Kind.EMPTY, truncated)
        val bytes = try { Base64.getDecoder().decode(base64) } catch (e: IllegalArgumentException) { return Preview(base64, Kind.BASE64, truncated) }
        val gzip = Regex("(?im)^content-encoding:\\s*gzip\\s*$").containsMatchIn(headers) || (bytes.size > 2 && bytes[0] == 0x1f.toByte() && bytes[1] == 0x8b.toByte())
        if (gzip) {
            val unpacked = gunzip(bytes)
            if (unpacked != null) utf8(unpacked)?.let { return Preview(it, Kind.GZIP_TEXT, truncated) }
            return Preview(base64, Kind.BASE64, truncated)
        }
        return utf8(bytes)?.let { Preview(it, Kind.TEXT, truncated) } ?: Preview(base64, Kind.BASE64, truncated)
    }

    /** Up to [PREVIEW_BYTES] of the unpacked bytes; a cut stream (the body was truncated) gives what came before the cut, null when nothing did. */
    fun gunzip(bytes: ByteArray): ByteArray? {
        val out = ByteArrayOutputStream()
        try {
            GZIPInputStream(ByteArrayInputStream(bytes)).use { input ->
                val buffer = ByteArray(8192)
                while (out.size() < PREVIEW_BYTES) {
                    val n = input.read(buffer, 0, minOf(buffer.size, PREVIEW_BYTES - out.size()))
                    if (n < 0) break
                    out.write(buffer, 0, n)
                }
            }
        } catch (e: java.io.IOException) {
            if (out.size() == 0) return null
        }
        return out.toByteArray()
    }

    /** The text when the bytes are UTF-8 without control characters other than tab and line breaks (a cut last character is allowed). */
    fun utf8(bytes: ByteArray): String? {
        val decoder = Charsets.UTF_8.newDecoder()
        val text = try {
            decoder.decode(java.nio.ByteBuffer.wrap(bytes)).toString()
        } catch (e: java.nio.charset.CharacterCodingException) {
            // A body cut at 8 KiB may end inside a character: try without the last 1 to 3 bytes.
            (1..3).firstNotNullOfOrNull { cut ->
                if (bytes.size <= cut) null else try { Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes, 0, bytes.size - cut)).toString() } catch (e: java.nio.charset.CharacterCodingException) { null }
            } ?: return null
        }
        if (text.any { it.code < 0x20 && it != '\n' && it != '\r' && it != '\t' }) return null
        return text.take(PREVIEW_BYTES)
    }

    /** One record as the JSON the person exports (bodies stay base64, the raw bytes). */
    fun exportJson(record: Record): String = Json.write(
        mapOf(
            "id" to record.id, "time" to record.time, "uid" to record.uid, "method" to record.method, "url" to record.url, "status" to record.status,
            "durationMs" to record.durationMs, "requestHeaders" to record.requestHeaders, "responseHeaders" to record.responseHeaders,
            "requestBody" to record.requestBody, "responseBody" to record.responseBody, "bodyEncoding" to "base64",
            "requestTruncated" to record.requestTruncated, "responseTruncated" to record.responseTruncated, "error" to record.error,
        ),
    )
}
