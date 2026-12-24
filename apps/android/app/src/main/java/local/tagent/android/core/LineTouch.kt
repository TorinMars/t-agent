package local.tagent.android.core

import kotlin.math.hypot
import kotlin.math.max

// The pull from the line ("The pull from the line (rules)" in docs/design/android-floating-ball.md): the pure rules, no android.* import, so the unit tests
// (LineTouchTest.kt) run them. The service feeds [LineTouch] the touches and the clock and carries out what the events say; the look of the lens is drawn
// from [LineEvent.PullMove] and [LineTouch.ringProgress]. Points and sizes are in screen pixels unless a name says dp; times are in milliseconds.

/** The vibration a stage asks for. The rules decide it (the service only plays it): a tick at a threshold, a click for the ball, a heavy click for a pick-up. */
enum class Haptic { NONE, TICK, CLICK, HEAVY_CLICK }

/**
 * How far a pull from the line has come, by the distance from where the finger touched. In order: [NONE] (a lift does nothing, no lens), [EARLY] (the
 * lens is out, no action yet), [ARMED] (a lift runs the short slot), [LONG] (a lift runs the long slot), [RING] (the pull-out is counting, the ring fills; a
 * lift still runs the long slot), [BALL] (the ball is out: the finger belongs to the select tool).
 */
enum class PullStage { NONE, EARLY, ARMED, LONG, RING, BALL }

/** The numbers of the pull, in dp, each with its reason. The first stage and the 10 dp cancel circle are [MouseRules.AXIS_SLOP], the long press's are [MouseRules]'s. */
object PullRules {
    /** From here the lens is out (the page's and the old swipe's 10 dp: a lift inside it does nothing). */
    const val EARLY_DP = MouseRules.AXIS_SLOP

    /** From here a lift runs the short slot: a small slide of the thumb by mistake is not an action (the user's decision of 2026-12-13; it was 10 dp). */
    const val ARMED_DP = 24f

    /** Going back under a stage's distance stays in the stage until this much under it, so a finger on a threshold does not flicker (back under 16 dp from ARMED is NONE). */
    const val BACK_DP = 8f

    /** ms a first tap waits for a second one (the double tap). */
    const val DOUBLE_TAP_MS = 250L

    /** ms a finger stays still (within [MouseRules.HOLD_SLOP]) before the long press opens the fan or starts Place the line. */
    const val LONG_PRESS_MS = 500L

    /** dp a finger may move and still be a tap. */
    const val SLOP_DP = 8f

    /** The pull-out's least distance: far enough that an ordinary long pull (72 dp) is never mistaken for it. */
    const val PULL_OUT_DP = 120f

    /** The pull-out is at least this far beyond the long distance, so a person with a long distance above 88 dp still has a long stage before the ring. */
    const val PULL_OUT_OVER_LONG_DP = 32f

    /** ms the finger stays beyond the pull-out distance before the ball comes out: a flick past it is never the tool ([SwipeRules.HOLD_MS], the old hold). */
    const val RING_MS = SwipeRules.HOLD_MS

    /** The pull-out distance, in dp, for a long distance of [longDp]: `max(120, long + 32)`. */
    fun pullOutDp(longDp: Int): Float = max(PULL_OUT_DP, longDp + PULL_OUT_OVER_LONG_DP)

    /**
     * The pull-out distance, in px, of a way with [room] px between the touch and the screen's edge in that way and [longDp] chosen; null where the way has
     * no room for it: the finger needs the distance plus [SwipeRules.EDGE_SPARE_DP] before the glass ends (the rule [SwipeRules.longAt] uses for the long
     * distance). Sideways from a line always has the room; up and down near the top or bottom do not.
     */
    fun pullOutAt(room: Float, density: Float, longDp: Int): Float? {
        val distance = pullOutDp(longDp) * density
        return if (room - SwipeRules.EDGE_SPARE_DP * density >= distance) distance else null
    }

    /** The slot a lift in [region] at the short stage runs. */
    fun shortSlot(region: Region): GestureSlot = when (region) {
        Region.LEFT, Region.RIGHT -> GestureSlot.SIDE_SHORT
        Region.UP -> GestureSlot.UP_SHORT
        Region.DOWN -> GestureSlot.DOWN_SHORT
    }

    /** The slot a lift in [region] at the long stage runs. */
    fun longSlot(region: Region): GestureSlot = shortSlot(region).pair!!
}

/**
 * What one touch of the line needs from the assignment and the screen ([of]): the [Recognition], the long distances ([reach], px, null where the way has
 * one action only), the pull-out distances ([pullOut], px, null where the way has no pull-out stage: the hold is None, or no room), which slots do
 * something ([used]: for the ticks), the usable [area] and the [dock] the line rests at (for Place), and whether the long press opens the [fan].
 */
data class LinePlan(
    val recognition: Recognition,
    val reach: Reach,
    val pullOut: Reach,
    val used: Set<GestureSlot>,
    val area: Area,
    val dock: LineEdge,
    val fan: Boolean = false,
) {
    fun longAt(region: Region): Float? = when (region) {
        Region.LEFT -> reach.left
        Region.RIGHT -> reach.right
        Region.UP -> reach.up
        Region.DOWN -> reach.down
    }

    fun pullOutAt(region: Region): Float? = when (region) {
        Region.LEFT -> pullOut.left
        Region.RIGHT -> pullOut.right
        Region.UP -> pullOut.up
        Region.DOWN -> pullOut.down
    }

    /** Something happens in [region]: its short or long slot is not None. A region that does nothing has no ticks. */
    fun active(region: Region): Boolean = PullRules.shortSlot(region) in used || PullRules.longSlot(region) in used

    companion object {
        /**
         * The plan of a touch at (x, y) on [area] at [density] px per dp: [SwipeRules.reach] makes the long distances ([distances]: sideways serves left and
         * right) and [PullRules.pullOutAt] the pull-out distances (none at all with the hold None; none for a way without room).
         */
        fun of(assignment: GestureAssignment, x: Float, y: Float, area: Area, density: Float, distances: PullDistances, dock: LineEdge, fan: Boolean = false): LinePlan {
            val recognition = BallGestures.recognition(assignment)
            val reach = SwipeRules.reach(recognition, x, y, area, density, distances)
            fun out(way: Region): Float? =
                if (recognition.holdTool) PullRules.pullOutAt(SwipeRules.roomAt(way, x, y, area), density, distances.of(way)) else null
            return LinePlan(
                recognition = recognition,
                reach = reach,
                pullOut = Reach(left = out(Region.LEFT), right = out(Region.RIGHT), up = out(Region.UP), down = out(Region.DOWN)),
                used = GestureSlot.entries.filter { assignment[it] != GestureAction.NONE }.toSet(),
                area = area,
                dock = dock,
                fan = fan,
            )
        }
    }
}

/** What a touch on the line means. The service acts on each one ([LineTouch]); which action a slot runs is the assignment's ([GestureAssignment]). */
sealed class LineEvent {
    /** A slot of a tap fired: [GestureSlot.TAP] or [GestureSlot.DOUBLE_TAP]; (x, y) is where the finger of that tap went down. */
    data class Tapped(val slot: GestureSlot, val x: Float, val y: Float) : LineEvent()

    /** Held still: the fan of all actions opens ([LinePlan.fan]) with the finger at (x, y); the touch goes on as [FanMove] and [FanEnd], or [LineTouch.fanToTool] / [LineTouch.fanToPlace]. */
    data class FanOpen(val x: Float, val y: Float) : LineEvent()

    data class FanMove(val x: Float, val y: Float, val t: Long) : LineEvent()

    /** The fan's finger was lifted at (x, y); `cancelled`: the system took the touch away. */
    data class FanEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : LineEvent()

    /** "Place the line" begins: the line is picked up ([haptic]: a heavy click) at [edge] (the half of the screen the finger is in); it follows the finger's height only. */
    data class PlaceStart(val edge: LineEdge, val haptic: Haptic = Haptic.HEAVY_CLICK) : LineEvent()

    /** The finger of Place is at (x, y): the line is at [edge] and at the finger's height; [haptic] is a tick when the half of the screen changed. */
    data class PlaceMove(val x: Float, val y: Float, val edge: LineEdge, val haptic: Haptic) : LineEvent()

    /** The finger of Place was lifted at (x, y): the line is dropped at [edge] ([LinePlace.dropped] makes the home); `cancelled`: the system took the touch away, the old home stays. */
    data class PlaceDrop(val x: Float, val y: Float, val edge: LineEdge, val cancelled: Boolean) : LineEvent()

    /** The finger left the 10 dp cancel circle: a pull begins (the lens comes out). */
    object PullStart : LineEvent()

    /**
     * The finger is (dx, dy) from where it touched, [pullDp] dp away (radially), in [region] (null inside the cancel circle) and at [stage]; [slot] is what a
     * lift now would run (null: nothing). The look of the lens follows these.
     */
    data class PullMove(val dx: Float, val dy: Float, val region: Region?, val stage: PullStage, val pullDp: Float, val slot: GestureSlot?) : LineEvent()

    /**
     * The stage or the slot changed (a threshold crossed either way, a border crossed that changes the slot): [haptic] is the vibration to play. [stage]
     * [PullStage.BALL] comes with the click and is followed by [ToolStart].
     */
    data class StageChanged(val stage: PullStage, val slot: GestureSlot?, val region: Region?, val haptic: Haptic) : LineEvent()

    /** The pull ended: [slot] runs (null: nothing). `cancelled`: the system took the touch away, nothing runs. */
    data class PullEnd(val slot: GestureSlot?, val cancelled: Boolean) : LineEvent()

    /** The ball is out: the select tool starts with the finger at (x, y) ([GestureSlot.HOLD]); the same touch goes on as [ToolMove] and [ToolEnd]. */
    data class ToolStart(val x: Float, val y: Float) : LineEvent()

    data class ToolMove(val x: Float, val y: Float, val t: Long) : LineEvent()

    /** The tool's finger was lifted at (x, y); `cancelled`: the system took the touch away. After the ball is out there is no cancel by returning: a lift ends the tool. */
    data class ToolEnd(val x: Float, val y: Float, val t: Long, val cancelled: Boolean) : LineEvent()
}

/**
 * The gestures of one finger on the line, as a state machine over the touch events and a clock, driven by the service: the caller feeds [down] (with the
 * [LinePlan] of this touch), [move], [up] and [cancel] with the event times, and calls [tick] at [deadline] (a Handler). Time is injected, points are raw
 * screen points (the window of the line changes size under the finger, the points do not).
 *
 * - A finger that travels [Config.axis] px from where it touched starts a pull ([LineEvent.PullStart]). The stage is decided by the radial distance r from
 *   the touch ([PullStage]): [Config.axis] EARLY, [Config.armed] ARMED, the region's long distance LONG, the pull-out distance RING; each going back is
 *   [Config.back] under its distance. The region (sideways, up, down; [SwipeRules.regionAt], with its hysteresis) only chooses the slot pair.
 * - Pulling on past the pull-out distance and staying [Config.ringMs] is the ball: [LineEvent.ToolStart], then tool moves and a [LineEvent.ToolEnd] (only
 *   when the hold does something and the way has room, [LinePlan.pullOut]). A lift during the ring runs the long slot.
 * - Held still for [Config.longPressMs] (within [Config.holdSlop]) is the fan ([LinePlan.fan]) or "Place the line"; [fanToTool] and [fanToPlace] hand an open
 *   fan's touch over.
 * - A tap and a double tap as the ball had them: nothing when neither does something; at once when the double tap does nothing; else it waits for a second one.
 *   A tap that passes to the window below is told only while no finger is on the line: a waiting one that a new touch overtakes is dropped.
 */
class LineTouch(private val config: Config) {
    /** [density] px per dp; every distance is made from [PullRules] and [MouseRules] by it. The times are [PullRules]'. */
    data class Config(
        val density: Float = 1f,
        val doubleTapMs: Long = PullRules.DOUBLE_TAP_MS,
        val longPressMs: Long = PullRules.LONG_PRESS_MS,
        val ringMs: Long = PullRules.RING_MS,
    ) {
        /** px a finger may move and still be a tap. */
        val slop: Float get() = PullRules.SLOP_DP * density

        /** px of travel that start a pull, and the circle inside which a lift does nothing. */
        val axis: Float get() = PullRules.EARLY_DP * density

        /** px a finger may move and still be a long press. */
        val holdSlop: Float get() = MouseRules.HOLD_SLOP * density

        /** px of the armed distance. */
        val armed: Float get() = PullRules.ARMED_DP * density

        /** px a stage is held on the way back. */
        val back: Float get() = PullRules.BACK_DP * density
    }

    private enum class Phase { IDLE, DOWN, PULL, TOOL, PLACE, FAN }

    private var phase = Phase.IDLE
    private var plan = LinePlan.of(GestureAssignment.DEFAULT, 0f, 0f, Area(0f, 0f, 1f, 1f), 1f, PullDistances.DEFAULT, LineEdge.LEFT)
    private var region: Region? = null
    private var stage = PullStage.NONE
    private var slot: GestureSlot? = null

    /** The pull went back under the armed distance after being armed: the lens is gone and does not come back as EARLY, only by arming again. */
    private var cancelled = false
    private var ringSince: Long? = null
    private var placeEdge = LineEdge.LEFT
    private var fromX = 0f
    private var fromY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var downAt = 0L
    private var still = true
    private var tapWaitsUntil: Long? = null
    private var waitingTapFires = false
    private var waitingTapPasses = false
    private var waitingX = 0f
    private var waitingY = 0f
    private var second = false

    /** The stage now (NONE when no pull runs). */
    val currentStage: PullStage get() = if (phase == Phase.PULL || phase == Phase.TOOL) stage else PullStage.NONE

    /** How full the ring is (0 to 1) at time [t]: 0 outside [PullStage.RING], 1 once the ball is out. */
    fun ringProgress(t: Long): Float = when {
        phase == Phase.TOOL && stage == PullStage.BALL -> 1f
        phase == Phase.PULL && stage == PullStage.RING -> ringSince?.let { ((t - it).toFloat() / config.ringMs).coerceIn(0f, 1f) } ?: 0f
        else -> 0f
    }

    /** When [tick] must be called next, or null when no timer runs. */
    fun deadline(): Long? = when (phase) {
        Phase.DOWN -> if (still) downAt + config.longPressMs else null
        Phase.PULL -> if (stage == PullStage.RING) ringSince?.let { it + config.ringMs } else null
        Phase.IDLE -> tapWaitsUntil?.takeIf { waitingTapFires }
        else -> null
    }

    /** A finger touched the line at (x, y), anywhere in its box; [touchPlan] is this touch's. A touch while one is open (a lost lift) ends the old one first. */
    fun down(x: Float, y: Float, t: Long, touchPlan: LinePlan): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        if (phase != Phase.IDLE) out += cancel(t)
        val waiting = tapWaitsUntil
        second = waiting != null && t <= waiting
        if (waiting != null && !second) out += waitingTapDuringTouch()
        tapWaitsUntil = null
        plan = touchPlan
        phase = Phase.DOWN
        still = true
        fromX = x; fromY = y; lastX = x; lastY = y
        region = null
        stage = PullStage.NONE
        slot = null
        cancelled = false
        ringSince = null
        downAt = t
        return out
    }

    fun move(x: Float, y: Float, t: Long): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        when (phase) {
            Phase.DOWN -> {
                val travel = hypot(x - fromX, y - fromY)
                if (travel > config.holdSlop) still = false
                if (travel >= config.axis) {
                    out += firstTapIfWaiting()
                    phase = Phase.PULL
                    out += LineEvent.PullStart
                    out += pullMove(x, y, t)
                }
            }
            Phase.PULL -> out += pullMove(x, y, t)
            Phase.TOOL -> out += LineEvent.ToolMove(x, y, t)
            Phase.PLACE -> out += placeMove(x, y)
            Phase.FAN -> out += LineEvent.FanMove(x, y, t)
            Phase.IDLE -> Unit
        }
        if (phase != Phase.IDLE) { lastX = x; lastY = y }
        return out
    }

    fun up(x: Float, y: Float, t: Long): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        when (phase) {
            Phase.DOWN -> if (hypot(x - fromX, y - fromY) <= config.slop) out += tap(t) else out += firstTapIfWaiting()
            // A lift exactly at the ring's end: the tick decides first (the caller ticks at the deadline before this event comes), so the lift is the tool.
            Phase.PULL -> out += LineEvent.PullEnd(evaluate(x, y, t).slot, cancelled = false)
            Phase.TOOL -> out += LineEvent.ToolEnd(x, y, t, cancelled = false)
            Phase.PLACE -> out += LineEvent.PlaceDrop(x, y, LinePlace.edgeAt(x, plan.area, placeEdge), cancelled = false)
            Phase.FAN -> out += LineEvent.FanEnd(x, y, t, cancelled = false)
            Phase.IDLE -> Unit
        }
        phase = Phase.IDLE
        second = false
        return out
    }

    /** The system took the touch away (ACTION_CANCEL): what is open ends without running anything. */
    fun cancel(t: Long): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        when (phase) {
            Phase.PULL -> out += LineEvent.PullEnd(null, cancelled = true)
            Phase.TOOL -> out += LineEvent.ToolEnd(lastX, lastY, t, cancelled = true)
            Phase.PLACE -> out += LineEvent.PlaceDrop(lastX, lastY, placeEdge, cancelled = true)
            Phase.FAN -> out += LineEvent.FanEnd(lastX, lastY, t, cancelled = true)
            else -> Unit
        }
        phase = Phase.IDLE
        second = false
        tapWaitsUntil = null
        return out
    }

    /** The clock: the long press, the end of the ring, or the end of the wait for a second tap. */
    fun tick(t: Long): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        when (phase) {
            Phase.DOWN -> if (still && t - downAt >= config.longPressMs) {
                out += firstTapIfWaiting()
                if (plan.fan) {
                    phase = Phase.FAN
                    out += LineEvent.FanOpen(lastX, lastY)
                } else {
                    out += startPlace()
                }
            }
            Phase.PULL -> if (stage == PullStage.RING && ringSince?.let { t - it >= config.ringMs } == true) {
                stage = PullStage.BALL
                slot = GestureSlot.HOLD
                ringSince = null
                phase = Phase.TOOL
                out += LineEvent.StageChanged(PullStage.BALL, GestureSlot.HOLD, region, Haptic.CLICK)
                out += LineEvent.ToolStart(lastX, lastY)
                out += LineEvent.ToolMove(lastX, lastY, t)
            }
            Phase.IDLE -> {
                val waiting = tapWaitsUntil
                if (waiting != null && t >= waiting) {
                    tapWaitsUntil = null
                    if (waitingTapFires) out += LineEvent.Tapped(GestureSlot.TAP, waitingX, waitingY)
                }
            }
            else -> Unit
        }
        return out
    }

    /** The open fan's stay-down button "Select and capture" was chosen: the same touch is the select tool from here. Nothing when no fan is open. */
    fun fanToTool(t: Long): List<LineEvent> {
        if (phase != Phase.FAN) return emptyList()
        phase = Phase.TOOL
        return listOf(LineEvent.ToolStart(lastX, lastY), LineEvent.ToolMove(lastX, lastY, t))
    }

    /** The open fan's stay-down button "Place the line" was chosen: the same touch is Place from here ([LineEvent.PlaceStart], then the moves and the drop). Nothing when no fan is open. */
    fun fanToPlace(): List<LineEvent> {
        if (phase != Phase.FAN) return emptyList()
        return startPlace()
    }

    private fun startPlace(): List<LineEvent> {
        phase = Phase.PLACE
        placeEdge = LinePlace.edgeAt(lastX, plan.area, plan.dock)
        return listOf(LineEvent.PlaceStart(placeEdge), LineEvent.PlaceMove(lastX, lastY, placeEdge, Haptic.NONE))
    }

    private fun placeMove(x: Float, y: Float): LineEvent {
        val edge = LinePlace.edgeAt(x, plan.area, placeEdge)
        val haptic = if (edge != placeEdge) Haptic.TICK else Haptic.NONE
        placeEdge = edge
        return LineEvent.PlaceMove(x, y, edge, haptic)
    }

    private fun tap(t: Long): List<LineEvent> {
        val r = plan.recognition
        return when {
            second -> listOf(LineEvent.Tapped(GestureSlot.DOUBLE_TAP, fromX, fromY))
            !r.tapsMatter -> emptyList()
            !r.tapWaits -> listOf(LineEvent.Tapped(GestureSlot.TAP, fromX, fromY))
            else -> {
                tapWaitsUntil = t + config.doubleTapMs
                waitingTapFires = r.tapFires
                waitingTapPasses = r.tapPasses
                waitingX = fromX
                waitingY = fromY
                emptyList()
            }
        }
    }

    // The second touch of a possible double tap became something else: the first was a single tap.
    private fun firstTapIfWaiting(): List<LineEvent> {
        if (!second) return emptyList()
        second = false
        return waitingTapDuringTouch()
    }

    // The waiting tap, told while another finger is already on the line: not one that passes to the window below (performing it would end this touch).
    private fun waitingTapDuringTouch(): List<LineEvent> =
        if (waitingTapFires && !waitingTapPasses) listOf(LineEvent.Tapped(GestureSlot.TAP, waitingX, waitingY)) else emptyList()

    /** Where the pull stands at (x, y) and time t, from the state now (the region and stage it is in, with their hysteresis); nothing is changed. */
    private data class Pull(
        val region: Region?, val stage: PullStage, val slot: GestureSlot?, val cancelled: Boolean, val ringSince: Long?, val dx: Float, val dy: Float, val r: Float,
    )

    private fun evaluate(x: Float, y: Float, t: Long): Pull {
        val dx = x - fromX
        val dy = y - fromY
        val r = hypot(dx, dy)
        if (r < config.axis) return Pull(null, PullStage.NONE, null, false, null, dx, dy, r) // the cancel circle: the region and a cancelled pull start again
        val now = SwipeRules.regionAt(dx, dy, region)
        val long = plan.longAt(now)
        val out = plan.pullOutAt(now)
        // The stages this region has, in order: no EARLY again after a cancelled pull, no LONG where short and long are one action, no RING without room or a hold.
        val seq = buildList {
            add(PullStage.NONE)
            if (!cancelled) add(PullStage.EARLY)
            add(PullStage.ARMED)
            if (long != null) add(PullStage.LONG)
            if (out != null) add(PullStage.RING)
        }
        fun up(s: PullStage): Float = when (s) {
            PullStage.EARLY -> config.axis
            PullStage.ARMED -> config.armed
            PullStage.LONG -> long!!
            PullStage.RING -> out!!
            else -> 0f
        }
        var index = seq.indexOfLast { it <= stage.coerceAtMost(PullStage.RING) }
        var cancelledNow = cancelled
        while (index + 1 < seq.size && r >= up(seq[index + 1])) index++
        while (index > 0 && seq[index] != PullStage.EARLY && r < up(seq[index]) - config.back) {
            if (seq[index] == PullStage.ARMED) {
                cancelledNow = true // back under 16 dp from ARMED: NONE again, the lens shrinks away and does not come back until it is armed again
                index = 0
            } else {
                index--
            }
        }
        val next = seq[index.coerceAtMost(seq.size - 1)]
        val nextSlot = when (next) {
            PullStage.ARMED -> PullRules.shortSlot(now)
            PullStage.LONG -> PullRules.longSlot(now)
            PullStage.RING -> if (long != null) PullRules.longSlot(now) else PullRules.shortSlot(now)
            else -> null
        }
        val since = if (next == PullStage.RING) (if (stage == PullStage.RING) ringSince else t) else null
        return Pull(now, next, nextSlot, cancelledNow, since, dx, dy, r)
    }

    private fun pullMove(x: Float, y: Float, t: Long): List<LineEvent> {
        val out = mutableListOf<LineEvent>()
        val before = stage
        val beforeSlot = slot
        val beforeRegion = region
        val now = evaluate(x, y, t)
        region = now.region
        stage = now.stage
        slot = now.slot
        cancelled = now.cancelled
        ringSince = now.ringSince
        if (stage != before || slot != beforeSlot) {
            out += LineEvent.StageChanged(stage, slot, region, haptic(before, beforeRegion, beforeSlot, stage, now.region, slot))
        }
        out += LineEvent.PullMove(now.dx, now.dy, now.region, now.stage, now.r / config.density, now.slot)
        return out
    }

    /**
     * The vibration of a move from stage [from] to [to]: a tick when a threshold with a tick (ARMED, and LONG where a region has one) lies between the two,
     * up or down, and something happens in one of the two regions; the same tick when the finger crosses a border and the slot changes with it. None for
     * the ring (its start and its undoing) and for a region that does nothing; the ball's click is [tick]'s.
     */
    private fun haptic(from: PullStage, fromRegion: Region?, fromSlot: GestureSlot?, to: PullStage, toRegion: Region?, toSlot: GestureSlot?): Haptic {
        val regions = listOfNotNull(fromRegion, toRegion)
        if (regions.none { plan.active(it) }) return Haptic.NONE
        if (from == to) return if (fromSlot != null && toSlot != null && fromSlot != toSlot) Haptic.TICK else Haptic.NONE
        val low = minOf(from, to)
        val high = maxOf(from, to)
        val hasLong = regions.any { plan.longAt(it) != null }
        val armed = PullStage.ARMED > low && PullStage.ARMED <= high
        val long = hasLong && PullStage.LONG > low && PullStage.LONG <= high
        return if (armed || long) Haptic.TICK else Haptic.NONE
    }
}
