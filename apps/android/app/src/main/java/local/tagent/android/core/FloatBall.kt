package local.tagent.android.core

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sign

// The floating ball of the app ("Floating ball" in docs/design/android-floating-ball.md): the pure rules, no android.* import, so the unit tests
// (FloatBallTest.kt) run them. FloatBallService.kt draws the ball, feeds it the touches and carries out what these rules decide.
// Points and sizes are in screen pixels unless a name says dp; times are in milliseconds.

/** The two forms of the ball, switched by a double tap: Normal (sideways: select and capture) and Wheel (sideways: the mouse); [BallTool]. */
enum class BallForm {
    NORMAL, WHEEL;

    /** The word the page's `TAMouse.receive` takes. */
    val word: String get() = name.lowercase()
}

object BallForms {
    /** The next form of a double tap: Normal ↔ Wheel, everywhere. */
    fun next(form: BallForm): BallForm = if (form == BallForm.NORMAL) BallForm.WHEEL else BallForm.NORMAL
}

/** What a touch on the ball means. The service acts on each one ([BallTouch]). */
sealed class BallAction {
    /** One tap, told once the time for a second tap ran out (it does nothing; told so a second touch is not taken for a double tap). */
    object Tap : BallAction()

    /** Two taps: the next form. */
    object DoubleTap : BallAction()

    /** Held still: the ball can now be moved anywhere ([Move], [Drop]). */
    object LongPress : BallAction()

    /** The finger of the move mode is at (x, y). */
    data class Move(val x: Float, val y: Float) : BallAction()

    /** The finger of the move mode was lifted at (x, y): the new home. `cancelled`: the system took the touch away, the old home stays. */
    data class Drop(val x: Float, val y: Float, val cancelled: Boolean) : BallAction()

    /** The first travel was up or down: a drag starts at (x, y), the place of the touch (Normal: the ball follows it; Wheel: the wheel scrolls). */
    data class DragStart(val x: Float, val y: Float) : BallAction()

    /** The drag moved by (dx, dy) since the last [Drag] or [DragStart]. */
    data class Drag(val dx: Float, val dy: Float) : BallAction()

    /** The drag ended with the finger's speed (px per second, down and right positive). `cancelled`: the system took the touch away. */
    data class DragEnd(val vx: Float, val vy: Float, val cancelled: Boolean) : BallAction()

    /** Normal form: a drag mostly upward of at least [BallTouch.Config.swipe] px, told at the lift (recent apps). */
    object SwipeUp : BallAction()

    /** Normal form: a drag mostly downward (the notification shade). */
    object SwipeDown : BallAction()

    /** The first [BallTouch.Config.axis] px went more sideways than up or down: the form's tool comes out of the ball ([BallTool]); (x, y) is the place of the touch. */
    data class MouseStart(val x: Float, val y: Float) : BallAction()

    /** The mouse's finger is at (x, y) at time `t`. */
    data class MouseMove(val x: Float, val y: Float, val t: Long) : BallAction()

    /** The mouse's finger was lifted at (x, y) at time `t`; `cancelled`: the system took the touch away. */
    data class MouseEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : BallAction()
}

/**
 * The gestures of one finger on the ball, as a state machine over the touch events and a clock. The caller feeds [down], [move], [up] and [cancel]
 * with the event times, and calls [tick] at [deadline] (a Handler), so the timers (the double tap, the long press) are decided here and tested
 * without a device.
 *
 * - A tap (up within the slop, before the long press) waits [Config.doubleTapMs] for a second one: two are [BallAction.DoubleTap], one is
 *   [BallAction.Tap] after the wait. When the second touch turns into something else (a drag, a long press), the first tap is told at once and the
 *   second touch goes on as its own gesture.
 * - Held still for [Config.longPressMs] is [BallAction.LongPress], then [BallAction.Move] and [BallAction.Drop].
 * - Both forms, as the page's mouse handle (`handleAxis` in scripts/h5-shell/mouse-ball-model.mjs): the long press stops once the finger moved more
 *   than [Config.holdSlop] px; the first [Config.axis] px decide, and the answer is kept until the lift: at least as much up or down as sideways is
 *   a drag ([BallAction.DragStart], [BallAction.Drag], [BallAction.DragEnd]: the Normal form's swipe, the Wheel form's scroll), more sideways (either
 *   way: the ball's home can be anywhere) comes out of the ball ([BallAction.MouseStart], [BallAction.MouseMove], [BallAction.MouseEnd]: the tool
 *   of the form, [BallTool]). A drag that starts vertical and turns sideways stays a drag.
 * - Normal form: a mostly vertical drag of at least [Config.swipe] px also ends in [BallAction.SwipeUp] or [BallAction.SwipeDown].
 */
class BallTouch(private val config: Config) {
    data class Config(
        /** px a finger may move and still be a tap. */
        val slop: Float,
        /** px of a swipe (Normal form). */
        val swipe: Float,
        /** px of travel that decide the axis of a drag ([MouseRules.AXIS_SLOP] dp), in both forms. */
        val axis: Float = slop,
        /** px a finger may move and still be a long press ([MouseRules.HOLD_SLOP] dp). */
        val holdSlop: Float = slop,
        val doubleTapMs: Long = DOUBLE_TAP_MS,
        val longPressMs: Long = LONG_PRESS_MS,
    )

    private enum class Phase { IDLE, DOWN, DRAG, MOUSE, MOVING }

    private var phase = Phase.IDLE
    private var form = BallForm.NORMAL
    private var fromX = 0f
    private var fromY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var downAt = 0L
    /** The finger has not moved past the long press's slop yet. */
    private var still = true
    /** A first tap waits for a second one until this time (null: none waits). */
    private var tapWaitsUntil: Long? = null
    /** This touch is the second one of a possible double tap. */
    private var second = false
    private val speed = Speed()

    /** When [tick] must be called next, or null when no timer runs. */
    fun deadline(): Long? = when (phase) {
        Phase.DOWN -> if (still) downAt + config.longPressMs else null
        Phase.IDLE -> tapWaitsUntil
        else -> null
    }

    /** A finger touched the ball, which shows [touchForm]. A touch while one is open (a lost lift) ends the old one first. */
    fun down(x: Float, y: Float, t: Long, touchForm: BallForm): List<BallAction> {
        val out = mutableListOf<BallAction>()
        if (phase != Phase.IDLE) out += cancel(t)
        val waiting = tapWaitsUntil
        second = waiting != null && t <= waiting
        if (waiting != null && !second) out += BallAction.Tap
        tapWaitsUntil = null
        form = touchForm
        phase = Phase.DOWN
        still = true
        fromX = x; fromY = y; lastX = x; lastY = y
        downAt = t
        speed.reset(x, y, t)
        return out
    }

    fun move(x: Float, y: Float, t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        speed.add(x, y, t)
        when (phase) {
            Phase.DOWN -> {
                // Both forms: the first [Config.axis] px decide; past the hold slop the long press stops counting.
                val travel = hypot(x - fromX, y - fromY)
                if (travel > config.holdSlop) still = false // it slides: no move of the ball
                if (travel >= config.axis) {
                    out += firstTapIfWaiting()
                    if (abs(x - fromX) > abs(y - fromY)) {
                        phase = Phase.MOUSE
                        out += BallAction.MouseStart(fromX, fromY)
                        out += BallAction.MouseMove(x, y, t)
                    } else {
                        phase = Phase.DRAG
                        out += BallAction.DragStart(fromX, fromY)
                        out += BallAction.Drag(x - fromX, y - fromY)
                    }
                    lastX = x; lastY = y
                }
            }
            Phase.DRAG -> {
                out += BallAction.Drag(x - lastX, y - lastY)
                lastX = x; lastY = y
            }
            Phase.MOUSE -> {
                out += BallAction.MouseMove(x, y, t)
                lastX = x; lastY = y
            }
            Phase.MOVING -> {
                out += BallAction.Move(x, y)
                lastX = x; lastY = y
            }
            Phase.IDLE -> Unit
        }
        return out
    }

    fun up(x: Float, y: Float, t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        speed.add(x, y, t)
        when (phase) {
            Phase.DOWN -> {
                // A short touch: a tap when it stayed within the slop (a touch that went further but not to the axis decision does nothing).
                if (hypot(x - fromX, y - fromY) <= config.slop) {
                    if (second) out += BallAction.DoubleTap else tapWaitsUntil = t + config.doubleTapMs
                } else {
                    out += firstTapIfWaiting()
                }
            }
            Phase.DRAG -> {
                if (x != lastX || y != lastY) out += BallAction.Drag(x - lastX, y - lastY)
                val (vx, vy) = speed.velocity()
                out += BallAction.DragEnd(vx, vy, cancelled = false)
                val dx = x - fromX
                val dy = y - fromY
                if (form == BallForm.NORMAL && abs(dy) >= config.swipe && abs(dy) > abs(dx)) {
                    out += if (dy < 0) BallAction.SwipeUp else BallAction.SwipeDown
                }
            }
            Phase.MOUSE -> out += BallAction.MouseEnd(x, y, t, cancelled = false)
            Phase.MOVING -> out += BallAction.Drop(x, y, cancelled = false)
            Phase.IDLE -> Unit
        }
        phase = Phase.IDLE
        second = false
        return out
    }

    /** The system took the touch away (ACTION_CANCEL): what is open ends without a swipe, a tap or a click. */
    fun cancel(t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        when (phase) {
            Phase.DRAG -> out += BallAction.DragEnd(0f, 0f, cancelled = true)
            Phase.MOUSE -> out += BallAction.MouseEnd(lastX, lastY, t, cancelled = true)
            Phase.MOVING -> out += BallAction.Drop(lastX, lastY, cancelled = true)
            else -> Unit
        }
        phase = Phase.IDLE
        second = false
        tapWaitsUntil = null
        return out
    }

    /** The clock: a long press, or the end of the wait for a second tap. */
    fun tick(t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        when (phase) {
            Phase.DOWN -> {
                if (still && t - downAt >= config.longPressMs) {
                    out += firstTapIfWaiting()
                    phase = Phase.MOVING
                    out += BallAction.LongPress
                    out += BallAction.Move(lastX, lastY)
                }
            }
            Phase.IDLE -> {
                val waiting = tapWaitsUntil
                if (waiting != null && t >= waiting) {
                    tapWaitsUntil = null
                    out += BallAction.Tap
                }
            }
            else -> Unit
        }
        return out
    }

    // The second touch of a possible double tap became something else: the first was a single tap.
    private fun firstTapIfWaiting(): List<BallAction> {
        if (!second) return emptyList()
        second = false
        return listOf(BallAction.Tap)
    }

    companion object {
        const val DOUBLE_TAP_MS = 250L
        const val LONG_PRESS_MS = 500L
        const val SLOP_DP = 8f
        const val SWIPE_DP = 32f
    }
}

/** The finger's speed from its last [WINDOW_MS] of samples, in px per second. */
class Speed {
    private val samples = ArrayDeque<Triple<Float, Float, Long>>()

    fun reset(x: Float, y: Float, t: Long) {
        samples.clear()
        samples.addLast(Triple(x, y, t))
    }

    fun add(x: Float, y: Float, t: Long) {
        samples.addLast(Triple(x, y, t))
        while (samples.size > 2 && t - samples.first().third > WINDOW_MS) samples.removeFirst()
    }

    /** (vx, vy); (0, 0) when the samples span no time or the finger rested before the lift. */
    fun velocity(): Pair<Float, Float> {
        if (samples.size < 2) return 0f to 0f
        val first = samples.first()
        val last = samples.last()
        val dt = last.third - first.third
        if (dt <= 0 || dt > WINDOW_MS * 2) return 0f to 0f
        return (last.first - first.first) * 1000f / dt to (last.second - first.second) * 1000f / dt
    }

    companion object {
        const val WINDOW_MS = 100L
    }
}

/**
 * The wheel of the Wheel form: a drag on the ball scrolls by [gain] times the finger's travel (down: later content, as a mouse wheel rolled toward
 * the person), and a flick goes on by itself, slowing down exponentially ([tauMs]) until it is slower than [stopSpeed]. Distances are content
 * pixels, positive toward later content.
 */
class WheelModel(
    val gain: Float = GAIN,
    private val tauMs: Float = TAU_MS,
    /** px per second of content below which a release does not fling and a fling stops. */
    private val stopSpeed: Float,
    /** px per second of content a release must reach to fling. */
    private val flingSpeed: Float,
    /** the fastest a fling starts, px per second of content. */
    private val maxSpeed: Float,
) {
    /** The content speed of the fling, px per second; 0 when it is not moving. */
    var speed = 0f
        private set

    val moving: Boolean get() = speed != 0f

    /** The content distance of a finger move of `dy` px on the ball. */
    fun drag(dy: Float): Float = dy * gain

    /** The finger was lifted at `vy` px per second: a fling when it is fast enough. True when it flings. */
    fun release(vy: Float): Boolean {
        val v = vy * gain
        speed = if (abs(v) >= flingSpeed) sign(v) * min(abs(v), maxSpeed) else 0f
        return moving
    }

    fun stop() {
        speed = 0f
    }

    /** The content distance of the next `dtMs` of the fling (exact for the exponential slow-down, so the frame rate does not matter). */
    fun step(dtMs: Float): Float {
        if (!moving || dtMs <= 0f) return 0f
        val decay = exp(-dtMs / tauMs)
        val distance = speed * tauMs / 1000f * (1f - decay)
        speed *= decay
        if (abs(speed) < stopSpeed) speed = 0f
        return distance
    }

    companion object {
        const val GAIN = 3f
        const val TAU_MS = 325f
        const val STOP_DP_S = 30f
        const val FLING_DP_S = 900f
        const val MAX_DP_S = 9000f
        const val DETENT_DP = 20f
    }
}

/** The detents of the wheel: one tick for every [spacing] px of content scrolled, either way. */
class Detents(private val spacing: Float) {
    private var travel = 0f

    /** Adds a distance; returns how many detents it crossed. A turn of direction starts counting again. */
    fun add(distance: Float): Int {
        if (spacing <= 0f || distance == 0f) return 0
        if (travel != 0f && sign(travel) != sign(distance)) travel = 0f
        travel += distance
        val ticks = (abs(travel) / spacing).toInt()
        if (ticks > 0) travel -= sign(travel) * ticks * spacing
        return ticks
    }

    fun reset() {
        travel = 0f
    }
}

/** One step of an injected drag along a [SwipeLane]: the finger goes to [y]; [consumed] px of content were moved; [ends]: the lane is used up. */
data class LaneStep(val y: Float, val consumed: Float, val ends: Boolean)

/**
 * Where the Wheel form drags another app's content (an accessibility gesture, a finger the system draws): a vertical lane at [x] in the window in
 * front, kept [MARGIN] of its height away from its top and bottom. Content toward later (a positive distance) moves the finger up, so a stroke starts
 * low; when the finger reaches the end of the lane the stroke ends (held still, then lifted, so the app does not fling) and the rest goes into a new
 * stroke.
 */
class SwipeLane(val x: Float, top: Float, bottom: Float) {
    val high = top + (bottom - top) * MARGIN
    val low = bottom - (bottom - top) * MARGIN

    /** Too short a lane (a tiny window, a keyboard over most of it): no gesture. */
    fun usable(minimum: Float): Boolean = low - high >= minimum

    /** Where a stroke for this distance starts. */
    fun start(distance: Float): Float = if (distance >= 0f) low else high

    fun step(y: Float, distance: Float): LaneStep {
        val target = y - distance
        val y2 = target.coerceIn(high, low)
        return LaneStep(y2, y - y2, ends = y2 != target)
    }

    companion object {
        const val MARGIN = 0.2f

        /** The lane's x for a window from `left` to `right`: its middle, moved aside when the ball (at `ballX`, `ballSize` wide) is in the way. */
        fun laneX(left: Float, right: Float, ballX: Float, ballSize: Float): Float {
            val middle = (left + right) / 2f
            if (abs(middle - ballX) >= ballSize) return middle
            val aside = if (ballX >= middle) middle - ballSize * 1.5f else middle + ballSize * 1.5f
            return aside.coerceIn(left + 1f, max(left + 1f, right - 1f))
        }
    }
}

/**
 * The Wheel form's badge ("Look" in docs/design/android-floating-ball.md): a plain primary-blue disc with no mark, its centre on the ball's edge at the
 * top left, inside a thin ring that separates it from the ball. It tells the Wheel form at a glance; it is told from the status dot ([BallDot], top
 * right, green, amber or red) by its place and its colour. Sizes in dp, from the ball's centre.
 */
object BallBadge {
    const val DIAMETER_DP = 10f
    const val RING_DP = 1.5f
    const val ANGLE_DEG = 135.0

    /** How long the badge scales in when the ball becomes the wheel (none with the system's animations off). */
    const val SCALE_IN_MS = 120L

    /** The badge's centre from the ball's centre, for a ball of [ballDp] (left and up are negative). */
    fun centre(ballDp: Float): Pair<Float, Float> {
        val r = ballDp / 2f
        val a = Math.toRadians(ANGLE_DEG)
        return (r * Math.cos(a)).toFloat() to (-r * Math.sin(a)).toFloat()
    }

    /** Its outer radius, the ring included. */
    val outerRadius: Float get() = DIAMETER_DP / 2f + RING_DP

    /** How far it reaches from the ball's centre to the left and to the top (its ring included). */
    fun reach(ballDp: Float): Pair<Float, Float> {
        val (x, y) = centre(ballDp)
        return (-x + outerRadius) to (-y + outerRadius)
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
        val DEFAULT = BallHome(1f, 0.62f)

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

// ---- Out of the ball: the sideways drag of either form ("The mouse" in docs/design/android-floating-ball.md) ----

/**
 * The page's mouse ball numbers ("Mouse ball" in docs/design/page-terminal-mouse-ball.md, `scripts/h5-shell/mouse-ball-model.mjs`), in dp: the page's
 * CSS px are dp at the default zoom. test/android-app.test.js fails when a number here differs from the page's, so the two cannot drift.
 */
object MouseRules {
    /** dp a finger on the ball travels before its axis is decided (scroll or mouse); the page's AXIS_SLOP. */
    const val AXIS_SLOP = 10f
    /** dp a finger may move and still be a long press that moves the ball; the page's HOLD_SLOP. */
    const val HOLD_SLOP = 6f
    /** dp of travel sideways at which the ball lets go and is the mouse; a lift before springs back; the page's DETACH. */
    const val DETACH = 40f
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

/** The geometry of the mouse in screen px, for a screen of [density] px per dp (the page's `stretchProgress`, `cursorOffset`, `cursorFor`). */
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

    /** How far the ball is out (0 to 1): the travel from the touch at `fromX` in the sideways `direction` (-1 left, 1 right) over [MouseRules.DETACH]. */
    fun stretchProgress(fromX: Float, x: Float, direction: Int): Float = ((x - fromX) * direction / (MouseRules.DETACH * density)).coerceIn(0f, 1f)

    /** The ball's centre for the finger at (x, y): under the finger, kept inside [area] (the page's `ballFor` without a grab). */
    fun ballFor(x: Float, y: Float, area: Area): Pair<Float, Float> = x.coerceIn(area.left, area.right) to y.coerceIn(area.top, area.bottom)

    /** The cursor's distance from the ball's centre: [MouseRules.OFFSET] left and up, by [edgeOffset] before the right and bottom edges of [area]. */
    fun cursorOffset(ballX: Float, ballY: Float, area: Area): Pair<Float, Float> =
        edgeOffset(area.right - ballX, area.width) to edgeOffset(area.bottom - ballY, area.height)

    /** The cursor (the centre of its plus) for the ball at (ballX, ballY), kept inside [bounds] (the screen, or the terminal after a press there). */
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

/** Who gets the button, decided at the press by the form's tool and, for the mouse, by where the cursor is ("The forms" in docs/design/android-floating-ball.md). */
enum class MouseTarget {
    /** The mouse (Wheel form) with the cursor inside T-Agent's terminal, and the page took the press: it selects, or sends the mouse to the program. */
    TERMINAL,

    /** The mouse (Wheel form) anywhere else: a simulated pointer, a tap or a drag injected at the lift ([PointerTrail]). No node is read. */
    POINTER,

    /** The select-and-capture tool (Normal form), everywhere, T-Agent's terminal included: a press in place locks the element, a drag is a region (core/BallShot.kt). */
    SELECT;

    companion object {
        /** Whether the cursor is inside [box], the terminal's box on the screen while T-Agent shows one in front (null: none). */
        fun inside(cursorX: Float, cursorY: Float, box: Area?): Boolean =
            box != null && cursorX >= box.left && cursorX < box.right && cursorY >= box.top && cursorY < box.bottom

        /** The target of a press: the tool decides; the mouse's press goes to the page only inside its terminal and only when the page took it. */
        fun at(tool: BallTool, insideTerminal: Boolean, pageTook: Boolean): MouseTarget = when (tool) {
            BallTool.SELECT -> SELECT
            BallTool.MOUSE -> if (insideTerminal && pageTook) TERMINAL else POINTER
        }
    }
}

/** A box the page reports in whole CSS px of its viewport ("x,y,width,height"): the visible terminal, for the mouse's target. */
data class TerminalBox(val x: Int, val y: Int, val width: Int, val height: Int) {
    companion object {
        const val MAX = 20000
        private val FORM = Regex("^(\\d{1,5}),(\\d{1,5}),(\\d{1,5}),(\\d{1,5})$")

        /** "x,y,width,height"; null for anything else, an empty box or a side over [MAX]. */
        fun parse(body: String): TerminalBox? {
            val match = FORM.matchEntire(body) ?: return null
            val (x, y, width, height) = match.destructured.toList().map { it.toInt() }
            if (width < 1 || height < 1 || x > MAX || y > MAX || width > MAX || height > MAX) return null
            return TerminalBox(x, y, width, height)
        }
    }
}

/** Where the page's web view is on the screen: its top left corner in screen px and the px of one CSS px (the density; the app's page has no zoom). */
data class PageFrame(val left: Float, val top: Float, val scale: Float) {
    /** A screen point in the page's CSS px; null when the frame is not usable. */
    fun toPage(x: Float, y: Float): Pair<Float, Float>? {
        if (!(scale > 0f) || !scale.isFinite()) return null
        return (x - left) / scale to (y - top) / scale
    }

    /** The page's box on the screen. */
    fun toScreen(box: TerminalBox): Area =
        Area(left + box.x * scale, top + box.y * scale, left + (box.x + box.width) * scale, top + (box.y + box.height) * scale)
}

/**
 * The page may hand the app the text of a copy only right after the person lifted the finger of a mouse gesture in the terminal: once, within
 * [WINDOW_MS] (the page copies at once; a program's own copy comes within the page's GESTURE_WINDOW_MS, 1500 ms), and at most [MAX_CHARS].
 */
class CopyGate {
    private var openedAt: Long? = null

    fun open(t: Long) {
        openedAt = t
    }

    fun close() {
        openedAt = null
    }

    /** Takes the one copy the last lift allows; false when there is none, it is too late or the text is empty or too long. */
    fun take(t: Long, text: String): Boolean {
        val at = openedAt ?: return false
        if (t < at || t - at > WINDOW_MS || text.isEmpty() || text.length > MAX_CHARS) return false
        openedAt = null
        return true
    }

    companion object {
        const val WINDOW_MS = 2000L
        const val MAX_CHARS = 65536
    }
}

/** The phases of the pointer the page gets while the button is down in its terminal. */
enum class MousePhase(val word: String) { DOWN("down"), MOVE("move"), UP("up"), CANCEL("cancel") }

/**
 * The scripts the app runs in its own page (WebView.evaluateJavascript), the app's half of the bridge ("The bridge" in
 * docs/design/android-floating-ball.md). Each calls `window.TAMouse.receive` with an object made here from enums, a boolean and finite numbers
 * only: nothing from outside the app is ever put into a script.
 */
object BallScript {
    /** The largest scroll of one call, in CSS px. */
    const val MAX_SCROLL = 5000f

    /** The largest coordinate of a pointer, in CSS px either way. */
    const val MAX_COORD = 20000f

    fun state(on: Boolean, form: BallForm): String = call("{\"type\":\"state\",\"on\":$on,\"form\":\"${form.word}\"}")

    /** A scroll of the terminal by `dp` CSS px (positive: later lines); null for a distance that is not a finite number or rounds to 0. */
    fun scroll(dp: Float): String? {
        if (!dp.isFinite()) return null
        val value = (dp.coerceIn(-MAX_SCROLL, MAX_SCROLL) * 100f).roundToInt() / 100f
        if (value == 0f) return null
        return call("{\"type\":\"scroll\",\"dp\":$value}")
    }

    /** The cursor at (x, y) CSS px of the page with the button down, moving, lifted or cancelled; null for a point that is not finite. */
    fun mouse(phase: MousePhase, x: Float, y: Float): String? {
        if (!x.isFinite() || !y.isFinite()) return null
        return call("{\"type\":\"mouse\",\"phase\":\"${phase.word}\",\"x\":${coord(x)},\"y\":${coord(y)}}")
    }

    /** Asks the page to take the picture of "Send to T-Agent" by its id (ShotHandoff.ID only; null for anything else). */
    fun shot(id: String): String? = if (ShotHandoff.ID.matches(id)) call("{\"type\":\"shot\",\"id\":\"$id\"}") else null

    private fun coord(value: Float): Float = (value.coerceIn(-MAX_COORD, MAX_COORD) * 10f).roundToInt() / 10f

    private fun call(json: String): String = "window.TAMouse&&window.TAMouse.receive($json)"
}

/**
 * The ball's settings on this phone: whether it shows, its home, whether each form's hint was shown and whether it shows the status dot.
 * Kept per device on purpose ("One experience on every device and engine" in AGENTS.md): the accessibility service that draws it is turned on in this phone's
 * Android settings, and the home is a place on this screen, under this person's thumb; another phone has another screen and its own switch. The status
 * dot reports this phone's own connection and VPN, so whether to show it is about this phone too.
 */
class FloatBallSettings(private val store: KeyValueStore) {
    var show: Boolean
        get() = store.getBoolean(KEY_SHOW, true)
        set(value) = store.putBoolean(KEY_SHOW, value)

    var home: BallHome
        get() = BallHome.parse(store.getString(KEY_HOME))
        set(value) = store.putString(KEY_HOME, value.encode())

    /** The one-time hint of the Wheel form ("Drag to scroll, slide sideways for the mouse") was shown on this phone. */
    var hinted: Boolean
        get() = store.getBoolean(KEY_HINTED, false)
        set(value) = store.putBoolean(KEY_HINTED, value)

    /** The one-time hint of the Normal form ("Swipe up or down, slide sideways to select and capture") was shown on this phone. */
    var normalHinted: Boolean
        get() = store.getBoolean(KEY_NORMAL_HINTED, false)
        set(value) = store.putBoolean(KEY_NORMAL_HINTED, value)

    /** The switch "Status dot" ("Status dot" in docs/design/android-floating-ball.md): on by default. */
    var statusDot: Boolean
        get() = store.getBoolean(KEY_STATUS_DOT, true)
        set(value) = store.putBoolean(KEY_STATUS_DOT, value)

    companion object {
        /** The preferences file of the ball (apart from the engine's settings in "tagent"). */
        const val PREFS = "tagent_floatball"
        const val KEY_SHOW = "tagent.floatball.show"
        const val KEY_HOME = "tagent.floatball.home"
        const val KEY_HINTED = "tagent.floatball.hinted"
        const val KEY_NORMAL_HINTED = "tagent.floatball.hintedNormal"
        const val KEY_STATUS_DOT = "tagent.floatball.statusDot"
    }
}
