package local.tagent.android.core

// The floating ball's look ("Look" and "Status on the edge" in docs/design/android-floating-ball.md): the slate disc with a light ring inside its edge; with
// the status on, the ring is three banded arcs (the VPN on top, skipping ads at the bottom, the notifications at the sides) and the edge line three segments
// (the VPN, the notifications, skipping ads from the top), each in the look of its part. The sizes and the state mapping live here so
// they are tested on the JVM (BallLookTest); BallView draws them on the canvas as vectors (no bitmap: sharp on every density). No android.* import.

/** How one part is drawn: off (a hollow), working (light), trying (orange) or needs you (red). Working is light, not green: no green anywhere. */
enum class PartLook {
    OFF, WORKING, TRYING, NEEDS_YOU;

    companion object {
        /** The look of a part that is on, at [level]. */
        fun of(level: StatusLevel): PartLook = when (level) {
            StatusLevel.WORKING -> WORKING
            StatusLevel.TRYING -> TRYING
            StatusLevel.NEEDS_YOU -> NEEDS_YOU
        }
    }
}

/**
 * What the ball's edge line and ring draw while "Status on the edge" is on: the look of each part that is shown (a hidden part is absent: it is not drawn
 * and the others keep their size). No instance (null) is the plain look: the line a single bar, the ring one circle, as without the status.
 */
data class EdgeParts(val looks: Map<BallPart, PartLook>) {
    /** The shown parts, in the line's order from the top. */
    val shown: List<BallPart> get() = BallPart.values().filter { it in looks }

    fun look(part: BallPart): PartLook = looks[part] ?: PartLook.OFF

    companion object {
        /**
         * The look for [status] (null: all three parts are off) with the parts the person chose to [shown]; null (the plain look) when none is shown.
         */
        fun of(status: BallStatus?, shown: Set<BallPart>): EdgeParts? {
            if (shown.isEmpty()) return null
            return EdgeParts(BallPart.values().filter { it in shown }.associateWith { part -> status?.look(part) ?: PartLook.OFF })
        }

        /** One part alone in [look] (the Status rows' small drawings). */
        fun only(part: BallPart, look: PartLook) = EdgeParts(mapOf(part to look))

        /** All three parts in [look] (the legend's drawings). */
        fun all(look: PartLook) = EdgeParts(BallPart.values().associateWith { look })
    }
}

/**
 * The ball's geometry and the user's first picture (2026-12-10) made to read at the real size (32 dp, 88 px at 2.75x). All in dp, from the ball's centre.
 * The pictures' ring is 0.03 of the radius thick (half a dp here) at 0.94 of it; here it is 1.25 dp at 0.95. With the status on, the ring is banded arcs
 * ([arcs]) of the same outer radius (the user, 2026-12-11, design A).
 */
object BallLook {
    /** The ball's radius (BallView.BALL_DP / 2). */
    const val RADIUS_DP = 16f

    /** The slate band between the disc's rim and the ring: the ring's outer edge is this far in, whatever its width. */
    const val BAND_DP = 0.75f

    /** The plain light ring's width. */
    const val RING_DP = 1.25f

    /** The arcs: 2 dp while working or trying, 2.5 dp (grown inward) when the person is needed, so red does not rely on colour alone; off is a thin line. */
    const val ARC_DP = 2f
    const val ARC_NEEDS_DP = 2.5f
    const val ARC_OFF_DP = 0.75f

    /** An off arc's light line is this opaque. */
    const val ARC_OFF_ALPHA = 0.55f

    /** The gap between two arcs, in degrees (about 2 dp at the ring's middle radius). */
    const val ARC_GAP_DEG = 8f

    /** The move mode's primary ring: centred on the rim, so it covers the band and leaves the light ring visible. */
    const val MOVE_RING_DP = 2f

    /** The ring's outer radius. */
    val ringOuter: Float get() = RADIUS_DP - BAND_DP

    /** The plain ring's radius at the middle of its width. */
    val ringRadius: Float get() = ringOuter - RING_DP / 2f

    /** An arc of the ring: its start (degrees clockwise from 3 o'clock, as Canvas.drawArc; 12 o'clock is -90) and its sweep. */
    data class Arc(val startDeg: Float, val sweepDeg: Float)

    /**
     * The arcs of [part]: the VPN the top 120 degrees (-150 to -30), skipping ads the bottom 120 (30 to 150), the notifications the two sides together
     * (-30 to 30 and 150 to 210), each trimmed by half the gap at both ends.
     */
    fun arcs(part: BallPart): List<Arc> {
        val half = ARC_GAP_DEG / 2f
        fun arc(from: Float, to: Float) = Arc(from + half, to - from - ARC_GAP_DEG)
        return when (part) {
            BallPart.VPN -> listOf(arc(-150f, -30f))
            BallPart.SKIP_ADS -> listOf(arc(30f, 150f))
            BallPart.NOTIFICATIONS -> listOf(arc(-30f, 30f), arc(150f, 210f))
        }
    }

    /** The width of an arc in [look]. */
    fun arcWidth(look: PartLook): Float = when (look) {
        PartLook.OFF -> ARC_OFF_DP
        PartLook.WORKING, PartLook.TRYING -> ARC_DP
        PartLook.NEEDS_YOU -> ARC_NEEDS_DP
    }

    /**
     * The radius at the middle of an arc's stroke: working, trying and needs-you arcs grow inward from the ring's outer edge; an off arc is a thin line
     * on the middle of the 2 dp band.
     */
    fun arcRadius(look: PartLook): Float = when (look) {
        PartLook.OFF -> ringOuter - ARC_DP / 2f
        else -> ringOuter - arcWidth(look) / 2f
    }

    /** The arc's opacity: only the off line is see-through. */
    fun arcAlpha(look: PartLook): Float = if (look == PartLook.OFF) ARC_OFF_ALPHA else 1f

    /** How far the ball's drawing reaches from its centre at [scale] (1, or BallView.MOVE_SCALE while it is moved): the move ring is the outermost part. */
    fun reach(scale: Float, moving: Boolean): Float = (if (moving) RADIUS_DP + MOVE_RING_DP / 2f else RADIUS_DP) * scale
}

/**
 * The line the ball is at the left or right screen edge ("Look" in docs/design/android-floating-ball.md; [EdgeDock] says when): a rounded bar
 * [WIDTH_DP] wide and [HEIGHT_DP] tall, [INSET_DP] in from the edge, filled with the light ring's colour, with a thin dark outline outside it so it reads
 * on a white page and on a dark one. With the status on it is up to three segments of [SEGMENT_DP] with [GAP_DP] gaps, one for each shown part, each
 * with its own outline (so a gap is a dark band) and its own [PartLook]. The window that holds it is the touch box ([BOX_WIDTH_DP] by [BOX_HEIGHT_DP], at the edge, centred on the line), so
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

    /** The status's segments: 12 dp tall with 2 dp gaps, 3 x 12 + 2 x 2 = the bar's 40 dp. The shown ones keep this size, the block centred on the bar. */
    const val SEGMENT_DP = 12f
    const val GAP_DP = 2f

    /** The light fill's opacity; a state's orange or red is opaque. */
    const val FILL_ALPHA = 0.85f

    /** An off segment: the dark tint inside it at [OFF_TINT_ALPHA] and a [OFF_LINE_DP] light line at [OFF_LINE_ALPHA] just inside its edge. */
    const val OFF_TINT_ALPHA = 0.55f
    const val OFF_LINE_DP = 1f
    const val OFF_LINE_ALPHA = 0.65f

    /** The colours (RGB): the light ring's `#E3E8F0` and the dark `#1C2229` of the earlier Wheel drawing's outline. */
    const val LIGHT_RGB = 0xE3E8F0
    const val OUTLINE_RGB = 0x1C2229

    /** What the system allows an app to exclude from its Back gesture along one edge, over all its windows (AOSP: 200 dp). */
    const val EXCLUSION_LIMIT_DP = 200f

    /** The fill's opacity for [look]: the light colour is a little see-through, the state's colour opaque so it is told at a glance; an off part has no fill. */
    fun fillAlpha(look: PartLook): Float = when (look) {
        PartLook.OFF -> 0f
        PartLook.WORKING -> FILL_ALPHA
        PartLook.TRYING, PartLook.NEEDS_YOU -> 1f
    }

    /** The segments of [count] shown parts (1 to 3) in [bar] (from [bar]), top to bottom: [SEGMENT_DP] tall, [GAP_DP] apart, the block centred on the bar. */
    fun segments(count: Int, bar: Area, density: Float): List<Area> {
        require(count in 1..3) { "one to three parts" }
        val h = SEGMENT_DP * density
        val gap = GAP_DP * density
        val block = count * h + (count - 1) * gap
        val top = (bar.top + bar.bottom) / 2f - block / 2f
        return List(count) { i -> Area(bar.left, top + i * (h + gap), bar.right, top + i * (h + gap) + h) }
    }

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
