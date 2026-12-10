package local.tagent.android.core

// The floating ball's look ("Look" and "Status on the edge" in docs/design/android-floating-ball.md): the slate disc with a light ring inside its edge,
// and the ring in orange or red while the connection is not working. The sizes and the state mapping live here so
// they are tested on the JVM (BallLookTest); BallView draws them on the canvas as vectors (no bitmap: sharp on every density, and the ring takes the state's
// colour). No android.* import.

/** What the ring shows: nothing (the plain light ring: working, or nothing switched on), orange (trying) or red (needs the person). */
enum class BallEdge {
    NONE, ORANGE, RED;

    companion object {
        /** The worst state wins, as [BallStatus]: working and "nothing on" do not change the look (no green anywhere). */
        fun of(status: BallStatus?): BallEdge = of(status?.level)

        /** The ring of one level (the Status rows' drawings); null is nothing on. */
        fun of(level: StatusLevel?): BallEdge = when (level) {
            null, StatusLevel.WORKING -> NONE
            StatusLevel.TRYING -> ORANGE
            StatusLevel.NEEDS_YOU -> RED
        }
    }
}

/**
 * The ball's geometry and the user's first picture (2026-12-10) made to read at the real size (32 dp, 88 px at 2.75x). All in dp, from the ball's centre.
 * The pictures' ring is 0.03 of the radius thick (half a dp here) at 0.94 of it; here it is 1.25 dp at 0.95, and 2 or 2.5 dp in a state's colour.
 */
object BallLook {
    /** The ball's radius (BallView.BALL_DP / 2). */
    const val RADIUS_DP = 16f

    /** The slate band between the disc's rim and the ring: the ring's outer edge is this far in, whatever its width. */
    const val BAND_DP = 0.75f

    /** The light ring's width while all is well; the orange and red rings are wider, inward, so a state does not rely on colour alone. */
    const val RING_DP = 1.25f
    const val ORANGE_RING_DP = 2f
    const val RED_RING_DP = 2.5f

    /** The move mode's primary ring: centred on the rim, so it covers the band and leaves the light ring visible. */
    const val MOVE_RING_DP = 2f

    /** The ring's outer radius. */
    val ringOuter: Float get() = RADIUS_DP - BAND_DP

    fun ringWidth(edge: BallEdge): Float = when (edge) {
        BallEdge.NONE -> RING_DP
        BallEdge.ORANGE -> ORANGE_RING_DP
        BallEdge.RED -> RED_RING_DP
    }

    /** The ring's inner radius for [edge]. */
    fun ringInner(edge: BallEdge): Float = ringOuter - ringWidth(edge)

    /** How far the ball's drawing reaches from its centre at [scale] (1, or BallView.MOVE_SCALE while it is moved): the move ring is the outermost part. */
    fun reach(scale: Float, moving: Boolean): Float = (if (moving) RADIUS_DP + MOVE_RING_DP / 2f else RADIUS_DP) * scale
}

/**
 * The line the ball is at the left or right screen edge ("Look" in docs/design/android-floating-ball.md; [EdgeDock] says when): a rounded bar
 * [WIDTH_DP] wide and [HEIGHT_DP] tall, [INSET_DP] in from the edge, filled with the light ring's colour, with a thin dark outline outside it so it reads
 * on a white page and on a dark one. The window that holds it is the touch box ([BOX_WIDTH_DP] by [BOX_HEIGHT_DP], at the edge, centred on the line), so
 * the rest of the screen's edge belongs to the app below. All in dp unless a name says px; the box and the bar are made here so the tests (BallLookTest) and
 * the drawing (BallView) share them. No android.* import.
 */
object LineLook {
    const val WIDTH_DP = 4f
    const val HEIGHT_DP = 40f
    const val INSET_DP = 2f

    /** The dark outline's width, outside the bar. */
    const val OUTLINE_DP = 1f

    /** The touch box's defaults: 16 dp from the screen's edge, 64 dp tall (the person sets them in App settings: [BallSize.LINE_WIDTH], [BallSize.LINE_HEIGHT]). */
    const val BOX_WIDTH_DP = 16f
    const val BOX_HEIGHT_DP = 64f

    /** The light fill's opacity; a state's orange or red is opaque. */
    const val FILL_ALPHA = 0.85f

    /** The colours (RGB): the light ring's `#E3E8F0` and the dark `#1C2229` of the earlier Wheel drawing's outline. */
    const val LIGHT_RGB = 0xE3E8F0
    const val OUTLINE_RGB = 0x1C2229

    /** What the system allows an app to exclude from its Back gesture along one edge, over all its windows (AOSP: 200 dp). */
    const val EXCLUSION_LIMIT_DP = 200f

    /** The fill's opacity for [edge]: the light colour is a little see-through, the state's colour opaque so it is told at a glance. */
    fun fillAlpha(edge: BallEdge): Float = if (edge == BallEdge.NONE) FILL_ALPHA else 1f

    /** The corner radius: half the width, a full round end. */
    fun radiusPx(density: Float): Float = WIDTH_DP * density / 2f

    /**
     * The touch box in screen px for the line at [dock], centred on [centreY] (the ball's centre height: the same place as the ball's, above the keyboard
     * when one is shown) and kept inside [area] vertically. [area]'s left or right edge is the screen's edge the ball is docked to. The box is [widthDp]
     * by [heightDp] (the chosen sizes; the defaults without them).
     */
    fun box(dock: EdgeDock, centreY: Float, area: Area, density: Float, widthDp: Float = BOX_WIDTH_DP, heightDp: Float = BOX_HEIGHT_DP): Area {
        require(dock.docked) { "no line without an edge" }
        val w = widthDp * density
        val h = heightDp * density
        val left = if (dock == EdgeDock.LEFT) area.left else area.right - w
        val top = (centreY - h / 2f).coerceIn(area.top, maxOf(area.top, area.bottom - h))
        return Area(left, top, left + w, top + h)
    }

    /**
     * The bar in the box's own coordinates (the view's): [INSET_DP] from the screen's edge, centred on [centreY] (the box is [box]'s). It is kept inside
     * the box with its outline, so at the very top or bottom of the area (where [box] was cut) it is a little off the centre.
     */
    fun bar(dock: EdgeDock, centreY: Float, box: Area, density: Float): Area {
        require(dock.docked) { "no line without an edge" }
        val w = WIDTH_DP * density
        val h = HEIGHT_DP * density
        val left = if (dock == EdgeDock.LEFT) INSET_DP * density else box.width - (INSET_DP + WIDTH_DP) * density
        val out = OUTLINE_DP * density // the outline stays inside the box too
        val top = (centreY - h / 2f - box.top).coerceIn(out, maxOf(out, box.height - h - out))
        return Area(left, top, left + w, top + h)
    }

    /**
     * The part of the touch [box] that the window [window] covers, in the window's own coordinates: what the view asks the system to keep clear of its
     * Back gesture (`setSystemGestureExclusionRects`). Null when they do not meet. The window is the line's own box at rest, and the ball's larger window
     * while the ball is out (the strip of the box inside it).
     */
    fun exclusion(box: Area, window: Area): Area? {
        val left = maxOf(box.left, window.left)
        val top = maxOf(box.top, window.top)
        val right = minOf(box.right, window.right)
        val bottom = minOf(box.bottom, window.bottom)
        if (right <= left || bottom <= top) return null
        return Area(left - window.left, top - window.top, right - window.left, bottom - window.top)
    }
}
