package local.tagent.android.core

// The place of the floating ball's line ("The pull from the line (rules)" in docs/design/android-floating-ball.md): the line is the ball's only resting
// form, at the left or right edge of the screen. Pure, no android.* import, so the unit tests (LineHomeTest.kt) run them. The ball's own rules for the
// keyboard and the area stay in [BallPlace]; the line reuses them and copies none.

/** The edge the line rests at. [dock] is the same edge for the line's look ([LineLook.box], [LineLook.bar]). */
enum class LineEdge {
    LEFT, RIGHT;

    val dock: EdgeDock get() = if (this == LEFT) EdgeDock.LEFT else EdgeDock.RIGHT

    /** The x of the edge as the stored home keeps it: 0 for the left edge, 1 for the right one. */
    val homeX: Float get() = if (this == LEFT) 0f else 1f

    val other: LineEdge get() = if (this == LEFT) RIGHT else LEFT
}

/** What reading a stored home found: the line's home, and whether the stored one was a free ball in the middle (the one-time notice is due then). */
data class LineMigration(val home: LineHome, val wasFree: Boolean)

/**
 * The line's home: the edge it rests at and the height of its centre as a fraction (0 to 1) of the usable area, the same fraction [BallHome] keeps, so a
 * home stored by the free ball keeps its height. There is no free ball any more: the ball exists only while the fan or the select tool is open.
 */
data class LineHome(val edge: LineEdge, val y: Float) {
    /** The stored text "x,y" of the ball's home (x is 0 or 1), so [BallHome.parse] of an older app still reads it. */
    fun encode(): String = toBallHome().encode()

    fun toBallHome(): BallHome = BallHome(edge.homeX, y)

    companion object {
        /** The left edge at 62% of the height, as the ball's default home was ([BallHome.DEFAULT]): a fresh install. */
        val DEFAULT = LineHome(LineEdge.LEFT, BallHome.DEFAULT.y)

        /** x below this is the left edge, from it the right one (the user's rule of 2026-12-13). */
        const val MIDDLE = 0.5f

        /**
         * Reads a stored home "x,y" ([BallHome]'s text): an x below [MIDDLE] is the left edge, else the right edge, the height kept. A missing or damaged
         * text is [DEFAULT] (not a free ball). A free ball is a stored x strictly between 0 and 1: an older app stored 0 or 1 whenever the ball rested
         * within 24 dp of an edge (it snapped there), so only a ball that really was in the middle has one; that is the person for whom the one-time
         * notice is due.
         */
        fun migrate(text: String?): LineMigration {
            val stored = BallHome.parse(text)
            val home = LineHome(if (stored.x < MIDDLE) LineEdge.LEFT else LineEdge.RIGHT, stored.y)
            return LineMigration(home, wasFree = stored.x > 0f && stored.x < 1f)
        }

        fun parse(text: String?): LineHome = migrate(text).home
    }
}

/** Where the line is, and how a finger carries it ("Place the line"): all functions of the usable area, the room of the line's box and the keyboard. */
object LinePlace {
    /**
     * The edge the finger is over while it carries the line: the half of the usable [area] the finger's [x] is in. Exactly in the middle keeps the
     * [previous] edge (the right one without it), so a finger resting on the middle line does not flicker.
     */
    fun edgeAt(x: Float, area: Area, previous: LineEdge? = null): LineEdge {
        val middle = (area.left + area.right) / 2f
        return when {
            x < middle -> LineEdge.LEFT
            x > middle -> LineEdge.RIGHT
            else -> previous ?: LineEdge.RIGHT
        }
    }

    /** [area] with its left and right edges moved in by [insetPx] (the setting "Line inset"): where the line and its box rest. Never narrower than nothing. */
    fun insetArea(area: Area, insetPx: Float): Area {
        val inset = insetPx.coerceIn(0f, area.width / 2f)
        return Area(area.left + inset, area.top, area.right - inset, area.bottom)
    }

    /**
     * The height of the line's centre at [home] in [area] with the keyboard shown at [keyboardTop] (null: none): where the ball's home would put it
     * ([BallPlace.centre] with the ball's [placePx]), and only when the keyboard would cover the line's box, [extent] px tall, moved straight up to just
     * above the keyboard ([BallPlace.centreAboveKeyboard], with its [margin]).
     */
    fun centreY(home: LineHome, area: Area, placePx: Float, extent: Float, keyboardTop: Float?, margin: Float): Float =
        BallPlace.centreAboveKeyboard(BallHome(0f, home.y), area, placePx, keyboardTop, margin, extent).second

    /** The line's touch box, [widthDp] by [heightDp], at [edge] and [centreY], [insetDp] inside the screen's edge and kept inside [area] vertically. */
    fun box(edge: LineEdge, centreY: Float, area: Area, density: Float, insetDp: Float, widthDp: Float, heightDp: Float): Area =
        LineLook.box(edge.dock, centreY, insetArea(area, insetDp * density), density, widthDp, heightDp)

    /** The centre height of the line carried by a finger at height [y]: the finger's height kept inside [area] (the line's place is a ball's place of [placePx]). */
    fun followY(y: Float, area: Area, placePx: Float): Float = BallPlace.clamp(area.left, y, area, placePx).second

    /**
     * The home of a line dropped at [edge] with the finger at height [y]: the fraction of the usable area, never depending on the keyboard
     * ([BallPlace.homeAboveKeyboard]: a drop over the keyboard keeps the place just above it, where the line is shown).
     */
    fun dropped(edge: LineEdge, y: Float, area: Area, placePx: Float, keyboardTop: Float?, margin: Float): LineHome =
        LineHome(edge, BallPlace.homeAboveKeyboard(area.left, y, area, placePx, keyboardTop, margin).y)
}
