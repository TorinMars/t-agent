package local.tagent.android.core

import kotlin.math.roundToInt

// The rules of the settings page "Floating ball" for the line ("Settings page (2026-12-13)" in docs/design/android-floating-ball.md): which adjustable lengths
// the page lists and in which order, where each one is kept, what the floating ball is told while its dialog is open, and the two sentences that depend on
// the assignment. Pure, no android.* import, so LinePageTest runs them; FloatBallActivity only draws what is decided here.

/**
 * One adjustable length of the page, in dp, in the order of the rows ("Touch and distances"). The line's touch box (width, height) keeps its keys in
 * [FloatBallSettings] ([BallSize]); the inset and the three long pulls are the line's own ([LineSettings], [LineSize]); the page reads and writes each through
 * [read] and [write], so it never repeats a key or a migration.
 */
enum class PageSize(private val line: LineSize?, private val ball: BallSize?, val measure: BallSize) {
    /** The line's touch box across (from the screen's edge) and along the edge. */
    LINE_WIDTH(null, BallSize.LINE_WIDTH, BallSize.LINE_WIDTH),
    LINE_HEIGHT(null, BallSize.LINE_HEIGHT, BallSize.LINE_HEIGHT),

    /** How far inside the screen's edge the line sits. It is measured like the box: the running ball outlines the touch box while its dialog is open. */
    INSET(LineSize.INSET, null, BallSize.LINE_WIDTH),

    /**
     * The long pull sideways, one value for both edges. The running ball still speaks [BallSize] (FloatBallHub): the way into the screen from the right
     * edge's line, [BallSize.LONG_RIGHT], stands for it there until the service asks for the pull distances itself ([LineSettings.pullDistances]).
     */
    LONG_SIDE(LineSize.LONG_SIDE, null, BallSize.LONG_RIGHT),
    LONG_UP(LineSize.LONG_UP, null, BallSize.LONG_UP),
    LONG_DOWN(LineSize.LONG_DOWN, null, BallSize.LONG_DOWN);

    val default: Int get() = line?.default ?: ball!!.default
    val min: Int get() = line?.min ?: ball!!.min
    val max: Int get() = line?.max ?: ball!!.max
    val step: Int get() = line?.step ?: ball!!.step

    /** One of the three long pulls (its dialog shows the measuring line and the pull-out note). */
    val isPull: Boolean get() = this == LONG_SIDE || this == LONG_UP || this == LONG_DOWN

    /** The direction a long pull measures in the running ball's terms ([BallSize.way]); null for the box and the inset. */
    val way: Region? get() = if (isPull) measure.way else null

    /** The stored value made valid, read through the owner of its key. */
    fun read(floatBall: FloatBallSettings, lineSettings: LineSettings): Int =
        if (line != null) lineSettings.size(line) else floatBall.size(ball!!)

    /** Stores [dp] (made valid; the default is stored as no key) through the owner of its key. */
    fun write(floatBall: FloatBallSettings, lineSettings: LineSettings, dp: Int) {
        if (line != null) lineSettings.setSize(line, dp) else floatBall.setSize(ball!!, dp)
    }

    /** [dp] made valid: inside the range, on the step. */
    fun fit(dp: Int): Int = line?.fit(dp) ?: ball!!.fit(dp)
}

object LinePage {
    /** The rows of "Touch and distances", top to bottom. */
    val SIZES: List<PageSize> = listOf(
        PageSize.LINE_WIDTH, PageSize.LINE_HEIGHT, PageSize.INSET, PageSize.LONG_SIDE, PageSize.LONG_UP, PageSize.LONG_DOWN,
    )

    /**
     * "Reset to defaults" of the sizes: the box, the inset and the pulls go back to their defaults (no key stored), the old per-way keys of the four-way
     * ball too, so none of them can come back as a value ([FloatBallSettings.resetSizes] and [LineSettings.resetSizes] together cover every key).
     */
    fun resetSizes(floatBall: FloatBallSettings, lineSettings: LineSettings) {
        floatBall.resetSizes()
        lineSettings.resetSizes()
    }

    /**
     * Where the ball comes out for a long pull chosen as [longDp], in whole dp (`max(120, long + 32)`, [PullRules.pullOutDp]); null when the ball does not
     * come out at all: the hold slot ("Pull out and hold") is None, so the long pull is the last stage. A note on the page, not a setting.
     */
    fun pullOutNote(hold: GestureAction, longDp: Int): Int? =
        if (hold == GestureAction.NONE) null else PullRules.pullOutDp(longDp).roundToInt()

    /** What the row "Pull out and hold" says under its action: the ball comes out after the long pull, or with None there is no pull-out stage. */
    enum class HoldHelp { PULLS_OUT, NO_PULL_OUT }

    fun holdHelp(hold: GestureAction): HoldHelp = if (hold == GestureAction.NONE) HoldHelp.NO_PULL_OUT else HoldHelp.PULLS_OUT
}
