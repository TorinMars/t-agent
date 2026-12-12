package local.tagent.android.core

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// The floating ball of the app ("Floating ball" in docs/design/android-floating-ball.md): the pure rules, no android.* import, so the unit tests
// (FloatBallTest.kt) run them. FloatBallService.kt draws the ball, feeds it the touches and carries out what these rules decide.
// Points and sizes are in screen pixels unless a name says dp; times are in milliseconds.

/**
 * The region the finger is in, seen from where it touched ("Gestures" in docs/design/android-floating-ball.md): four 90 degree sectors with their borders on
 * the diagonals. The ball follows the finger in every direction; the region of the finger decides the gesture ([SwipeRules.regionAt]). [LEFT] and [RIGHT]
 * are together the sideways region ([sideways]: one slot pair, [Reach] per way). [dirX] and [dirY] are the unit vector of the region's own direction
 * (screen y points down); [centre] is its direction in degrees (0 right, 90 down, 180 left, -90 up).
 */
enum class Region(val dirX: Float, val dirY: Float, val centre: Double) {
    UP(0f, -1f, -90.0),
    DOWN(0f, 1f, 90.0),
    LEFT(-1f, 0f, 180.0),
    RIGHT(1f, 0f, 0.0);

    val sideways: Boolean get() = this == LEFT || this == RIGHT
}

/** What a touch on the ball means. The service acts on each one ([BallTouch]); which action a slot runs is the assignment's ([GestureAssignment]). */
sealed class BallEvent {
    /** A slot of a tap fired: [GestureSlot.TAP] or [GestureSlot.DOUBLE_TAP]. */
    data class Tapped(val slot: GestureSlot) : BallEvent()

    /** Held still: the ball can now be moved anywhere ([Move], [Drop]). */
    object LongPress : BallEvent()

    /**
     * Held still: the fan of all actions opens ([TouchPlan.fan]; "The long-press fan" in docs/design/android-floating-ball.md) with the finger at (x, y).
     * The same touch goes on: [FanMove] and then [FanEnd], or [BallTouch.fanToTool] / [BallTouch.fanToMove].
     */
    data class FanOpen(val x: Float, val y: Float) : BallEvent()

    /** The finger of the open fan is at (x, y). */
    data class FanMove(val x: Float, val y: Float, val t: Long) : BallEvent()

    /** The finger of the open fan was lifted at (x, y); `cancelled`: the system took the touch away. */
    data class FanEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : BallEvent()

    /** The finger of the move mode is at (x, y). */
    data class Move(val x: Float, val y: Float) : BallEvent()

    /** The finger of the move mode was lifted at (x, y): the new home. `cancelled`: the system took the touch away, the old home stays. */
    data class Drop(val x: Float, val y: Float, val cancelled: Boolean) : BallEvent()

    /** The finger left the cancel zone: the ball leaves its home and follows the finger in every direction. */
    object SwipeStart : BallEvent()

    /**
     * The finger is (dx, dy) from where it touched, in [region] (null inside the cancel zone); [slot]: what a lift now would run (null: nothing, back
     * home).
     */
    data class SwipeMove(val dx: Float, val dy: Float, val region: Region?, val slot: GestureSlot?) : BallEvent()

    /** The swipe ended: [slot] runs (null: nothing). `cancelled`: the system took the touch away, nothing runs. */
    data class SwipeEnd(val slot: GestureSlot?, val cancelled: Boolean) : BallEvent()

    /** The finger stayed [Config.holdMs] in the sideways region: the hold's tool comes out with the finger at (x, y) ([GestureSlot.HOLD]). */
    data class ToolStart(val x: Float, val y: Float) : BallEvent()

    /** The tool's finger is at (x, y) at time `t`. */
    data class ToolMove(val x: Float, val y: Float, val t: Long) : BallEvent()

    /** The tool's finger was lifted at (x, y) at time `t`; `cancelled`: the system took the touch away. */
    data class ToolEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : BallEvent()
}

/**
 * The long thresholds of one touch, in px of travel from the touch along each way; null where that way has one action only ([Recognition]: its short
 * and long slots hold the same action), so there is no threshold and no tick. [SwipeRules.longAt] makes them from the room the finger has.
 */
data class Reach(val left: Float?, val right: Float?, val up: Float?, val down: Float?) {
    companion object {
        val NONE = Reach(null, null, null, null)
    }
}

/**
 * What one touch needs from the assignment and the screen: the [Recognition] and the long thresholds, and whether the long press opens the fan of all actions
 * ([fan], the switch "Long press shows all actions") or moves the ball as before.
 */
data class TouchPlan(val recognition: Recognition, val reach: Reach, val fan: Boolean = false)

/**
 * The swipes ("Gestures" in docs/design/android-floating-ball.md): a lift within [CANCEL_DP] of where the finger touched does nothing (the way to change
 * one's mind); further, the region the finger is in at the lift ([regionAt]) decides the slot, short, or long at that region's long threshold along its own
 * direction. The hold: a finger that stays in the sideways region for [HOLD_MS] is the hold's slot.
 */
object SwipeRules {
    /** dp from the touch inside which a lift does nothing: the page handle's axis distance (MouseRules.AXIS_SLOP). */
    const val CANCEL_DP = MouseRules.AXIS_SLOP

    /** dp of travel of a long swipe, when the way has room for it (the default of [BallSize.LONG_LEFT] and its kin). */
    const val LONG_DP = 72f

    /** The long threshold stays this far inside the screen's edge, so a finger reaches it before the glass ends. */
    const val EDGE_SPARE_DP = 12f

    /** The shortest long threshold, so a short swipe always has room before it. */
    const val MIN_LONG_DP = 32f

    /** ms the finger stays in the sideways region: a lift before is a swipe, a finger still there is the hold. */
    const val HOLD_MS = 300L

    /** Half the width of a region: its borders are the diagonals. */
    const val SECTOR_HALF_DEG = 45.0

    /** Degrees past a border the finger must go before the region changes, so a finger on a diagonal does not flicker. */
    const val HYSTERESIS_DEG = 10.0

    /**
     * The long threshold, in px, for a way with [room] px between the finger and the screen's edge, at [density] px per dp: the chosen distance
     * ([baseDp], [LONG_DP] unless the person set another, [BallSize.LONG_LEFT] and its kin), shortened where the room is less so the finger reaches it
     * [EDGE_SPARE_DP] before the glass ends, never under [MIN_LONG_DP].
     */
    fun longAt(room: Float, density: Float, baseDp: Float = LONG_DP): Float =
        (room - EDGE_SPARE_DP * density).coerceIn(MIN_LONG_DP * density, maxOf(MIN_LONG_DP, baseDp) * density)

    /**
     * The long thresholds of one touch at (x, y) on [screen]: each way's [longAt] from the room it has and the distance chosen for it ([longs]), none
     * where that way has one action only ([Recognition]: the sideways ways share one pair of slots).
     */
    fun reach(recognition: Recognition, x: Float, y: Float, screen: Area, density: Float, longs: LongDistances): Reach {
        fun long(split: Boolean, way: Region, dp: Int): Float? = if (split) longAt(roomAt(way, x, y, screen), density, dp.toFloat()) else null
        return Reach(
            left = long(recognition.sideSplit, Region.LEFT, longs.left),
            right = long(recognition.sideSplit, Region.RIGHT, longs.right),
            up = long(recognition.upSplit, Region.UP, longs.up),
            down = long(recognition.downSplit, Region.DOWN, longs.down),
        )
    }

    /** The room, in px, between the point (x, y) and the edge of [screen] in the direction of [way]. */
    fun roomAt(way: Region, x: Float, y: Float, screen: Area): Float = when (way) {
        Region.LEFT -> x - screen.left
        Region.RIGHT -> screen.right - x
        Region.UP -> y - screen.top
        Region.DOWN -> screen.bottom - y
    }

    /**
     * The region of a finger (dx, dy) from the touch ([previous]: the region it was in, null at the start or after it came back to the cancel zone). A
     * finger stays in its previous region until it is more than [HYSTERESIS_DEG] past the border; the borders are the diagonals (exactly on one: up or
     * down). The caller handles the cancel zone; (0, 0) is down.
     */
    fun regionAt(dx: Float, dy: Float, previous: Region? = null): Region {
        if (previous != null) {
            val away = Math.toDegrees(atan2(dy.toDouble(), dx.toDouble())) - previous.centre
            val between = abs(((away % 360.0) + 540.0) % 360.0 - 180.0)
            if (between <= SECTOR_HALF_DEG + HYSTERESIS_DEG) return previous
        }
        return if (abs(dx) > abs(dy)) (if (dx < 0f) Region.LEFT else Region.RIGHT) else (if (dy < 0f) Region.UP else Region.DOWN)
    }

    /** The slot a lift at (dx, dy) from the touch runs in [region]; null for no region, and inside [cancel] px of the touch. */
    fun slotAt(region: Region?, dx: Float, dy: Float, cancel: Float, reach: Reach): GestureSlot? {
        if (region == null || hypot(dx, dy) < cancel) return null
        val along = dx * region.dirX + dy * region.dirY // the distance along the region's own direction
        val long = when (region) {
            Region.LEFT -> reach.left
            Region.RIGHT -> reach.right
            Region.UP -> reach.up
            Region.DOWN -> reach.down
        }
        val isLong = long != null && along >= long
        return when (region) {
            Region.LEFT, Region.RIGHT -> if (isLong) GestureSlot.SIDE_LONG else GestureSlot.SIDE_SHORT
            Region.UP -> if (isLong) GestureSlot.UP_LONG else GestureSlot.UP_SHORT
            Region.DOWN -> if (isLong) GestureSlot.DOWN_LONG else GestureSlot.DOWN_SHORT
        }
    }

    /** One light tick when the long threshold is crossed either way: the slot went from short to long or back, in the same way. */
    fun crossed(before: GestureSlot?, after: GestureSlot?): Boolean = before != null && after != null && before.pair == after

    /** One light tick when the finger crosses a border and the slot changes with it, so the finger feels the border (leaving or entering the cancel zone is none). */
    fun borderCrossed(before: GestureSlot?, after: GestureSlot?): Boolean = before != null && after != null && before != after && before.pair != after
}

/**
 * The gestures of one finger on the ball, as a state machine over the touch events and a clock. The caller feeds [down] (with the [TouchPlan] of this
 * touch), [move], [up] and [cancel] with the event times, and calls [tick] at [deadline] (a Handler), so the timers (the double tap, the long press, the
 * hold) are decided here and tested without a device.
 *
 * - A finger that travels [Config.axis] px starts a swipe. The ball follows it in every direction ([BallEvent.SwipeMove], with the slot a lift would
 *   run); the region the finger is in decides the slot ([SwipeRules.regionAt], [SwipeRules.slotAt]), at the lift too. (The page's mouse handle keeps its
 *   lane rule, `handleAxis` in scripts/h5-shell/mouse-ball-model.mjs: it moves along one axis; the ball does not.)
 * - A finger that stays [Config.holdMs] in the sideways region, beyond the cancel zone, is the hold ([BallEvent.ToolStart], then [BallEvent.ToolMove]
 *   and [BallEvent.ToolEnd]): only when the hold does something ([Recognition.holdTool]); else a held sideways drag stays a swipe. Leaving the region
 *   starts the clock again.
 * - Held still for [Config.longPressMs] (within [Config.holdSlop]) is [BallEvent.LongPress], then [BallEvent.Move] and [BallEvent.Drop]; with
 *   [TouchPlan.fan] it is [BallEvent.FanOpen] instead, then [BallEvent.FanMove] and [BallEvent.FanEnd]: the finger stays down on the fan, and a stay-down
 *   button hands the same touch on to the tool ([fanToTool]) or to the ball's move ([fanToMove]).
 * - A tap (a lift within [Config.slop], before the long press): nothing when neither tap does something; at once when the double tap does nothing;
 *   else it waits [Config.doubleTapMs] for a second one (two: the double tap; one: the tap, told at the wait's end, or at once when the second touch
 *   turns into something else). A wait for a tap that does nothing schedules no timer.
 */
class BallTouch(private val config: Config) {
    data class Config(
        /** px a finger may move and still be a tap. */
        val slop: Float,
        /** px of travel that start a swipe ([MouseRules.AXIS_SLOP] dp), and inside which a lift does nothing ([SwipeRules.CANCEL_DP]). */
        val axis: Float = slop,
        /** px a finger may move and still be a long press ([MouseRules.HOLD_SLOP] dp). */
        val holdSlop: Float = slop,
        val doubleTapMs: Long = DOUBLE_TAP_MS,
        val longPressMs: Long = LONG_PRESS_MS,
        val holdMs: Long = SwipeRules.HOLD_MS,
    )

    private enum class Phase { IDLE, DOWN, SWIPE, TOOL, MOVING, FAN }

    private var phase = Phase.IDLE
    private var plan = TouchPlan(BallGestures.recognition(GestureAssignment.DEFAULT), Reach.NONE)
    /** The region the finger is in now (null: inside the cancel zone), and since when it has been in the sideways one (null: it is not). */
    private var region: Region? = null
    private var sidewaysSince: Long? = null
    private var fromX = 0f
    private var fromY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var downAt = 0L
    /** The finger has not moved past the long press's slop yet. */
    private var still = true
    /** A first tap waits for a second one until this time (null: none waits), and whether its own slot does something. */
    private var tapWaitsUntil: Long? = null
    private var waitingTapFires = false
    /** This touch is the second one of a possible double tap. */
    private var second = false

    /** When [tick] must be called next, or null when no timer runs. */
    fun deadline(): Long? = when (phase) {
        Phase.DOWN -> if (still) downAt + config.longPressMs else null
        Phase.SWIPE -> if (plan.recognition.holdTool) sidewaysSince?.let { it + config.holdMs } else null
        Phase.IDLE -> tapWaitsUntil?.takeIf { waitingTapFires }
        else -> null
    }

    /** A finger touched the ball; [touchPlan] is this touch's (the assignment and the room). A touch while one is open (a lost lift) ends the old one first. */
    fun down(x: Float, y: Float, t: Long, touchPlan: TouchPlan): List<BallEvent> {
        val out = mutableListOf<BallEvent>()
        if (phase != Phase.IDLE) out += cancel(t)
        val waiting = tapWaitsUntil
        second = waiting != null && t <= waiting
        if (waiting != null && !second && waitingTapFires) out += BallEvent.Tapped(GestureSlot.TAP)
        tapWaitsUntil = null
        plan = touchPlan
        phase = Phase.DOWN
        still = true
        fromX = x; fromY = y; lastX = x; lastY = y
        region = null
        sidewaysSince = null
        downAt = t
        return out
    }

    fun move(x: Float, y: Float, t: Long): List<BallEvent> {
        val out = mutableListOf<BallEvent>()
        when (phase) {
            Phase.DOWN -> {
                val travel = hypot(x - fromX, y - fromY)
                if (travel > config.holdSlop) still = false // it slides: no move of the ball
                if (travel >= config.axis) {
                    out += firstTapIfWaiting()
                    phase = Phase.SWIPE
                    out += BallEvent.SwipeStart
                    out += swipeMove(x, y, t)
                }
            }
            Phase.SWIPE -> out += swipeMove(x, y, t)
            Phase.TOOL -> out += BallEvent.ToolMove(x, y, t)
            Phase.MOVING -> out += BallEvent.Move(x, y)
            Phase.FAN -> out += BallEvent.FanMove(x, y, t)
            Phase.IDLE -> Unit
        }
        if (phase != Phase.IDLE) { lastX = x; lastY = y }
        return out
    }

    fun up(x: Float, y: Float, t: Long): List<BallEvent> {
        val out = mutableListOf<BallEvent>()
        when (phase) {
            Phase.DOWN -> {
                // A short touch: a tap when it stayed within the slop (a touch that went further but not to the lane decision does nothing).
                if (hypot(x - fromX, y - fromY) <= config.slop) out += tap(t) else out += firstTapIfWaiting()
            }
            Phase.SWIPE -> {
                // A lift exactly at the hold's time: the hold's tick decides first (the caller ticks at the deadline before this event comes).
                out += BallEvent.SwipeEnd(regionAndSlot(x, y).second, cancelled = false)
            }
            Phase.TOOL -> out += BallEvent.ToolEnd(x, y, t, cancelled = false)
            Phase.MOVING -> out += BallEvent.Drop(x, y, cancelled = false)
            Phase.FAN -> out += BallEvent.FanEnd(x, y, t, cancelled = false)
            Phase.IDLE -> Unit
        }
        phase = Phase.IDLE
        second = false
        return out
    }

    /** The system took the touch away (ACTION_CANCEL): what is open ends without running anything. */
    fun cancel(t: Long): List<BallEvent> {
        val out = mutableListOf<BallEvent>()
        when (phase) {
            Phase.SWIPE -> out += BallEvent.SwipeEnd(null, cancelled = true)
            Phase.TOOL -> out += BallEvent.ToolEnd(lastX, lastY, t, cancelled = true)
            Phase.MOVING -> out += BallEvent.Drop(lastX, lastY, cancelled = true)
            Phase.FAN -> out += BallEvent.FanEnd(lastX, lastY, t, cancelled = true)
            else -> Unit
        }
        phase = Phase.IDLE
        second = false
        tapWaitsUntil = null
        return out
    }

    /** The clock: a long press, the hold, or the end of the wait for a second tap. */
    fun tick(t: Long): List<BallEvent> {
        val out = mutableListOf<BallEvent>()
        when (phase) {
            Phase.DOWN -> if (still && t - downAt >= config.longPressMs) {
                out += firstTapIfWaiting()
                if (plan.fan) {
                    phase = Phase.FAN
                    out += BallEvent.FanOpen(lastX, lastY)
                } else {
                    phase = Phase.MOVING
                    out += BallEvent.LongPress
                    out += BallEvent.Move(lastX, lastY)
                }
            }
            Phase.SWIPE -> if (plan.recognition.holdTool && sidewaysSince?.let { t - it >= config.holdMs } == true) {
                phase = Phase.TOOL
                out += BallEvent.ToolStart(lastX, lastY)
                out += BallEvent.ToolMove(lastX, lastY, t)
            }
            Phase.IDLE -> {
                val waiting = tapWaitsUntil
                if (waiting != null && t >= waiting) {
                    tapWaitsUntil = null
                    if (waitingTapFires) out += BallEvent.Tapped(GestureSlot.TAP)
                }
            }
            else -> Unit
        }
        return out
    }

    /**
     * The open fan's stay-down button "Select and capture" was chosen: the same touch is the select tool from here ([BallEvent.ToolStart], then
     * [BallEvent.ToolMove] and [BallEvent.ToolEnd] as after "pull out and hold"). Nothing when no fan is open.
     */
    fun fanToTool(t: Long): List<BallEvent> {
        if (phase != Phase.FAN) return emptyList()
        phase = Phase.TOOL
        return listOf(BallEvent.ToolStart(lastX, lastY), BallEvent.ToolMove(lastX, lastY, t))
    }

    /**
     * The open fan's stay-down button "Place the ball" was chosen: the same touch is the ball's move from here ([BallEvent.LongPress], then
     * [BallEvent.Move] and [BallEvent.Drop]); the lift ends it. Nothing when no fan is open.
     */
    fun fanToMove(): List<BallEvent> {
        if (phase != Phase.FAN) return emptyList()
        phase = Phase.MOVING
        return listOf(BallEvent.LongPress, BallEvent.Move(lastX, lastY))
    }

    private fun tap(t: Long): List<BallEvent> {
        val r = plan.recognition
        return when {
            second -> listOf(BallEvent.Tapped(GestureSlot.DOUBLE_TAP))
            !r.tapsMatter -> emptyList()
            !r.tapWaits -> listOf(BallEvent.Tapped(GestureSlot.TAP))
            else -> {
                tapWaitsUntil = t + config.doubleTapMs
                waitingTapFires = r.tapFires
                emptyList()
            }
        }
    }

    /** The region of the finger at (x, y) (null inside the cancel zone, where the region starts again) and the slot a lift there would run. */
    private fun regionAndSlot(x: Float, y: Float): Pair<Region?, GestureSlot?> {
        val dx = x - fromX
        val dy = y - fromY
        val now = if (hypot(dx, dy) < config.axis) null else SwipeRules.regionAt(dx, dy, region)
        return now to SwipeRules.slotAt(now, dx, dy, config.axis, plan.reach)
    }

    private fun swipeMove(x: Float, y: Float, t: Long): BallEvent {
        val (now, slot) = regionAndSlot(x, y)
        region = now
        // The hold's clock runs while the finger is in the sideways region and starts again when it leaves it.
        sidewaysSince = if (now?.sideways == true) sidewaysSince ?: t else null
        return BallEvent.SwipeMove(x - fromX, y - fromY, now, slot)
    }

    // The second touch of a possible double tap became something else: the first was a single tap.
    private fun firstTapIfWaiting(): List<BallEvent> {
        if (!second) return emptyList()
        second = false
        return if (waitingTapFires) listOf(BallEvent.Tapped(GestureSlot.TAP)) else emptyList()
    }

    companion object {
        const val DOUBLE_TAP_MS = 250L
        const val LONG_PRESS_MS = 500L
        const val SLOP_DP = 8f
    }
}

/** A rectangle of the screen, in px. */
data class Area(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top
}

/**
 * The ball's home: where it rests and goes back to after every gesture, as fractions (0 to 1) of the room its centre has on the screen, so it keeps its
 * place in the other orientation. Kept per phone (FloatBallSettings).
 */
data class BallHome(val x: Float, val y: Float) {
    fun encode(): String = "${round3(x)},${round3(y)}"

    companion object {
        /**
         * The left edge at 62% of the height ("Place" in docs/design/android-floating-ball.md): clear of the page's mouse handle, which rests on the
         * terminal's right edge and travels up and down it (on a phone whose usable height is under about 744 dp the right edge at 62% touched the
         * handle's touch box). Until task 320 it was the right edge; a home the person chose is stored and never changed.
         */
        val DEFAULT = BallHome(0f, 0.62f)

        /** The stored text "x,y"; anything else (missing, not numbers, outside 0..1) is the default. */
        fun parse(text: String?): BallHome {
            val parts = text?.split(',') ?: return DEFAULT
            if (parts.size != 2) return DEFAULT
            val x = parts[0].trim().toFloatOrNull() ?: return DEFAULT
            val y = parts[1].trim().toFloatOrNull() ?: return DEFAULT
            if (!x.isFinite() || !y.isFinite() || x !in 0f..1f || y !in 0f..1f) return DEFAULT
            return BallHome(x, y)
        }

        private fun round3(value: Float): String = ((value.coerceIn(0f, 1f) * 1000f).roundToInt() / 1000f).toString()
    }
}

object BallPlace {
    /** The ball's centre at its [home] in [area] (the screen without its system bars) for a ball of [size] px. */
    fun centre(home: BallHome, area: Area, size: Float): Pair<Float, Float> {
        val half = size / 2f
        val x = area.left + half + home.x * max(0f, area.width - size)
        val y = area.top + half + home.y * max(0f, area.height - size)
        return x to y
    }

    /** The home for a ball dropped with its centre at (x, y): kept inside the area. */
    fun home(x: Float, y: Float, area: Area, size: Float): BallHome {
        val roomX = area.width - size
        val roomY = area.height - size
        val fx = if (roomX > 0f) ((x - area.left - size / 2f) / roomX).coerceIn(0f, 1f) else 0.5f
        val fy = if (roomY > 0f) ((y - area.top - size / 2f) / roomY).coerceIn(0f, 1f) else 0.5f
        return BallHome(fx, fy)
    }

    /** A centre kept inside the area (a ball that follows a finger). */
    fun clamp(x: Float, y: Float, area: Area, size: Float): Pair<Float, Float> {
        val half = size / 2f
        val cx = if (area.width >= size) x.coerceIn(area.left + half, area.right - half) else (area.left + area.right) / 2f
        val cy = if (area.height >= size) y.coerceIn(area.top + half, area.bottom - half) else (area.top + area.bottom) / 2f
        return cx to cy
    }

    /**
     * The usable area with the keyboard shown ("Never over the keyboard" in docs/design/android-floating-ball.md): from its top down to [keyboardTop]
     * minus [margin]; [area] itself when no keyboard is shown (null). Never shorter than nothing: a keyboard that leaves no room gives a flat area at the top.
     */
    fun aboveKeyboard(area: Area, keyboardTop: Float?, margin: Float): Area =
        if (keyboardTop == null) area else Area(area.left, area.top, area.right, (keyboardTop - margin).coerceIn(area.top, area.bottom))

    /**
     * The centre height of the thing that must clear the keyboard, [extent] px tall (the ball's touch box, or the line's box), when it would rest at
     * [normalY] (its home's place): [normalY] itself unless the keyboard would cover it, and otherwise the place just above the keyboard
     * ([keyboardTop] minus [margin] under its bottom edge), never higher than the top of the usable area and never lower than [normalY]. It is covered
     * when its bottom edge (the box kept inside the area) is below that margin line; a box exactly on the line is not moved. As a function of the
     * keyboard's top it is continuous: the place just above the keyboard is where a ball begins to be covered, so nothing jumps.
     */
    private fun clearOfKeyboard(normalY: Float, area: Area, extent: Float, keyboardTop: Float?, margin: Float): Float {
        if (keyboardTop == null) return normalY
        val half = extent / 2f
        val floor = area.top + half
        val limit = keyboardTop - margin
        if (max(normalY, floor) + half <= limit) return normalY
        return min(normalY, max(floor, limit - half))
    }

    /**
     * The ball's centre at [home] with the keyboard shown: where [centre] puts it, and only when the keyboard would cover it ([clearOfKeyboard]) moved
     * straight up to just above the keyboard (a [margin] between, the ball's inset inside [size]); a ball the keyboard does not reach stays exactly
     * where it is (the user, 2026-12-13, replacing the proportional rule of 2026-12-10). Its x never changes. A keyboard that leaves less room than the
     * ball puts a covered ball at the top of the usable area. [extent] is the height that must clear the keyboard when it is not [size]: the line's box.
     * Without a keyboard it is [centre].
     */
    fun centreAboveKeyboard(home: BallHome, area: Area, size: Float, keyboardTop: Float?, margin: Float, extent: Float = size): Pair<Float, Float> {
        val (x, y) = centre(home, area, size)
        return x to clearOfKeyboard(y, area, extent, keyboardTop, margin)
    }

    /**
     * The home for a ball dropped with its centre at (x, y) while the keyboard may be shown: always as fractions of the full usable area, so the home does
     * not depend on the keyboard. A drop over the keyboard stores the place just above it, where the ball is shown ([clearOfKeyboard]); any other drop
     * stores its own place. A keyboard that leaves no room for the ball stores the drop as it is (no made-up height).
     */
    fun homeAboveKeyboard(x: Float, y: Float, area: Area, size: Float, keyboardTop: Float?, margin: Float): BallHome {
        val full = home(x, y, area, size)
        if (keyboardTop == null || aboveKeyboard(area, keyboardTop, margin).height <= size) return full
        return home(x, clearOfKeyboard(y, area, size, keyboardTop, margin), area, size)
    }
}

/**
 * Whether the ball rests at the left or right screen edge, where it shows as a thin line ("Place" and "Look" in docs/design/android-floating-ball.md; the
 * user's request of 2026-12-10 after the FV ball). The top and bottom edges never make a line. A home is at an edge when the ball's outer edge is within
 * [SNAP_DP] of the area's left or right edge: a ball dropped that close snaps to the edge ([snap]) and is the line from then on; a home stored earlier (the
 * default, the left edge, or the right edge of before) is at an edge too, so it is the line without the person doing anything.
 */
enum class EdgeDock {
    NONE, LEFT, RIGHT;

    val docked: Boolean get() = this != NONE

    companion object {
        /** dp between the ball's outer edge and the screen's edge, up to which the ball is at the edge (inclusive). */
        const val SNAP_DP = 24f

        /** px of slack for the float arithmetic of a home that sits exactly on the limit. */
        private const val SLACK = 0.01f

        /**
         * The edge [home] is at in [area] for a ball of [ballPx] drawn in a [placePx] room (the ball and its inset on both sides, as [BallPlace.centre] uses
         * it), with [snapPx] as the limit. When both edges are in reach (a very narrow area) the nearer wins, the left on a tie.
         */
        fun of(home: BallHome, area: Area, placePx: Float, ballPx: Float, snapPx: Float): EdgeDock {
            val (cx, _) = BallPlace.centre(home, area, placePx)
            val left = cx - ballPx / 2f - area.left
            val right = area.right - (cx + ballPx / 2f)
            return when {
                left <= snapPx + SLACK && left <= right -> LEFT
                right <= snapPx + SLACK -> RIGHT
                else -> NONE
            }
        }

        /** The home with its x on the edge it is at (0 left, 1 right); the same home when it is at no edge. The height stays. */
        fun snap(home: BallHome, dock: EdgeDock): BallHome = when (dock) {
            NONE -> home
            LEFT -> BallHome(0f, home.y)
            RIGHT -> BallHome(1f, home.y)
        }
    }
}

// ---- Out of the ball: the hold's select-and-capture tool ("The select-and-capture tool" in docs/design/android-floating-ball.md) ----

/**
 * The page's mouse ball numbers ("Mouse ball" in docs/design/page-terminal-mouse-ball.md, `scripts/h5-shell/mouse-ball-model.mjs`), in dp: the page's
 * CSS px are dp at the default zoom. test/android-app.test.js fails when a number here differs from the page's, so the two cannot drift.
 */
object MouseRules {
    /** dp a finger on the ball travels before its lane is decided (sideways or up and down); the page's AXIS_SLOP. */
    const val AXIS_SLOP = 10f
    /** dp a finger may move and still be a long press that moves the ball; the page's HOLD_SLOP. */
    const val HOLD_SLOP = 6f
    /** The cursor is this far left of and above the ball's centre; the page's OFFSET. */
    const val OFFSET = 46f
    /** The edge rule (the page's): the cursor is on the right (bottom) edge while the ball's centre is still EDGE_MARGIN dp short of it. */
    const val EDGE_MARGIN = 36f

    /** Over the band before that margin the cursor moves EDGE_GAIN times as fast as the ball. */
    const val EDGE_GAIN = 2f

    /** An area narrower (shorter) than this shrinks the margin with it, so every point stays reachable. */
    const val EDGE_SPAN = 240f
    /** A ball kept still this long presses the button; the page's DWELL_MS. */
    const val DWELL_MS = 600L
    /** dp the finger may move while the ball counts as still; the page's DWELL_SLOP. */
    const val DWELL_SLOP = 6f
}

/** The geometry of the tool's cursor in screen px, for a screen of [density] px per dp (the page's `cursorOffset`, `cursorFor`). */
class MouseGeometry(private val density: Float) {
    /**
     * The cursor's offset along one axis (the cursor is the ball's centre minus it) with the ball's centre `d` px before the far edge of an area `span`
     * px across: the page's `edgeOffset`, in px. OFFSET away from the band; inside it smaller by (EDGE_GAIN - 1) px for every px closer, so the cursor
     * is on the edge from the margin on.
     */
    fun edgeOffset(d: Float, span: Float): Float {
        val margin = MouseRules.EDGE_MARGIN * density * (span / (MouseRules.EDGE_SPAN * density)).coerceIn(0f, 1f)
        val offset = MouseRules.OFFSET * density
        val start = margin + (margin + offset) / (MouseRules.EDGE_GAIN - 1f)
        return when {
            d >= start -> offset
            d >= margin -> offset - (MouseRules.EDGE_GAIN - 1f) * (start - d)
            else -> -d
        }
    }

    /** The ball's centre for the finger at (x, y): under the finger, kept inside [area] (the page's `ballFor` without a grab). */
    fun ballFor(x: Float, y: Float, area: Area): Pair<Float, Float> = x.coerceIn(area.left, area.right) to y.coerceIn(area.top, area.bottom)

    /** The cursor's distance from the ball's centre: [MouseRules.OFFSET] left and up, by [edgeOffset] before the right and bottom edges of [area]. */
    fun cursorOffset(ballX: Float, ballY: Float, area: Area): Pair<Float, Float> =
        edgeOffset(area.right - ballX, area.width) to edgeOffset(area.bottom - ballY, area.height)

    /** The cursor (the centre of its plus) for the ball at (ballX, ballY), kept inside [bounds] (the screen). */
    fun cursorFor(ballX: Float, ballY: Float, area: Area, bounds: Area): Pair<Float, Float> {
        val (ox, oy) = cursorOffset(ballX, ballY, area)
        return clampInto(ballX - ox, ballY - oy, bounds)
    }

    companion object {
        /** A point kept inside [bounds] (its right and bottom edges excluded, as the page's `cursorFor`). */
        fun clampInto(x: Float, y: Float, bounds: Area): Pair<Float, Float> =
            x.coerceIn(bounds.left, max(bounds.left, bounds.right - 0.5f)) to y.coerceIn(bounds.top, max(bounds.top, bounds.bottom - 0.5f))
    }
}

/**
 * The dwell that presses the button, the page's `dwellStep` as a reducer over the finger and a clock: [IDLE], waiting since `since` at (x, y), or
 * pressed. A move of more than `slop` px from where the wait began starts it again from there; a move after the wait was over presses first, where
 * the ball stood.
 */
data class Dwell(val phase: Phase, val since: Long = 0L, val x: Float = 0f, val y: Float = 0f) {
    enum class Phase { IDLE, WAITING, PRESSED }

    fun down(x: Float, y: Float, t: Long): Dwell = Dwell(Phase.WAITING, t, x, y)

    fun tick(t: Long, ms: Long = MouseRules.DWELL_MS): Dwell = if (phase == Phase.WAITING && t - since >= ms) Dwell(Phase.PRESSED, t, x, y) else this

    fun move(x: Float, y: Float, t: Long, slop: Float, ms: Long = MouseRules.DWELL_MS): Dwell {
        val now = tick(t, ms)
        if (now.phase != Phase.WAITING) return now
        return if (hypot(x - now.x, y - now.y) > slop) Dwell(Phase.WAITING, t, x, y) else now
    }

    /** How full the ring around the ball is (0 to 1) at time `t`. */
    fun progress(t: Long, ms: Long = MouseRules.DWELL_MS): Float = when (phase) {
        Phase.PRESSED -> 1f
        Phase.WAITING -> ((t - since).toFloat() / ms).coerceIn(0f, 1f)
        Phase.IDLE -> 0f
    }

    companion object {
        val IDLE = Dwell(Phase.IDLE)
    }
}

/**
 * The ball's settings on this phone: whether it shows, its home, whether its line and ring show the status and which of its three parts, and what each gesture does.
 * Kept per device on purpose ("One experience on every device and engine" in AGENTS.md): the accessibility service that draws it is turned on in this phone's
 * Android settings, and the home is a place on this screen, under this person's thumb; another phone has another screen and its own switch. The status
 * on the edge reports this phone's own connection, VPN and skipping ads, so whether to show it, and which parts, is about this phone too. The gestures drive this phone's system
 * (Back, Home, Recents, its shade, its lock) through this phone's accessibility service, which exists only on this phone: no other device or engine has
 * a ball to share them with, so they stay with the ball's other settings. The edge line's touch box and the long swipe distances ([BallSize]) are
 * lengths on this phone's screen, measured against this person's thumb and grip, and the line and its touch exist only on this phone's ball: per device too.
 */
class FloatBallSettings(private val store: KeyValueStore) {
    var show: Boolean
        get() = store.getBoolean(KEY_SHOW, true)
        set(value) = store.putBoolean(KEY_SHOW, value)

    var home: BallHome
        get() = BallHome.parse(store.getString(KEY_HOME))
        set(value) = store.putString(KEY_HOME, value.encode())


    /** The switch "Status on the edge" ("Status on the edge" in docs/design/android-floating-ball.md): on by default. */
    var statusEdge: Boolean
        get() = store.getBoolean(KEY_STATUS_EDGE, true)
        set(value) = store.putBoolean(KEY_STATUS_EDGE, value)

    /**
     * Which parts the edge line and the ring show ("Settings" in docs/design/android-floating-ball.md; the checkboxes under "Status on the edge"): all three by
     * default. Per device like the switch: it chooses what this phone's ball reports.
     */
    fun statusShows(part: BallPart): Boolean = store.getBoolean(statusKey(part), true)

    fun setStatusShows(part: BallPart, shown: Boolean) = store.putBoolean(statusKey(part), shown)

    /** The parts to show, as a set (empty: the plain look). */
    val statusParts: Set<BallPart> get() = BallPart.values().filter { statusShows(it) }.toSet()

    /** What each gesture does ("Gestures" in docs/design/android-floating-ball.md): one key per slot (BallGestures.storeKey); unknown words take the slot's default. */
    val gestures: GestureAssignment get() = BallGestures.read { store.getString(it) }

    fun setGesture(slot: GestureSlot, action: GestureAction) {
        if (BallGestures.allowed(slot, action)) store.putString(BallGestures.storeKey(slot), action.key)
    }

    /** "Reset to defaults": every slot's key goes, so each reads its default (and follows a later change of the defaults). */
    fun resetGestures() {
        for (slot in GestureSlot.entries) store.remove(BallGestures.storeKey(slot))
    }

    /** One adjustable length in dp ("Touch and distances" in docs/design/android-floating-ball.md): the stored one made valid, or the default. */
    fun size(size: BallSize): Int = size.parse(store.getString(size.key))

    /** Stores [dp] (made valid); the default is stored as no key, so it follows a later change of the default. */
    fun setSize(size: BallSize, dp: Int) {
        val value = size.fit(dp)
        if (value == size.default) store.remove(size.key) else store.putString(size.key, value.toString())
    }

    /** The long distances of the four ways, read at each touch. */
    val longDistances: LongDistances
        get() = LongDistances(size(BallSize.LONG_LEFT), size(BallSize.LONG_RIGHT), size(BallSize.LONG_UP), size(BallSize.LONG_DOWN))

    /** "Reset to defaults" of the touch box and the distances. */
    fun resetSizes() {
        for (size in BallSize.entries) store.remove(size.key)
    }

    /**
     * The switch "Long press shows all actions" ("The long-press fan" in docs/design/android-floating-ball.md): on by default; off keeps the long press as the
     * ball's move mode. Per device like the ball's other settings (it is how this phone's ball answers this person's thumb).
     */
    var fanOnLongPress: Boolean
        get() = store.getBoolean(KEY_FAN, true)
        set(value) = store.putBoolean(KEY_FAN, value)

    /** The switch "Show gesture hints on the fan": on by default; the label of a button then also names the gesture that does the same. */
    var fanHints: Boolean
        get() = store.getBoolean(KEY_FAN_HINTS, true)
        set(value) = store.putBoolean(KEY_FAN_HINTS, value)

    /** How many times the fan has opened on this phone (counted up to [FanRules.TEACH_OPENINGS]): the first openings show every label for a moment. */
    var fanOpened: Int
        get() = store.getString(KEY_FAN_OPENED)?.toIntOrNull()?.coerceAtLeast(0) ?: 0
        set(value) = store.putString(KEY_FAN_OPENED, value.coerceIn(0, FanRules.TEACH_OPENINGS).toString())

    /** The keys of the forms (v2.231 to v2.238, removed on 2026-12-10): the one-time hints of the Wheel and the Normal form. The form itself was never stored. */
    fun dropOldKeys() {
        for (key in OLD_KEYS) store.remove(key)
    }

    companion object {
        /** The preferences file of the ball (apart from the engine's settings in "tagent"). */
        const val PREFS = "tagent_floatball"
        const val KEY_SHOW = "tagent.floatball.show"
        const val KEY_HOME = "tagent.floatball.home"
        /** The key keeps the name of the status dot it replaced (v2.236), so a person's choice survives the update. */
        const val KEY_STATUS_EDGE = "tagent.floatball.statusDot"

        /** The fan of the long press: its two switches (booleans, on when absent) and how many times it opened (whole number in text). */
        const val KEY_FAN = "tagent.floatball.fan"
        const val KEY_FAN_HINTS = "tagent.floatball.fanHints"
        const val KEY_FAN_OPENED = "tagent.floatball.fanOpened"

        /** The keys of the three parts of the status (VPN, notifications, skipping ads): booleans, on when absent. */
        const val KEY_STATUS_VPN = "tagent.floatball.statusVpn"
        const val KEY_STATUS_NOTIFY = "tagent.floatball.statusNotify"
        const val KEY_STATUS_SKIP = "tagent.floatball.statusSkip"

        fun statusKey(part: BallPart): String = when (part) {
            BallPart.VPN -> KEY_STATUS_VPN
            BallPart.NOTIFICATIONS -> KEY_STATUS_NOTIFY
            BallPart.SKIP_ADS -> KEY_STATUS_SKIP
        }

        val OLD_KEYS = listOf("tagent.floatball.hinted", "tagent.floatball.hintedNormal")
    }
}
