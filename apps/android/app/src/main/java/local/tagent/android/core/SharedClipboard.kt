package local.tagent.android.core

// The pure part of the shared clipboard on the phone ("Phase 2: the Android app" in docs/design/shared-clipboard.md): the requests to the main engine
// (/api/android-app/clipboard), reading its answers, which entry goes onto this phone's clipboard, the size limits and what a send ended as. The Android
// side is ClipboardSync.kt, ClipboardSendActivity.kt and ClipboardActivity.kt; the words are in Words.kt. No android.* import: SharedClipboardTest.

/** One entry of the engine's history. */
data class ClipEntry(
    val id: String,
    /** `text` or `image`. */
    val kind: String,
    val text: String,
    /** The text was cut in the list: the whole one is at [SharedClipboard.entryUrl]. */
    val truncated: Boolean,
    val mime: String,
    val createdAt: Long,
    val sourceKind: String,
    val sourceId: String,
    val deleted: Boolean = false,
    val sourceName: String = "",
)

/** An answer of the list: the newest entries, the app's state on the engine and this phone's switch. */
data class ClipList(val entries: List<ClipEntry>, val enabled: Boolean, val share: Boolean)

/** How a send ended. */
enum class ClipSend {
    SENT,
    /** What is on the clipboard came from the shared clipboard: it is there already. */
    ALREADY,
    EMPTY,
    TOO_LARGE,
    /** The app Shared clipboard is off on the engine. */
    OFF,
    /** The switch "Share this phone's clipboard" is off. */
    PAUSED,
    /** Neither text nor a picture that can be sent. */
    UNSUPPORTED,
    NOT_SIGNED_IN,
    MAIN_ENGINE_ONLY,
    FAILED,
}

object SharedClipboard {
    const val MAX_TEXT_BYTES = 1024 * 1024
    const val MAX_IMAGE_BYTES = 10 * 1024 * 1024
    /** An entry older than this is never put on the clipboard, so a phone that comes back does not replace it with old content. */
    const val FRESH_MS = 10 * 60 * 1000L
    /** How many of the newest entries a fetch reads: enough to find the newest of another device behind this phone's own. */
    const val LIST_LIMIT = 10
    /** The room of an answer of the list: [LIST_LIMIT] texts of at most 64 KB each, escaped. */
    const val LIST_MAX_BYTES = 5 * 1024 * 1024

    /** The label and the extra of a clip this app put there itself, so it is not sent back. */
    const val CLIP_LABEL = "tagent:shared-clipboard"
    const val RECEIVED_EXTRA = "local.tagent.android.clipboard.RECEIVED"

    private const val ROOT = "/api/android-app/clipboard"
    private fun root(base: String) = base.trimEnd('/') + ROOT

    fun listUrl(base: String, limit: Int = LIST_LIMIT): String = root(base) + "?limit=" + limit
    fun entryUrl(base: String, id: String): String = root(base) + "/entries/" + id
    fun imageUrl(base: String, id: String): String = entryUrl(base, id) + "/image"
    fun postUrl(base: String): String = root(base)
    fun deviceUrl(base: String, deviceId: String): String = root(base) + "/devices/phone:" + deviceId

    /** The headers every request carries: which install this is, and its name for the device list; writes need X-Requested-With. */
    fun headers(deviceId: String, name: String): Map<String, String> =
        mapOf("X-TA-Device" to deviceId, "X-TA-Device-Name" to name, "X-Requested-With" to "XMLHttpRequest")

    fun textBody(text: String, name: String): String = Json.write(linkedMapOf("kind" to "text", "text" to text, "source" to source(name)))

    fun imageBody(base64: String, name: String): String = Json.write(linkedMapOf("kind" to "image", "data" to base64, "source" to source(name)))

    private fun source(name: String) = linkedMapOf("kind" to "phone", "name" to name)

    fun shareBody(share: Boolean): String = Json.write(linkedMapOf("share" to share))

    fun textTooLarge(text: String): Boolean = text.length > MAX_TEXT_BYTES || text.toByteArray(Charsets.UTF_8).size > MAX_TEXT_BYTES

    fun imageTooLarge(size: Int): Boolean = size > MAX_IMAGE_BYTES

    /** The type of a picture the engine takes as it is (PNG or JPEG); null for anything else, which is converted first. */
    fun imageType(bytes: ByteArray): String? = when {
        bytes.size > 8 && bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() && bytes[2] == 'N'.code.toByte() && bytes[3] == 'G'.code.toByte() -> "image/png"
        bytes.size > 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte() -> "image/jpeg"
        else -> null
    }

    fun extensionOf(mime: String): String = when (mime) {
        "image/jpeg" -> "jpg"
        "image/tiff" -> "tiff"
        else -> "png"
    }

    private fun parsed(body: String?): Map<*, *>? = try {
        if (body == null) null else Json.parse(body) as? Map<*, *>
    } catch (e: JsonException) {
        null
    }

    private fun entryOf(value: Any?): ClipEntry? {
        val map = value as? Map<*, *> ?: return null
        val source = map["source"] as? Map<*, *> ?: return null
        val id = map["id"] as? String ?: return null
        // The id goes into an address and a file name.
        if (!id.matches(Regex("[A-Za-z0-9-]{1,64}"))) return null
        return ClipEntry(
            id = id,
            kind = map["kind"] as? String ?: return null,
            text = map["text"] as? String ?: "",
            truncated = map["truncated"] == true,
            mime = map["mime"] as? String ?: "",
            createdAt = (map["created_at"] as? Number)?.toLong() ?: return null,
            sourceKind = source["kind"] as? String ?: "",
            sourceId = source["id"] as? String ?: "",
            deleted = map["deleted"] == true,
            sourceName = source["name"] as? String ?: "",
        )
    }

    /** `GET /?limit=`: null when the answer is not the list. */
    fun parseList(body: String?): ClipList? {
        val map = parsed(body) ?: return null
        val entries = map["entries"] as? List<*> ?: return null
        val enabled = map["enabled"] as? Boolean ?: return null
        return ClipList(entries.mapNotNull { entryOf(it) }, enabled, (map["phone"] as? Map<*, *>)?.get("share") != false)
    }

    /** `GET /entries/:id`. */
    fun parseEntry(body: String?): ClipEntry? = entryOf(parsed(body)?.get("entry"))

    fun isOwn(entry: ClipEntry, deviceId: String): Boolean = entry.sourceKind == "phone" && entry.sourceId == deviceId

    /**
     * The entry to put on this phone's clipboard: the newest live one of another device that is at most [FRESH_MS] old, and newer than [mark] (the
     * last entry put there or sent from here) and than this phone's own newest one; null when there is none.
     */
    fun pick(entries: List<ClipEntry>, deviceId: String, now: Long, mark: Long): ClipEntry? {
        val own = entries.filter { isOwn(it, deviceId) }.maxOfOrNull { it.createdAt } ?: 0L
        val floor = maxOf(mark, own)
        return entries.filter { !it.deleted && !isOwn(it, deviceId) && now - it.createdAt <= FRESH_MS && it.createdAt > floor }.maxByOrNull { it.createdAt }
    }

    /** What a POST ended as; [status] null: no answer. */
    fun sendResult(status: Int?, body: String?): ClipSend {
        val error = parsed(body)?.get("error") as? String
        return when {
            status == null -> ClipSend.FAILED
            status in 200..299 -> ClipSend.SENT
            error == "CLIPBOARD_OFF" -> ClipSend.OFF
            error == "CLIPBOARD_PAUSED" -> ClipSend.PAUSED
            status == 413 -> ClipSend.TOO_LARGE
            error == "CLIPBOARD_INVALID" -> ClipSend.UNSUPPORTED
            MainEngineOnly.nameOf(status, body ?: "") != null -> ClipSend.MAIN_ENGINE_ONLY
            status == 401 || status == 403 -> ClipSend.NOT_SIGNED_IN
            else -> ClipSend.FAILED
        }
    }

    /** `created_at` of the entry a POST answered with. */
    fun sentAt(body: String?): Long? = parseEntry(body)?.createdAt
}
