package local.tagent.android.core

// The file chooser of the page ("Choosing files" in docs/design/android-app.md): what the page's accept list means for the system's picker, and
// which addresses the picker's answer holds. Pure, covered by the unit tests; WebPage.kt builds the intents and reads the result.

/**
 * What to ask the system's picker for. [type] is the intent's MIME type; [mimeTypes] goes in EXTRA_MIME_TYPES and is empty unless the
 * page accepted several types ([type] is then `*` slash `*`). [imagesAllowed]: a photo may be one of the answers, so the camera is offered.
 */
data class PickTypes(val type: String, val mimeTypes: List<String>, val imagesAllowed: Boolean)

object FilePick {
    const val ANY = "*/*"

    private val MIME = Regex("^[a-z0-9][a-z0-9!#$&^_.+-]*/([a-z0-9][a-z0-9!#$&^_.+-]*|\\*)$")
    private val EXTENSION = Regex("^\\.[a-z0-9][a-z0-9+_-]{0,15}$")

    /**
     * The accept list of an input (an `accept` such as image slash star plus .png; each entry may hold several types joined by commas). A MIME type is kept, an
     * extension goes through [mimeForExtension] (the extension without the dot, lower case) and is dropped when that knows no type, anything
     * else is dropped. Nothing left, or `*` slash `*` among them, asks for everything; one type is the intent's type; several are sent as
     * EXTRA_MIME_TYPES over `*` slash `*`.
     */
    fun types(accept: List<String>?, mimeForExtension: (String) -> String?): PickTypes {
        val kept = LinkedHashSet<String>()
        for (entry in accept.orEmpty()) {
            for (raw in entry.split(',')) {
                val token = raw.trim().lowercase()
                if (token.isEmpty()) continue
                val mime = when {
                    token == ANY || MIME.matches(token) -> token
                    EXTENSION.matches(token) -> mimeForExtension(token.substring(1))?.trim()?.lowercase()?.takeIf { MIME.matches(it) }
                    else -> null
                }
                if (mime != null) kept.add(mime)
            }
        }
        if (kept.isEmpty() || ANY in kept) return PickTypes(ANY, emptyList(), true)
        val images = kept.any { it.startsWith("image/") }
        return if (kept.size == 1) PickTypes(kept.first(), emptyList(), images) else PickTypes(ANY, kept.toList(), images)
    }

    /** Whether the camera is offered: the page accepts photos, or its input asks for the camera (`capture`). */
    fun offersCamera(types: PickTypes, captureRequested: Boolean): Boolean = types.imagesAllowed || captureRequested

    /** The chosen addresses of the picker's answer in order: the single one first, then each of the clip, without repeats and empty ones. */
    fun mergeUris(single: String?, clip: List<String?>): List<String> {
        val all = LinkedHashSet<String>()
        if (!single.isNullOrBlank()) all.add(single)
        for (item in clip) if (!item.isNullOrBlank()) all.add(item)
        return all.toList()
    }

    /**
     * What goes back to the page; null for a cancel (nothing chosen counts as one). A chosen address wins; a camera that was started
     * answers with its own file, once the file has content (a closed camera leaves it empty).
     */
    fun result(ok: Boolean, single: String?, clip: List<String?>, cameraUri: String?, cameraFileHasContent: Boolean): List<String>? {
        if (!ok) return null
        val chosen = mergeUris(single, clip)
        if (chosen.isNotEmpty()) return chosen
        return if (!cameraUri.isNullOrBlank() && cameraFileHasContent) listOf(cameraUri) else null
    }
}
