package local.tagent.android.core

import java.util.Calendar
import java.util.TimeZone

// The rules of the panel "Recent clipboard" at the floating line ("The recent list at the floating line" in docs/design/shared-clipboard.md): which
// entries it lists, what a row says, how old an entry is and where the panel is. The window is RecentClipboardWindow.kt. No android.* import: ClipPanelTest.

/** How long ago an entry was copied, as a kind and, for minutes and hours, a number; the words are the Android side's. */
data class ClipAge(val kind: Kind, val count: Int = 0) {
    enum class Kind { JUST_NOW, MINUTES, HOURS, YESTERDAY, DATE }
}

object ClipPanel {
    /** How many of the newest entries are listed. */
    const val LIMIT = 20
    /** The room of an answer of [LIMIT] texts of at most 64 KB each, escaped. */
    const val LIST_MAX_BYTES = 10 * 1024 * 1024

    /** Enough for two lines of the widest panel. */
    const val PREVIEW_CHARS = 200

    const val WIDTH_DP = 320f
    /** The panel is at least this much narrower than the screen. */
    const val NARROWER_DP = 32f
    /** Between the panel and the screen edge the line is on. */
    const val EDGE_GAP_DP = 12f
    /** Between the panel and the free box's borders (and the keyboard). */
    const val MARGIN_DP = 8f
    const val MAX_HEIGHT_SHARE = 0.6f

    /** "Copied" stays this long before the panel closes. */
    const val COPIED_MS = 400L
    const val LEAVE_MS = 100L

    /** The live entries of a kind the panel can show, newest first, at most [LIMIT]. */
    fun listed(entries: List<ClipEntry>): List<ClipEntry> =
        entries.filter { !it.deleted && (it.kind == "text" || it.kind == "image") }.sortedByDescending { it.createdAt }.take(LIMIT)

    /** The text of a row: white space as single spaces, cut between two characters; the view wraps and ends it after two lines. */
    fun preview(text: String): String = ClipBubble.preview(text, PREVIEW_CHARS)

    fun age(createdAt: Long, now: Long, zone: TimeZone): ClipAge {
        val past = now - createdAt
        if (past < 60_000L) return ClipAge(ClipAge.Kind.JUST_NOW) // also a clock a little ahead
        val minutes = past / 60_000L
        if (minutes < 60) return ClipAge(ClipAge.Kind.MINUTES, minutes.toInt())
        val then = day(createdAt, zone)
        if (then == day(now, zone)) return ClipAge(ClipAge.Kind.HOURS, (minutes / 60).toInt())
        val yesterday = Calendar.getInstance(zone).apply { timeInMillis = now; add(Calendar.DAY_OF_MONTH, -1) }.timeInMillis
        return ClipAge(if (then == day(yesterday, zone)) ClipAge.Kind.YESTERDAY else ClipAge.Kind.DATE)
    }

    private fun day(at: Long, zone: TimeZone): Int =
        Calendar.getInstance(zone).run { timeInMillis = at; get(Calendar.YEAR) * 1000 + get(Calendar.DAY_OF_YEAR) }

    /** The box the panel may be in: [area] (the screen without system bars and cutout), ended by the keyboard when one is shown, less the margin. */
    fun freeBox(area: Area, keyboardTop: Float?, density: Float): Area {
        val margin = MARGIN_DP * density
        val bottom = if (keyboardTop == null) area.bottom else minOf(area.bottom, keyboardTop)
        return Area(area.left + margin, area.top + margin, area.right - margin, maxOf(area.top + margin, bottom - margin))
    }

    fun width(area: Area, density: Float): Float = minOf(WIDTH_DP * density, area.width - NARROWER_DP * density)

    fun maxHeight(box: Area): Float = box.height * MAX_HEIGHT_SHARE

    /** The top left corner: its near edge [EDGE_GAP_DP] from the line's screen edge, centred on the line's height and kept inside [box]. */
    fun place(edge: LineEdge, lineCentreY: Float, width: Float, height: Float, area: Area, box: Area, density: Float): BubblePlace {
        val gap = EDGE_GAP_DP * density
        val x = if (edge == LineEdge.LEFT) area.left + gap else area.right - gap - width
        val y = (lineCentreY - height / 2f).coerceIn(box.top, maxOf(box.top, box.bottom - height))
        return BubblePlace(x, y)
    }
}
