package local.tagent.android.core

import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToLong

// The floating ball's two tools and the Wheel form's pointer ("The forms" and "The pointer outside the terminal" in
// docs/design/android-floating-ball.md): pure rules, no android.* import, tested by BallPointerTest.kt. FloatBallService.kt feeds them the cursor
// and a clock and injects what they plan (dispatchGesture); points are screen px, times milliseconds.

/** What a sideways drag out of the ball becomes. The form decides, not the place (the user, 2026-12-10). */
enum class BallTool {
    /** Normal form: the select-and-capture tool everywhere, T-Agent's terminal included (hover, lock, card, region screenshot; core/BallShot.kt). */
    SELECT,

    /** Wheel form: the mouse. On T-Agent's terminal the page gets the pointer; anywhere else a tap or a drag is injected at the cursor. */
    MOUSE;

    /** Only the select tool reads the screen's elements (the accessibility nodes) or captures the screen; the mouse reads and captures nothing. */
    val readsScreen: Boolean get() = this == SELECT

    companion object {
        fun of(form: BallForm): BallTool = if (form == BallForm.NORMAL) SELECT else MOUSE
    }
}

/** A point of the cursor's path while the button is down, at time [t]. */
data class TrailPoint(val x: Float, val y: Float, val t: Long)

/** One injected stroke of a drag: the finger goes along [points] (screen px) in [durationMs], continuing the one before. */
data class PointerSegment(val points: List<TrailPoint>, val durationMs: Long)

/** What the lift of the Wheel form's pointer injects. */
sealed class PointerPlan {
    /** A tap at (x, y): a finger down and up there, [PointerRules.TAP_MS] long. */
    data class Tap(val x: Float, val y: Float) : PointerPlan()

    /** A drag along the recorded path, with its own timing: one stroke per segment, chained (StrokeDescription.continueStroke). */
    data class Drag(val segments: List<PointerSegment>) : PointerPlan() {
        val durationMs: Long get() = segments.sumOf { it.durationMs }
    }
}

/** The numbers of the pointer. */
object PointerRules {
    /** How long an injected tap holds the finger down (well under any app's long press). */
    const val TAP_MS = 60L

    /** A drag is played in no less and no more than this (a longer path is played faster, a very short one slower, its shape kept). */
    const val DRAG_MIN_MS = 80L
    const val DRAG_MAX_MS = 5000L

    /** The recorded path is simplified to at most this many points before it is played. */
    const val MAX_POINTS = 64

    /** How far (dp) a simplified path may stray from the recorded one, measured at the same moment (time kept as well as shape). */
    const val SIMPLIFY_DP = 1.5f

    /** A new point of the recording needs this much travel (dp) from the last one; the trail keeps at most [MAX_RECORDED] points. */
    const val STEP_DP = 0.5f
    const val MAX_RECORDED = 2000

    /** An injected stroke lasts at least this long (several points share one stroke), so a drag is a bounded number of dispatches. */
    const val SEGMENT_MIN_MS = 40L

    /** After the lift, the injection waits this long, so the person's own touch has surely ended (Android cancels an injected gesture under a real finger). */
    const val AFTER_LIFT_MS = 50L

    /**
     * The path simplified by Douglas-Peucker with the synchronous distance (each point against where the shorter path is at the same moment), so
     * both the shape and the timing stay within [tolerance] px; the tolerance grows until at most [maxPoints] are left. The first and last point
     * always stay.
     */
    fun simplify(points: List<TrailPoint>, tolerance: Float, maxPoints: Int = MAX_POINTS): List<TrailPoint> {
        if (points.size <= 2) return points
        var tol = max(tolerance, 0.01f)
        while (true) {
            val keep = BooleanArray(points.size)
            keep[0] = true
            keep[points.size - 1] = true
            mark(points, 0, points.size - 1, tol, keep)
            val out = points.filterIndexed { i, _ -> keep[i] }
            if (out.size <= max(2, maxPoints)) return out
            tol *= 2f
        }
    }

    private fun mark(points: List<TrailPoint>, from: Int, to: Int, tol: Float, keep: BooleanArray) {
        // An explicit stack instead of recursion: a long recording must not run out of stack.
        val stack = ArrayDeque<Pair<Int, Int>>()
        stack.addLast(from to to)
        while (stack.isNotEmpty()) {
            val (a, b) = stack.removeLast()
            if (b - a < 2) continue
            var worst = -1f
            var at = -1
            for (i in a + 1 until b) {
                val d = synchronousDistance(points[a], points[b], points[i])
                if (d > worst) {
                    worst = d
                    at = i
                }
            }
            if (worst > tol && at > 0) {
                keep[at] = true
                stack.addLast(a to at)
                stack.addLast(at to b)
            }
        }
    }

    /** The distance from [p] to where a finger going straight from [a] to [b] at a steady speed is at [p]'s time. */
    fun synchronousDistance(a: TrailPoint, b: TrailPoint, p: TrailPoint): Float {
        val span = b.t - a.t
        val f = if (span > 0) ((p.t - a.t).toFloat() / span).coerceIn(0f, 1f) else 0f
        return hypot(p.x - (a.x + (b.x - a.x) * f), p.y - (a.y + (b.y - a.y) * f))
    }

    /**
     * The times from the first point (0) on, scaled so the whole path lasts between [minMs] and [maxMs]: a path within the range keeps its own
     * timing. Never decreasing.
     */
    fun retime(points: List<TrailPoint>, minMs: Long = DRAG_MIN_MS, maxMs: Long = DRAG_MAX_MS): List<TrailPoint> {
        if (points.isEmpty()) return points
        val start = points.first().t
        val span = points.last().t - start
        val target = span.coerceIn(minMs, maxMs)
        var last = 0L
        return points.mapIndexed { i, p ->
            val t = if (span > 0) ((p.t - start).toDouble() * target / span).roundToLong()
            else if (points.size > 1) target * i / (points.size - 1) else 0L
            last = max(last, t.coerceIn(0L, target))
            p.copy(t = last)
        }
    }

    /** Groups a retimed path into strokes of at least [minMs] each (the last may be shorter), every stroke at least 1 ms long. */
    fun segments(points: List<TrailPoint>, minMs: Long = SEGMENT_MIN_MS): List<PointerSegment> {
        if (points.size < 2) return emptyList()
        val out = mutableListOf<PointerSegment>()
        var s = 0
        while (s < points.size - 1) {
            var e = s + 1
            while (e < points.size - 1 && points[e].t - points[s].t < minMs) e++
            out += PointerSegment(points.subList(s, e + 1).toList(), max(1L, points[e].t - points[s].t))
            s = e
        }
        return out
    }
}

/**
 * The Wheel form's pointer outside T-Agent's terminal, from the press to the lift: it records the cursor's path while the button is down (drawn as a
 * trail) and plans what the lift injects. A lift with the cursor never more than [slop] px from the press point is a tap there; otherwise a drag along
 * the path ([PointerRules]). A lift before the press, or a cancel, plans nothing.
 */
class PointerTrail(density: Float) {
    private val slop = MouseRules.DWELL_SLOP * density
    private val step = PointerRules.STEP_DP * density
    private val tolerance = PointerRules.SIMPLIFY_DP * density
    private val recorded = ArrayList<TrailPoint>()

    /** The button is down (between [press] and [lift] or [cancel]). */
    var pressed = false
        private set

    /** The cursor went more than the slop away from the press point: the lift is a drag. */
    var dragged = false
        private set

    /** The recorded path (for the trail), the press point first. */
    val points: List<TrailPoint> get() = recorded

    fun press(x: Float, y: Float, t: Long) {
        recorded.clear()
        recorded += TrailPoint(x, y, t)
        pressed = true
        dragged = false
    }

    /** The cursor at (x, y) at time [t]; true when the trail changed (so it is drawn again). */
    fun move(x: Float, y: Float, t: Long): Boolean {
        if (!pressed) return false
        val first = recorded.first()
        if (!dragged && hypot(x - first.x, y - first.y) > slop) dragged = true
        val last = recorded.last()
        if (t < last.t || hypot(x - last.x, y - last.y) < step) return false
        if (recorded.size >= PointerRules.MAX_RECORDED) recorded[recorded.size - 1] = TrailPoint(x, y, t) else recorded += TrailPoint(x, y, t)
        return true
    }

    /** The lift at (x, y) at time [t]: what to inject, or null when the button was not down. */
    fun lift(x: Float, y: Float, t: Long): PointerPlan? {
        if (!pressed) return null
        move(x, y, t)
        pressed = false
        val first = recorded.first()
        if (!dragged) return PointerPlan.Tap(first.x, first.y)
        // The lift's moment ends the path even when the cursor rested before it (the rest is part of the drag: no fling at the end).
        val path = ArrayList(recorded)
        val last = path.last()
        if (t > last.t) path += TrailPoint(last.x, last.y, t)
        if (path.size == 1) path += TrailPoint(x, y, t)
        val plan = PointerRules.segments(PointerRules.retime(PointerRules.simplify(path, tolerance)))
        return if (plan.isEmpty()) null else PointerPlan.Drag(plan)
    }

    fun cancel() {
        pressed = false
        dragged = false
        recorded.clear()
    }
}
