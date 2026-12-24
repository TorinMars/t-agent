package local.tagent.android.core

// Passing a tap on the line to the window below ("Passing a tap to the app below" in docs/design/android-line-tap-through.md): the pure rules, no android.*
// import, tested by BallGesturesTest.kt. TapPasser.kt performs the tap.

object TapPass {
    /** How long the line's window has been untouchable before the tap is performed, so the system sends it to the window below. */
    const val SETTLE_MS = 60L

    /** How long the performed tap holds: well under the system's long-press time. */
    const val TAP_MS = 40L

    /** The line takes touches again after this much even if the system never answers. */
    const val SAFETY_MS = 1500L

    /**
     * Whether a recognised tap is passed on now: never on the lock screen, never while a finger is on the line (the performed tap would end that touch, a
     * pull included), never while the fan, the select tool or "Place the line" is out, and one at a time.
     */
    fun allowed(locked: Boolean, fingerDown: Boolean, fanOpen: Boolean, ballOut: Boolean, placing: Boolean, passing: Boolean): Boolean =
        !locked && !fingerDown && !fanOpen && !ballOut && !placing && !passing

    /**
     * Whether App settings tells the person to turn the service off and on: the tap is set to pass on, the service runs, and either Android has not granted
     * it the capability to perform the tap or the last tap was refused.
     */
    fun needsRestart(serviceOn: Boolean, tap: GestureAction, granted: Boolean, lastRefused: Boolean): Boolean =
        serviceOn && tap == GestureAction.PASS_TAP && (!granted || lastRefused)
}
