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
 * The edge the line rests at, as the drawings and the fan's geometry name it ([LineEdge.dock]); [NONE] is no edge (only the fan's geometry still has a
 * layout for a ball that is not at an edge). The top and bottom edges never make a line.
 */
enum class EdgeDock {
    NONE, LEFT, RIGHT;

    val docked: Boolean get() = this != NONE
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
