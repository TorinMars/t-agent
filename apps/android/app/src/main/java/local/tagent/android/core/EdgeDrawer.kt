package local.tagent.android.core

import java.util.Locale

// "Left edge opens the task list" (docs/design/android-edge-drawer.md): in the app's main page a swipe from the left screen edge opens the page's task list drawer
// instead of going Back. The pure rules: where the app asks the system to leave the edge to it, what a Back does, and the fixed scripts the page is called with.
// Pure Kotlin (no android.*), covered by EdgeDrawerTest.kt.

/** Which edge a system Back gesture started at; NONE for a Back without a gesture (a key, the navigation bar's button) or a system that does not say. */
enum class BackEdge { LEFT, RIGHT, NONE }

/** What a Back does: [DRAWER] tells the page to open its drawer (which may refuse; it is never a Back then), [BACK] is the app's Back as always. */
enum class BackChoice { DRAWER, BACK }

object EdgeDrawer {
    /** The width of the page's edge strip in the app (CSS pixels, which are dp: the same 64 as `EDGE.to` in drag-model.mjs). */
    const val STRIP_DP = 64

    /** Android grants at most this much height of each edge to an app's gesture exclusion. */
    const val EXCLUSION_DP = 200

    /** The width of the system's edge zone when the system reports none (some phone makers' own gestures). */
    const val FALLBACK_EDGE_DP = 24

    /** Where the thumb usually is: the middle of the excluded part, as a share of the page's height. */
    const val CENTRE = 0.62

    /**
     * The edge of a Back that started a gesture: what the system says, except that Android 15 starts one for a Back key and the navigation bar's button too,
     * with the left edge's number and no point at all (`touchX` and `touchY` 0): that one has no edge.
     */
    fun edgeOf(said: BackEdge, touchX: Float, touchY: Float): BackEdge = if (touchX == 0f && touchY == 0f) BackEdge.NONE else said

    /** A touch that began at [x] pixels from the window's left edge began in the system's left edge zone. */
    fun atLeftEdge(x: Float, systemInsetPx: Int, density: Float): Boolean {
        val width = if (systemInsetPx > 0) systemInsetPx.toFloat() else FALLBACK_EDGE_DP * density
        return x >= 0 && x < width
    }

    /**
     * The order between the system's own word and the app's guard: a gesture that says its edge is believed (left: the drawer, right: Back), and only a Back
     * without an edge is decided by whether a touch began at the left edge ([guarded]). So one swipe never does both. [active]: the feature is on here.
     */
    fun choose(active: Boolean, edge: BackEdge, guarded: Boolean): BackChoice = when {
        !active -> BackChoice.BACK
        edge == BackEdge.LEFT -> BackChoice.DRAWER
        edge == BackEdge.RIGHT -> BackChoice.BACK
        else -> if (guarded) BackChoice.DRAWER else BackChoice.BACK
    }

    /**
     * The part of the left edge to ask the system for, in CSS pixels of the page: at most [EXCLUSION_DP] high in all, around [CENTRE] of the height. The
     * mouse handle's box [handle], when it is at the left edge, comes first: the strip gets what is left of the budget and lies beside the handle, not over
     * it (the system fills the budget from the bottom up, so together they must not ask for more). Null when there is no room.
     */
    fun strip(viewHeight: Int, handle: GestureRect?): GestureRect? {
        val left = handle?.takeIf { it.x <= 0 }
        var height = minOf(viewHeight, EXCLUSION_DP - (left?.height ?: 0))
        if (height <= 0) return null
        var top = (viewHeight * CENTRE - height / 2.0).toInt().coerceIn(0, viewHeight - height)
        if (left != null && top < left.y + left.height && top + height > left.y) {
            val above = left.y.coerceIn(0, viewHeight)
            val below = (viewHeight - left.y - left.height).coerceAtLeast(0)
            val preferBelow = top + height / 2 >= left.y + left.height / 2
            val useBelow = if (preferBelow) below >= height || below >= above else !(above >= height || above >= below)
            height = minOf(height, if (useBelow) below else above)
            if (height <= 0) return null
            top = if (useBelow) left.y + left.height else left.y - height
        }
        return GestureRect(0, top, STRIP_DP, height)
    }

    /** Closes the page's top layer (`window.h5PageBack` of entry.jsx); answers true when there was one. */
    const val PAGE_BACK_SCRIPT = "window.h5PageBack?window.h5PageBack():false"

    /** Tells the page whether its edge strip starts at the edge and whether the on-screen keyboard is up (it reads `window.tagentEdge` at each swipe). */
    fun stateScript(on: Boolean, keyboard: Boolean): String = "window.tagentEdge={on:$on,keyboard:$keyboard};"

    /** The steps of a Back gesture from the left edge (`window.h5EdgeDrawer` of DrawerGestures.jsx); [OPEN] is a Back that came without them. */
    enum class Step(val word: String) { START("start"), MOVE("move"), COMMIT("commit"), CANCEL("cancel"), OPEN("open") }

    /** The call of the page's entry: [x] is the finger's place in CSS pixels from the page's left edge, [progress] the system's 0 to 1. */
    fun driveScript(step: Step, x: Int = 0, y: Int = 0, progress: Float = 0f): String =
        "window.h5EdgeDrawer&&window.h5EdgeDrawer('${step.word}',$x,$y,${String.format(Locale.ROOT, "%.3f", progress.coerceIn(0f, 1f))})"
}
