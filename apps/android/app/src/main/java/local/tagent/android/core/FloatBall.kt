package local.tagent.android.core

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

// The floating ball of the app ("Floating ball" in docs/design/android-floating-ball.md): the pure rules, no android.* import, so the unit tests
// (FloatBallTest.kt) run them. FloatBallService.kt draws the ball, feeds it the touches and carries out what these rules decide.
// Points and sizes are in screen pixels unless a name says dp; times are in milliseconds.

/** The two lanes of a drag on the ball, decided by its first [BallTouch.Config.axis] px and kept until the lift. */
enum class Lane { SIDE, VERTICAL }

/** What a touch on the ball means. The service acts on each one ([BallTouch]); which action a slot runs is the assignment's ([GestureAssignment]). */
sealed class BallEvent {
    /** A slot of a tap fired: [GestureSlot.TAP] or [GestureSlot.DOUBLE_TAP]. */
    data class Tapped(val slot: GestureSlot) : BallEvent()

    /** Held still: the ball can now be moved anywhere ([Move], [Drop]). */
    object LongPress : BallEvent()

    /** The finger of the move mode is at (x, y). */
    data class Move(val x: Float, val y: Float) : BallEvent()

    /** The finger of the move mode was lifted at (x, y): the new home. `cancelled`: the system took the touch away, the old home stays. */
    data class Drop(val x: Float, val y: Float, val cancelled: Boolean) : BallEvent()

    /** The first travel chose [lane]: the ball leaves its home along it. */
    data class SwipeStart(val lane: Lane) : BallEvent()

    /** The finger is (dx, dy) from where it touched, along the lane (the other axis is 0); [slot]: what a lift now would run (null: nothing, back home). */
    data class SwipeMove(val dx: Float, val dy: Float, val slot: GestureSlot?) : BallEvent()

    /** The swipe ended: [slot] runs (null: nothing). `cancelled`: the system took the touch away, nothing runs. */
    data class SwipeEnd(val slot: GestureSlot?, val cancelled: Boolean) : BallEvent()

    /** A sideways pull held [Config.holdMs] after its lane was chosen: the hold's tool comes out with the finger at (x, y) ([GestureSlot.HOLD]). */
    data class ToolStart(val x: Float, val y: Float) : BallEvent()

    /** The tool's finger is at (x, y) at time `t`. */
    data class ToolMove(val x: Float, val y: Float, val t: Long) : BallEvent()

    /** The tool's finger was lifted at (x, y) at time `t`; `cancelled`: the system took the touch away. */
    data class ToolEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : BallEvent()
}

/**
 * The long thresholds of one touch, in px of travel from the touch along each way; null where that lane has one action only ([Recognition]: its short
 * and long slots hold the same action), so there is no threshold and no tick. [SwipeRules.longAt] makes them from the room the finger has.
 */
data class Reach(val left: Float?, val right: Float?, val up: Float?, val down: Float?) {
    companion object {
        val NONE = Reach(null, null, null, null)
    }
}

/** What one touch needs from the assignment and the screen: the [Recognition] and the long thresholds. */
data class TouchPlan(val recognition: Recognition, val reach: Reach)

/**
 * The swipes ("Gestures" in docs/design/android-floating-ball.md): a lift within [CANCEL_DP] of where the finger touched does nothing (the way to change
 * one's mind); further is the short slot of the lane and its way, and at the way's long threshold the long slot. The hold: a sideways pull still down
 * [HOLD_MS] after its lane was chosen is the hold's slot.
 */
object SwipeRules {
    /** dp from the touch inside which a lift does nothing: the axis decision's 10 dp (MouseRules.AXIS_SLOP). */
    const val CANCEL_DP = MouseRules.AXIS_SLOP

    /** dp of travel of a long swipe, when the way has room for it. */
    const val LONG_DP = 72f

    /** The long threshold stays this far inside the screen's edge, so a finger reaches it before the glass ends. */
    const val EDGE_SPARE_DP = 12f

    /** The shortest long threshold, so a short swipe always has room before it. */
    const val MIN_LONG_DP = 32f

    /** ms after the sideways lane was chosen: a lift before is a swipe, a finger still down is the hold. */
    const val HOLD_MS = 300L

    /** The long threshold, in px, for a way with [room] px between the finger and the screen's edge, at [density] px per dp. */
    fun longAt(room: Float, density: Float): Float =
        (room - EDGE_SPARE_DP * density).coerceIn(MIN_LONG_DP * density, LONG_DP * density)

    /** The slot a lift at (dx, dy) from the touch runs in [lane]; null inside [cancel] px. */
    fun slotAt(lane: Lane, dx: Float, dy: Float, cancel: Float, reach: Reach): GestureSlot? = when (lane) {
        Lane.SIDE -> {
            val long = if (dx < 0f) reach.left else reach.right
            when {
                abs(dx) < cancel -> null
                long != null && abs(dx) >= long -> GestureSlot.SIDE_LONG
                else -> GestureSlot.SIDE_SHORT
            }
        }
        Lane.VERTICAL -> {
            val long = if (dy < 0f) reach.up else reach.down
            val up = dy < 0f
            when {
                abs(dy) < cancel -> null
                long != null && abs(dy) >= long -> if (up) GestureSlot.UP_LONG else GestureSlot.DOWN_LONG
                else -> if (up) GestureSlot.UP_SHORT else GestureSlot.DOWN_SHORT
            }
        }
    }

    /** One light tick when the long threshold is crossed either way: the slot went from short to long or back, in the same way. */
    fun crossed(before: GestureSlot?, after: GestureSlot?): Boolean = before != null && after != null && before.pair == after
}

/**
 * The gestures of one finger on the ball, as a state machine over the touch events and a clock. The caller feeds [down] (with the [TouchPlan] of this
 * touch), [move], [up] and [cancel] with the event times, and calls [tick] at [deadline] (a Handler), so the timers (the double tap, the long press, the
 * hold) are decided here and tested without a device.
 *
 * - The first [Config.axis] px decide the lane, kept until the lift (the page's mouse handle has the same rule, `handleAxis` in
 *   scripts/h5-shell/mouse-ball-model.mjs): more sideways than up or down (either way) is [Lane.SIDE], else [Lane.VERTICAL]. A drag that starts
 *   vertical and turns sideways stays vertical. Along the lane the ball follows the finger ([BallEvent.SwipeMove], with the slot a lift would run).
 * - The lift of a swipe runs [SwipeRules.slotAt]. A sideways pull still down [Config.holdMs] after its lane was chosen is the hold
 *   ([BallEvent.ToolStart], then [BallEvent.ToolMove] and [BallEvent.ToolEnd]): only when the hold does something ([Recognition.holdTool]); else a
 *   held sideways drag stays a swipe.
 * - Held still for [Config.longPressMs] (within [Config.holdSlop]) is [BallEvent.LongPress], then [BallEvent.Move] and [BallEvent.Drop].
 * - A tap (a lift within [Config.slop], before the long press): nothing when neither tap does something; at once when the double tap does nothing;
 *   else it waits [Config.doubleTapMs] for a second one (two: the double tap; one: the tap, told at the wait's end, or at once when the second touch
 *   turns into something else). A wait for a tap that does nothing schedules no timer.
 */
class BallTouch(private val config: Config) {
    data class Config(
        /** px a finger may move and still be a tap. */
        val slop: Float,
        /** px of travel that decide the lane ([MouseRules.AXIS_SLOP] dp), and inside which a swipe does nothing ([SwipeRules.CANCEL_DP]). */
        val axis: Float = slop,
        /** px a finger may move and still be a long press ([MouseRules.HOLD_SLOP] dp). */
        val holdSlop: Float = slop,
        val doubleTapMs: Long = DOUBLE_TAP_MS,
        val longPressMs: Long = LONG_PRESS_MS,
        val holdMs: Long = SwipeRules.HOLD_MS,
    )

    private enum class Phase { IDLE, DOWN, SWIPE, TOOL, MOVING }

    private var phase = Phase.IDLE
    private var plan = TouchPlan(BallGestures.recognition(GestureAssignment.DEFAULT), Reach.NONE)
    private var lane = Lane.VERTICAL
    private var fromX = 0f
    private var fromY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var downAt = 0L
    private var laneAt = 0L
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
        Phase.SWIPE -> if (lane == Lane.SIDE && plan.recognition.holdTool) laneAt + config.holdMs else null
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
                    lane = if (abs(x - fromX) > abs(y - fromY)) Lane.SIDE else Lane.VERTICAL
                    phase = Phase.SWIPE
                    laneAt = t
                    out += BallEvent.SwipeStart(lane)
                    out += swipeMove(x, y)
                }
            }
            Phase.SWIPE -> out += swipeMove(x, y)
            Phase.TOOL -> out += BallEvent.ToolMove(x, y, t)
            Phase.MOVING -> out += BallEvent.Move(x, y)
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
                out += BallEvent.SwipeEnd(slotAt(x, y), cancelled = false)
            }
            Phase.TOOL -> out += BallEvent.ToolEnd(x, y, t, cancelled = false)
            Phase.MOVING -> out += BallEvent.Drop(x, y, cancelled = false)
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
                phase = Phase.MOVING
                out += BallEvent.LongPress
                out += BallEvent.Move(lastX, lastY)
            }
            Phase.SWIPE -> if (lane == Lane.SIDE && plan.recognition.holdTool && t - laneAt >= config.holdMs) {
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

    private fun slotAt(x: Float, y: Float): GestureSlot? =
        if (lane == Lane.SIDE) SwipeRules.slotAt(lane, x - fromX, 0f, config.axis, plan.reach) else SwipeRules.slotAt(lane, 0f, y - fromY, config.axis, plan.reach)

    private fun swipeMove(x: Float, y: Float): BallEvent =
        if (lane == Lane.SIDE) BallEvent.SwipeMove(x - fromX, 0f, slotAt(x, y)) else BallEvent.SwipeMove(0f, y - fromY, slotAt(x, y))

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
     * The centre's height with the keyboard shown: a ball that would reach into the keyboard (whose top is [keyboardTop], null when none is
     * shown) or within [margin] of it sits just above it instead; it goes back to its home when the keyboard closes. Never above the area's top.
     */
    fun aboveKeyboard(y: Float, size: Float, keyboardTop: Float?, margin: Float, area: Area): Float {
        if (keyboardTop == null) return y
        val limit = keyboardTop - margin - size / 2f
        return if (y > limit) max(limit, area.top + size / 2f) else y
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
 * The ball's settings on this phone: whether it shows, its home, whether its ring shows the status, and what each gesture does.
 * Kept per device on purpose ("One experience on every device and engine" in AGENTS.md): the accessibility service that draws it is turned on in this phone's
 * Android settings, and the home is a place on this screen, under this person's thumb; another phone has another screen and its own switch. The status
 * on the edge reports this phone's own connection and VPN, so whether to show it is about this phone too. The gestures drive this phone's system
 * (Back, Home, Recents, its shade, its lock) through this phone's accessibility service, which exists only on this phone: no other device or engine has
 * a ball to share them with, so they stay with the ball's other settings.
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

    /** What each gesture does ("Gestures" in docs/design/android-floating-ball.md): one key per slot (BallGestures.storeKey); unknown words take the slot's default. */
    val gestures: GestureAssignment get() = BallGestures.read { store.getString(it) }

    fun setGesture(slot: GestureSlot, action: GestureAction) {
        if (BallGestures.allowed(slot, action)) store.putString(BallGestures.storeKey(slot), action.key)
    }

    /** "Reset to defaults": every slot's key goes, so each reads its default (and follows a later change of the defaults). */
    fun resetGestures() {
        for (slot in GestureSlot.entries) store.remove(BallGestures.storeKey(slot))
    }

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
        val OLD_KEYS = listOf("tagent.floatball.hinted", "tagent.floatball.hintedNormal")
    }
}
