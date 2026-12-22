package local.tagent.android.core

import java.text.BreakIterator

// The rules of the bubble at the floating line that shows what another device copied ("The bubble at the floating line" in
// docs/design/shared-clipboard.md): when it shows, its one-line preview, its timings and swipe, where it is and what a tap ended as. The window is
// ClipBubbleWindow.kt. No android.* import: ClipBubbleTest.

/** Everything the decision "show or not" looks at, as it is at the moment the entry is taken. */
data class BubbleConditions(
    val serviceRunning: Boolean,
    val lineShown: Boolean,
    /** The app Shared clipboard is on on the engine. */
    val appOn: Boolean,
    /** This phone's switch "Share this phone's clipboard". */
    val phoneShares: Boolean,
    /** The switch "Show copies at the floating line". */
    val switchOn: Boolean,
    val screenInteractive: Boolean,
    val locked: Boolean,
    /** `text` or `image`. */
    val entryKind: String,
    /** The entry was sent by this phone. */
    val ownEntry: Boolean,
)

/** What a tap on the bubble ended as. */
enum class BubbleOutcome { PASTED, COPIED }

/** A place in screen px. */
data class BubblePlace(val x: Float, val y: Float)

/** The time the bubble has left: [since] is when it started running, null while a finger holds it. */
data class BubbleClock(val leftMs: Long = ClipBubble.SHOW_MS, val since: Long? = null) {
    fun remaining(now: Long): Long = if (since == null) leftMs else (leftMs - (now - since)).coerceAtLeast(0L)

    fun hold(now: Long): BubbleClock = BubbleClock(remaining(now), null)

    fun release(now: Long): BubbleClock = if (since != null) this else BubbleClock(leftMs, now)
}

object ClipBubble {
    /** The bubble goes by itself this long after it appeared (the time a finger is on it not counted). */
    const val SHOW_MS = 6000L
    /** "Pasted" or "Copied" stays this long. */
    const val FEEDBACK_MS = 1000L
    const val APPEAR_MS = 150L
    const val LEAVE_MS = 100L

    /** A sideways move of at least this removes it. */
    const val SWIPE_DP = 24f

    const val HEIGHT_DP = 40f
    const val MAX_WIDTH_DP = 240f
    /** Between the line's touch box and the bubble. */
    const val GAP_DP = 4f
    /** Between the bubble and the keyboard. */
    const val KEYBOARD_MARGIN_DP = 8f

    const val PREVIEW_CHARS = 60

    fun shows(c: BubbleConditions): Boolean =
        c.serviceRunning && c.lineShown && c.appOn && c.phoneShares && c.switchOn && c.screenInteractive && !c.locked &&
            (c.entryKind == "text" || c.entryKind == "image") && !c.ownEntry

    /**
     * The one line of a text: each run of white space, line breaks and control characters is one space, at most [PREVIEW_CHARS] characters (code
     * points), cut only between two characters as a person sees them, with an ellipsis at the end when something was left out.
     */
    fun preview(text: String): String {
        // Enough of a long text for the cut: one character as a person sees it is rarely more than a few units.
        val room = PREVIEW_CHARS * 8
        val flat = StringBuilder()
        var space = false
        var more = false
        for (c in text) {
            if (c.isWhitespace() || c.isISOControl()) {
                space = flat.isNotEmpty()
                continue
            }
            if (flat.length >= room) {
                more = true
                break
            }
            if (space) flat.append(' ')
            space = false
            flat.append(c)
        }
        val line = flat.toString()
        val boundary = BreakIterator.getCharacterInstance()
        boundary.setText(line)
        var end = 0
        var count = 0
        var next = boundary.next()
        while (next != BreakIterator.DONE) {
            count += line.codePointCount(end, next)
            if (count > PREVIEW_CHARS) break
            end = next
            next = boundary.next()
        }
        if (end == line.length && !more) return line
        return line.substring(0, end).trimEnd() + "\u2026"
    }

    /** A sideways move that removes the bubble: at least [thresholdPx] and more sideways than up or down. */
    fun swiped(dx: Float, dy: Float, thresholdPx: Float): Boolean = kotlin.math.abs(dx) >= thresholdPx && kotlin.math.abs(dx) > kotlin.math.abs(dy)

    /** Pasted only when a focused field that takes text was found and it accepted the paste. */
    fun outcome(fieldFound: Boolean, pasteAccepted: Boolean): BubbleOutcome =
        if (fieldFound && pasteAccepted) BubbleOutcome.PASTED else BubbleOutcome.COPIED

    /**
     * The bubble's top left corner: beside the line's touch box [lineBox] on the screen side of it, centred on [lineCentreY], inside [area] (the
     * screen without its system bars and cutout) and above the keyboard when one is shown.
     */
    fun place(
        edge: LineEdge, lineBox: Area, lineCentreY: Float, width: Float, height: Float, area: Area, keyboardTop: Float?, density: Float,
    ): BubblePlace {
        val gap = GAP_DP * density
        val wanted = if (edge == LineEdge.LEFT) lineBox.right + gap else lineBox.left - gap - width
        val x = wanted.coerceIn(area.left, maxOf(area.left, area.right - width))
        val bottom = if (keyboardTop == null) area.bottom else minOf(area.bottom, keyboardTop - KEYBOARD_MARGIN_DP * density)
        val y = (lineCentreY - height / 2f).coerceIn(area.top, maxOf(area.top, bottom - height))
        return BubblePlace(x, y)
    }
}
