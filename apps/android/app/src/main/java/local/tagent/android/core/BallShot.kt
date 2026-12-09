package local.tagent.android.core

import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// The floating ball's mouse outside the terminal ("The mouse outside the terminal" in docs/design/android-floating-ball.md): the pure rules, no
// android.* import, tested by BallShotTest.kt. A press and drag is a region screenshot; a press and lift in place selects the element under the cursor
// (from the accessibility node tree), which can be captured, copied as text or grown to its parent. BallShots.kt reads the nodes, captures, saves and
// draws the bars; these rules decide. Points and sizes are screen px; the callers convert dp.

/** What a lift outside the terminal means, from the rectangle between the press point and the cursor. */
enum class RegionKind {
    /** Pressed and lifted in place (both sides under the minimum): the element under the cursor is selected. */
    IN_PLACE,

    /** A thin drag (one side under the minimum): nothing. */
    TOO_SMALL,

    /** A rectangle: its screenshot. */
    REGION,
}

object RegionRules {
    /** dp of the smallest region on a side. */
    const val MIN_DP = 16f

    /** dp of the selection around the cursor when no element is found there. */
    const val SQUARE_DP = 96f

    /** The rectangle between two corners, in either order. */
    fun normalize(x1: Float, y1: Float, x2: Float, y2: Float): Area = Area(min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))

    fun kind(rect: Area, minimum: Float): RegionKind = when {
        rect.width < minimum && rect.height < minimum -> RegionKind.IN_PLACE
        rect.width < minimum || rect.height < minimum -> RegionKind.TOO_SMALL
        else -> RegionKind.REGION
    }

    /** A square of `size` around (x, y), kept on the screen. */
    fun squareAround(x: Float, y: Float, size: Float, screen: Area): Area {
        val half = size / 2f
        val left = if (screen.width >= size) (x - half).coerceIn(screen.left, screen.right - size) else screen.left
        val top = if (screen.height >= size) (y - half).coerceIn(screen.top, screen.bottom - size) else screen.top
        return Area(left, top, min(screen.right, left + size), min(screen.bottom, top + size))
    }

    /** The rectangle in whole pixels of a picture `width` x `height` (the screenshot), or null when nothing of it is on the picture. */
    fun crop(rect: Area, width: Int, height: Int): IntArray? {
        val left = rect.left.toInt().coerceIn(0, width)
        val top = rect.top.toInt().coerceIn(0, height)
        val right = kotlin.math.ceil(rect.right).toInt().coerceIn(0, width)
        val bottom = kotlin.math.ceil(rect.bottom).toInt().coerceIn(0, height)
        return if (right - left >= 1 && bottom - top >= 1) intArrayOf(left, top, right - left, bottom - top) else null
    }
}

/** One element of a window's accessibility tree, as BallShots.kt reads it: its bounds on the screen, its text (or content description), its children. */
data class UiNode(val bounds: Area, val text: String?, val children: List<UiNode> = emptyList()) {
    val area: Float get() = max(0f, bounds.width) * max(0f, bounds.height)

    fun contains(x: Float, y: Float): Boolean = x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom
}

object NodePick {
    /**
     * The element under (x, y) in `root`, as the chain from the root to it (the person's Expand walks it back): the smallest node whose bounds contain
     * the point, preferring the smallest one that has text when there is one. Empty when the root does not contain the point.
     */
    fun chain(root: UiNode, x: Float, y: Float): List<UiNode> {
        if (!root.contains(x, y) || root.area <= 0f) return emptyList()
        var best: List<UiNode> = listOf(root)
        var bestText: List<UiNode>? = if (hasText(root)) listOf(root) else null
        fun visit(node: UiNode, path: List<UiNode>) {
            for (child in node.children) {
                if (!child.contains(x, y) || child.area <= 0f) continue
                val here = path + child
                if (child.area <= best.last().area) best = here
                if (hasText(child) && (bestText == null || child.area <= bestText!!.last().area)) bestText = here
                visit(child, here)
            }
        }
        visit(root, listOf(root))
        return bestText ?: best
    }

    /** The next larger selection of Expand: the nearest node up the chain with bigger bounds (the window's root at most); null at the top. */
    fun expand(chain: List<UiNode>, current: Int): Int? {
        if (current <= 0 || current >= chain.size) return null
        val now = chain[current].bounds
        for (i in current - 1 downTo 0) if (chain[i].bounds != now) return i
        return null
    }

    private fun hasText(node: UiNode): Boolean = !node.text.isNullOrBlank()

    /**
     * The text of a region in reading order: the texts of the nodes whose bounds lie mostly (at least half their area) inside `rect`, top to bottom
     * (rows within [ROW_SLACK] of a line's height count as one line), then start to end, one per line; a text the same as the one before is said once.
     * Empty when there is none.
     */
    fun textIn(roots: List<UiNode>, rect: Area): String {
        val found = mutableListOf<UiNode>()
        fun visit(node: UiNode) {
            if (!node.text.isNullOrBlank() && node.area > 0f && overlap(node.bounds, rect) * 2f >= node.area) found += node
            node.children.forEach(::visit)
        }
        roots.forEach(::visit)
        return ordered(found)
    }

    /** All the text of a node and what is inside it, in reading order (Copy text of a selected element). */
    fun textOf(node: UiNode): String = textIn(listOf(node), node.bounds)

    private fun ordered(nodes: List<UiNode>): String {
        val sorted = nodes.sortedWith(compareBy<UiNode> { it.bounds.top }.thenBy { it.bounds.left })
        val lines = mutableListOf<MutableList<UiNode>>()
        for (node in sorted) {
            val line = lines.lastOrNull()
            val first = line?.first()
            if (first != null && abs(node.bounds.top - first.bounds.top) <= max(1f, first.bounds.height * ROW_SLACK)) line.add(node) else lines += mutableListOf(node)
        }
        val out = mutableListOf<String>()
        for (line in lines) {
            for (node in line.sortedBy { it.bounds.left }) {
                val text = node.text!!.trim()
                if (text.isNotEmpty() && out.lastOrNull() != text) out += text
            }
        }
        return out.joinToString("\n")
    }

    private fun overlap(a: Area, b: Area): Float {
        val w = min(a.right, b.right) - max(a.left, b.left)
        val h = min(a.bottom, b.bottom) - max(a.top, b.top)
        return if (w > 0f && h > 0f) w * h else 0f
    }

    /** Nodes on one line: their tops differ by at most this share of the first one's height. */
    const val ROW_SLACK = 0.5f
}

object ShotRules {
    private val NAME = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")

    /** The saved picture's name, as the system names its screenshots: "Screenshot_20261210-153012_T-Agent.png". */
    fun fileName(time: LocalDateTime): String = "Screenshot_${NAME.format(time)}_T-Agent.png"

    /** The folder of the gallery the pictures go to (MediaStore's RELATIVE_PATH). */
    const val FOLDER = "Pictures/Screenshots"

    /**
     * A secure window comes out black in a screenshot: true when every sampled pixel (ARGB) is near black, so the person is told the screen does not
     * allow screenshots instead of getting a black file. An empty sample is not black.
     */
    fun allBlack(pixels: IntArray): Boolean {
        if (pixels.isEmpty()) return false
        for (p in pixels) {
            val r = (p shr 16) and 0xFF
            val g = (p shr 8) and 0xFF
            val b = p and 0xFF
            if (r > DARK || g > DARK || b > DARK) return false
        }
        return true
    }

    /** The darkest a pixel's channels may be and still count as black. */
    const val DARK = 6

    /** How many pixels a side of the black check samples (a grid of SAMPLES x SAMPLES). */
    const val SAMPLES = 24
}

object BarPlace {
    /**
     * Where the card `width` x `height` goes for a selection `sel` on `screen`, `gap` away: below it when there is room, else above it, else inside it at
     * its bottom; aligned with its left edge and kept on the screen. It never covers `avoid` (the ball's home) when another spot of those does not: then
     * it moves to the screen's other side, or to the other place. Returns the card's top-left corner.
     */
    fun place(sel: Area, width: Float, height: Float, screen: Area, gap: Float, avoid: Area? = null): Pair<Float, Float> {
        val right = max(screen.left, screen.right - width)
        val xs = listOf(sel.left.coerceIn(screen.left, right), screen.left, right).distinct()
        val inside = (sel.bottom - gap - height).coerceIn(screen.top, max(screen.top, screen.bottom - height))
        val ys = listOfNotNull(
            (sel.bottom + gap).takeIf { it + height <= screen.bottom },
            (sel.top - gap - height).takeIf { it >= screen.top },
            inside,
        )
        if (avoid != null) {
            for (y in ys) for (x in xs) if (!overlaps(x, y, x + width, y + height, avoid)) return x to y
        }
        return xs.first() to ys.first()
    }

    private fun overlaps(l: Float, t: Float, r: Float, b: Float, a: Area): Boolean = l < a.right && r > a.left && t < a.bottom && b > a.top
}

/** What a locked element is: TEXT when it or what is inside it has text (badge "A", the card's "Text"), else IMAGE (a picture badge, "Image"). */
enum class NodeKind {
    TEXT, IMAGE;

    companion object {
        fun of(node: UiNode?): NodeKind = if (node != null && NodePick.textOf(node).isNotEmpty()) TEXT else IMAGE
    }
}

/**
 * The visible windows' trees, the top window first, read once when the ball's mouse comes out (and again after [REFRESH_MS] while it hovers): the
 * hover outline and the lock hit-test this copy in memory instead of asking Android on every move.
 */
class NodeSnapshot(val windows: List<UiNode>, val at: Long) {
    /** The chain to the element under (x, y) in the top window that contains it ([NodePick.chain]); empty when none does. */
    fun chain(x: Float, y: Float): List<UiNode> {
        for (root in windows) {
            if (root.contains(x, y)) return NodePick.chain(root, x, y)
        }
        return emptyList()
    }

    /** The element the hover outlines at (x, y): the smallest with text, else the smallest, else its container; null outside every window. */
    fun hover(x: Float, y: Float): UiNode? = chain(x, y).lastOrNull()

    /** Old enough to be read again (the service is not told when a window's content changes, so it asks at most once a REFRESH_MS). */
    fun stale(t: Long): Boolean = t - at >= REFRESH_MS

    companion object {
        const val REFRESH_MS = 1000L
    }
}

/** The card's and the compact bar's actions, in their order. */
enum class CardAction { COPY, SHARE, SCREENSHOT, EXPAND, SEND, CLOSE }

/**
 * What the card of a locked element shows: its kind (the overline), its text (empty for an image) and its actions. Copy only with text; Expand only
 * when a larger element is there; Send to T-Agent only when the app can take it (`canSend`); Share, Screenshot and Close always.
 */
data class CardModel(val kind: NodeKind, val text: String, val actions: List<CardAction>) {
    /** The compact bar after `done`: the actions that are left, without Expand and Close (the bar closes by itself or with a swipe). */
    fun afterAction(done: CardAction): List<CardAction> = actions.filter { it != done && it != CardAction.EXPAND && it != CardAction.CLOSE }

    companion object {
        fun of(node: UiNode?, canExpand: Boolean, canSend: Boolean): CardModel {
            val text = node?.let { NodePick.textOf(it) }.orEmpty()
            val kind = if (text.isNotEmpty()) NodeKind.TEXT else NodeKind.IMAGE
            val actions = buildList {
                if (text.isNotEmpty()) add(CardAction.COPY)
                add(CardAction.SHARE)
                add(CardAction.SCREENSHOT)
                if (canExpand) add(CardAction.EXPAND)
                if (canSend) add(CardAction.SEND)
                add(CardAction.CLOSE)
            }
            return CardModel(kind, text, actions)
        }
    }
}

/** The compact bar's countdown: a number of seconds, one less a [tick], none while a finger is on the bar ([hold]); [release] starts it again. */
data class Countdown(val left: Int = SECONDS, val held: Boolean = false) {
    val done: Boolean get() = left <= 0

    fun tick(): Countdown = if (held || done) this else copy(left = left - 1)

    fun hold(): Countdown = copy(held = true)

    fun release(): Countdown = Countdown(SECONDS, false)

    companion object {
        const val SECONDS = 5
    }
}

/**
 * "Send to T-Agent": the saved picture waits here for the page, behind a single-use id. The service offers it ([offer]); the main activity asks the
 * page to take it (`window.TAMouse.receive({"type":"shot","id":...})`); the page asks for it by that id (`tagentShot`, engine origin and main frame
 * only); [take] hands it over once and forgets it. Nothing else can reach it: another app or origin never learns the id, and an old offer expires.
 */
class ShotHandoff {
    private var id: String? = null
    private var uri: String? = null
    private var at = 0L

    /** A new picture (`uri`, a content address of the gallery) to send, with a fresh random `newId` (32 hex digits); replaces an older one. */
    fun offer(uri: String, newId: String, t: Long): String? {
        if (!ID.matches(newId)) return null
        id = newId
        this.uri = uri
        at = t
        return newId
    }

    /** The id of the picture that waits, while it is not too old. */
    fun waiting(t: Long): String? = if (id != null && t - at in 0..WINDOW_MS) id else null

    /** The picture of `requested`, once; null for any other id, a second take or an expired offer. */
    fun take(requested: String, t: Long): String? {
        val waiting = waiting(t) ?: return null.also { clear() }
        if (requested != waiting) return null
        val out = uri
        clear()
        return out
    }

    fun clear() {
        id = null
        uri = null
    }

    companion object {
        val ID = Regex("^[0-9a-f]{32}$")
        /** How long a picture waits for the page (T-Agent opening, the page loading, a session being shown). */
        const val WINDOW_MS = 60_000L
        /** The largest picture handed to the page. */
        const val MAX_BYTES = 20 * 1024 * 1024
    }
}
