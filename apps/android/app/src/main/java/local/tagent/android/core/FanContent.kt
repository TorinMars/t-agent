package local.tagent.android.core

// What the long-press fan shows and how a finger picks it ("The long-press fan" in docs/design/android-floating-ball.md): the buttons and their order, the
// groups (their colours), which are left out on this phone, the gesture that does the same as a button (the hint on its label), and the session of one
// opening, a state machine over the finger and a clock. Pure, no android.* import, tested by FanContentTest.kt and FanSessionTest.kt.

/** The groups of the buttons; the colour of a group is the view's (FanView): blue system navigation, green capture, amber device and media, teal T-Agent's apps, slate the ball itself. */
enum class FanGroup { SYSTEM, CAPTURE, DEVICE, APP, BALL }

/**
 * One button. [action]: the gesture action it runs through `BallGestures.runs` (null for the buttons of the ball itself). [stayDown]: it needs the finger to
 * stay down, so it is chosen by staying on it [FanRules.STAY_MS] and not by lifting (the select tool, and the ball being placed).
 */
enum class FanButton(val action: GestureAction?, val group: FanGroup, val stayDown: Boolean = false) {
    BACK(GestureAction.BACK, FanGroup.SYSTEM),
    HOME(GestureAction.HOME, FanGroup.SYSTEM),
    RECENTS(GestureAction.RECENTS, FanGroup.SYSTEM),
    OPEN_APP(GestureAction.OPEN_APP, FanGroup.APP),
    NOTIFICATIONS(GestureAction.NOTIFICATIONS, FanGroup.SYSTEM),
    QUICK_SETTINGS(GestureAction.QUICK_SETTINGS, FanGroup.SYSTEM),
    SCREENSHOT(GestureAction.SCREENSHOT, FanGroup.CAPTURE),
    SELECT(GestureAction.SELECT, FanGroup.CAPTURE, stayDown = true),
    LOCK_SCREEN(GestureAction.LOCK_SCREEN, FanGroup.DEVICE),
    OPEN_MUSIC(GestureAction.OPEN_MUSIC, FanGroup.APP),
    MEDIA_PREVIOUS(GestureAction.MEDIA_PREVIOUS, FanGroup.DEVICE),
    MEDIA_PLAY_PAUSE(GestureAction.MEDIA_PLAY_PAUSE, FanGroup.DEVICE),
    MEDIA_NEXT(GestureAction.MEDIA_NEXT, FanGroup.DEVICE),

    /** Takes the place of [FanContent.RECENT_CLIPBOARD_REPLACES] while the shared clipboard is available. */
    RECENT_CLIPBOARD(GestureAction.RECENT_CLIPBOARD, FanGroup.APP),

    /** The column on the opposite edge: the line itself (hide it, place it), the ball's settings and the on-screen keyboard. */
    HIDE_LINE(null, FanGroup.BALL),
    PLACE_LINE(null, FanGroup.BALL, stayDown = true),
    BALL_SETTINGS(null, FanGroup.BALL),
    KEYBOARD(null, FanGroup.DEVICE),
}

object FanContent {
    /** The fan's buttons in their fixed order: the inner arc first (the five default gestures), then the outer arc. The order never changes with use. */
    val FAN_ORDER: List<FanButton> = listOf(
        FanButton.BACK, FanButton.HOME, FanButton.RECENTS, FanButton.OPEN_APP, FanButton.NOTIFICATIONS,
        FanButton.QUICK_SETTINGS, FanButton.SCREENSHOT, FanButton.SELECT, FanButton.LOCK_SCREEN, FanButton.OPEN_MUSIC,
        FanButton.MEDIA_PREVIOUS, FanButton.MEDIA_PLAY_PAUSE, FanButton.MEDIA_NEXT,
    )

    /**
     * The button whose place [FanButton.RECENT_CLIPBOARD] takes while the Shared clipboard app is on and this phone shares (the owner's decision,
     * 2026-12-24). Its action stays one a gesture can have.
     */
    val RECENT_CLIPBOARD_REPLACES: FanButton = FanButton.LOCK_SCREEN

    /** The column's buttons, top to bottom. */
    val COLUMN_ORDER: List<FanButton> = listOf(FanButton.HIDE_LINE, FanButton.PLACE_LINE, FanButton.BALL_SETTINGS, FanButton.KEYBOARD)

    /**
     * The fan's buttons on Android [api] with the screenshot capability granted or not: the actions this phone cannot do are left out, not greyed
     * ([BallGestures.unavailable]), so the arcs keep their spacing and the outer one is just shorter. The select tool needs the finger and the window
     * content, which every phone the ball runs on has. With [clipboard] (the shared clipboard is on and this phone shares) the recent list takes the place of
     * [RECENT_CLIPBOARD_REPLACES]; on a phone where that button is left out the list has no place to take and is not added.
     */
    fun fan(api: Int, canScreenshot: Boolean, clipboard: Boolean = false): List<FanButton> =
        FAN_ORDER.filter { button -> button.action?.let { BallGestures.unavailable(it, api, canScreenshot) == null } ?: true }
            .map { if (clipboard && it == RECENT_CLIPBOARD_REPLACES) FanButton.RECENT_CLIPBOARD else it }

    /** The column's buttons: the keyboard's is left out where the accessibility service has no soft keyboard control ([keyboardControl], Android 7 and later). */
    fun column(keyboardControl: Boolean): List<FanButton> = COLUMN_ORDER.filter { it != FanButton.KEYBOARD || keyboardControl }

    /**
     * The gesture that does the same as [button] under [assignment]: the first slot, in the settings' order, that holds the button's action; null when none
     * does (or for the buttons of the ball itself). The label shows it when the hints are on, so a person slowly learns the faster way. Where a way's short
     * and long slots hold the same action, the short slot's name ("Swipe up") is the way's.
     */
    fun hint(button: FanButton, assignment: GestureAssignment): GestureSlot? {
        val action = button.action ?: return null
        return GestureSlot.entries.firstOrNull { assignment[it] == action }
    }

    /** The label of the fan's very first openings (the counter [shownBefore]: how many times the fan opened before this one): every label shows for a moment. */
    fun teaching(shownBefore: Int): Boolean = shownBefore < FanRules.TEACH_OPENINGS
}

/** What a session of the fan asks the service to do. */
sealed class FanEffect {
    /** The finger came onto [target] (a tick, the label, the button grows) or left every button (null). */
    data class Over(val target: FanTarget?) : FanEffect()

    /** A stay-down button was stayed on long enough: the same touch carries on as the tool, or as the ball's move. */
    data class Chosen(val button: FanButton) : FanEffect()

    /** The finger lifted on [button]: its action runs. */
    data class Run(val button: FanButton) : FanEffect()

    /** The fan closes and nothing runs (a lift on the ball or away from every button, or on a stay-down button too early, or the system took the touch). */
    object Cancel : FanEffect()
}

/**
 * One opening of the fan, from the long press to the lift: which button the finger is over ([layout], the nearest centre of the fan and the column
 * together, [FanGeometry.nearest]), the clock of a stay-down button, and what a lift does. The caller feeds [move], [tick] at [deadline] and [up] or
 * [cancel] with the event times; the highlight, the stay's ring ([progress]) and the effects come out here, tested without a device.
 */
class FanSession(
    val layout: FanLayout,
    private val fanButtons: List<FanButton>,
    private val columnButtons: List<FanButton>,
    private val density: Float,
) {
    /** The button highlighted now (null: none), and since when a stay-down one has been under the finger. */
    var over: FanTarget? = null
        private set
    private var staying: Long? = null
    private var done = false

    /** The button at [target]. */
    fun button(target: FanTarget): FanButton = if (target.inColumn) columnButtons[target.index] else fanButtons[target.index]

    /** The button highlighted now. */
    val overButton: FanButton? get() = over?.let { button(it) }

    /** When [tick] must be called next: the end of the stay on a stay-down button, or null when none runs. */
    fun deadline(): Long? = staying?.let { it + FanRules.STAY_MS }

    /** How full the stay's ring is (0 to 1) at [t]. */
    fun progress(t: Long): Float = staying?.let { ((t - it).toFloat() / FanRules.STAY_MS).coerceIn(0f, 1f) } ?: 0f

    /** The finger is at ([x], [y]) at time [t]. */
    fun move(x: Float, y: Float, t: Long): List<FanEffect> {
        if (done) return emptyList()
        val next = FanGeometry.nearest(layout, x, y, over, density)
        if (next == over) return emptyList()
        over = next
        staying = if (next != null && button(next).stayDown) t else null
        return listOf(FanEffect.Over(next))
    }

    /** The clock: a stay-down button stayed on for [FanRules.STAY_MS] is chosen, and the session is over (the touch goes on as the tool or the move). */
    fun tick(t: Long): List<FanEffect> {
        if (done) return emptyList()
        val since = staying ?: return emptyList()
        if (t - since < FanRules.STAY_MS) return emptyList()
        val chosen = overButton ?: return emptyList()
        done = true
        staying = null
        return listOf(FanEffect.Chosen(chosen))
    }

    /** The lift at ([x], [y]): a button's action runs; the ball, nothing, or a stay-down button lifted too early only closes the fan. */
    fun up(x: Float, y: Float, t: Long): List<FanEffect> {
        if (done) return emptyList()
        val chosen = tick(t) // a lift at the deadline: the stay counts first, as the hold's
        if (chosen.isNotEmpty()) return chosen
        over = FanGeometry.nearest(layout, x, y, over, density) // where the finger is at the lift (no tick for it)
        done = true
        staying = null
        val button = overButton
        return listOf(if (button == null || button.stayDown) FanEffect.Cancel else FanEffect.Run(button))
    }

    /** The system took the touch away: the fan closes, nothing runs. */
    fun cancel(): List<FanEffect> {
        if (done) return emptyList()
        done = true
        staying = null
        return listOf(FanEffect.Cancel)
    }
}
