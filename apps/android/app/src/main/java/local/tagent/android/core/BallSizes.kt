package local.tagent.android.core

import kotlin.math.roundToInt

// The lengths of the floating ball a person can adjust ("Touch and distances" in docs/design/android-floating-ball.md): the touch box of the edge line
// and the distance of the long swipe in each direction. Pure, no android.* import, so the unit tests (BallSizesTest.kt) run them.

/**
 * One adjustable length, in dp: its stored key (in the ball's preferences file, [FloatBallSettings]), its default, and the range and step of its slider.
 * Every value that is read is made valid by [fit] (a stored number outside the range is the nearest end, one off the step is the nearest step), a missing
 * or unreadable one is the default, so a slider never meets a value it cannot show.
 */
enum class BallSize(val key: String, val default: Int, val min: Int, val max: Int, val step: Int) {
    /** The edge line's touch box, across (from the screen's edge). */
    LINE_WIDTH("tagent.floatball.lineWidth", 16, 8, 40, 2),

    /**
     * The edge line's touch box, along the edge. At least 48 dp: the drawn line is 40 dp tall with its 1 dp outline on both ends, and a box of 40 dp would
     * cut the outline. At most 160 dp: under the 200 dp the system allows an app to exclude from its Back gesture along one edge ([LineLook.EXCLUSION_LIMIT_DP]).
     */
    LINE_HEIGHT("tagent.floatball.lineHeight", 64, 48, 160, 8),

    /** The travel of a long swipe in each way, from where the finger touched ([SwipeRules.longAt] shortens it where the screen's edge is near). */
    LONG_LEFT("tagent.floatball.longLeft", 72, 32, 160, 8),
    LONG_RIGHT("tagent.floatball.longRight", 72, 32, 160, 8),
    LONG_UP("tagent.floatball.longUp", 72, 32, 160, 8),
    LONG_DOWN("tagent.floatball.longDown", 72, 32, 160, 8);

    /** [dp] made valid: inside the range, on the step. */
    fun fit(dp: Int): Int = min + ((dp.coerceIn(min, max) - min).toFloat() / step).roundToInt() * step

    /** The stored text as a valid value; missing or not a whole number: the default. */
    fun parse(text: String?): Int = text?.trim()?.toIntOrNull()?.let { fit(it) } ?: default
}

/** The long distances of the four ways, in dp ("left" and "right" are the finger's direction from where it touched). */
data class LongDistances(val left: Int, val right: Int, val up: Int, val down: Int) {
    companion object {
        val DEFAULT = LongDistances(BallSize.LONG_LEFT.default, BallSize.LONG_RIGHT.default, BallSize.LONG_UP.default, BallSize.LONG_DOWN.default)
    }
}
