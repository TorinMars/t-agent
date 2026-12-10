package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.animation.ValueAnimator
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.DisplayMetrics
import android.view.Choreographer
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.animation.DecelerateInterpolator
import androidx.core.view.ViewCompat
import local.tagent.android.core.Area
import android.widget.Toast
import local.tagent.android.core.BallAction
import local.tagent.android.core.BallEdge
import local.tagent.android.core.BallForm
import local.tagent.android.core.BallForms
import local.tagent.android.core.BallPlace
import local.tagent.android.core.BallStatus
import local.tagent.android.core.BallTool
import local.tagent.android.core.BallTouch
import local.tagent.android.core.Detents
import local.tagent.android.core.Dwell
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.MouseGeometry
import local.tagent.android.core.MousePhase
import local.tagent.android.core.MouseRules
import local.tagent.android.core.MouseTarget
import local.tagent.android.core.NodeKind
import local.tagent.android.core.PointerPlan
import local.tagent.android.core.PointerRules
import local.tagent.android.core.PointerTrail
import local.tagent.android.core.LastPick
import local.tagent.android.core.NodeRead
import local.tagent.android.core.PickReport
import local.tagent.android.core.PressPick
import local.tagent.android.core.RegionRules
import local.tagent.android.core.SwipeLane
import local.tagent.android.core.WheelModel
import java.time.LocalDateTime
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball (docs/design/android-floating-ball.md): an accessibility service the person turns on in Android's settings, which draws a ball over
 * every app (an accessibility overlay, so no "draw over other apps" permission) with two forms, switched by a double tap:
 * In both forms the first 10 dp of travel decide: up or down is the form's drag, sideways comes out of the ball by the rules of the page's mouse ball
 * (core/FloatBall.kt `MouseRules`): the ball follows the finger, a cursor 46 dp up-left of it ([MouseView], a window that takes no touches), the
 * ball lets go at 40 dp, held still 600 ms is the button down. The form decides what comes out ([BallTool]), not the place:
 * - Normal: a swipe up on the ball opens the recent apps, a swipe down the notification shade (global actions). Sideways is the select-and-capture
 *   tool everywhere, T-Agent's terminal included: a press in place selects the element under the cursor, a drag is a region screenshot ([BallShots]).
 * - Wheel: up or down scrolls, with a detent tick and a fling that slows down; in the T-Agent terminal through the page (FloatBallHub), in any other
 *   app with an injected drag (a gesture, played when the finger leaves the ball: a real touch cancels injected ones). Sideways is the mouse: inside
 *   T-Agent's terminal the page gets the pointer (through FloatBallHub; it selects or sends the mouse to the program); anywhere else it is a simulated
 *   pointer whose lift injects a tap or a drag at the cursor ([PointerPlayer]), and nothing is read from the screen.
 * A long press moves the ball, and the drop point becomes its home; any other gesture leaves it back at home. It stays above the on-screen keyboard
 * and hides while the phone is locked. Its ring turns orange or red while the app's background parts do not work ([BallStatusWatch], "Status on the edge").
 *
 * Walled off like SkipAdService (test/android-app.test.js checks this file and BallShots.kt): no network, no web view, no engine or cookies, no logs.
 * It reads which windows are shown (their type and bounds: the keyboard and the app in front); only while the Normal form's tool is out, and only
 * through [BallShots], does it read the nodes under the cursor or the region, take a screenshot of the chosen region, save it to the gallery,
 * write the clipboard (Copy text) or open the share sheet or the app (Send to T-Agent). It injects a tap or a drag only at the lift of the Wheel
 * form's mouse outside the terminal, where the cursor was, after the person's touch ended, and never on the lock screen. It writes its own settings
 * ([FloatBallSettings], a preferences file of its own). Its one way into the app is [FloatBallHub], which carries fixed messages to the page.
 */
class FloatBallService : AccessibilityService(), FloatBallHub.Listener {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var settings: FloatBallSettings
    private lateinit var touch: BallTouch
    private lateinit var wheel: WheelModel
    private lateinit var detents: Detents
    private var manager: WindowManager? = null
    private var view: BallView? = null
    private var params: WindowManager.LayoutParams? = null
    private var form = BallForm.NORMAL
    private val density: Float get() = resources.displayMetrics.density
    private val ballPx: Float get() = BallView.BALL_DP * density
    /** The ball and its inset from an edge on both sides: a home at an edge keeps the ball BallView.EDGE_INSET_DP in from it. */
    private val placePx: Float get() = (BallView.BALL_DP + 2f * BallView.EDGE_INSET_DP) * density
    private val windowPx: Int get() = (BallView.WINDOW_DP * density).roundToInt()

    /** The ball's centre now, in screen px. */
    private var centreX = 0f
    private var centreY = 0f

    /** Where the finger holds the ball in the move mode (the ball's centre minus the finger). */
    private var grabX = 0f
    private var grabY = 0f
    private var animator: ValueAnimator? = null

    /** The top of the on-screen keyboard, or null when none is shown; the window in front (the lane of the wheel's gesture). */
    private var keyboardTop: Float? = null
    private var appWindow: Area? = null
    private var locked = false

    /** A wheel drag is under the finger: in another app its distance waits for the lift ([pending]). */
    private var wheelDragging = false
    private var pending = 0f
    private var lastFrameNs = 0L
    private var lastTickMs = 0L
    private val player = Player()
    private val pointer = PointerPlayer()

    /** The tool while it is out of the ball (a sideways drag: the Normal form's select tool or the Wheel form's mouse), and its drawing. */
    private lateinit var geometry: MouseGeometry
    private var mouse: Mouse? = null
    private var mouseView: MouseView? = null
    private lateinit var shots: BallShots

    /** The states behind the status on the edge, watched while the ball's window exists and its switch is on (no timer: it is told of each change). */
    private var statusWatch: BallStatusWatch? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        settings = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
        touch = BallTouch(
            BallTouch.Config(
                slop = BallTouch.SLOP_DP * density,
                swipe = BallTouch.SWIPE_DP * density,
                axis = MouseRules.AXIS_SLOP * density,
                holdSlop = MouseRules.HOLD_SLOP * density,
            ),
        )
        geometry = MouseGeometry(density)
        shots = BallShots(this, handler, object : BallShots.Host {
            override fun hideForCapture(hidden: Boolean) {
                view?.visibility = if (hidden) View.INVISIBLE else View.VISIBLE
                if (hidden) removeMouseView()
            }

            override fun screen(): Area = this@FloatBallService.screen()

            override fun area(): Area = this@FloatBallService.area()

            override fun ballHome(): Area {
                val (x, y) = restCentre()
                val half = windowPx / 2f
                return Area(x - half, y - half, x + half, y + half)
            }

            override fun locked(): Boolean = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true
        })
        wheel = WheelModel(
            stopSpeed = WheelModel.STOP_DP_S * density,
            flingSpeed = WheelModel.FLING_DP_S * density,
            maxSpeed = WheelModel.MAX_DP_S * density,
        )
        detents = Detents(WheelModel.DETENT_DP * density)
        manager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        FloatBallHub.listener = this
        readWindows()
        refresh()
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        shutDown()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        shutDown()
        super.onDestroy()
    }

    private fun shutDown() {
        cancelMouse()
        pointer.stop()
        if (::shots.isInitialized) shots.shutDown()
        handler.removeCallbacksAndMessages(null)
        stopWheel()
        removeBall()
        removeMouseView()
        if (FloatBallHub.listener === this) FloatBallHub.listener = null
        FloatBallHub.ballState(false, BallForm.NORMAL)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || !::settings.isInitialized) return
        // Windows came, went or changed (the keyboard, the app in front, the lock screen): looked at once the burst is over.
        handler.removeCallbacks(windowsChanged)
        handler.postDelayed(windowsChanged, WINDOWS_DELAY_MS)
    }

    private val windowsChanged = Runnable {
        val keyboardBefore = keyboardTop
        readWindows()
        refresh()
        if (keyboardBefore != keyboardTop && !busy()) goHome(animate = true)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // The other orientation: a mouse that is out ends (its points belong to the old screen); the home is a fraction of the screen, so the ball takes
        // the same place on the new one.
        cancelMouse()
        if (::shots.isInitialized) shots.dismiss()
        handler.postDelayed({ if (view != null && !busy()) goHome(animate = false) }, WINDOWS_DELAY_MS)
    }

    // ---- FloatBallHub.Listener ----

    override fun terminalChanged() {
        // The terminal that has the button went away (T-Agent left the front, another screen, a new page): FloatBallHub already told the page to cancel.
        val m = mouse ?: return
        if (m.target == MouseTarget.TERMINAL && !FloatBallHub.terminalInFront) {
            m.target = null
            m.terminal = null
            m.lost = true
            view?.buttonDown = false
            mouseView?.let {
                it.buttonDown = false
                it.invalidate()
            }
        }
    }

    override fun settingsChanged() {
        if (::settings.isInitialized) refresh()
    }

    // ---- The window ----

    /** Shows the ball while its switch is on and the phone is not locked; hides it otherwise. Tells the page whether it is on. */
    private fun refresh() {
        val wanted = settings.show && !locked
        if (wanted && view == null) addBall() else if (!wanted && view != null) removeBall()
        if (view == null && form != BallForm.NORMAL) form = BallForm.NORMAL
        syncStatus()
        FloatBallHub.ballState(view != null, form)
    }

    /** Watches the status's states while the ball is shown with the status on the edge on; stops watching otherwise. */
    private fun syncStatus() {
        val wanted = view != null && settings.statusEdge
        if (wanted && statusWatch == null) {
            statusWatch = BallStatusWatch(this) { showStatus(it) }.also { it.start() }
        } else if (!wanted) {
            stopStatus()
        }
    }

    private fun stopStatus() {
        statusWatch?.stop()
        statusWatch = null
        showStatus(null)
    }

    /** The ring's state, and for TalkBack the state in words while something is not working (the ring itself is not read). */
    private fun showStatus(status: BallStatus?) {
        val ball = view ?: return
        ball.edge = BallEdge.of(status)
        ViewCompat.setStateDescription(ball, status?.problems?.firstOrNull()?.let { BallStatusWatch.words(this, it) })
    }

    private fun addBall() {
        val wm = manager ?: return
        val ball = BallView(this)
        ball.form = form
        ball.contentDescription = describe(form)
        ball.setOnTouchListener { _, event -> onTouch(event); true }
        val size = windowPx
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_SPLIT_TOUCH or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(size, size, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        val (x, y) = restCentre()
        layout.x = (x - size / 2f).roundToInt()
        layout.y = (y - size / 2f).roundToInt()
        try {
            wm.addView(ball, layout)
        } catch (e: Exception) {
            // The system refused the overlay (the service is being turned off): nothing is shown.
            return
        }
        view = ball
        params = layout
        centreX = x
        centreY = y
        if (form == BallForm.NORMAL && !settings.normalHinted) {
            // Once per phone (also once after the update that gave the Normal form its sideways tool): how the Normal form works.
            settings.normalHinted = true
            Toast.makeText(this, R.string.float_ball_normal_hint, Toast.LENGTH_LONG).show()
        }
    }

    private fun removeBall() {
        stopStatus()
        cancelMouse()
        pointer.stop()
        if (::shots.isInitialized) shots.dismiss()
        animator?.cancel()
        animator = null
        val ball = view ?: return
        view = null
        params = null
        try {
            manager?.removeView(ball)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    /** The screen without its system bars, where the ball may be. */
    private fun area(): Area {
        val wm = manager
        if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val metrics = wm.currentWindowMetrics
                val bounds = metrics.bounds
                val insets = metrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                return Area(
                    (bounds.left + insets.left).toFloat(), (bounds.top + insets.top).toFloat(),
                    (bounds.right - insets.right).toFloat(), (bounds.bottom - insets.bottom).toFloat(),
                )
            } catch (e: Exception) {
                // Fall through to the display's size.
            }
        }
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        (wm?.defaultDisplay ?: return Area(0f, 0f, 1080f, 1920f)).getRealMetrics(metrics)
        val top = dimen("status_bar_height")
        val bottom = if (metrics.heightPixels > metrics.widthPixels) dimen("navigation_bar_height") else 0f
        return Area(0f, top, metrics.widthPixels.toFloat(), metrics.heightPixels - bottom)
    }

    private fun dimen(name: String): Float {
        val id = resources.getIdentifier(name, "dimen", "android")
        return if (id != 0) resources.getDimensionPixelSize(id).toFloat() else 0f
    }

    /** The ball's place at rest: its home, above the keyboard when one is shown. */
    private fun restCentre(): Pair<Float, Float> {
        val area = area()
        val (x, y) = BallPlace.centre(settings.home, area, placePx)
        return x to BallPlace.aboveKeyboard(y, ballPx, keyboardTop, KEYBOARD_MARGIN_DP * density, area)
    }

    private fun moveTo(x: Float, y: Float) {
        val ball = view ?: return
        val layout = params ?: return
        centreX = x
        centreY = y
        layout.x = (x - windowPx / 2f).roundToInt()
        layout.y = (y - windowPx / 2f).roundToInt()
        try {
            manager?.updateViewLayout(ball, layout)
        } catch (e: Exception) {
            // The window is gone.
        }
    }

    /** Back to the home (after every gesture that moved the ball, a new home, the keyboard, a rotation). */
    private fun goHome(animate: Boolean) {
        if (view == null) return
        animator?.cancel()
        val (x, y) = restCentre()
        if (!animate) {
            moveTo(x, y)
            return
        }
        val fromX = centreX
        val fromY = centreY
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = RETURN_MS
            interpolator = DecelerateInterpolator()
            addUpdateListener { moveTo(fromX + (x - fromX) * it.animatedFraction, fromY + (y - fromY) * it.animatedFraction) }
            start()
        }
    }

    /** A finger is on the ball or a move is under way: the keyboard and a rotation wait. */
    private fun busy(): Boolean = view?.touched == true || view?.moving == true || mouse != null

    // ---- Windows: the keyboard, the app in front, the lock ----

    private fun readWindows() {
        locked = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true
        var keyboard: Float? = null
        var front: Area? = null
        val bounds = Rect()
        val list = try {
            windows
        } catch (e: Exception) {
            emptyList()
        }
        for (window in list) {
            if (window.display() != Display.DEFAULT_DISPLAY) continue
            when (window.type) {
                AccessibilityWindowInfo.TYPE_INPUT_METHOD -> {
                    window.getBoundsInScreen(bounds)
                    if (!bounds.isEmpty) keyboard = min(keyboard ?: bounds.top.toFloat(), bounds.top.toFloat())
                }
                AccessibilityWindowInfo.TYPE_APPLICATION -> {
                    if (window.isActive || (front == null && window.isFocused)) {
                        window.getBoundsInScreen(bounds)
                        if (!bounds.isEmpty) front = Area(bounds.left.toFloat(), bounds.top.toFloat(), bounds.right.toFloat(), bounds.bottom.toFloat())
                    }
                }
            }
        }
        keyboardTop = keyboard
        appWindow = front
    }

    private fun AccessibilityWindowInfo.display(): Int = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) displayId else Display.DEFAULT_DISPLAY

    // ---- Touches ----

    private fun onTouch(event: MotionEvent) {
        val ball = view ?: return
        val t = event.eventTime
        val actions = when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                animator?.cancel()
                stopWheel() // a touch stops a fling, as on any scrolling list
                pointer.stop() // and a tap or drag not played yet (Android would cancel it under the finger anyway)
                ball.touched = true
                touch.down(event.rawX, event.rawY, t, form)
            }
            MotionEvent.ACTION_MOVE -> touch.move(event.rawX, event.rawY, t)
            MotionEvent.ACTION_UP -> {
                ball.touched = false
                touch.up(event.rawX, event.rawY, t)
            }
            MotionEvent.ACTION_CANCEL -> {
                ball.touched = false
                touch.cancel(t)
            }
            else -> emptyList() // a second finger on the ball changes nothing
        }
        for (action in actions) act(action)
        scheduleTick()
    }

    private val tick = Runnable {
        for (action in touch.tick(SystemClock.uptimeMillis())) act(action)
        scheduleTick()
    }

    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        val at = touch.deadline() ?: return
        handler.postDelayed(tick, (at - SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }

    private fun act(action: BallAction) {
        val ball = view ?: return
        when (action) {
            BallAction.Tap -> Unit // a single tap does nothing
            BallAction.DoubleTap -> {
                setForm(BallForms.next(form))
                haptic(Feel.FORM)
                if (form == BallForm.WHEEL && !settings.hinted) {
                    // Once per phone: how the Wheel form works (the page's first-time hint of its mouse handle, for the ball).
                    settings.hinted = true
                    Toast.makeText(this, R.string.float_ball_wheel_hint, Toast.LENGTH_LONG).show()
                }
            }
            BallAction.LongPress -> {
                ball.moving = true
                haptic(Feel.LONG)
            }
            is BallAction.Move -> {
                if (grabX == 0f && grabY == 0f) {
                    grabX = centreX - action.x
                    grabY = centreY - action.y
                }
                val (x, y) = BallPlace.clamp(action.x + grabX, action.y + grabY, area(), placePx)
                moveTo(x, y)
            }
            is BallAction.Drop -> {
                ball.moving = false
                ball.touched = false
                grabX = 0f
                grabY = 0f
                if (!action.cancelled) settings.home = BallPlace.home(centreX, centreY, area(), placePx)
                goHome(animate = true)
            }
            is BallAction.MouseStart -> startMouse(action.x, action.y)
            is BallAction.MouseMove -> moveMouse(action.x, action.y, action.t)
            is BallAction.MouseEnd -> endMouse(action.x, action.y, action.t, action.cancelled)
            is BallAction.DragStart -> if (form == BallForm.WHEEL) {
                wheelDragging = true
                pending = 0f
                detents.reset()
            }
            is BallAction.Drag -> if (form == BallForm.WHEEL) {
                wheelBy(wheel.drag(action.dy))
            } else {
                // The ball follows the finger, and goes back home at the lift.
                val (x, y) = BallPlace.clamp(centreX + action.dx, centreY + action.dy, area(), placePx)
                moveTo(x, y)
            }
            is BallAction.DragEnd -> if (form == BallForm.WHEEL) {
                wheelDragging = false
                if (!action.cancelled && wheel.release(action.vy)) startFling()
                // In another app the distance of the drag is played now, with the fling that follows.
                if (pending != 0f) player.add(pending)
                pending = 0f
            } else {
                goHome(animate = true)
            }
            BallAction.SwipeUp -> {
                haptic(Feel.CLICK)
                performGlobalAction(GLOBAL_ACTION_RECENTS)
            }
            BallAction.SwipeDown -> {
                haptic(Feel.CLICK)
                performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            }
        }
    }

    private fun setForm(next: BallForm) {
        if (next == form) return
        form = next
        stopWheel()
        view?.let {
            it.form = next
            it.contentDescription = describe(next)
        }
        FloatBallHub.ballState(view != null, next)
    }

    private fun describe(form: BallForm): String = getString(
        when (form) {
            BallForm.NORMAL -> R.string.float_ball_normal
            BallForm.WHEEL -> R.string.float_ball_wheel
        },
    )

    // ---- The wheel ----

    /** The wheel moved the content by `distance` px (positive: later): a tick per detent, and the content scrolls. */
    private fun wheelBy(distance: Float) {
        if (distance == 0f) return
        if (detents.add(distance) > 0) haptic(Feel.TICK)
        // T-Agent's terminal in front: the page scrolls it now (CSS px are dp).
        if (FloatBallHub.scroll(distance / density)) return
        if (wheelDragging) pending += distance else player.add(distance)
    }

    private val frame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            val dt = if (lastFrameNs == 0L) FRAME_MS else ((frameTimeNanos - lastFrameNs) / 1_000_000f).coerceIn(1f, 50f)
            lastFrameNs = frameTimeNanos
            wheelBy(wheel.step(dt))
            if (wheel.moving) {
                Choreographer.getInstance().postFrameCallback(this)
            } else {
                lastFrameNs = 0L
                player.sourceDone()
            }
        }
    }

    private fun startFling() {
        lastFrameNs = 0L
        Choreographer.getInstance().removeFrameCallback(frame)
        Choreographer.getInstance().postFrameCallback(frame)
    }

    private fun stopWheel() {
        if (::wheel.isInitialized) wheel.stop()
        Choreographer.getInstance().removeFrameCallback(frame)
        lastFrameNs = 0L
        wheelDragging = false
        pending = 0f
        player.stop()
    }

    /**
     * The wheel in another app: an injected finger drags the content in the window in front, along a [SwipeLane], in segments of [SEGMENT_MS] that
     * each continue the one before (a stroke that will continue keeps the finger down), so the content follows the wheel's own speed and slow-down.
     * At the end the finger rests [HOLD_MS] and lifts, so the app adds no fling of its own; a lane that is used up ends the stroke and a new one
     * starts. A touch of the person cancels injected gestures (Android does), and then everything stops.
     */
    private inner class Player {
        private var pendingPx = 0f
        private var busy = false
        private var stroke: GestureDescription.StrokeDescription? = null
        private var lane: SwipeLane? = null
        private var laneEnded = false
        private var y = 0f
        /** Counts the gestures, so the answer of a stopped one does nothing. */
        private var run = 0

        fun add(distance: Float) {
            pendingPx += distance
            if (!busy) pump()
        }

        fun sourceDone() {
            if (!busy) pump()
        }

        fun stop() {
            run++
            pendingPx = 0f
            busy = false
            stroke = null
            lane = null
            laneEnded = false
        }

        private fun pump() {
            val open = stroke
            if (open == null) {
                if (abs(pendingPx) < 1f) return
                val l = newLane()
                if (l == null) {
                    pendingPx = 0f
                    return
                }
                lane = l
                laneEnded = false
                y = l.start(pendingPx)
                segment(null, l)
                return
            }
            val l = lane ?: return stop()
            if (laneEnded || (abs(pendingPx) < 1f && !wheel.moving)) {
                // Rest, then lift: the app sees a finger that stopped, so it does not fling.
                dispatch(open.continueStroke(path(l.x, y, y), 0, HOLD_MS, false), last = true)
            } else {
                segment(open, l)
            }
        }

        private fun segment(open: GestureDescription.StrokeDescription?, l: SwipeLane) {
            val step = l.step(y, pendingPx)
            pendingPx -= step.consumed
            val from = y
            y = step.y
            laneEnded = step.ends
            val p = path(l.x, from, y)
            dispatch(if (open == null) GestureDescription.StrokeDescription(p, 0, SEGMENT_MS, true) else open.continueStroke(p, 0, SEGMENT_MS, true), last = false)
        }

        private fun dispatch(next: GestureDescription.StrokeDescription, last: Boolean) {
            busy = true
            stroke = if (last) null else next
            val mine = ++run
            val sent = try {
                dispatchGesture(
                    GestureDescription.Builder().addStroke(next).build(),
                    object : GestureResultCallback() {
                        override fun onCompleted(gestureDescription: GestureDescription?) {
                            if (mine != run) return
                            busy = false
                            if (last) lane = null
                            pump()
                        }

                        override fun onCancelled(gestureDescription: GestureDescription?) {
                            if (mine != run) return
                            stop()
                            if (::wheel.isInitialized) wheel.stop()
                        }
                    },
                    handler,
                )
            } catch (e: Exception) {
                false
            }
            if (!sent) stop()
        }

        private fun newLane(): SwipeLane? {
            val window = appWindow ?: area()
            val bottom = keyboardTop?.let { min(it, window.bottom) } ?: window.bottom
            val lane = SwipeLane(SwipeLane.laneX(window.left, window.right, centreX, ballPx), window.top.coerceAtLeast(0f), bottom)
            return if (lane.usable(MIN_LANE_DP * density) && lane.x >= 0f) lane else null
        }

        private fun path(x: Float, from: Float, to: Float): Path = Path().apply {
            moveTo(x, from)
            if (to != from) lineTo(x, to)
        }
    }

    // ---- The pointer ("The pointer outside the terminal" in docs/design/android-floating-ball.md) ----

    /**
     * The Wheel form's mouse outside T-Agent's terminal: the tap or the drag planned at the lift ([PointerTrail]) is injected where the cursor was, as
     * an accessibility gesture. Android cancels an injected gesture while a real finger is on the screen, so it starts [PointerRules.AFTER_LIFT_MS]
     * after the lift, once the person's touch has surely ended, and not when a new touch on the ball began meanwhile. A drag is one stroke per segment,
     * chained with `continueStroke` (the finger stays down between them, as the wheel's swipe does). While it plays the ball's window takes no touches,
     * so a point that falls on the ball (at home, or gliding there) reaches the app under it. Nothing on the lock screen.
     */
    private inner class PointerPlayer {
        /** Counts the plays, so the answer of a stopped one does nothing. */
        private var run = 0
        private var passing = false

        fun play(plan: PointerPlan) {
            val mine = ++run
            handler.postDelayed({ if (mine == run) start(plan, mine) }, PointerRules.AFTER_LIFT_MS)
        }

        fun stop() {
            run++
            passThrough(false)
        }

        private fun start(plan: PointerPlan, mine: Int) {
            if (isLocked() || view?.touched == true) return
            passThrough(true)
            when (plan) {
                is PointerPlan.Tap -> {
                    haptic(Feel.TICK)
                    dispatch(GestureDescription.StrokeDescription(spot(plan.x, plan.y), 0, PointerRules.TAP_MS, false), mine, null)
                }
                is PointerPlan.Drag -> segment(plan, 0, null, mine)
            }
        }

        private fun segment(plan: PointerPlan.Drag, i: Int, before: GestureDescription.StrokeDescription?, mine: Int) {
            val part = plan.segments[i]
            val last = i == plan.segments.size - 1
            val path = Path().apply {
                val first = part.points.first()
                moveTo(first.x.coerceAtLeast(0f), first.y.coerceAtLeast(0f))
                for (p in part.points.drop(1)) if (p.x != first.x || p.y != first.y) lineTo(p.x.coerceAtLeast(0f), p.y.coerceAtLeast(0f))
            }
            val stroke = before?.continueStroke(path, 0, part.durationMs, !last) ?: GestureDescription.StrokeDescription(path, 0, part.durationMs, !last)
            dispatch(stroke, mine, if (last) null else ({ segment(plan, i + 1, stroke, mine) }))
        }

        private fun dispatch(stroke: GestureDescription.StrokeDescription, mine: Int, next: (() -> Unit)?) {
            if (isLocked()) return finish(mine)
            val sent = try {
                dispatchGesture(
                    GestureDescription.Builder().addStroke(stroke).build(),
                    object : GestureResultCallback() {
                        override fun onCompleted(gestureDescription: GestureDescription?) {
                            if (mine != run) return
                            if (next != null) next() else finish(mine)
                        }

                        override fun onCancelled(gestureDescription: GestureDescription?) = finish(mine)
                    },
                    handler,
                )
            } catch (e: Exception) {
                false
            }
            if (!sent) finish(mine)
        }

        private fun finish(mine: Int) {
            if (mine == run) passThrough(false)
        }

        private fun spot(x: Float, y: Float): Path = Path().apply { moveTo(x.coerceAtLeast(0f), y.coerceAtLeast(0f)) }

        /** The ball's window lets touches through (an injected point on the ball reaches the app) or takes them again. */
        private fun passThrough(on: Boolean) {
            if (passing == on) return
            passing = on
            val ball = view ?: return
            val layout = params ?: return
            layout.flags = if (on) layout.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE else layout.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            try {
                manager?.updateViewLayout(ball, layout)
            } catch (e: Exception) {
                // The window is gone.
            }
        }
    }

    private fun isLocked(): Boolean = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true

    // ---- The mouse ("The mouse" in docs/design/android-floating-ball.md) ----

    /**
     * One gesture out of the ball, from the sideways start to the lift. `tool`: the form's ([BallTool]: SELECT reads the screen, MOUSE never does).
     * `direction`: the sideways way of the first travel (-1 left, 1 right; the stretch counts along it). `target`: who has the button once it is down
     * (null before the press, and after a terminal press was lost).
     */
    private inner class Mouse(val fromX: Float, val fromY: Float, val tool: BallTool) {
        var direction = 0
        var detached = false
        var dwell = Dwell.IDLE
        var target: MouseTarget? = null
        var lost = false
        var terminal: Area? = null
        /** Outside the terminal: the press point, one corner of the region. */
        var pressX = 0f
        var pressY = 0f
        /** The hover's latest read ([BallShots.pickAt]) and the point it was read at. Dropped with the mouse. */
        var hover: NodeRead? = null
        var hoverX = 0f
        var hoverY = 0f
        /** The press outside the terminal: its element, the wait and the upgrade ([PressPick]); its latest read, for "Last selection". */
        var press: PressPick? = null
        var pressRead: NodeRead? = null
        /** Outside the terminal, the cursor left the press point: the lift is a region screenshot, not the card. */
        var region = false
        var cursorX = 0f
        var cursorY = 0f
        /** The page's last pointer is not sent yet (moves go once a frame), and when the last one went (the heartbeat). */
        var unsent = false
        var sentAt = 0L
        /** When the hover last asked for a read at the cursor without a move (the refresh while still). */
        var hoverAt = 0L
        /** The Wheel form's pointer outside the terminal: the path recorded from the press, and what the lift injects. */
        val trail = PointerTrail(density)
    }

    /** The whole screen, status bar and cutout included: the cursor may go anywhere on it. */
    private fun screen(): Area {
        val wm = manager
        if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val b = wm.currentWindowMetrics.bounds
                return Area(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), b.bottom.toFloat())
            } catch (e: Exception) {
                // Fall through.
            }
        }
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        (wm?.defaultDisplay ?: return area()).getRealMetrics(metrics)
        return Area(0f, 0f, metrics.widthPixels.toFloat(), metrics.heightPixels.toFloat())
    }

    private fun startMouse(x: Float, y: Float) {
        cancelMouse()
        shots.dismiss() // a selection still shown goes
        animator?.cancel()
        pointer.stop()
        val tool = BallTool.of(form)
        mouse = Mouse(x, y, tool)
        // Node reads (and the node cache) only for the Normal form's tool; the Wheel form's mouse reads nothing from the screen.
        if (tool.readsScreen) shots.beginReads()
        view?.mouseOut = true
        showMouseView()
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        Choreographer.getInstance().postFrameCallback(mouseFrame)
    }

    /** The finger at (x, y): the ball follows it (natively, no lag), the cursor follows the ball, and the dwell counts. */
    private fun moveMouse(x: Float, y: Float, t: Long) {
        val m = mouse ?: return
        val area = area()
        val (bx, by) = geometry.ballFor(x, y, area)
        moveTo(bx, by)
        if (m.direction == 0) m.direction = if (x < m.fromX) -1 else 1
        if (!m.detached) {
            val p = geometry.stretchProgress(m.fromX, x, m.direction)
            if (p >= 1f) {
                m.detached = true
                m.dwell = m.dwell.down(x, y, t)
            }
            mouseView?.opacity = if (m.detached) 1f else p
        } else {
            val waiting = m.dwell.phase == Dwell.Phase.WAITING
            m.dwell = m.dwell.move(x, y, t, MouseRules.DWELL_SLOP * density)
            if (waiting && m.dwell.phase == Dwell.Phase.PRESSED) press(m, t)
        }
        aim(m, bx, by, t)
    }

    // The cursor for the ball at (bx, by): kept in the terminal's box after a press there, anywhere on the screen otherwise; the select tool's region
    // and the pointer's trail follow it.
    private fun aim(m: Mouse, bx: Float, by: Float, t: Long) {
        val (cx, cy) = geometry.cursorFor(bx, by, area(), m.terminal ?: screen())
        m.cursorX = cx
        m.cursorY = cy
        when (m.target) {
            MouseTarget.TERMINAL -> m.unsent = true
            MouseTarget.POINTER -> if (m.trail.move(cx, cy, t)) mouseView?.trail = m.trail.points
            MouseTarget.SELECT -> {
                if (!m.region && hypot(cx - m.pressX, cy - m.pressY) > MouseRules.DWELL_SLOP * density) {
                    m.region = true
                    m.press?.startRegion()
                    mouseView?.locked = null
                }
                if (m.region) mouseView?.selection = RegionRules.normalize(m.pressX, m.pressY, cx, cy)
            }
            null -> if (m.tool.readsScreen) hoverAt(m, cx, cy)
        }
        mouseView?.let {
            it.ballX = bx
            it.ballY = by
            it.cursorX = cx
            it.cursorY = cy
            it.invalidate()
        }
    }

    /**
     * The dwell is over: the button goes down at the cursor. The Normal form's tool locks the element under it (T-Agent's terminal included); the Wheel
     * form's mouse goes to the page when the cursor is inside T-Agent's terminal and the page takes it, else it is the pointer, whose path is recorded
     * from here.
     */
    private fun press(m: Mouse, t: Long) {
        haptic(Feel.CLICK)
        view?.buttonDown = true
        mouseView?.buttonDown = true
        if (m.tool == BallTool.MOUSE) {
            val box = FloatBallHub.terminalArea()
            var took = false
            if (MouseTarget.inside(m.cursorX, m.cursorY, box) && box != null) {
                val (cx, cy) = MouseGeometry.clampInto(m.cursorX, m.cursorY, box)
                took = FloatBallHub.mouse(MousePhase.DOWN, cx, cy)
                if (took) {
                    m.terminal = box
                    m.cursorX = cx
                    m.cursorY = cy
                    m.sentAt = t
                }
            }
            m.target = MouseTarget.at(m.tool, insideTerminal = took || MouseTarget.inside(m.cursorX, m.cursorY, box), pageTook = took)
            if (m.target == MouseTarget.POINTER) {
                m.trail.press(m.cursorX, m.cursorY, t)
                mouseView?.trail = m.trail.points
            }
            return
        }
        m.target = MouseTarget.SELECT
        m.pressX = m.cursorX
        m.pressY = m.cursorY
        // The lock: the element of the hover's read at this point at once; else the pressed ball and cursor while a read runs, for at most
        // PressPick.WAIT_MS, then the square; an element that comes later takes the square's place (and the card's, once it is open).
        val ready = m.hover?.takeIf { hypot(m.hoverX - m.pressX, m.hoverY - m.pressY) <= MouseRules.DWELL_SLOP * density }
        val press = PressPick(t, ready?.chain)
        m.press = press
        if (ready != null && ready.chain.isNotEmpty()) m.pressRead = ready
        mouseView?.hover = null
        showLock(m)
        report(m)
        shots.lockAt(m.pressX, m.pressY, { read -> answered(m, press, read) }, { read -> answered(m, press, read) })
    }

    /** A read at the press point came back: the press takes it (the element, or nothing there), and the drawing or the open card follows. */
    private fun answered(m: Mouse, press: PressPick, read: NodeRead) {
        if (m.press !== press) return
        if (read.denied || read.error != null || read.chain.isNotEmpty() || m.pressRead == null || m.pressRead?.chain?.isEmpty() == true) m.pressRead = read
        if (press.answer(read.chain, SystemClock.uptimeMillis())) {
            if (mouse === m) showLock(m) else shots.upgrade(press, press.chain)
        }
        report(m)
    }

    /** The highlight of the press: its element with its kind, the square once the wait ran out or nothing is there, nothing while it waits. */
    private fun showLock(m: Mouse) {
        val press = m.press ?: return
        val view = mouseView ?: return
        view.locked = when {
            m.region -> null
            press.shown == PressPick.Shown.ELEMENT -> press.chain.last().bounds to NodeKind.of(press.chain.last())
            press.shown == PressPick.Shown.SQUARE ->
                RegionRules.squareAround(m.pressX, m.pressY, RegionRules.SQUARE_DP * density, screen()) to NodeKind.IMAGE
            else -> null
        }
        view.invalidate()
    }

    /** "Last selection" in App settings: the press's outcome and its read in numbers (in memory, no screen text). */
    private fun report(m: Mouse) {
        val press = m.press ?: return
        if (press.shown == PressPick.Shown.NOTHING) return // still waiting: reported when the element, the square or nothing comes
        LastPick.report = PickReport.of(press, m.pressRead, LocalDateTime.now(), Build.VERSION.SDK_INT)
    }

    /**
     * The Normal form's hover outline at the cursor, everywhere (T-Agent's terminal included: its page's nodes, or the square when the terminal has
     * none): the element of the latest read while the cursor is still inside it; and a read at the cursor is asked for (the latest point wins).
     */
    private fun hoverAt(m: Mouse, cx: Float, cy: Float) {
        val view = mouseView
        if (!m.detached || !m.tool.readsScreen) {
            view?.hover = null
            return
        }
        val shown = view?.hover
        if (shown != null && !(cx >= shown.left && cx < shown.right && cy >= shown.top && cy < shown.bottom)) view.hover = null
        shots.pickAt(cx, cy) { x, y, read ->
            if (mouse !== m) return@pickAt
            m.hover = read
            m.hoverX = x
            m.hoverY = y
            val p = m.press
            if (p != null) {
                // The read was asked for before the press: at the press point it answers the press too.
                if (hypot(x - m.pressX, y - m.pressY) <= MouseRules.DWELL_SLOP * density) answered(m, p, read)
                return@pickAt
            }
            if (m.target != null) return@pickAt
            mouseView?.let {
                it.hover = if (hypot(x - m.cursorX, y - m.cursorY) <= MouseRules.DWELL_SLOP * density) read.chain.lastOrNull()?.bounds else it.hover
                it.invalidate()
            }
            // The cursor moved on meanwhile: ask again where it is now.
            if (x != m.cursorX || y != m.cursorY) hoverAt(m, m.cursorX, m.cursorY)
        }
    }

    /** Every frame while the mouse is out: the dwell's clock and ring, and the page's pointer (one move a frame, and again every 500 ms while still). */
    private val mouseFrame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            val m = mouse ?: return
            val t = SystemClock.uptimeMillis()
            if (m.detached && m.dwell.phase == Dwell.Phase.WAITING) {
                m.dwell = m.dwell.tick(t)
                if (m.dwell.phase == Dwell.Phase.PRESSED) press(m, t)
            }
            // The press waited PressPick.WAIT_MS for its element: the square.
            m.press?.let { press ->
                if (press.tick(t)) {
                    showLock(m)
                    report(m)
                }
            }
            // The service is not told when a window's content changes: while the cursor hovers still, its point is read again once a REFRESH_MS.
            if (m.tool.readsScreen && m.detached && m.target == null && t - m.hoverAt >= HOVER_REFRESH_MS) {
                m.hoverAt = t
                hoverAt(m, m.cursorX, m.cursorY)
            }
            mouseView?.let {
                val p = if (m.detached && !m.lost) m.dwell.progress(t) else 0f
                if (p != it.progress) {
                    it.progress = p
                    it.invalidate()
                }
            }
            if (m.target == MouseTarget.TERMINAL && (m.unsent || t - m.sentAt >= HEARTBEAT_MS)) {
                m.unsent = false
                m.sentAt = t
                FloatBallHub.mouse(MousePhase.MOVE, m.cursorX, m.cursorY)
            }
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    /**
     * The lift (or the system took the touch): the page gets its release, the pointer's tap or drag is played, or the region or element is handled
     * ([BallShots]); the ball glides home either way.
     */
    private fun endMouse(x: Float, y: Float, t: Long, cancelled: Boolean) {
        val m = mouse
        if (m == null) {
            goHome(animate = true)
            return
        }
        if (!cancelled) moveMouse(x, y, t)
        mouse = null
        if (cancelled) m.press?.cancel()
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        // The pointer's plan: a tap or a drag, or nothing (a lift before the press, a cancelled touch, a press lost).
        val plan = if (m.target == MouseTarget.POINTER && !cancelled && !m.lost) m.trail.lift(m.cursorX, m.cursorY, t) else null
        m.trail.cancel()
        when (m.target) {
            MouseTarget.TERMINAL -> FloatBallHub.mouse(if (cancelled) MousePhase.CANCEL else MousePhase.UP, m.cursorX, m.cursorY)
            MouseTarget.POINTER, MouseTarget.SELECT, null -> Unit
        }
        view?.let {
            it.buttonDown = false
            it.mouseOut = false
        }
        removeMouseView()
        goHome(animate = true)
        // The Wheel form's pointer: played once the touch has really ended ([PointerPlayer] waits, and the ball takes no touches while it plays).
        if (plan != null) pointer.play(plan)
        // The Normal form's tool: the region's screenshot, or the card of the locked element (after the glide home has started: the ball is hidden for
        // the capture). The nodes go with the mouse; only the card keeps the chain it shows.
        if (m.target == MouseTarget.SELECT && !cancelled && !m.lost) {
            val press = m.press
            when {
                m.region -> shots.region(m.pressX, m.pressY, m.cursorX, m.cursorY)
                press != null -> {
                    if (press.lift(t)) report(m) // lifted while it waited: the square's card, upgraded if the element still comes
                    shots.open(if (press.shown == PressPick.Shown.ELEMENT) press.chain else emptyList(), m.pressX, m.pressY, press)
                }
            }
        }
        // No new node reads; the ones queued (the lock's, the region's text) finish first.
        if (m.tool.readsScreen) shots.endReads()
    }

    /** Ends a mouse that is out without a click (rotation, the ball hidden, the service stopping): the page gets its cancel. */
    private fun cancelMouse() {
        val m = mouse ?: return
        mouse = null
        m.press?.cancel()
        m.trail.cancel()
        if (::shots.isInitialized && m.tool.readsScreen) shots.endReads()
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        if (m.target == MouseTarget.TERMINAL) FloatBallHub.mouse(MousePhase.CANCEL, m.cursorX, m.cursorY)
        view?.let {
            it.buttonDown = false
            it.mouseOut = false
        }
        removeMouseView()
    }

    private fun showMouseView() {
        if (mouseView != null) {
            mouseView?.let {
                it.opacity = 0f
                it.progress = 0f
                it.buttonDown = false
                it.selection = null
                it.hover = null
                it.locked = null
                it.trail = null
            }
            return
        }
        val wm = manager ?: return
        val drawing = MouseView(this)
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT,
        )
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball mouse"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        try {
            wm.addView(drawing, layout)
        } catch (e: Exception) {
            return // no drawing: the mouse still works, without its cursor
        }
        mouseView = drawing
    }

    private fun removeMouseView() {
        val drawing = mouseView ?: return
        mouseView = null
        try {
            manager?.removeView(drawing)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    // ---- Haptics ----

    private enum class Feel { TICK, CLICK, FORM, LONG }

    /** A short vibration: the detent tick, the mouse's press and a swipe, a new form, the move mode (the system's predefined effects where it has them). */
    private fun haptic(feel: Feel) {
        val now = SystemClock.uptimeMillis()
        if (feel == Feel.TICK) {
            if (now - lastTickMs < TICK_GAP_MS) return
            lastTickMs = now
        }
        val vibrator: Vibrator = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
        } catch (e: Exception) {
            return
        }
        if (!vibrator.hasVibrator()) return
        val effect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            VibrationEffect.createPredefined(
                when (feel) {
                    Feel.TICK -> VibrationEffect.EFFECT_TICK
                    Feel.CLICK -> VibrationEffect.EFFECT_CLICK
                    Feel.FORM -> VibrationEffect.EFFECT_DOUBLE_CLICK
                    Feel.LONG -> VibrationEffect.EFFECT_HEAVY_CLICK
                },
            )
        } else {
            VibrationEffect.createOneShot(if (feel == Feel.TICK) 8L else if (feel == Feel.LONG) 40L else 20L, VibrationEffect.DEFAULT_AMPLITUDE)
        }
        try {
            vibrator.vibrate(effect)
        } catch (e: Exception) {
            // No vibration on this phone.
        }
    }

    private companion object {
        const val WINDOWS_DELAY_MS = 80L
        const val RETURN_MS = 220L
        const val KEYBOARD_MARGIN_DP = 16f
        const val FRAME_MS = 16f
        const val SEGMENT_MS = 40L
        const val HOLD_MS = 80L
        const val MIN_LANE_DP = 96f
        /** Ticks closer than this are one (a fast fling crosses several detents a frame). */
        const val TICK_GAP_MS = 30L
        /** While the page holds the button and the finger is still: the pointer is sent again this often (the page lets go after 3 s of silence). */
        const val HEARTBEAT_MS = 500L
        /** While the cursor hovers still, the element under it is read again this often (the service is not told when content changes). */
        const val HOVER_REFRESH_MS = 1000L
    }
}
