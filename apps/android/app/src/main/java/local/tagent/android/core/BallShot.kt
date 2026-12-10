package local.tagent.android.core

import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// The floating ball's select-and-capture tool ("The select-and-capture tool" in docs/design/android-floating-ball.md): the pure rules, no
// android.* import, tested by BallShotTest.kt. A press and drag is a region screenshot; a press and lift in place selects the element under the cursor
// (from the accessibility node tree), which can be captured, copied as text or grown to its parent. BallShots.kt reads the nodes, captures, saves and
// draws the bars; these rules decide. Points and sizes are screen px; the callers convert dp. Times are ms of the uptime clock.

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

    /**
     * The folder of the gallery the pictures go to (MediaStore's RELATIVE_PATH): an album of their own, "T-Agent", apart from the system's
     * screenshots (the user, 2026-12-10). Pictures saved before in Pictures/Screenshots stay there.
     */
    const val FOLDER = "Pictures/T-Agent"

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
 * What a read of the nodes asks for ("The live pick" in docs/design/android-floating-ball.md): a point (the cursor; `area` has no size) or a region.
 * The read walks from each window's root only into the children that [touches]: under a point, the few nodes whose bounds contain it; in a region,
 * the nodes that overlap it. So its cost follows the depth of the tree there, not the size of the screen's trees.
 */
object Probe {
    fun point(x: Float, y: Float): Area = Area(x, y, x, y)

    fun isPoint(probe: Area): Boolean = probe.width <= 0f && probe.height <= 0f

    /** Whether a node with `bounds` is on the probe: it contains the point ([UiNode.contains]'s rule), or it overlaps the region. Empty bounds never are. */
    fun touches(bounds: Area, probe: Area): Boolean {
        if (bounds.width <= 0f || bounds.height <= 0f) return false
        return if (isPoint(probe)) {
            probe.left >= bounds.left && probe.left < bounds.right && probe.top >= bounds.top && probe.top < bounds.bottom
        } else {
            bounds.left < probe.right && bounds.right > probe.left && bounds.top < probe.bottom && bounds.bottom > probe.top
        }
    }
}

/**
 * One read of the nodes on a [Probe] (BallShots.kt, on its worker thread): the windows' trees cut to the probe, the top window first, with what the
 * read cost ("Last selection" shows those numbers, never the text). `chain`: the element at a point ([WindowChoice.choose]), empty in a region read.
 * `complete`: the chain's nodes carry their whole content (the lock's second read), not only the children on the point.
 */
data class NodeRead(
    val roots: List<UiNode> = emptyList(),
    val chain: List<UiNode> = emptyList(),
    /** Windows listed by Android, and those on the probe whose root was asked for. */
    val listed: Int = 0,
    val asked: Int = 0,
    /** Windows on the probe that gave no root (no content to read). */
    val empty: Int = 0,
    val nodes: Int = 0,
    /** Node calls that threw: each costs only its own node. */
    val failed: Int = 0,
    val ms: Long = 0L,
    /** The package of the window the element is in, else of the top app window read (no screen text). */
    val app: String? = null,
    /** The class of the exception that stopped the read, when one did (e.g. "IllegalStateException"). */
    val error: String? = null,
    /** Android refused the window content (the capability is missing, or a SecurityException). */
    val denied: Boolean = false,
    val complete: Boolean = false,
)

/** Which window's element is under the cursor, from the windows' trees cut to the point, the top window first. */
object WindowChoice {
    /** A root covering at least this share of the screen with nothing on the point but itself is a layer (a scrim, a transparent system window). */
    const val LAYER_SHARE = 0.9f

    /**
     * The chain to the element at (x, y): the topmost window that has an element there. A window whose tree on the point is empty, or only its root
     * when that root has no children at all or covers (nearly) the whole `screen`, is skipped when a window below has an element there; a window
     * that is only its root otherwise (a dialog's empty space) stays, since it covers what is below. A root with no area is never chosen. Empty
     * when no window has a node at the point.
     */
    fun choose(roots: List<UiNode>, x: Float, y: Float, screen: Area): List<UiNode> {
        var fallback: List<UiNode>? = null
        for (root in roots) {
            val chain = NodePick.chain(root, x, y)
            if (chain.isEmpty()) continue
            if (chain.size > 1) return chain
            val layer = root.children.isEmpty() || root.area >= LAYER_SHARE * screen.width * screen.height
            if (!layer) return chain
            if (fallback == null) fallback = chain
        }
        return fallback.orEmpty()
    }
}

/**
 * The press outside the terminal and its element ("The wait and the upgrade at the press" in docs/design/android-floating-ball.md). At the press the
 * element of the latest hover pick at that point is locked at once (`ready`); without one, the pressed ball and cursor show while a read runs, for
 * at most [WAIT_MS]; then the square. An answer that comes later replaces the square with the element (the highlight, and the card when it is open
 * already), unless the cursor has left the press point (a region) or the mouse was cancelled. A later answer also refines a shown element (the
 * second read carries its whole content). Times are the uptime clock's ms; a test drives them.
 */
class PressPick(val at: Long, ready: List<UiNode>?, private val waitMs: Long = WAIT_MS) {
    enum class Shown { NOTHING, ELEMENT, SQUARE }

    var shown: Shown = Shown.NOTHING
        private set
    var chain: List<UiNode> = emptyList()
        private set

    /** How long the press waited before the square showed with no answer yet (null: it did not). */
    var waited: Long? = null
        private set

    /** How long after the press the first answer came (0: ready at the press; null: none yet). */
    var answeredAfter: Long? = null
        private set
    var region = false
        private set
    var cancelled = false
        private set

    init {
        if (!ready.isNullOrEmpty()) {
            shown = Shown.ELEMENT
            chain = ready
            answeredAfter = 0L
        }
    }

    /** The clock at `t`: the wait ran out with no answer, the square shows. True when what is shown changed. */
    fun tick(t: Long): Boolean {
        if (shown != Shown.NOTHING || region || cancelled || t - at < waitMs) return false
        shown = Shown.SQUARE
        waited = t - at
        return true
    }

    /**
     * A read's chain at the press point came at `t`. True when what is shown changed: draw it again, or upgrade the open card. An empty chain shows the
     * square at once (nothing there) and never takes away an element already shown.
     */
    fun answer(found: List<UiNode>, t: Long): Boolean {
        if (region || cancelled) return false
        if (answeredAfter == null) answeredAfter = (t - at).coerceAtLeast(0L)
        if (found.isEmpty()) {
            if (shown != Shown.NOTHING) return false
            shown = Shown.SQUARE
            return true
        }
        shown = Shown.ELEMENT
        chain = found
        return true
    }

    /**
     * Lifted in place at `t` before an answer and before the wait ran out: the card opens with the square, which counts as the square shown after
     * that long (an answer that comes later still upgrades the card). True when what is shown changed.
     */
    fun lift(t: Long): Boolean {
        if (shown != Shown.NOTHING || region || cancelled) return false
        shown = Shown.SQUARE
        waited = (t - at).coerceAtLeast(0L)
        return true
    }

    /** The cursor left the press point: a region from now on; no answer changes anything any more. */
    fun startRegion() {
        region = true
    }

    fun cancel() {
        cancelled = true
    }

    /** The outcome for "Last selection", with the read of the press (null while none came back). */
    fun outcome(read: NodeRead?): PickOutcome = when {
        read?.denied == true -> PickOutcome.NOT_ALLOWED
        shown == Shown.ELEMENT && waited != null -> PickOutcome.FOUND_LATE
        shown == Shown.ELEMENT -> PickOutcome.FOUND
        read == null -> PickOutcome.NOT_READY
        read.error != null -> PickOutcome.FAILED
        else -> PickOutcome.NOTHING
    }

    companion object {
        /** ms the press waits for a read before it shows the square. */
        const val WAIT_MS = 300L
    }
}

/** How a selection outside the terminal ended, for "Last selection". */
enum class PickOutcome { FOUND, FOUND_LATE, NOTHING, NOT_READY, FAILED, NOT_ALLOWED }

/**
 * "Last selection" in App settings › Floating ball: what the last press outside the terminal found and what its read cost, so a person without adb can
 * say what their phone does. Numbers, the front app's package and an exception's class only: never the screen's text. Kept in memory ([LastPick]).
 */
data class PickReport(
    val time: LocalDateTime,
    val outcome: PickOutcome,
    val waited: Long? = null,
    val answeredAfter: Long? = null,
    val listed: Int = 0,
    val asked: Int = 0,
    val empty: Int = 0,
    val nodes: Int = 0,
    val failed: Int = 0,
    val ms: Long = 0L,
    val app: String? = null,
    val error: String? = null,
    /** The element's size in px and whether it has text (no text itself). */
    val width: Int? = null,
    val height: Int? = null,
    val kind: NodeKind? = null,
    val android: Int = 0,
) {
    /** The result in words. */
    fun words(): String = when (outcome) {
        PickOutcome.FOUND -> "Element found"
        PickOutcome.FOUND_LATE -> "Element found ${answeredAfter ?: 0} ms after the press (the square showed first)"
        PickOutcome.NOTHING -> "No element at the cursor"
        PickOutcome.NOT_READY -> "The read was not ready at the press (${waited ?: 0} ms)"
        PickOutcome.FAILED -> "Reading failed: ${error ?: "unknown"}"
        PickOutcome.NOT_ALLOWED -> "Not allowed: window content"
    }

    /** The read in numbers, one line: "2 windows asked, 184 nodes read in 42 ms". */
    fun cost(): String = if (outcome == PickOutcome.NOT_READY && asked == 0 && nodes == 0) {
        "the read was still running"
    } else {
        "${plural(asked, "window")} asked, ${plural(nodes, "node")} read in $ms ms" + (if (failed > 0) ", ${plural(failed, "node call")} failed" else "")
    }

    /** The time of the row's second line ("15:30:12"); the row's words are the Android side's (Words.pickSummary), in the app's language. */
    fun clock(): String = CLOCK.format(time)

    /** The text Copy puts on the clipboard: a report for a bug report, in English like the logs (words() and cost() are its lines). */
    fun text(): String = buildList {
        add("T-Agent floating ball, last selection")
        add("When: ${STAMP.format(time)}")
        add("Result: ${words()}")
        add("App: ${app ?: "unknown"}")
        add("Windows: $listed listed, $asked asked, $empty without content")
        add("Nodes read: $nodes" + if (failed > 0) " ($failed calls failed)" else "")
        add("Read time: $ms ms")
        if (answeredAfter != null) add("Answer after the press: $answeredAfter ms")
        if (waited != null) add("Square shown after: $waited ms")
        if (width != null && height != null) add("Element: $width x $height px, ${if (kind == NodeKind.TEXT) "with text" else "without text"}")
        if (error != null) add("Error: $error")
        add("Android API: $android")
    }.joinToString("\n")

    private fun plural(n: Int, word: String) = if (n == 1) "1 $word" else "$n ${word}s"

    companion object {
        private val CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss")
        private val STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")

        /** The report of `press` with its read (null while none came back), at `time`. */
        fun of(press: PressPick, read: NodeRead?, time: LocalDateTime, android: Int): PickReport {
            val element = press.chain.lastOrNull()?.takeIf { press.shown == PressPick.Shown.ELEMENT }
            return PickReport(
                time = time,
                outcome = press.outcome(read),
                waited = press.waited,
                answeredAfter = press.answeredAfter,
                listed = read?.listed ?: 0,
                asked = read?.asked ?: 0,
                empty = read?.empty ?: 0,
                nodes = read?.nodes ?: 0,
                failed = read?.failed ?: 0,
                ms = read?.ms ?: 0L,
                app = read?.app,
                error = read?.error,
                width = element?.bounds?.width?.toInt(),
                height = element?.bounds?.height?.toInt(),
                kind = element?.let { NodeKind.of(it) },
                android = android,
            )
        }
    }
}

/** The last [PickReport], in memory only (this process): App settings shows it; nothing is written to disk or sent anywhere. */
object LastPick {
    @Volatile
    var report: PickReport? = null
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
 * "Send to T-Agent": the saved picture waits here for the page, behind a single-use id. The service offers it ([offer]); how the page learns the id
 * comes with the step that adds the button (the nudge over the ball's bridge went with the bridge on 2026-12-10); the page asks for it by that id
 * (`tagentShot`, engine origin and main frame only); [take] hands it over once and forgets it. Nothing else can reach it: another app or origin never learns the id, and an old offer expires.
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
