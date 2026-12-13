package local.tagent.android.core

import kotlin.math.roundToInt

// The line's touch box a person can adjust ("Touch and distances" in docs/design/android-floating-ball.md), and the measuring line of a long pull that App
// settings shows while its distance is chosen. The other adjustable lengths (the inset and the three long pulls) are [LineSize]'s. Pure, no android.*
// import, so the unit tests (BallSizesTest.kt) run them.

/**
 * One adjustable length of the line's touch box, in dp: its stored key (in the ball's preferences file, [FloatBallSettings]), its default, and the range
 * and step of its slider.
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
    LINE_HEIGHT("tagent.floatball.lineHeight", 64, 48, 160, 8);

    /** [dp] made valid: inside the range, on the step. */
    fun fit(dp: Int): Int = min + ((dp.coerceIn(min, max) - min).toFloat() / step).roundToInt() * step

    /** The stored text as a valid value; missing or not a whole number: the default. */
    fun parse(text: String?): Int = text?.trim()?.toIntOrNull()?.let { fit(it) } ?: default
}

/**
 * The line that shows a long pull's length while its distance is chosen ("Touch and distances" in docs/design/android-floating-ball.md), in screen px:
 * from the line's place ([startX], [startY]) to the threshold ([endX], [endY]), with an end tick across it from ([tickAX], [tickAY]) to ([tickBX], [tickBY]).
 */
data class MeasureLine(
    val startX: Float, val startY: Float, val endX: Float, val endY: Float,
    val tickAX: Float, val tickAY: Float, val tickBX: Float, val tickBY: Float,
)

/** The measuring line of a long distance and its length where the line is; pure, no android.* import. */
object LongLine {
    /** The end tick across the line, in dp. */
    const val TICK_DP = 12f

    /** The threshold, in px, of [way] with the distance [dp] chosen, for a touch at (x, y) on [screen]: what [SwipeRules.reach] uses ([SwipeRules.longAt]). */
    fun lengthPx(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): Float =
        SwipeRules.longAt(SwipeRules.roomAt(way, x, y, screen), density, dp.toFloat())

    /** The threshold in whole dp where the line is; less than [dp] where the screen's edge is near ("Here near the edge"). */
    fun effectiveDp(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): Int =
        (lengthPx(way, dp, x, y, screen, density) / density).roundToInt()

    /** The line from the line's place (x, y) toward [way], as long as the threshold, its end kept inside [screen]. */
    fun at(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): MeasureLine {
        val length = lengthPx(way, dp, x, y, screen, density)
        val endX = (x + way.dirX * length).coerceIn(screen.left, screen.right)
        val endY = (y + way.dirY * length).coerceIn(screen.top, screen.bottom)
        val half = TICK_DP * density / 2f
        // The tick runs across the line: the perpendicular of the way (dirY, -dirX).
        return MeasureLine(x, y, endX, endY, endX + way.dirY * half, endY - way.dirX * half, endX - way.dirY * half, endY + way.dirX * half)
    }
}
