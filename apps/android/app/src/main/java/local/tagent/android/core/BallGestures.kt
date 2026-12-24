package local.tagent.android.core

// The floating ball's gestures and what each one does ("Gestures" in docs/design/android-floating-ball.md): the slots the ball recognises, the actions
// a slot can take, the defaults, the stored form, which actions this phone can do, and the recognition that follows from an assignment (so nothing
// waits for a gesture that does nothing). Pure rules, no android.* import, tested by BallGesturesTest.kt.

/** A gesture the ball recognises. The long press is not a slot: it always moves the ball. */
enum class GestureSlot(val key: String) {
    TAP("tap"),
    DOUBLE_TAP("doubleTap"),
    SIDE_SHORT("sideShort"),
    SIDE_LONG("sideLong"),
    /** The finger held in the sideways region ([SwipeRules.HOLD_MS]): only an action that needs the finger to stay down fits here. */
    HOLD("hold"),
    UP_SHORT("upShort"),
    UP_LONG("upLong"),
    DOWN_SHORT("downShort"),
    DOWN_LONG("downLong");

    /** The slot of the same region and direction at the other length (null for the taps and the hold). */
    val pair: GestureSlot?
        get() = when (this) {
            SIDE_SHORT -> SIDE_LONG
            SIDE_LONG -> SIDE_SHORT
            UP_SHORT -> UP_LONG
            UP_LONG -> UP_SHORT
            DOWN_SHORT -> DOWN_LONG
            DOWN_LONG -> DOWN_SHORT
            else -> null
        }
}

/**
 * What a slot does. `GLOBAL_ACTION_*` of AccessibilityService for the system ones; [OPEN_APP] brings T-Agent to the front or, when it is in front,
 * goes back to the app before it; [SELECT] is the select-and-capture tool (only for [GestureSlot.HOLD]); [SCREENSHOT] saves the whole screen
 * through the tool's screenshot path (the T-Agent album).
 */
enum class GestureAction(val key: String) {
    NONE("none"),

    /** A tap on the line is performed for the person at the same point on the window below ([TapPass]). The Tap slot only, and its default. */
    PASS_TAP("passTap"),
    BACK("back"),
    HOME("home"),
    RECENTS("recents"),
    NOTIFICATIONS("notifications"),
    QUICK_SETTINGS("quickSettings"),
    OPEN_APP("openApp"),
    SELECT("select"),
    SCREENSHOT("screenshot"),
    LOCK_SCREEN("lockScreen"),

    /** Opens T-Music in its own task ("Entry points" in docs/design/android-music.md). */
    OPEN_MUSIC("openMusic"),

    /** The media keys ([BallGestures.MEDIA]): to whichever app plays now (T-Music or another), as a headset's button would. */
    MEDIA_PLAY_PAUSE("mediaPlayPause"),
    MEDIA_NEXT("mediaNext"),
    MEDIA_PREVIOUS("mediaPrevious"),

    /** The panel of what was copied last, to copy an entry again ("The recent list at the floating line" in docs/design/shared-clipboard.md). */
    RECENT_CLIPBOARD("recentClipboard"),

    /** Sends this phone's clipboard to the shared clipboard (docs/design/shared-clipboard.md). A gesture's action only, not a button of the fan. */
    SEND_CLIPBOARD("sendClipboard");

    companion object {
        fun parse(key: String?): GestureAction? = entries.firstOrNull { it.key == key }
    }
}

/** Why an action cannot run on this phone; the settings say it next to the action. */
enum class Unavailable { NEEDS_ANDROID_9, NEEDS_ANDROID_11, NEEDS_SCREENSHOT_CAPABILITY, NEEDS_SHARED_CLIPBOARD }

/**
 * "Open T-Agent" ("Gestures" in docs/design/android-floating-ball.md): T-Agent not in front comes to the front; in front, the app before it comes back.
 * Nothing on the lock screen.
 */
enum class AppToggle {
    OPEN, BACK, NOTHING;

    companion object {
        fun of(inFront: Boolean, locked: Boolean): AppToggle = when {
            locked -> NOTHING
            inFront -> BACK
            else -> OPEN
        }
    }
}

/** The action of every slot. Missing slots take their default. */
class GestureAssignment(actions: Map<GestureSlot, GestureAction>) {
    private val actions: Map<GestureSlot, GestureAction> = GestureSlot.entries.associateWith { slot ->
        actions[slot]?.takeIf { BallGestures.allowed(slot, it) } ?: BallGestures.DEFAULTS.getValue(slot)
    }

    operator fun get(slot: GestureSlot): GestureAction = actions.getValue(slot)

    fun with(slot: GestureSlot, action: GestureAction): GestureAssignment = GestureAssignment(actions + (slot to action))

    override fun equals(other: Any?): Boolean = other is GestureAssignment && other.actions == actions
    override fun hashCode(): Int = actions.hashCode()
    override fun toString(): String = actions.entries.joinToString(", ") { "${it.key.key}=${it.value.key}" }

    companion object {
        val DEFAULT = GestureAssignment(BallGestures.DEFAULTS)
    }
}

/**
 * What the touch recogniser needs to know of an assignment ("Recognition follows the assignment" in the design document): a tap waits for a second one
 * only when the double tap does something; a tap is looked at only when one of the two taps does; the hold timer runs only when the hold does
 * something; a region has a long threshold (and its tick) only when its short and long slots differ.
 */
data class Recognition(
    val tapsMatter: Boolean,
    val tapWaits: Boolean,
    val tapFires: Boolean,
    val holdTool: Boolean,
    val sideSplit: Boolean,
    val upSplit: Boolean,
    val downSplit: Boolean,
    /** The tap is performed on the window below, which can only be done with no finger on the line. */
    val tapPasses: Boolean = false,
)

object BallGestures {
    /**
     * The defaults (the user, 2026-12-10, after the gesture list of another floating-ball app; the tap, 2026-12-24: "if it is a click, let it pass straight
     * through and click the real thing below").
     */
    val DEFAULTS: Map<GestureSlot, GestureAction> = mapOf(
        GestureSlot.TAP to GestureAction.PASS_TAP,
        GestureSlot.DOUBLE_TAP to GestureAction.NONE,
        GestureSlot.SIDE_SHORT to GestureAction.BACK,
        GestureSlot.SIDE_LONG to GestureAction.HOME,
        GestureSlot.HOLD to GestureAction.SELECT,
        GestureSlot.UP_SHORT to GestureAction.OPEN_APP,
        GestureSlot.UP_LONG to GestureAction.OPEN_APP,
        GestureSlot.DOWN_SHORT to GestureAction.RECENTS,
        GestureSlot.DOWN_LONG to GestureAction.NOTIFICATIONS,
    )

    /** The system's global actions the ball performs (FloatBallService maps each to its `GLOBAL_ACTION_*`; test/android-app.test.js checks the list). */
    val GLOBAL: List<GestureAction> = listOf(
        GestureAction.BACK, GestureAction.HOME, GestureAction.RECENTS, GestureAction.NOTIFICATIONS, GestureAction.QUICK_SETTINGS, GestureAction.LOCK_SCREEN,
    )

    /**
     * The media keys the ball sends (FloatBallService maps each to its `KEYCODE_MEDIA_*` through AudioManager.dispatchMediaKeyEvent; test/android-app.test.js
     * checks the list). They need no permission and no capability, and work on every Android version the app runs on.
     */
    val MEDIA: List<GestureAction> = listOf(GestureAction.MEDIA_PLAY_PAUSE, GestureAction.MEDIA_NEXT, GestureAction.MEDIA_PREVIOUS)

    /**
     * The actions offered for [slot], in the settings' order: the hold takes only None or the tool (it needs the finger to stay down); the others all but the
     * tool. Passing the tap on is the Tap slot's alone.
     */
    fun choices(slot: GestureSlot): List<GestureAction> =
        if (slot == GestureSlot.HOLD) listOf(GestureAction.NONE, GestureAction.SELECT)
        else GestureAction.entries.filter { it != GestureAction.SELECT && (it != GestureAction.PASS_TAP || slot == GestureSlot.TAP) }

    fun allowed(slot: GestureSlot, action: GestureAction): Boolean = action in choices(slot)

    /**
     * Why [action] cannot run on Android [api] with the screenshot capability granted or not; null when it can. [clipboard]: the Shared clipboard app is on
     * and this phone shares (the recent list needs both).
     */
    fun unavailable(action: GestureAction, api: Int, canScreenshot: Boolean, clipboard: Boolean = false): Unavailable? = when (action) {
        GestureAction.RECENT_CLIPBOARD -> if (clipboard) null else Unavailable.NEEDS_SHARED_CLIPBOARD
        GestureAction.LOCK_SCREEN -> if (api < 28) Unavailable.NEEDS_ANDROID_9 else null
        GestureAction.SCREENSHOT -> when {
            api < 30 -> Unavailable.NEEDS_ANDROID_11
            !canScreenshot -> Unavailable.NEEDS_SCREENSHOT_CAPABILITY
            else -> null
        }
        else -> null
    }

    /**
     * Whether a gesture's [action] runs: never on the lock screen (the ball is hidden there; this guards a gesture in flight), never None or the tool
     * (which comes only from the hold, as the finger stays down), never an action this phone cannot do. Passing the tap on is not run here: it needs the
     * point of the tap and has its own rule ([TapPass.allowed]).
     */
    fun runs(action: GestureAction, locked: Boolean, api: Int, canScreenshot: Boolean, clipboard: Boolean = false): Boolean =
        !locked && action != GestureAction.NONE && action != GestureAction.SELECT && action != GestureAction.PASS_TAP &&
            unavailable(action, api, canScreenshot, clipboard) == null

    fun recognition(assignment: GestureAssignment): Recognition {
        val tap = assignment[GestureSlot.TAP] != GestureAction.NONE
        val double = assignment[GestureSlot.DOUBLE_TAP] != GestureAction.NONE
        return Recognition(
            tapsMatter = tap || double,
            tapWaits = double,
            tapFires = tap,
            holdTool = assignment[GestureSlot.HOLD] != GestureAction.NONE,
            sideSplit = assignment[GestureSlot.SIDE_SHORT] != assignment[GestureSlot.SIDE_LONG],
            upSplit = assignment[GestureSlot.UP_SHORT] != assignment[GestureSlot.UP_LONG],
            downSplit = assignment[GestureSlot.DOWN_SHORT] != assignment[GestureSlot.DOWN_LONG],
            tapPasses = assignment[GestureSlot.TAP] == GestureAction.PASS_TAP,
        )
    }

    /** The stored key of a slot (in the ball's preferences file, FloatBallSettings). */
    fun storeKey(slot: GestureSlot): String = "tagent.floatball.gesture.${slot.key}"

    /** Reads every slot through [read] (the stored word, or null); a missing, unknown or not allowed word takes that slot's default. */
    fun read(read: (String) -> String?): GestureAssignment =
        GestureAssignment(GestureSlot.entries.mapNotNull { slot -> GestureAction.parse(read(storeKey(slot)))?.let { slot to it } }.toMap())
}
