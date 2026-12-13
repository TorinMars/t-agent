package local.tagent.android.core

import kotlin.math.hypot

// The small pure rules between the pull from the line ([LineTouch]) and the things the service draws, so they are tested on the JVM (LineWireTest.kt):
// which lens stage a pull stage shows, where the ball comes out for the tool, and how the line keeps its edge when "Place the line" is handed over from the
// fan ("The pull from the line (rules)" and "The lens (look)" in docs/design/android-floating-ball.md). No android.* import.

object LineWire {
    /** How far inside the screen's edge the ball is kept when it comes out under the finger (the ball's own half window: it never touches the glass). */
    const val BALL_INSET_DP = 20f

    /** The lens side of a line at [edge]: the lens grows out of the same edge. */
    fun side(edge: LineEdge): LensSide = if (edge == LineEdge.LEFT) LensSide.LEFT else LensSide.RIGHT

    /** The way the lens shows for a pull in [region]: sideways, up or down. */
    fun way(region: Region): LensWay = when (region) {
        Region.LEFT, Region.RIGHT -> LensWay.SIDEWAYS
        Region.UP -> LensWay.UP
        Region.DOWN -> LensWay.DOWN
    }

    /**
     * The lens stage of a pull at [stage]; null where no lens shows ([PullStage.NONE]). [hasLong]: the region has a long stage (its short and long slots hold
     * different actions). The ring stage keeps the mark of the stage it grew from: the long one with a long stage, else the short one.
     */
    fun lensStage(stage: PullStage, hasLong: Boolean): LensStage? = when (stage) {
        PullStage.NONE -> null
        PullStage.EARLY -> LensStage.EARLY
        PullStage.ARMED -> LensStage.ARMED
        PullStage.LONG -> LensStage.LONG
        PullStage.RING -> if (hasLong) LensStage.LONG else LensStage.ARMED
        PullStage.BALL -> null
    }

    /**
     * The lens frame for a pull event: [lensFingerY] is the finger's height in the lens view's own dp, [longDp] the region's long distance in dp (null: no
     * long stage), [armedMark] and [longMark] what the short and the long slot show. [ring] (0 to 1) fills the hold ring in the RING stage. Null: no lens.
     */
    fun spec(
        edge: LineEdge, region: Region?, stage: PullStage, pullDp: Float, lensFingerY: Float, longDp: Float?,
        armedMark: LensMark, longMark: LensMark, ring: Float,
    ): LensSpec? {
        if (region == null) return null
        val shown = lensStage(stage, longDp != null) ?: return null
        val pull = LensPull(pullDp, PullRules.EARLY_DP, PullRules.ARMED_DP, longDp)
        val frame = LensLook.spec(side(edge), lensFingerY, way(region), pull, armedMark, longMark, shown) ?: return null
        return if (stage == PullStage.RING) frame.withRing(ring) else frame
    }

    /**
     * Where the ball comes out for the select tool with the finger at [x]: under the finger, kept at least [BALL_INSET_DP] inside the left and right edges of
     * [area] (the cursor leads up and left and is held at the edge until the finger moves inward, [MouseGeometry.cursorFor]); the height follows the finger.
     */
    fun ballX(x: Float, area: Area, density: Float): Float {
        val inset = BALL_INSET_DP * density
        return if (area.width >= 2f * inset) x.coerceIn(area.left + inset, area.right - inset) else (area.left + area.right) / 2f
    }
}

/**
 * "Place the line" handed over from the fan: its button is on the far edge, so the finger is in the other half of the screen and the half rule would send the
 * line across at once. The line keeps its [edge] until the finger has moved [thresholdPx] from where the hand-over began; from then on the rule's edge
 * counts (and keeps counting, even if the finger comes back).
 */
class PlaceHandover(private val startX: Float, private val startY: Float, private val edge: LineEdge, private val thresholdPx: Float) {
    private var released = false

    /** The edge the line is at with the finger at ([x], [y]) when the half rule says [ruleEdge]. */
    fun edge(x: Float, y: Float, ruleEdge: LineEdge): LineEdge {
        if (!released && hypot(x - startX, y - startY) >= thresholdPx) released = true
        return if (released) ruleEdge else edge
    }

    companion object {
        /** The finger's travel, in dp, before the half rule takes over (the prototype's 48 dp, the size of a button under the finger). */
        const val RELEASE_DP = 48f
    }
}
