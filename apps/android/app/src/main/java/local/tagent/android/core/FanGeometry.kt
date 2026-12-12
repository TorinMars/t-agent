package local.tagent.android.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

// The geometry of the long-press fan ("The long-press fan" in docs/design/android-floating-ball.md): where the buttons of the fan and of the column on the
// opposite edge are, and which one the finger is over. Pure, no android.* import, tested by FanGeometryTest.kt. The numbers were measured on the person's
// reference picture (the prototype pr-j3kqiv6mny, its fan.mjs): two concentric arcs centred on the screen edge, neighbours 45 dp apart on both arcs and
// between the arcs. Points and sizes are in screen px; the constants are dp, scaled by the density.

/** The numbers of the fan, in dp (the prototype's px at its 390 px width, which are dp here: a button is 36 dp, the one under the finger 48 dp). */
object FanRules {
    /** A button, and the one under the finger. */
    const val BUTTON_DP = 36f
    const val HOVER_DP = 48f

    /** The first arc's radius, and how much further out every further arc is (a button 36 dp across plus a gap of 9 dp). */
    const val ARC1_DP = 74.75f
    const val ARC_STEP_DP = 45.7f

    /** The distance between neighbours on one arc (centre to centre): the angle between them follows from it and the arc's radius. */
    const val CHORD_DP = 45.1f

    /** An arc reaches this far above and below its middle line (degrees from the line straight toward the free side). */
    const val MAX_ANGLE_DEG = 84.0

    /** The column on the opposite edge: its buttons' centres 33 dp from that edge and 46.2 dp apart. */
    const val COLUMN_X_DP = 33f
    const val COLUMN_STEP_DP = 46.2f

    /** A button keeps this clear of the top of the usable area, of its bottom and of the keyboard, on top of its own radius. */
    const val MARGIN_DP = 8f

    /** A finger further than this from every centre is over no button (a lift there cancels). */
    const val REACH_DP = 36f

    /** The highlight stays on its button until another is this much nearer, so a finger between two does not flicker. */
    const val STICKY_DP = 4f

    /** The most arcs (a bound for the loop): only a squeezed fan on a tiny screen needs more than the three the capacities give. */
    const val MAX_ARCS = 40

    /** A button of the fan that needs the finger to stay down is chosen by staying on it this long. */
    const val STAY_MS = 300L

    /** The fan's first three openings show every label for [LABELS_FOR_MS]. */
    const val TEACH_OPENINGS = 3
    const val LABELS_FOR_MS = 1800L

    /** The radius of arc [k] in dp, its step in degrees between neighbours, and how many buttons it holds within [maxAngle] degrees above and below its middle. */
    fun radiusDp(k: Int): Double = ARC1_DP + k * ARC_STEP_DP.toDouble()

    fun stepDeg(k: Int): Double = 2.0 * asin(CHORD_DP / 2.0 / radiusDp(k)) * 180.0 / PI

    fun capacity(k: Int, maxAngle: Double = MAX_ANGLE_DEG): Int = max(1, (2.0 * maxAngle / stepDeg(k) + 1e-9).toInt() + 1)
}

/** One button's place, in screen px, with the arc it sits on and its angle above (positive) or below the middle line, in degrees. */
data class FanPoint(val x: Float, val y: Float, val arc: Int = 0, val angle: Double = 0.0)

/** A button the finger can be over: a place in the fan's arcs, or in the column on the opposite edge. */
data class FanTarget(val inColumn: Boolean, val index: Int)

/** An arc: its radius in px, how many buttons it holds and the angle between neighbours in degrees. */
data class FanArc(val radius: Float, val count: Int, val stepDeg: Double)

/**
 * Where everything is for one opening. [opensLeft]: the fan opens toward the left (the ball is in the right half or at the right edge) and the column is on
 * the left edge; otherwise the other way round. [centreX] and [centreY]: the arcs' common centre (the screen's edge at the ball's height when the ball rests
 * as the line, else the ball), after the fan slid along the edge; [shiftY]: how far it slid from the ball's own height, which the ball follows (the
 * ball ring glides with the centre). [squeezed]: the free height was less than the fan's, so the arcs hold fewer buttons each and more arcs are used.
 */
class FanLayout(
    val opensLeft: Boolean,
    val centreX: Float,
    val centreY: Float,
    val shiftY: Float,
    val arcs: List<FanArc>,
    val fan: List<FanPoint>,
    val column: List<FanPoint>,
    val squeezed: Boolean,
) {
    /** The place of [target]. */
    fun point(target: FanTarget): FanPoint = if (target.inColumn) column[target.index] else fan[target.index]

    /** Every target, the fan's first, in the order of the content. */
    val targets: List<FanTarget>
        get() = fan.indices.map { FanTarget(false, it) } + column.indices.map { FanTarget(true, it) }
}

object FanGeometry {
    /**
     * The layout for a ball whose centre is at ([ballX], [ballY]) in [area] (the usable area: the screen without its system bars and the cutout), at [dock]
     * (the edge the ball rests at as the line, [EdgeDock.NONE] for a ball elsewhere), for [fanCount] buttons on the arcs and [columnCount] in the column.
     *
     * - The fan opens toward the side with more room: from the right edge or a ball in the right half to the left, from the left edge or a ball in the left half
     *   to the right. The column is on the opposite edge.
     * - The arcs' centre is the area's edge at the ball's height when [dock] is an edge, else the ball. Buttons fill the first arc (up to its capacity, 5), then
     *   the next one outward (8), then a third (11); an arc with fewer buttons than its capacity is centred on the middle line.
     * - The whole fan slides along the edge, its shape unchanged, so that every button stays [FanRules.MARGIN_DP] clear (and its own radius) of the top of
     *   [area] and of its bottom, or of [keyboardTop] when the keyboard is shown. When the free height is less than the fan's, the arcs are squeezed: each holds
     *   only the buttons that fit in the height, and the rest go to further arcs.
     * - A ball that is not at an edge keeps the fan clear of the column and of the far edge by sliding it sideways (the arcs are then not exactly round the ball).
     * - The column's middle is the area's middle height, kept inside the free height, so it slides up with the keyboard.
     */
    fun layout(
        ballX: Float,
        ballY: Float,
        dock: EdgeDock,
        fanCount: Int,
        columnCount: Int,
        area: Area,
        keyboardTop: Float?,
        density: Float,
    ): FanLayout {
        val d = density
        val opensLeft = when (dock) {
            EdgeDock.LEFT -> false
            EdgeDock.RIGHT -> true
            EdgeDock.NONE -> ballX > (area.left + area.right) / 2f
        }
        val sgn = if (opensLeft) -1f else 1f
        val free = BallPlace.aboveKeyboard(area, keyboardTop, 0f)
        val clear = (FanRules.HOVER_DP / 2f + FanRules.MARGIN_DP) * d
        val y0 = free.top + clear
        val y1 = free.bottom - clear
        val halfHeight = max(0f, (y1 - y0) / 2f)

        // The arcs: each holds the buttons that fit in the free height, the first ones filling the nearest arc.
        val arcs = mutableListOf<FanArc>()
        val offsets = mutableListOf<FanPoint>() // relative to the centre: x already signed
        var left = fanCount
        var k = 0
        var squeezed = false
        while (left > 0 && k < FanRules.MAX_ARCS) {
            val r = FanRules.radiusDp(k) * d
            val limit = if (halfHeight >= r) FanRules.MAX_ANGLE_DEG else Math.toDegrees(asin((halfHeight / r).toDouble())).coerceAtMost(FanRules.MAX_ANGLE_DEG)
            if (limit < FanRules.MAX_ANGLE_DEG) squeezed = true
            val count = min(FanRules.capacity(k, limit), left)
            val step = FanRules.stepDeg(k)
            arcs += FanArc(r.toFloat(), count, step)
            for (j in 0 until count) {
                val theta = ((count - 1) / 2.0 - j) * step
                val rad = Math.toRadians(theta)
                offsets += FanPoint((sgn * r * cos(rad)).toFloat(), (-r * sin(rad)).toFloat(), k, theta)
            }
            left -= count
            k++
        }

        // Slid along the edge: the lowest and highest buttons stay inside the free height (centred when it is too short for them), the ball's own height otherwise.
        val minDy = offsets.minOfOrNull { it.y } ?: 0f
        val maxDy = offsets.maxOfOrNull { it.y } ?: 0f
        val lo = y0 - minDy
        val hi = y1 - maxDy
        val centreY = if (lo > hi) (lo + hi) / 2f else ballY.coerceIn(lo, hi)

        // The centre's x: the edge for a ball at the line, else the ball, slid sideways so the fan clears the column and the far edge.
        val edgeLeft = area.left
        val edgeRight = area.right
        val columnX = if (opensLeft) edgeLeft + FanRules.COLUMN_X_DP * d else edgeRight - FanRules.COLUMN_X_DP * d
        var centreX = when (dock) {
            EdgeDock.LEFT -> edgeLeft
            EdgeDock.RIGHT -> edgeRight
            EdgeDock.NONE -> ballX
        }
        if (dock == EdgeDock.NONE && offsets.isNotEmpty()) {
            val hover = FanRules.HOVER_DP * d / 2f
            val gap = 4f * d
            val margin = FanRules.MARGIN_DP * d
            val nearDx = offsets.minOf { abs(it.x) }
            val farDx = offsets.maxOf { abs(it.x) }
            // The buttons' x is the centre's plus or minus their distance along the middle line (between nearDx and farDx), a button 24 dp wide each side.
            val lowX = if (opensLeft) columnX + 2f * hover + gap + farDx else edgeLeft + margin + hover - nearDx
            val highX = if (opensLeft) edgeRight - margin - hover + nearDx else columnX - 2f * hover - gap - farDx
            centreX = if (lowX > highX) (lowX + highX) / 2f else centreX.coerceIn(lowX, highX)
        }

        val fan = offsets.map { FanPoint(centreX + it.x, centreY + it.y, it.arc, it.angle) }

        // The column: its middle at the area's middle height, kept inside the free height (so the keyboard pushes it up).
        val half = (columnCount - 1) / 2f * FanRules.COLUMN_STEP_DP * d
        val wanted = (area.top + area.bottom) / 2f
        val mid = if (y0 + half > y1 - half) (y0 + y1) / 2f else wanted.coerceIn(y0 + half, y1 - half)
        val column = List(columnCount) { i -> FanPoint(columnX, mid + (i - (columnCount - 1) / 2f) * FanRules.COLUMN_STEP_DP * d) }
        return FanLayout(opensLeft, centreX, centreY, centreY - ballY, arcs, fan, column, squeezed)
    }

    /**
     * The button the finger at ([x], [y]) is over: the nearest centre of the fan and the column together, within [FanRules.REACH_DP]; null over none (a lift
     * there cancels). [current] is the button highlighted now: it keeps the highlight until another one is [FanRules.STICKY_DP] nearer, so a finger between two
     * buttons does not flicker.
     */
    fun nearest(layout: FanLayout, x: Float, y: Float, current: FanTarget?, density: Float): FanTarget? {
        val reach = FanRules.REACH_DP * density
        var best: FanTarget? = null
        var bestDistance = Float.MAX_VALUE
        for (target in layout.targets) {
            val p = layout.point(target)
            val distance = hypot(x - p.x, y - p.y)
            if (distance < bestDistance) {
                best = target
                bestDistance = distance
            }
        }
        if (best == null || bestDistance > reach) return null
        if (current != null && current != best && current in layout.targets) {
            val p = layout.point(current)
            val distance = hypot(x - p.x, y - p.y)
            if (distance <= reach && bestDistance > distance - FanRules.STICKY_DP * density) return current
        }
        return best
    }
}
