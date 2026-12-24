package local.tagent.android.core

// Passing a tap on the line to the window below ("Passing a tap to the app below" in docs/design/android-line-tap-through.md): the pure rules, no android.*
// import, tested by BallGesturesTest.kt. TapPasser.kt performs the tap.

/**
 * How the passes ended, for App settings: whether passing taps does not work. A single cancelled pass is ordinary (a finger on the screen at that moment
 * cancels it) and says nothing; a request the system did not take, or [TapPass.CANCELS_IN_A_ROW] cancelled ones with none completed between them, does.
 */
class TapOutcomes {
    private var notTaken = false
    private var cancels = 0

    val failing: Boolean get() = notTaken || cancels >= TapPass.CANCELS_IN_A_ROW

    fun completed() {
        notTaken = false
        cancels = 0
    }

    fun cancelled() {
        cancels++
    }

    /** `dispatchGesture` returned false. */
    fun notSent() {
        notTaken = true
    }
}

object TapPass {
    /** How long the line's window has been untouchable before the tap is performed, so the system sends it to the window below. */
    const val SETTLE_MS = 60L

    /** How long the performed tap holds: well under the system's long-press time. */
    const val TAP_MS = 40L

    /** The line takes touches again after this much even if the system never answers. */
    const val SAFETY_MS = 1500L

    /** This many cancelled passes with none completed between them are taken as passing not working. */
    const val CANCELS_IN_A_ROW = 3

    /**
     * Whether a recognised tap is passed on now: never on the lock screen, never while a finger is on the line (the performed tap would end that touch, a
     * pull included), never while the fan, the select tool or "Place the line" is out, and one at a time.
     */
    fun allowed(locked: Boolean, fingerDown: Boolean, fanOpen: Boolean, ballOut: Boolean, placing: Boolean, passing: Boolean): Boolean =
        !locked && !fingerDown && !fanOpen && !ballOut && !placing && !passing

    /**
     * Whether App settings tells the person to turn the service off and on: the tap is set to pass on, the service runs, and either Android has not granted
     * it the capability to perform the tap or the passes are failing ([TapOutcomes.failing]).
     */
    fun needsRestart(serviceOn: Boolean, tap: GestureAction, granted: Boolean, failing: Boolean): Boolean =
        serviceOn && tap == GestureAction.PASS_TAP && (!granted || failing)
}
