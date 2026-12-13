package local.tagent.android.core

import kotlin.math.exp

// The look of the pull indicator, the lens ("The lens (look)" in docs/design/android-floating-ball.md): a dark lens that grows out of the screen's left or right
// edge while a finger pulls from the line, with a chevron or the action's icon on it, after the system's Back indicator (the user's reference picture,
// measured 2026-12-13, and the prototype pr-2nluewjx0j, version 5). Only numbers and rules here, so they are tested on the JVM (LensLookTest, LensRenderTest);
// LensView draws what [LensSpec] says. All lengths are in dp, in the coordinates of the view that draws them (x across the screen, y down); no android.* import.

/** The screen edge the lens grows out of. At the left edge the lens points to the right (inward), at the right edge to the left: one is the mirror of the other. */
enum class LensSide { LEFT, RIGHT }

/** Which way the finger pulls from the line: along the screen (sideways, away from the edge), or up or down along the edge. */
enum class LensWay { SIDEWAYS, UP, DOWN }

/** The stages of a pull: the shallow lens with a small grey arrow, the full lens of the short action (armed), the deeper lens of the long action. */
enum class LensStage { EARLY, ARMED, LONG }

/** What the lens carries: nothing, the Back chevron, or an action's icon (a drawable resource id, drawn by the view in white at [LensLook.ICON_DP]). */
sealed interface LensMark {
    data object None : LensMark
    data object Chevron : LensMark
    data class Icon(val id: Int) : LensMark
}

/**
 * How far a pull has gone and where its stages begin, all radial distances from the touch point in dp: the lens appears at [earlyDp], is armed at [armedDp]
 * and shows the long action's mark from [longDp] (null: no long stage, for a way whose short and long actions are the same). The touch rules own these
 * numbers (and the hysteresis when going back); this type only carries them to [LensLook], so the touch rules need not know how the lens grows.
 */
data class LensPull(
    val distanceDp: Float,
    val earlyDp: Float = LensLook.EARLY_AT_DP,
    val armedDp: Float = LensLook.ARMED_AT_DP,
    val longDp: Float? = LensLook.LONG_AT_DP,
)

/**
 * One frame of the lens, everything the view needs: [centreY] is where the lens centre sits, [depthDp] how far it reaches from the edge at its centre and
 * [sigmaDp] its height (the width of the bell). [mark] is drawn in [markColour] ([LensLook.WHITE] or the grey of the early arrow, ARGB) at [markScale] of
 * its size; the Back chevron points along [markWay] (inward for [LensWay.SIDEWAYS], up or down along the edge otherwise). [ghost] draws the lens as a dashed
 * outline only (the shape a cancelled pull leaves, fading back), [ringProgress] (0 to 1; 0 draws no ring) fills the ring that counts the 300 ms before the
 * ball comes out. A frame with [depthDp] 0 or less draws nothing but its ring.
 */
data class LensSpec(
    val side: LensSide,
    val centreY: Float,
    val depthDp: Float,
    val sigmaDp: Float = LensLook.SIGMA_DP,
    val mark: LensMark = LensMark.None,
    val markColour: Int = LensLook.WHITE,
    val markScale: Float = 1f,
    val markWay: LensWay = LensWay.SIDEWAYS,
    val ghost: Boolean = false,
    val ringProgress: Float = 0f,
) {
    /** This frame as the dashed ghost of a cancelled pull. */
    fun asGhost(): LensSpec = copy(ghost = true, ringProgress = 0f)

    /** This frame with the hold ring filled to [progress] (0 to 1): the last frame of the lens, the ring's progress and the ball is all the cross-over needs. */
    fun withRing(progress: Float): LensSpec = copy(ringProgress = progress.coerceIn(0f, 1f))
}

object LensLook {
    // ---- Measured from the reference picture: the system's Back indicator, armed, at the right edge (1080 x 1101 px, 3 px = 1 dp) ----

    /** The fill: `#313131`, opaque, no outline, no shadow (ARGB). */
    const val FILL = 0xFF313131.toInt()

    /** The chevron and the icons: white (ARGB). */
    const val WHITE = 0xFFFFFFFF.toInt()

    /** The lens's depth at its centre when armed: 24.3 dp (72.8 px). */
    const val PEAK_DP = 24.3f

    /**
     * The height of the bell: depth(s) = PEAK_DP * exp(-s^2 / (2 * SIGMA_DP^2)), s the distance along the edge from the lens centre. 111 dp tall at half
     * the depth and about 275 dp where it is 0.4 dp deep; the fit is within 0.5 dp of the sampled outline.
     */
    const val SIGMA_DP = 48f

    /** The chevron: 2.2 dp stroke, round caps and joins; its ink spans 13 dp along the edge, with the tip 15.3 dp and the open ends 9.7 dp from the edge. */
    const val CHEVRON_STROKE_DP = 2.2f
    const val CHEVRON_TIP_DP = 15.3f
    const val CHEVRON_ENDS_DP = 9.7f
    const val CHEVRON_HEIGHT_DP = 13f

    /** The chevron's box is centred 12.5 dp from the edge at the armed depth (the middle of it, 12.15 dp, within the picture's measuring). */
    const val CHEVRON_CENTRE_DP = 12.5f

    /** Half of the chevron's centre line along the edge, and half of its across, from the ink above (the stroke's round ends and tip reach half a stroke further). */
    private const val CHEVRON_HALF_ALONG = (CHEVRON_HEIGHT_DP - CHEVRON_STROKE_DP) / 2f
    private const val CHEVRON_HALF_ACROSS = (CHEVRON_TIP_DP - CHEVRON_ENDS_DP - CHEVRON_STROKE_DP) / 2f

    // ---- Proposals: not in the picture, drawn by the prototype with the same shape ----

    /** The early stage: the grey of its arrow (`#BDBDBD`, ARGB) and its size, 70% of the armed chevron (the stroke too). */
    const val EARLY_ARROW = 0xFFBDBDBD.toInt()
    const val EARLY_MARK_SCALE = 0.7f

    /** The long stage: the lens is this much deeper (30 dp) and carries the long action's icon. */
    const val LONG_DEPTH_DP = 30f

    /** The icon of an action in the armed and the long stage: 18 dp, white, drawn at the middle of the depth. */
    const val ICON_DP = 18f

    /** The pull distances of the prototype's ruler (radial, from the touch point): the lens appears at 10 dp, is armed at 24 dp, the long stage begins at 72 dp (a setting). */
    const val EARLY_AT_DP = 10f
    const val ARMED_AT_DP = 24f
    const val LONG_AT_DP = 72f

    /** For an up or down pull the lens sits this far ahead of the finger along the pull (the finger moves along the edge and would hide a lens at its own height). */
    const val AHEAD_DP = 60f

    /** The hold ring around the lens's mark: radius 24 dp, 3 dp wide, filling clockwise from 12 o'clock over a faint track (the prototype's `rgba(255,255,255,.25)` and the primary `#90CAF9`). */
    const val RING_RADIUS_DP = 24f
    const val RING_WIDTH_DP = 3f
    const val RING_TRACK_ALPHA = 0.25f

    /** The ghost of a cancel: the dashed outline (3 dp dash, 3 dp gap, 1 dp wide) and the mark at 55% opacity. */
    const val GHOST_ALPHA = 0.55f
    const val GHOST_DASH_DP = 3f

    /** How long the lens takes to shrink back into the edge after a cancel (the view skips it when the system's animations are off). */
    const val SHRINK_MS = 120L

    /** The outline is sampled every 4 dp over [SPAN_DP] to each side of the centre (about 300 dp in all; at 150 dp the depth is 0.2 dp). */
    const val STEP_DP = 4f
    const val SPAN_DP = 150f

    // ---- The shape ----

    /** The lens's depth at [sDp] along the edge from its centre: a bell, [peakDp] at the centre and [sigmaDp] its width. */
    fun depth(sDp: Float, peakDp: Float, sigmaDp: Float = SIGMA_DP): Float = peakDp * exp(-(sDp * sDp) / (2f * sigmaDp * sigmaDp))

    /**
     * The closed outline of the lens as x, y pairs (dp), starting on the edge: the edge point at the top, the curve from the top to the bottom (every
     * [STEP_DP] along the edge, [SPAN_DP] each side of [centreY]) and the edge point at the bottom; the straight line along the edge closes it. [edgeX] is the
     * x of the screen's edge, [side] says which way the lens reaches (to the right from the left edge, to the left from the right one). The lens is cut at
     * [top] and [bottom] (the screen's top and bottom; the cut is at the exact y, so a lens near the top is a bell with its upper part gone). An empty
     * array when [peakDp] is 0 or less or the lens is outside the range.
     */
    fun profile(
        side: LensSide, edgeX: Float, centreY: Float, peakDp: Float, sigmaDp: Float = SIGMA_DP,
        top: Float = Float.NEGATIVE_INFINITY, bottom: Float = Float.POSITIVE_INFINITY,
    ): FloatArray {
        if (peakDp <= 0f) return FloatArray(0)
        val from = maxOf(centreY - SPAN_DP, top)
        val to = minOf(centreY + SPAN_DP, bottom)
        if (to <= from) return FloatArray(0)
        val sign = if (side == LensSide.LEFT) 1f else -1f
        // The samples: the first y, every grid y (the multiples of the step from -SPAN) strictly between, the last y.
        var first = Math.floor(((from - (centreY - SPAN_DP)) / STEP_DP).toDouble()).toInt() + 1
        if (centreY - SPAN_DP + first * STEP_DP <= from) first++
        val ys = ArrayList<Float>()
        ys += from
        var k = first
        while (centreY - SPAN_DP + k * STEP_DP < to) {
            ys += centreY - SPAN_DP + k * STEP_DP
            k++
        }
        ys += to
        val out = FloatArray((ys.size + 2) * 2)
        out[0] = edgeX
        out[1] = from
        for ((i, y) in ys.withIndex()) {
            out[2 + i * 2] = edgeX + sign * depth(y - centreY, peakDp, sigmaDp)
            out[3 + i * 2] = y
        }
        out[out.size - 2] = edgeX
        out[out.size - 1] = to
        return out
    }

    /** The x of the middle of the depth at [depthDp]: where the icon and the hold ring are centred (12.15 dp at the armed depth). */
    fun middleX(side: LensSide, edgeX: Float, depthDp: Float): Float = edgeX + (if (side == LensSide.LEFT) 1f else -1f) * depthDp / 2f

    /**
     * The Back chevron's three centre-line points as x, y pairs (dp): the open end above, the tip, the open end below. It is drawn with [CHEVRON_STROKE_DP]
     * (times [scale]), round caps and joins. Sideways it points toward the screen's inside (to the right at the left edge, to the left at the right edge);
     * for [LensWay.UP] and [LensWay.DOWN] it is turned to point up or down. Its box is centred [CHEVRON_CENTRE_DP] from the edge at the armed depth
     * ([PEAK_DP]) and in proportion at another [depthDp], at [centreY]; [scale] shrinks it about that centre (the early arrow's 0.7).
     */
    fun chevron(side: LensSide, edgeX: Float, centreY: Float, depthDp: Float, way: LensWay = LensWay.SIDEWAYS, scale: Float = 1f): FloatArray {
        val sign = if (side == LensSide.LEFT) 1f else -1f
        val cx = edgeX + sign * depthDp * (CHEVRON_CENTRE_DP / PEAK_DP)
        val across = CHEVRON_HALF_ACROSS * scale
        val along = CHEVRON_HALF_ALONG * scale
        return when (way) {
            // The tip toward the inside, the ends on the edge's side and apart along it.
            LensWay.SIDEWAYS -> floatArrayOf(cx - sign * across, centreY - along, cx + sign * across, centreY, cx - sign * across, centreY + along)
            // Turned a quarter: the tip up (or down), the ends spread across the lens.
            LensWay.UP -> floatArrayOf(cx - along, centreY + across, cx, centreY - across, cx + along, centreY + across)
            LensWay.DOWN -> floatArrayOf(cx - along, centreY - across, cx, centreY + across, cx + along, centreY - across)
        }
    }

    // ---- The stages ----

    /** The stage of a pull by its distance alone, or null while it is shorter than [LensPull.earlyDp] (no lens). The touch rules may give their own stage to [spec] instead. */
    fun stageOf(pull: LensPull): LensStage? = when {
        pull.distanceDp < pull.earlyDp -> null
        pull.distanceDp < pull.armedDp -> LensStage.EARLY
        pull.longDp == null || pull.distanceDp < pull.longDp -> LensStage.ARMED
        else -> LensStage.LONG
    }

    /** The decelerating curve between two stages: fast at first, settling at the end (0 to 1 in, 0 to 1 out). */
    fun easeOut(t: Float): Float {
        val u = 1f - t.coerceIn(0f, 1f)
        return 1f - u * u
    }

    /**
     * The lens's depth for a pull: none before [LensPull.earlyDp], growing to [PEAK_DP] at [LensPull.armedDp], then to [LONG_DEPTH_DP] at [LensPull.longDp]
     * (each leg eased out) and staying there. With no long stage the lens keeps [PEAK_DP] past the armed distance. The height ([SIGMA_DP]) never changes.
     */
    fun depthAt(pull: LensPull): Float {
        val d = pull.distanceDp
        if (d <= pull.earlyDp) return 0f
        if (d < pull.armedDp) return PEAK_DP * easeOut((d - pull.earlyDp) / (pull.armedDp - pull.earlyDp))
        val long = pull.longDp ?: return PEAK_DP
        if (long <= pull.armedDp || d >= long) return LONG_DEPTH_DP
        return PEAK_DP + (LONG_DEPTH_DP - PEAK_DP) * easeOut((d - pull.armedDp) / (long - pull.armedDp))
    }

    /** Where the lens sits for a finger at [fingerY]: at the finger's height for a sideways pull, [AHEAD_DP] ahead of it along the pull for up or down. */
    fun centreYFor(way: LensWay, fingerY: Float): Float = when (way) {
        LensWay.SIDEWAYS -> fingerY
        LensWay.UP -> fingerY - AHEAD_DP
        LensWay.DOWN -> fingerY + AHEAD_DP
    }

    /**
     * The frame for a pull from the line at [side] with the finger at [fingerY], or null while there is no lens (the pull is shorter than the early
     * distance). [armedMark] is what the short action shows ([LensMark.Chevron] for Back, [LensMark.Icon] of the slot's action for another), [longMark] what
     * the long action shows. The stage is [stageOf] the pull unless the touch rules give their own ([stage]); the depth is always [depthAt] the distance.
     *  - EARLY (proposal): the lens grows with the pull, with the grey arrow at 70% size, turned to point up or down for [LensWay.UP] and [LensWay.DOWN];
     *  - ARMED (measured for Back): the white mark of the short action (the Back chevron points inward whatever the way, an icon is upright);
     *  - LONG (proposal): the lens 30 dp deep with the long action's mark in white.
     */
    fun spec(
        side: LensSide, fingerY: Float, way: LensWay, pull: LensPull, armedMark: LensMark, longMark: LensMark, stage: LensStage? = stageOf(pull),
    ): LensSpec? {
        if (stage == null) return null
        val centreY = centreYFor(way, fingerY)
        val depth = depthAt(pull)
        return when (stage) {
            LensStage.EARLY -> LensSpec(side, centreY, depth, mark = LensMark.Chevron, markColour = EARLY_ARROW, markScale = EARLY_MARK_SCALE, markWay = way)
            LensStage.ARMED -> LensSpec(side, centreY, depth, mark = armedMark)
            LensStage.LONG -> LensSpec(side, centreY, depth, mark = longMark)
        }
    }
}
