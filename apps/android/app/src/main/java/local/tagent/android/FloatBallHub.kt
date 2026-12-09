package local.tagent.android

import local.tagent.android.core.BallButton
import local.tagent.android.core.BallForm
import local.tagent.android.core.BallScript

/**
 * The link between the floating ball (FloatBallService, an accessibility service) and the app's own page (MainActivity's web view), in one process
 * ("The bridge" in docs/design/android-floating-ball.md). Main thread only.
 *
 * - MainActivity hands over [attach] a function that runs a script in the page, and says whether the page is in front ([pageActive]); the page says
 *   whether it shows a terminal ([terminal], from its `tagentBall` message).
 * - The service says whether the ball is shown and in which form ([ballState]), sends the mouse button ([button]) and the terminal's scroll ([scroll]),
 *   and hears when the Mouse form comes or goes ([Listener]).
 *
 * The service never sees the web view: it can only pass these three kinds of call, made by [BallScript] from enums and numbers. The page's sender
 * runs a script only while the web view shows the engine's own origin (WebPage.runBallScript).
 */
object FloatBallHub {
    interface Listener {
        /** The Mouse form became available or went away (the page showed or left a terminal, the app came to the front or left it). */
        fun mouseAvailabilityChanged()

        /** App settings changed the ball's switch ("Show the ball"). */
        fun settingsChanged()
    }

    /** App settings changed the ball's settings: the running ball reads them again. */
    fun settingsChanged() {
        listener?.settingsChanged()
    }

    private var sender: ((String) -> Unit)? = null

    /** The ball, while the service runs and draws it. */
    var listener: Listener? = null

    /** MainActivity is resumed and shows the engine's page (no lock cover, no other screen of the app). */
    var pageActive = false
        private set

    /** The page shows a terminal (its last `tagentBall` message). */
    var terminalShown = false
        private set

    /** The ball is shown (the service runs and its switch in App settings is on). */
    var ballOn = false
        private set

    var form = BallForm.NORMAL
        private set

    /** The Mouse form can be used, and the Wheel form scrolls the terminal through the page instead of a gesture. */
    val mouseAvailable: Boolean get() = sender != null && pageActive && terminalShown

    /** MainActivity's page: the sender of scripts (null: the activity is gone) and whether it is in front. */
    fun attach(run: ((String) -> Unit)?, active: Boolean) {
        val before = mouseAvailable
        sender = run
        pageActive = run != null && active
        if (run == null) terminalShown = false
        if (before != mouseAvailable) listener?.mouseAvailabilityChanged()
    }

    /** The page's `tagentBall` message (or a new page load, which shows no terminal yet). The page gets the ball's state in answer. */
    fun terminal(shown: Boolean) {
        val before = mouseAvailable
        terminalShown = shown
        pushState()
        if (before != mouseAvailable) listener?.mouseAvailabilityChanged()
    }

    /** The ball's state, told to the page: while it is on, the page hides its own mouse handle; in the Mouse form the terminal is a trackpad. */
    fun ballState(on: Boolean, ballForm: BallForm) {
        if (on == ballOn && ballForm == form) return
        ballOn = on
        form = ballForm
        pushState()
    }

    /** Sends the state again (a page that just reported itself, or a new page). */
    fun pushState() {
        sender?.invoke(BallScript.state(ballOn, form))
    }

    /** The mouse button of the Mouse form; false when there is no terminal to send it to. */
    fun button(action: BallButton): Boolean {
        if (!mouseAvailable) return false
        sender?.invoke(BallScript.button(action))
        return true
    }

    /** Scrolls the shown terminal by `dp` CSS px (positive: later lines); false when no terminal is in front (the ball then uses a gesture). */
    fun scroll(dp: Float): Boolean {
        if (!mouseAvailable) return false
        BallScript.scroll(dp)?.let { script -> sender?.invoke(script) }
        return true
    }
}
