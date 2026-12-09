package local.tagent.android

import android.os.SystemClock
import local.tagent.android.core.Area
import local.tagent.android.core.BallForm
import local.tagent.android.core.BallScript
import local.tagent.android.core.CopyGate
import local.tagent.android.core.MousePhase
import local.tagent.android.core.PageFrame
import local.tagent.android.core.ShotHandoff
import local.tagent.android.core.TerminalBox

/**
 * The link between the floating ball (FloatBallService, an accessibility service) and the app's own page (MainActivity's web view), in one process
 * ("The bridge" in docs/design/android-floating-ball.md). Main thread only.
 *
 * - MainActivity hands over [attach] a function that runs a script in the page, where the web view is on the screen, and whether the page is in front
 *   ([pageActive]); the page says whether it shows a terminal and where ([terminal], from its `tagentBall` message).
 * - The service says whether the ball is shown and in which form ([ballState]), sends the terminal's scroll ([scroll]) and, when the mouse is pressed
 *   inside the terminal, the pointer with the button down ([mouse]); it hears when the terminal comes or goes ([Listener]).
 * - The page's copy of a mouse gesture comes back through [takeCopy], allowed once right after the lift ([CopyGate]).
 *
 * The service never sees the web view: it can only pass these calls, made by [BallScript] from enums and numbers. The page's sender runs a script
 * only while the web view shows the engine's own origin (WebPage.runBallScript).
 */
object FloatBallHub {
    interface Listener {
        /** The terminal in front came or went (the page showed or left a terminal, the app came to the front or left it). */
        fun terminalChanged()

        /** App settings changed the ball's switch ("Show the ball"). */
        fun settingsChanged()
    }

    /** App settings changed the ball's settings: the running ball reads them again. */
    fun settingsChanged() {
        listener?.settingsChanged()
    }

    private var sender: ((String) -> Unit)? = null
    private var frame: (() -> PageFrame?)? = null

    /** The ball, while the service runs and draws it. */
    var listener: Listener? = null

    /** MainActivity is resumed and shows the engine's page (no lock cover, no other screen of the app). */
    var pageActive = false
        private set

    /** The page shows a terminal (its last `tagentBall` message), in [terminalBox] (CSS px; null when the page did not say where). */
    var terminalShown = false
        private set
    var terminalBox: TerminalBox? = null
        private set

    /** The ball is shown (the service runs and its switch in App settings is on). */
    var ballOn = false
        private set

    var form = BallForm.NORMAL
        private set

    /** The page holds the button of a mouse gesture: its `up` or `cancel` is still due. */
    private var pressed = false
    private var lastPoint: Pair<Float, Float> = 0f to 0f
    private val copyGate = CopyGate()

    /** T-Agent shows a terminal in front: the wheel scrolls it through the page, and a mouse press inside its box goes to the page. */
    val terminalInFront: Boolean get() = sender != null && pageActive && terminalShown

    /** MainActivity's page: the sender of scripts and where the web view is (null: the activity is gone), and whether it is in front. */
    fun attach(run: ((String) -> Unit)?, active: Boolean, where: (() -> PageFrame?)? = null) {
        val before = terminalInFront
        if (pressed && (run == null || !active)) cancelPress()
        sender = run
        frame = if (run == null) null else where
        pageActive = run != null && active
        if (run == null) {
            terminalShown = false
            terminalBox = null
        }
        if (before != terminalInFront) listener?.terminalChanged()
    }

    /** The page's `tagentBall` message (or a new page load, which shows no terminal yet). The page gets the ball's state in answer. */
    fun terminal(shown: Boolean, box: TerminalBox?) {
        val before = terminalInFront
        if (pressed && !shown) cancelPress()
        terminalShown = shown
        terminalBox = if (shown) box else null
        pushState()
        if (before != terminalInFront) listener?.terminalChanged()
    }

    /** The ball's state, told to the page: while it is on, the page hides its own mouse handle. */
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

    /** Scrolls the shown terminal by `dp` CSS px (positive: later lines); false when no terminal is in front (the ball then uses a gesture). */
    fun scroll(dp: Float): Boolean {
        if (!terminalInFront) return false
        BallScript.scroll(dp)?.let { script -> sender?.invoke(script) }
        return true
    }

    /** The terminal's box on the screen (px) while one is in front and the page said where it is; null otherwise. */
    fun terminalArea(): Area? {
        if (!terminalInFront) return null
        val box = terminalBox ?: return null
        return frame?.invoke()?.toScreen(box)
    }

    /**
     * The mouse's pointer for the page at the screen point (x, y): [MousePhase.DOWN] starts a press (only with a terminal in front), [MousePhase.MOVE]
     * follows it, [MousePhase.UP] and [MousePhase.CANCEL] end it (an UP opens the copy gate). False when nothing was sent.
     */
    fun mouse(phase: MousePhase, x: Float, y: Float): Boolean {
        when (phase) {
            MousePhase.DOWN -> if (!terminalInFront) return false
            MousePhase.MOVE, MousePhase.UP, MousePhase.CANCEL -> if (!pressed) return false
        }
        val point = frame?.invoke()?.toPage(x, y) ?: lastPoint.takeIf { phase != MousePhase.DOWN } ?: return false
        val script = BallScript.mouse(phase, point.first, point.second) ?: return false
        lastPoint = point
        when (phase) {
            MousePhase.DOWN -> {
                pressed = true
                copyGate.close()
            }
            MousePhase.UP -> {
                pressed = false
                copyGate.open(SystemClock.uptimeMillis())
            }
            MousePhase.CANCEL -> pressed = false
            MousePhase.MOVE -> Unit
        }
        sender?.invoke(script)
        return true
    }

    /** The page lost its press (the app left the front, the terminal went, a new page): it gets the cancel, so it never keeps the button down. */
    private fun cancelPress() {
        pressed = false
        BallScript.mouse(MousePhase.CANCEL, lastPoint.first, lastPoint.second)?.let { sender?.invoke(it) }
    }

    /** The page's copy of the gesture just lifted (`tagentCopy`): true once right after the lift, while the page is in front. */
    fun takeCopy(text: String): Boolean = pageActive && copyGate.take(SystemClock.uptimeMillis(), text)

    // ---- "Send to T-Agent" of the ball's screenshot ("Send to T-Agent" in docs/design/android-floating-ball.md) ----

    private val shots = ShotHandoff()
    private val random = java.security.SecureRandom()

    /** The service saved a picture the person wants in T-Agent: it waits behind a fresh single-use id. */
    fun offerShot(uri: String) {
        val bytes = ByteArray(16).also(random::nextBytes)
        shots.offer(uri, bytes.joinToString("") { "%02x".format(it) }, SystemClock.uptimeMillis())
    }

    /** The id of the picture that waits for the page, if any (MainActivity asks the page to take it). */
    fun waitingShot(): String? = shots.waiting(SystemClock.uptimeMillis())

    /** The page asked for the picture by its id (`tagentShot`): its address, once, while the page is in front. */
    fun takeShot(id: String): String? = if (pageActive) shots.take(id, SystemClock.uptimeMillis()) else null

    /** Nobody took it in time: it stays only in the gallery. */
    fun dropShot() = shots.clear()
}
