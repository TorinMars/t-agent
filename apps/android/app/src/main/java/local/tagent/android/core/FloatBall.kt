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

/** The three forms of the ball, switched by a double tap: Normal, Wheel and (only while the app shows a terminal) Mouse. */
enum class BallForm {
    NORMAL, WHEEL, MOUSE;

    /** The word the page's `TAMouse.receive` takes. */
    val word: String get() = name.lowercase()
}

object BallForms {
    /** The next form of a double tap: Normal → Wheel → Mouse → Normal; without a terminal in T-Agent the cycle skips Mouse. */
    fun next(form: BallForm, mouseAvailable: Boolean): BallForm = when (form) {
        BallForm.NORMAL -> BallForm.WHEEL
        BallForm.WHEEL -> if (mouseAvailable) BallForm.MOUSE else BallForm.NORMAL
        BallForm.MOUSE -> BallForm.NORMAL
    }

    /** The form after the terminal went away or came: Mouse without a terminal falls back to Normal; nothing else changes. */
    fun settle(form: BallForm, mouseAvailable: Boolean): BallForm = if (form == BallForm.MOUSE && !mouseAvailable) BallForm.NORMAL else form
}

/** What a touch on the ball means. The service acts on each one ([BallTouch]). */
sealed class BallAction {
    /** One tap, told once the time for a second tap ran out (a click in the Mouse form). */
    object Tap : BallAction()

    /** Two taps: the next form. */
    object DoubleTap : BallAction()

    /** Held still: the ball can now be moved anywhere ([Move], [Drop]). Not in the Mouse form, where holding is the mouse button. */
    object LongPress : BallAction()

    /** The finger of the move mode is at (x, y). */
    data class Move(val x: Float, val y: Float) : BallAction()

    /** The finger of the move mode was lifted at (x, y): the new home. `cancelled`: the system took the touch away, the old home stays. */
    data class Drop(val x: Float, val y: Float, val cancelled: Boolean) : BallAction()

    /** Mouse form: held still for [BallTouch.Config.holdMs]: the mouse button goes down. */
    object ButtonDown : BallAction()

    /** Mouse form: the held ball was let go (or the touch was cancelled): the button goes up. */
    object ButtonUp : BallAction()

    /** The finger left the slop: a drag starts at (x, y), the place of the touch. */
    data class DragStart(val x: Float, val y: Float) : BallAction()

    /** The drag moved by (dx, dy) since the last [Drag] or [DragStart]. */
    data class Drag(val dx: Float, val dy: Float) : BallAction()

    /** The drag ended with the finger's speed (px per second, down and right positive). `cancelled`: the system took the touch away. */
    data class DragEnd(val vx: Float, val vy: Float, val cancelled: Boolean) : BallAction()

    /** Normal form: a drag mostly upward of at least [BallTouch.Config.swipe] px, told at the lift (recent apps). */
    object SwipeUp : BallAction()

    /** Normal form: a drag mostly downward (the notification shade). */
    object SwipeDown : BallAction()
}

/**
 * The gestures of one finger on the ball, as a state machine over the touch events and a clock. The caller feeds [down], [move], [up] and [cancel]
 * with the event times, and calls [tick] at [deadline] (a Handler), so the timers (the double tap, the long press, the hold of the Mouse form) are
 * decided here and tested without a device.
 *
 * - A tap (up within the slop, before the hold or long press) waits [Config.doubleTapMs] for a second one: two are [BallAction.DoubleTap], one is
 *   [BallAction.Tap] after the wait. When the second touch turns into something else (a drag, a hold), the first tap is told at once and the second
 *   touch goes on as its own gesture.
 * - Normal and Wheel forms: held still for [Config.longPressMs] is [BallAction.LongPress], then [BallAction.Move] and [BallAction.Drop].
 * - Mouse form: held still for [Config.holdMs] is [BallAction.ButtonDown] until the lift ([BallAction.ButtonUp]); moving the held finger changes nothing.
 * - A finger that leaves the slop is a drag ([BallAction.DragStart], [BallAction.Drag], [BallAction.DragEnd]); in the Normal form a mostly vertical
 *   drag of at least [Config.swipe] px also ends in [BallAction.SwipeUp] or [BallAction.SwipeDown].
 */
class BallTouch(private val config: Config) {
    data class Config(
        /** px a finger may move and still be a tap or a hold. */
        val slop: Float,
        /** px of a swipe (Normal form). */
        val swipe: Float,
        val doubleTapMs: Long = DOUBLE_TAP_MS,
        val longPressMs: Long = LONG_PRESS_MS,
        val holdMs: Long = HOLD_MS,
    )

    private enum class Phase { IDLE, DOWN, DRAG, HELD, MOVING }

    private var phase = Phase.IDLE
    private var form = BallForm.NORMAL
    private var fromX = 0f
    private var fromY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var downAt = 0L
    /** A first tap waits for a second one until this time (null: none waits). */
    private var tapWaitsUntil: Long? = null
    /** This touch is the second one of a possible double tap. */
    private var second = false
    private val speed = Speed()

    /** When [tick] must be called next, or null when no timer runs. */
    fun deadline(): Long? = when (phase) {
        Phase.DOWN -> downAt + if (form == BallForm.MOUSE) config.holdMs else config.longPressMs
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
                if (hypot(x - fromX, y - fromY) > config.slop) {
                    out += firstTapIfWaiting()
                    phase = Phase.DRAG
                    out += BallAction.DragStart(fromX, fromY)
                    out += BallAction.Drag(x - fromX, y - fromY)
                    lastX = x; lastY = y
                }
            }
            Phase.DRAG -> {
                out += BallAction.Drag(x - lastX, y - lastY)
                lastX = x; lastY = y
            }
            Phase.MOVING -> {
                out += BallAction.Move(x, y)
                lastX = x; lastY = y
            }
            else -> Unit
        }
        return out
    }

    fun up(x: Float, y: Float, t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        speed.add(x, y, t)
        when (phase) {
            Phase.DOWN -> {
                // A short touch within the slop: a tap (the timers would have changed the phase otherwise).
                if (second) {
                    out += BallAction.DoubleTap
                } else {
                    tapWaitsUntil = t + config.doubleTapMs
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
            Phase.HELD -> out += BallAction.ButtonUp
            Phase.MOVING -> out += BallAction.Drop(x, y, cancelled = false)
            Phase.IDLE -> Unit
        }
        phase = Phase.IDLE
        second = false
        return out
    }

    /** The system took the touch away (ACTION_CANCEL): what is open ends without a swipe or a tap. */
    fun cancel(t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        when (phase) {
            Phase.DRAG -> out += BallAction.DragEnd(0f, 0f, cancelled = true)
            Phase.HELD -> out += BallAction.ButtonUp
            Phase.MOVING -> out += BallAction.Drop(lastX, lastY, cancelled = true)
            else -> Unit
        }
        phase = Phase.IDLE
        second = false
        tapWaitsUntil = null
        return out
    }

    /** The clock: a hold, a long press, or the end of the wait for a second tap. */
    fun tick(t: Long): List<BallAction> {
        val out = mutableListOf<BallAction>()
        when (phase) {
            Phase.DOWN -> {
                if (form == BallForm.MOUSE && t - downAt >= config.holdMs) {
                    out += firstTapIfWaiting()
                    phase = Phase.HELD
                    out += BallAction.ButtonDown
                } else if (form != BallForm.MOUSE && t - downAt >= config.longPressMs) {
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
        const val HOLD_MS = 300L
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

/** The mouse button of the Mouse form, as the page takes it. */
enum class BallButton(val word: String) { DOWN("down"), UP("up"), CLICK("click") }

/**
 * The scripts the app runs in its own page (WebView.evaluateJavascript), the app's half of the bridge ("The bridge" in
 * docs/design/android-floating-ball.md). Each calls `window.TAMouse.receive` with an object made here from enums, a boolean and a finite number
 * only: nothing from outside the app is ever put into a script.
 */
object BallScript {
    /** The largest scroll of one call, in CSS px. */
    const val MAX_SCROLL = 5000f

    fun state(on: Boolean, form: BallForm): String = call("{\"type\":\"state\",\"on\":$on,\"form\":\"${form.word}\"}")

    fun button(button: BallButton): String = call("{\"type\":\"button\",\"action\":\"${button.word}\"}")

    /** A scroll of the terminal by `dp` CSS px (positive: later lines); null for a distance that is not a finite number or rounds to 0. */
    fun scroll(dp: Float): String? {
        if (!dp.isFinite()) return null
        val value = (dp.coerceIn(-MAX_SCROLL, MAX_SCROLL) * 100f).roundToInt() / 100f
        if (value == 0f) return null
        return call("{\"type\":\"scroll\",\"dp\":$value}")
    }

    private fun call(json: String): String = "window.TAMouse&&window.TAMouse.receive($json)"
}

/**
 * The ball's settings on this phone: whether it shows and its home. Kept per device on purpose ("One experience on every device and engine" in
 * AGENTS.md): the accessibility service that draws it is turned on in this phone's Android settings, and the home is a place on this screen, under
 * this person's thumb; another phone has another screen and its own switch.
 */
class FloatBallSettings(private val store: KeyValueStore) {
    var show: Boolean
        get() = store.getBoolean(KEY_SHOW, true)
        set(value) = store.putBoolean(KEY_SHOW, value)

    var home: BallHome
        get() = BallHome.parse(store.getString(KEY_HOME))
        set(value) = store.putString(KEY_HOME, value.encode())

    companion object {
        /** The preferences file of the ball (apart from the engine's settings in "tagent"). */
        const val PREFS = "tagent_floatball"
        const val KEY_SHOW = "tagent.floatball.show"
        const val KEY_HOME = "tagent.floatball.home"
    }
}
