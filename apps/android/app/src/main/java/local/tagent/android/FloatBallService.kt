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
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.animation.DecelerateInterpolator
import local.tagent.android.core.Area
import local.tagent.android.core.BallAction
import local.tagent.android.core.BallButton
import local.tagent.android.core.BallForm
import local.tagent.android.core.BallForms
import local.tagent.android.core.BallPlace
import local.tagent.android.core.BallTouch
import local.tagent.android.core.Detents
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.SwipeLane
import local.tagent.android.core.WheelModel
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball (docs/design/android-floating-ball.md): an accessibility service the person turns on in Android's settings, which draws a ball over
 * every app (an accessibility overlay, so no "draw over other apps" permission) with three forms, switched by a double tap:
 * - Normal: a swipe up on the ball opens the recent apps, a swipe down the notification shade (global actions).
 * - Wheel: a drag up or down on the ball scrolls, with a detent tick and a fling that slows down; in the T-Agent terminal through the page
 *   (FloatBallHub), in any other app with an injected drag (a gesture, played when the finger leaves the ball: a real touch cancels injected ones).
 * - Mouse (only while T-Agent shows a terminal): a tap is a click, holding the ball holds the button; the page makes the terminal a trackpad.
 * A long press (Normal and Wheel forms) moves the ball, and the drop point becomes its home; any other gesture leaves it back at home. It stays above
 * the on-screen keyboard and hides while the phone is locked.
 *
 * Walled off like SkipAdService (test/android-app.test.js checks this file): no network, no web view, no engine, cookies or clipboard, no activity
 * started. It reads only which windows are shown (their type and bounds: the keyboard and the app in front), never their content, and writes only its
 * own two settings ([FloatBallSettings], a preferences file of its own). Its one way into the app is [FloatBallHub], which carries three kinds of
 * fixed message to the page.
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

    override fun onServiceConnected() {
        super.onServiceConnected()
        settings = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
        touch = BallTouch(BallTouch.Config(slop = BallTouch.SLOP_DP * density, swipe = BallTouch.SWIPE_DP * density))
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
        handler.removeCallbacksAndMessages(null)
        stopWheel()
        removeBall()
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
        // The other orientation: the home is a fraction of the screen, so the ball takes the same place on the new one.
        handler.postDelayed({ if (view != null && !busy()) goHome(animate = false) }, WINDOWS_DELAY_MS)
    }

    // ---- FloatBallHub.Listener ----

    override fun mouseAvailabilityChanged() {
        val settled = BallForms.settle(form, FloatBallHub.mouseAvailable)
        if (settled != form) setForm(settled)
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
        FloatBallHub.ballState(view != null, form)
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
    }

    private fun removeBall() {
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
        val (x, y) = BallPlace.centre(settings.home, area, ballPx)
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
    private fun busy(): Boolean = view?.touched == true || view?.moving == true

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
            BallAction.Tap -> if (form == BallForm.MOUSE && FloatBallHub.button(BallButton.CLICK)) haptic(Feel.CLICK)
            BallAction.DoubleTap -> {
                setForm(BallForms.next(form, FloatBallHub.mouseAvailable))
                haptic(Feel.FORM)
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
                val (x, y) = BallPlace.clamp(action.x + grabX, action.y + grabY, area(), ballPx)
                moveTo(x, y)
            }
            is BallAction.Drop -> {
                ball.moving = false
                ball.touched = false
                grabX = 0f
                grabY = 0f
                if (!action.cancelled) settings.home = BallPlace.home(centreX, centreY, area(), ballPx)
                goHome(animate = true)
            }
            BallAction.ButtonDown -> {
                ball.buttonDown = true
                FloatBallHub.button(BallButton.DOWN)
                haptic(Feel.CLICK)
            }
            BallAction.ButtonUp -> {
                ball.buttonDown = false
                if (FloatBallHub.button(BallButton.UP)) haptic(Feel.RELEASE)
            }
            is BallAction.DragStart -> if (form == BallForm.WHEEL) {
                wheelDragging = true
                pending = 0f
                detents.reset()
            }
            is BallAction.Drag -> if (form == BallForm.WHEEL) {
                wheelBy(wheel.drag(action.dy))
            } else {
                // The ball follows the finger, and goes back home at the lift.
                val (x, y) = BallPlace.clamp(centreX + action.dx, centreY + action.dy, area(), ballPx)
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
            it.buttonDown = false
            it.contentDescription = describe(next)
        }
        FloatBallHub.ballState(view != null, next)
    }

    private fun describe(form: BallForm): String = getString(
        when (form) {
            BallForm.NORMAL -> R.string.float_ball_normal
            BallForm.WHEEL -> R.string.float_ball_wheel
            BallForm.MOUSE -> R.string.float_ball_mouse
        },
    )

    // ---- The wheel ----

    /** The wheel moved the content by `distance` px (positive: later): a tick per detent, the ribs roll, and the content scrolls. */
    private fun wheelBy(distance: Float) {
        if (distance == 0f) return
        if (detents.add(distance) > 0) haptic(Feel.TICK)
        view?.let { it.wheelPhase = it.wheelPhase + distance / (WheelModel.DETENT_DP * density) * 4f }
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

    // ---- Haptics ----

    private enum class Feel { TICK, CLICK, RELEASE, FORM, LONG }

    /** A short vibration: the detent tick, the click, the release, a new form, the move mode (the system's predefined effects where it has them). */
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
                    Feel.CLICK, Feel.RELEASE -> VibrationEffect.EFFECT_CLICK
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
    }
}
