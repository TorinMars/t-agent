package local.tagent.android.browser.core

// The rules of the bars that hide while a page is scrolled ("Bars that hide" in docs/design/android-app.md). "hidden" is how far the
// top bar is out of the screen, from 0 (both bars shown) to the top bar's height (both gone); the bottom bar moves in proportion.

/** What the rules need to know about the moment. Heights are in pixels. */
data class BarSituation(
    /** A web page is what shows: not the start page, not the suggestions. */
    val webPage: Boolean,
    /** The height of the whole document. */
    val contentHeight: Int,
    /** The height the page has when the bars are gone. */
    val fullHeight: Int,
    val barsHeight: Int,
    val finding: Boolean = false,
    val editingAddress: Boolean = false,
    val keyboard: Boolean = false,
    /** A screen reader explores by touch: what it points at must not move away. */
    val touchExploration: Boolean = false,
)

/** True when something keeps both bars on the screen. */
fun barsLocked(now: BarSituation) = !now.webPage || now.finding || now.editingAddress || now.keyboard || now.touchExploration

/** Hiding needs a page that can still scroll a bars' height once the bars are gone; a shorter one keeps them. */
fun barsCanHide(now: BarSituation) = !barsLocked(now) && now.contentHeight - now.fullHeight >= now.barsHeight

/** The bars follow the finger. [dy] is positive when the finger moves up (the page scrolls down). Coming back is always allowed. */
fun dragBars(hidden: Float, dy: Float, top: Int, canHide: Boolean): Float =
    if (dy > 0 && !canHide) hidden else (hidden + dy).coerceIn(0f, top.toFloat())

/** Where bars that were let go half way end. */
fun settleBars(hidden: Float, top: Int): Float = if (hidden > top / 2f) top.toFloat() else 0f

/** The page arrived at its top, by a fling or by the page itself. */
fun reachedTop(before: Int, now: Int) = now <= 0 && before > 0

/** A drag that the bars follow: far enough, and more down than sideways. */
fun isVerticalDrag(dx: Float, dy: Float, slop: Float) = Math.abs(dy) > slop && Math.abs(dy) > Math.abs(dx)

/** With the bars gone, a touch this close to the top or the bottom of the page area brings them back if it does not move. */
fun isAtEdge(y: Float, height: Int, edge: Int) = y <= edge || y >= height - edge
