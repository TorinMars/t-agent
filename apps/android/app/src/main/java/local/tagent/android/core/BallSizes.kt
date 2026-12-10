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

/** The way a long distance measures (the finger's direction from where it touched); null for the edge line's box. */
val BallSize.way: Region?
    get() = when (this) {
        BallSize.LONG_LEFT -> Region.LEFT
        BallSize.LONG_RIGHT -> Region.RIGHT
        BallSize.LONG_UP -> Region.UP
        BallSize.LONG_DOWN -> Region.DOWN
        else -> null
    }

/**
 * The line that shows a long swipe's length while its distance is chosen ("Touch and distances" in docs/design/android-floating-ball.md), in screen px:
 * from the ball's centre ([startX], [startY]) to the threshold ([endX], [endY]), with an end tick across it from ([tickAX], [tickAY]) to ([tickBX], [tickBY]).
 */
data class MeasureLine(
    val startX: Float, val startY: Float, val endX: Float, val endY: Float,
    val tickAX: Float, val tickAY: Float, val tickBX: Float, val tickBY: Float,
)

/** The measuring line of a long distance and its length where the ball is; pure, no android.* import. */
object LongLine {
    /** The end tick across the line, in dp. */
    const val TICK_DP = 12f

    /** The threshold, in px, of [way] with the distance [dp] chosen, for a touch at (x, y) on [screen]: what [SwipeRules.reach] uses ([SwipeRules.longAt]). */
    fun lengthPx(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): Float =
        SwipeRules.longAt(SwipeRules.roomAt(way, x, y, screen), density, dp.toFloat())

    /** The threshold in whole dp where the ball is; less than [dp] where the screen's edge is near ("Here near the edge"). */
    fun effectiveDp(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): Int =
        (lengthPx(way, dp, x, y, screen, density) / density).roundToInt()

    /** The line from the ball's centre (x, y) toward [way], as long as the threshold, its end kept inside [screen]. */
    fun at(way: Region, dp: Int, x: Float, y: Float, screen: Area, density: Float): MeasureLine {
        val length = lengthPx(way, dp, x, y, screen, density)
        val endX = (x + way.dirX * length).coerceIn(screen.left, screen.right)
        val endY = (y + way.dirY * length).coerceIn(screen.top, screen.bottom)
        val half = TICK_DP * density / 2f
        // The tick runs across the line: the perpendicular of the way (dirY, -dirX).
        return MeasureLine(x, y, endX, endY, endX + way.dirY * half, endY - way.dirX * half, endX - way.dirY * half, endY + way.dirX * half)
    }
}
