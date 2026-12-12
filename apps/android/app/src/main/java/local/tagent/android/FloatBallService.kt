package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Rect
import android.media.AudioManager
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
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.animation.DecelerateInterpolator
import androidx.core.view.ViewCompat
import local.tagent.android.core.AppToggle
import local.tagent.android.core.Area
import local.tagent.android.core.BallSize
import local.tagent.android.core.BallEvent
import local.tagent.android.core.BallGestures
import local.tagent.android.core.BallPlace
import local.tagent.android.core.BallStatus
import local.tagent.android.core.BallTouch
import local.tagent.android.core.Dwell
import local.tagent.android.core.EdgeDock
import local.tagent.android.core.FanButton
import local.tagent.android.core.FanContent
import local.tagent.android.core.FanEffect
import local.tagent.android.core.FanGeometry
import local.tagent.android.core.FanRules
import local.tagent.android.core.FanSession
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.GestureAction
import local.tagent.android.core.GestureAssignment
import local.tagent.android.core.GestureSlot
import local.tagent.android.core.LastPick
import local.tagent.android.core.EdgeParts
import local.tagent.android.core.LineLook
import local.tagent.android.core.LongLine
import local.tagent.android.core.MouseGeometry
import local.tagent.android.core.MouseRules
import local.tagent.android.core.NodeKind
import local.tagent.android.core.NodeRead
import local.tagent.android.core.PickReport
import local.tagent.android.core.PressPick
import local.tagent.android.core.Region
import local.tagent.android.core.RegionRules
import local.tagent.android.core.SwipeRules
import local.tagent.android.core.TouchPlan
import local.tagent.android.core.way
import java.time.LocalDateTime
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball (docs/design/android-floating-ball.md): an accessibility service the person turns on in Android's settings, which draws a ball over
 * every app (an accessibility overlay, so no "draw over other apps" permission). One form; what each gesture does is the person's choice ("Gestures",
 * [GestureAssignment], kept in [FloatBallSettings]), by default:
 * - sideways quickly: Back, a long one Home; held in the sideways region ([SwipeRules.HOLD_MS]): the select-and-capture tool ([BallShots]: the ball
 *   becomes a cursor by the rules of the page's mouse ball, core/FloatBall.kt `MouseRules`; a press in place selects the element under the cursor, a
 *   drag is a region screenshot);
 * - up: open T-Agent, or back to the app before it when T-Agent is in front; down: Recents, a long one the notification shade;
 * - taps: nothing. The ball follows the finger in every direction (after 10 dp); the region the finger is in decides the gesture ([SwipeRules.regionAt]), and a sign beside the ball shows what a lift would do.
 * A long press opens the fan of all actions ([openFan], "The long-press fan" in the design document), or with that switch off moves the ball; the drop point of a move becomes its home; any other gesture leaves it back at home. At the left or right screen edge it rests
 * as a thin line in a narrow window ([EdgeDock], [LineLook]; "Place" and "Look" in the design document): a touch on the line brings the ball out beside
 * the edge and every gesture is the ball's, then it goes back to the line. It stays above the on-screen keyboard and hides while the phone is locked. Its line and ring show whether the app's three background parts work, each in its own segment or arc ([BallStatusWatch], "Status on the edge").
 *
 * Walled off like SkipAdService (test/android-app.test.js checks this file and BallShots.kt): no network, no web view, no engine or cookies, no logs, no
 * injected gestures. It reads which windows are shown (their type and bounds: the keyboard); only while the tool is out, or for the gesture
 * "Screenshot", and only through [BallShots], does it read the nodes under the cursor or the region, take a screenshot, save it to the gallery, write
 * the clipboard (Copy text) or open the share sheet. It performs the system's global actions a gesture is set to, sends the media keys
 * ([mediaKey]), and starts two activities: T-Agent's own [MainActivity] for "Open T-Agent" ([openApp]) and [MusicActivity] for "Open T-Music"
 * ([openMusic]). It writes its own settings ([FloatBallSettings], a preferences file of its own).
 */
class FloatBallService : AccessibilityService(), FloatBallHub.Listener {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var settings: FloatBallSettings
    private lateinit var touch: BallTouch
    private var manager: WindowManager? = null
    private var view: BallView? = null
    private var params: WindowManager.LayoutParams? = null
    private val density: Float get() = resources.displayMetrics.density
    private val ballPx: Float get() = BallView.BALL_DP * density
    /** The ball and its inset from an edge on both sides: a home at an edge keeps the ball BallView.EDGE_INSET_DP in from it. */
    private val placePx: Float get() = (BallView.BALL_DP + 2f * BallView.EDGE_INSET_DP) * density
    private val windowPx: Int get() = (BallView.WINDOW_DP * density).roundToInt()

    /** The limit under which a home is at an edge, in px ([EdgeDock.SNAP_DP]). */
    private val snapPx: Float get() = EdgeDock.SNAP_DP * density

    /** The ball's centre now, in screen px (while the window shows the line: where the ball comes out, at its docked home). */
    private var centreX = 0f
    private var centreY = 0f

    /** The edge the window shows the line at (NONE: it shows the ball), and the line's touch box in screen px while it does. */
    private var lineDock = EdgeDock.NONE
    private var lineBox: Area? = null
    private var popAnimator: ValueAnimator? = null

    /** The size App settings is choosing now (its dialog is open), null when none: what the ball shows for it ([showMeasure]). */
    private var measuring: BallSize? = null

    /** Where the finger holds the ball in the move mode (the ball's centre minus the finger). */
    private var grabX = 0f
    private var grabY = 0f
    private var animator: ValueAnimator? = null

    /** The top of the on-screen keyboard, or null when none is shown. */
    private var keyboardTop: Float? = null
    private var locked = false
    private var lastTickMs = 0L

    /** The long-press fan while it is open: its session (the finger's highlight, the stay's clock) and its drawing in a full-screen window that takes no touch. */
    private var fan: FanSession? = null
    private var fanView: FanView? = null

    /** The ball's button "Hide the keyboard" put the soft keyboard in its hidden mode: the service puts it back when it stops ([toggleKeyboard]). */
    private var keyboardHiddenByBall = false

    /** Placing the ball from the fan: the ball goes under the finger at once instead of keeping its offset from it. */
    private var snapGrab = false
    private var grabbed = false

    /** The gestures as they were at the touch's start (read again at each touch, so a change in App settings takes effect at the next one). */
    private var assignment = GestureAssignment.DEFAULT

    /** A swipe under the finger: where the ball started and the slot a lift would run now. */
    private var swipe: Swipe? = null

    private class Swipe(val homeX: Float, val homeY: Float) {
        var slot: GestureSlot? = null
    }

    /** The select-and-capture tool while it is out (the hold), and the drawings around the ball (the tool's, or a swipe's sign). */
    private lateinit var geometry: MouseGeometry
    private var mouse: Mouse? = null
    private var mouseView: MouseView? = null
    private lateinit var shots: BallShots

    /** The states behind the status on the edge, watched while the ball's window exists and its switch is on (no timer: it is told of each change). */
    private var statusWatch: BallStatusWatch? = null

    /** The last status the watch reported, kept to draw again when the person changes which parts to show (the watch itself reports only on a change of a state). */
    private var status: BallStatus? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        settings = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
        settings.dropOldKeys()
        touch = BallTouch(
            BallTouch.Config(
                slop = BallTouch.SLOP_DP * density,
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

            override fun locked(): Boolean = isLocked()
        })
        manager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        FloatBallHub.listener = this
        FloatBallHub.watch(application)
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
        closeFan(fade = false)
        restoreKeyboard()
        cancelMouse()
        endSwipe()
        if (::shots.isInitialized) shots.shutDown()
        handler.removeCallbacksAndMessages(null)
        removeBall()
        removeMouseView()
        if (FloatBallHub.listener === this) FloatBallHub.listener = null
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
        view?.contentDescription = getString(R.string.float_ball_service_label) // a change of the app's language (Android 13 and later)
        // The other orientation: the tool or a swipe that is out ends (its points belong to the old screen); the home is a fraction of the screen, so the
        // ball takes the same place on the new one. The touch is cancelled too, so a lift after the turn runs nothing.
        if (::touch.isInitialized) for (e in touch.cancel(SystemClock.uptimeMillis())) act(e)
        closeFan(fade = false)
        cancelMouse()
        endSwipe()
        if (::shots.isInitialized) shots.dismiss()
        handler.postDelayed({ if (view != null && !busy()) goHome(animate = false) }, WINDOWS_DELAY_MS)
    }

    // ---- FloatBallHub.Listener ----

    override fun settingsChanged() {
        if (!::settings.isInitialized) return
        refresh()
        // A line at rest takes the touch box chosen now at once; one in use (a finger on it, the ball out) takes it when it settles back (applyRest).
        if (measuring?.way != null) {
            drawMeasure() // a long distance being chosen: the ball stays out and its line follows the slider
            return
        }
        if (view != null && lineDock.docked && !busy()) applyRest()
    }

    /**
     * App settings shows what a size measures while its dialog is open, and hides it after: the outline of the line's touch box (on the line at rest), or
     * for a long distance the ball comes out of the line and a line from it shows the threshold ([drawMeasure]). One state, [measuring].
     */
    override fun showMeasure(size: BallSize?) {
        val before = measuring
        measuring = size
        view?.showBox = size != null && size.way == null
        if (size?.way != null) {
            drawMeasure()
        } else {
            clearMeasureLine()
            // A ball that came out for the measuring goes back to the line a moment after.
            if (before?.way != null && view != null && !busy()) scheduleSettle()
        }
    }

    override fun reachDp(size: BallSize, dp: Int): Int? {
        val way = size.way ?: return null
        if (view == null || !::settings.isInitialized) return null
        val (x, y) = restCentre()
        return LongLine.effectiveDp(way, dp, x, y, screen(), density)
    }

    /**
     * The measuring line of the long distance being chosen ([measuring]): the ball is out beside its edge when it rests as a line (so the line starts
     * where a swipe starts), and a line runs from its centre toward the way, as long as the threshold the swipe needs there ([LongLine], read from the
     * value stored now). Never while a finger is on the ball; the settle draws it again after the touch.
     */
    private fun drawMeasure() {
        val size = measuring ?: return
        val way = size.way ?: return
        val ball = view ?: return
        if (busy()) return
        handler.removeCallbacks(settle)
        if (lineDock.docked) popOut(ball)
        val (x, y) = restCentre()
        if (mouseView == null) showMouseView()
        mouseView?.measure = LongLine.at(way, settings.size(size), x, y, screen(), density)
    }

    /** Takes the measuring line away (a touch on the ball, the dialog closing, the ball hidden); the drawing window goes when nothing else needs it. */
    private fun clearMeasureLine() {
        mouseView?.measure = null
        if (swipe == null && mouse == null) removeMouseView()
    }

    // ---- The window ----

    /** Shows the ball while its switch is on and the phone is not locked; hides it otherwise. */
    private fun refresh() {
        val wanted = settings.show && !locked
        if (wanted && view == null) addBall() else if (!wanted && view != null) removeBall()
        syncStatus()
    }

    /** Watches the status's states while the ball is shown with the status on the edge on; stops watching otherwise. */
    private fun syncStatus() {
        val wanted = view != null && settings.statusEdge
        if (wanted && statusWatch == null) {
            statusWatch = BallStatusWatch(this) { status = it; showStatus() }.also { it.start() }
        } else if (wanted) {
            showStatus() // the person may have chosen other parts to show
        } else {
            stopStatus()
        }
    }

    private fun stopStatus() {
        statusWatch?.stop()
        statusWatch = null
        status = null
        val ball = view ?: return
        ball.parts = null // the plain look
        ViewCompat.setStateDescription(ball, null)
    }

    /**
     * The look of the line and the ring from the last status and the parts the person chose to show, and for TalkBack the shown parts that are not working,
     * in words, the worst first (the drawing itself is not read).
     */
    private fun showStatus() {
        val ball = view ?: return
        val shown = settings.statusParts
        ball.parts = EdgeParts.of(status, shown)
        val words = status?.problems(shown).orEmpty().joinToString(". ") { BallStatusWatch.words(this, it) }
        ViewCompat.setStateDescription(ball, words.ifEmpty { null })
    }

    private fun addBall() {
        val wm = manager ?: return
        val ball = BallView(this)
        ball.contentDescription = getString(R.string.float_ball_service_label)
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
        fit(layout, ball, restDock(), x, y, null) // the line at once when the home is at an edge: no flash of the ball
        try {
            wm.addView(ball, layout)
        } catch (e: Exception) {
            // The system refused the overlay (the service is being turned off): nothing is shown.
            return
        }
        view = ball
        params = layout
    }

    private fun removeBall() {
        stopStatus()
        closeFan(fade = false)
        cancelMouse()
        endSwipe()
        if (::shots.isInitialized) shots.dismiss()
        animator?.cancel()
        animator = null
        popAnimator?.cancel()
        popAnimator = null
        handler.removeCallbacks(settle)
        lineDock = EdgeDock.NONE
        lineBox = null
        measuring = null
        mouseView?.measure = null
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

    /** The edge the home is at ([EdgeDock]): the line rests there. */
    private fun restDock(area: Area = area()): EdgeDock = EdgeDock.of(settings.home, area, placePx, ballPx, snapPx)

    /**
     * The ball's place at rest: its home (on the edge when it is at one), moved up to just above the keyboard only when the keyboard would cover it
     * ([BallPlace.centreAboveKeyboard]); the line's box is what must clear the keyboard at an edge.
     */
    private fun restCentre(): Pair<Float, Float> {
        val area = area()
        val dock = restDock(area)
        val home = EdgeDock.snap(settings.home, dock)
        val extent = if (dock.docked) settings.size(BallSize.LINE_HEIGHT) * density else placePx
        return BallPlace.centreAboveKeyboard(home, area, placePx, keyboardTop, KEYBOARD_MARGIN_DP * density, extent)
    }

    /**
     * Sets [layout] and [ball] for the window's form: the line at [dock] (a narrow touch box at the edge, centred on the ball's height [y]), or, with
     * [dock] NONE, the ball's 48 dp window centred on (x, y). [strip] is the line's box while the ball is out beside it (its part inside the window stays
     * out of the system's Back gesture). The caller updates the window.
     */
    private fun fit(layout: WindowManager.LayoutParams, ball: BallView, dock: EdgeDock, x: Float, y: Float, strip: Area?) {
        centreX = x
        centreY = y
        lineDock = dock
        if (dock.docked) {
            val box = lineBoxAt(dock, y)
            layout.width = box.width.roundToInt()
            layout.height = box.height.roundToInt()
            layout.x = box.left.roundToInt()
            layout.y = box.top.roundToInt()
            lineBox = box
            ball.lineBar = LineLook.bar(dock, y, box, density)
            keepClear(ball, LineLook.exclusion(box, box))
        } else {
            layout.width = windowPx
            layout.height = windowPx
            layout.x = (x - windowPx / 2f).roundToInt()
            layout.y = (y - windowPx / 2f).roundToInt()
            lineBox = strip
            ball.lineBar = null
            val window = Area(layout.x.toFloat(), layout.y.toFloat(), (layout.x + layout.width).toFloat(), (layout.y + layout.height).toFloat())
            keepClear(ball, strip?.let { LineLook.exclusion(it, window) })
        }
    }

    /** The line's touch box at [dock] for a ball height [y], in whole px, of the size chosen in App settings (read now, so a change shows at once). */
    private fun lineBoxAt(dock: EdgeDock, y: Float): Area {
        val raw = LineLook.box(dock, y, area(), density, settings.size(BallSize.LINE_WIDTH).toFloat(), settings.size(BallSize.LINE_HEIGHT).toFloat())
        return Area(raw.left.roundToInt().toFloat(), raw.top.roundToInt().toFloat(), raw.right.roundToInt().toFloat(), raw.bottom.roundToInt().toFloat())
    }

    /**
     * Asks the system to keep [part] (the view's own coordinates; null: nothing) out of its Back gesture, so a slide inward from the line is the ball's
     * swipe and not Back ("Limits" in the design document: the system may ignore it). The box is at most 160 dp tall ([BallSize.LINE_HEIGHT]), under the 200 dp the system allows.
     */
    private fun keepClear(ball: BallView, part: Area?) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        ball.systemGestureExclusionRects = if (part == null) emptyList() else listOf(Rect(part.left.roundToInt(), part.top.roundToInt(), part.right.roundToInt(), part.bottom.roundToInt()))
    }

    private fun updateWindow(ball: BallView, layout: WindowManager.LayoutParams) {
        try {
            manager?.updateViewLayout(ball, layout)
        } catch (e: Exception) {
            // The window is gone.
        }
    }

    /** The line's box and bar for a ball height [y], without touching anything else (the glide of the line, [glideLine]). */
    private fun moveLine(y: Float) {
        val ball = view ?: return
        val layout = params ?: return
        val dock = lineDock
        if (!dock.docked) return
        val box = lineBoxAt(dock, y)
        centreY = y
        layout.y = box.top.roundToInt()
        lineBox = box
        ball.lineBar = LineLook.bar(dock, y, box, density)
        updateWindow(ball, layout)
    }

    /** The line glides to the ball height [y] in [RETURN_MS] (at once when the system's animations are off, as every animator). */
    private fun glideLine(y: Float) {
        val from = centreY
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = RETURN_MS
            interpolator = DecelerateInterpolator()
            addUpdateListener { moveLine(from + (y - from) * it.animatedFraction) }
            start()
        }
    }

    /** The window at rest: the line when the home is at an edge, else the ball at its home. Never while a finger is on it or the ball is out. */
    private fun applyRest() {
        val ball = view ?: return
        val layout = params ?: return
        val (x, y) = restCentre()
        fit(layout, ball, restDock(), x, y, null)
        updateWindow(ball, layout)
    }

    /**
     * A finger touches the line: the window becomes the ball's (the ball comes out beside the edge, at its docked place, growing out of the edge in
     * [POP_MS] unless the system's animations are off). The touch goes on in the same window: the points of every gesture are screen coordinates
     * (`rawX`, `rawY`), so the window's size and place do not change where the finger is.
     */
    private fun popOut(ball: BallView) {
        val layout = params ?: return
        val from = lineDock
        val strip = lineBox
        val (x, y) = restCentre()
        fit(layout, ball, EdgeDock.NONE, x, y, strip)
        updateWindow(ball, layout)
        popAnimator?.cancel()
        if (!ValueAnimator.areAnimatorsEnabled()) return
        val edge = area().let { if (from == EdgeDock.RIGHT) it.right else it.left }
        ball.pivotX = edge - layout.x
        ball.pivotY = windowPx / 2f
        val grow = ValueAnimator.ofFloat(0f, 1f)
        popAnimator = grow
        grow.duration = POP_MS
        grow.interpolator = DecelerateInterpolator()
        grow.addUpdateListener {
            val f = it.animatedFraction
            ball.scaleX = POP_FROM + (1f - POP_FROM) * f
            ball.scaleY = POP_FROM + (1f - POP_FROM) * f
            ball.alpha = f
        }
        grow.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: Animator) {
                ball.scaleX = if (ball.moving) BallView.MOVE_SCALE else 1f
                ball.scaleY = ball.scaleX
                ball.alpha = 1f
                ball.pivotX = windowPx / 2f
                ball.pivotY = windowPx / 2f
                if (popAnimator === grow) popAnimator = null
            }
        })
        grow.start()
    }

    /** The ball goes back to the line a moment after the last touch and glide, so a double tap finds it out (unless a finger or a glide is on). */
    private val settle = Runnable {
        if (view == null || busy() || animator?.isRunning == true) return@Runnable
        if (measuring?.way != null) drawMeasure() else applyRest() // a long distance being chosen keeps the ball out, with its line
    }

    private fun scheduleSettle() {
        handler.removeCallbacks(settle)
        handler.postDelayed(settle, SETTLE_MS)
    }

    private fun moveTo(x: Float, y: Float) {
        val ball = view ?: return
        val layout = params ?: return
        if (lineDock.docked) return // the line is placed by applyRest; the ball moves only once it is out
        centreX = x
        centreY = y
        layout.x = (x - windowPx / 2f).roundToInt()
        layout.y = (y - windowPx / 2f).roundToInt()
        updateWindow(ball, layout)
    }

    /**
     * Back to the home (after every gesture that moved the ball, a new home, the keyboard, a rotation); at an edge the ball then goes back to the line
     * ([scheduleSettle]). A line at rest is only placed again, with no glide.
     */
    private fun goHome(animate: Boolean) {
        if (view == null) return
        animator?.cancel()
        if (lineDock.docked && !busy()) {
            // A line at rest follows the keyboard with a glide of its own; any other change (a rotation, another edge) places it again at once.
            if (animate && restDock() == lineDock) glideLine(restCentre().second) else applyRest()
            return
        }
        val (x, y) = restCentre()
        if (!animate) {
            moveTo(x, y)
            scheduleSettle()
            return
        }
        val fromX = centreX
        val fromY = centreY
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = RETURN_MS
            interpolator = DecelerateInterpolator()
            addUpdateListener { moveTo(fromX + (x - fromX) * it.animatedFraction, fromY + (y - fromY) * it.animatedFraction) }
            addListener(object : AnimatorListenerAdapter() {
                private var cancelled = false
                override fun onAnimationCancel(animation: Animator) {
                    cancelled = true
                }

                override fun onAnimationEnd(animation: Animator) {
                    if (!cancelled) scheduleSettle()
                }
            })
            start()
        }
    }

    /** A finger is on the ball or a move is under way: the keyboard and a rotation wait. */
    private fun busy(): Boolean = view?.touched == true || view?.moving == true || mouse != null || swipe != null || fan != null

    // ---- Windows: the keyboard and the lock ----

    private fun readWindows() {
        locked = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true
        var keyboard: Float? = null
        val bounds = Rect()
        val list = try {
            windows
        } catch (e: Exception) {
            emptyList()
        }
        for (window in list) {
            if (window.display() != Display.DEFAULT_DISPLAY) continue
            if (window.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
                window.getBoundsInScreen(bounds)
                if (!bounds.isEmpty) keyboard = min(keyboard ?: bounds.top.toFloat(), bounds.top.toFloat())
            }
        }
        keyboardTop = keyboard
    }

    private fun AccessibilityWindowInfo.display(): Int = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) displayId else Display.DEFAULT_DISPLAY

    // ---- Touches ----

    private fun onTouch(event: MotionEvent) {
        val ball = view ?: return
        val t = event.eventTime
        val events = when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                animator?.cancel()
                handler.removeCallbacks(settle)
                if (lineDock.docked) popOut(ball)
                if (measuring != null) mouseView?.measure = null // no measuring line under a real touch (the settle draws it again)
                ball.touched = true
                assignment = settings.gestures
                touch.down(event.rawX, event.rawY, t, plan(event.rawX, event.rawY))
            }
            MotionEvent.ACTION_MOVE -> touch.move(event.rawX, event.rawY, t)
            MotionEvent.ACTION_UP -> {
                ball.touched = false
                // A lift at the hold's deadline: the clock decides first, so a held pull is the tool and not a swipe.
                touch.tick(t) + touch.up(event.rawX, event.rawY, t)
            }
            MotionEvent.ACTION_CANCEL -> {
                ball.touched = false
                touch.cancel(t)
            }
            else -> emptyList() // a second finger on the ball changes nothing
        }
        for (e in events) act(e)
        scheduleTick()
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) scheduleSettle()
    }

    /**
     * What this touch needs to know ("Recognition follows the assignment" in the design document): the recognition of the gestures as they are set now,
     * and each way's long threshold from the distance chosen for it and the room the finger has to the screen's edge (none where a lane has one action
     * only). Read at each touch, so a change in App settings takes effect at the next one.
     */
    private fun plan(x: Float, y: Float): TouchPlan {
        val r = BallGestures.recognition(assignment)
        return TouchPlan(r, SwipeRules.reach(r, x, y, screen(), density, settings.longDistances), fan = settings.fanOnLongPress)
    }

    private val tick = Runnable {
        for (e in touch.tick(SystemClock.uptimeMillis())) act(e)
        scheduleTick()
    }

    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        val at = touch.deadline() ?: return
        handler.postDelayed(tick, (at - SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }

    private fun act(event: BallEvent) {
        val ball = view ?: return
        when (event) {
            is BallEvent.Tapped -> run(assignment[event.slot])
            BallEvent.LongPress -> {
                ball.moving = true
                haptic(Feel.LONG)
            }
            is BallEvent.FanOpen -> openFan()
            is BallEvent.FanMove -> fan?.let { fanEffects(it.move(event.x, event.y, event.t)) }
            is BallEvent.FanEnd -> endFan(event.x, event.y, event.t, event.cancelled)
            is BallEvent.Move -> {
                if (!grabbed) {
                    // The ball keeps its offset from the finger (a long press), or, placed from the fan, goes under the finger at once.
                    grabbed = true
                    grabX = if (snapGrab) 0f else centreX - event.x
                    grabY = if (snapGrab) 0f else centreY - event.y
                }
                val (x, y) = BallPlace.clamp(event.x + grabX, event.y + grabY, area(), placePx)
                moveTo(x, y)
            }
            is BallEvent.Drop -> {
                ball.moving = false
                ball.touched = false
                grabX = 0f
                grabY = 0f
                grabbed = false
                snapGrab = false
                if (!event.cancelled) {
                    // Dropped within EdgeDock.SNAP_DP of the left or right edge: the home snaps onto the edge, and the ball is the line from then on.
                    val area = area()
                    val dropped = BallPlace.homeAboveKeyboard(centreX, centreY, area, placePx, keyboardTop, KEYBOARD_MARGIN_DP * density)
                    settings.home = EdgeDock.snap(dropped, EdgeDock.of(dropped, area, placePx, ballPx, snapPx))
                }
                goHome(animate = true)
            }
            BallEvent.SwipeStart -> {
                endSwipe()
                swipe = Swipe(centreX, centreY)
                showMouseView()
            }
            is BallEvent.SwipeMove -> swipeTo(event.dx, event.dy, event.region, event.slot)
            is BallEvent.SwipeEnd -> {
                endSwipe()
                goHome(animate = true)
                val action = event.slot?.let { assignment[it] } ?: GestureAction.NONE
                if (!event.cancelled && action != GestureAction.NONE) {
                    haptic(Feel.CLICK)
                    run(action)
                }
            }
            is BallEvent.ToolStart -> {
                endSwipe()
                haptic(Feel.TICK)
                startMouse(event.x, event.y, SystemClock.uptimeMillis())
            }
            is BallEvent.ToolMove -> moveMouse(event.x, event.y, event.t)
            is BallEvent.ToolEnd -> endMouse(event.x, event.y, event.t, event.cancelled)
        }
    }

    // ---- Swipes and their sign ("Gestures" and "The drag sign" in docs/design/android-floating-ball.md) ----

    /**
     * The ball follows the finger in every direction; the sign beside it, on the side of the finger's region, shows what a lift would do; crossing a long
     * threshold either way, or a border that changes the slot, ticks once.
     */
    private fun swipeTo(dx: Float, dy: Float, region: Region?, slot: GestureSlot?) {
        val s = swipe ?: return
        val (x, y) = BallPlace.clamp(s.homeX + dx, s.homeY + dy, area(), placePx)
        moveTo(x, y)
        if (SwipeRules.crossed(s.slot, slot) || SwipeRules.borderCrossed(s.slot, slot)) haptic(Feel.TICK)
        s.slot = slot
        val action = slot?.let { assignment[it] } ?: GestureAction.NONE
        val icon = MouseView.iconOf(action)
        val gap = MouseView.SIGN_GAP_DP * density
        mouseView?.sign = if (icon == null) null else MouseView.Sign(
            x + (region?.dirX ?: 0f) * gap,
            y + (region?.dirY ?: 0f) * gap,
            icon,
            if (action == GestureAction.OPEN_APP && FloatBallHub.inFront) R.string.gesture_back_to_app else MouseView.wordsOf(action),
        )
    }

    private fun endSwipe() {
        if (swipe == null) return
        swipe = null
        mouseView?.sign = null
        if (mouse == null) removeMouseView()
    }

    // ---- The long-press fan ("The long-press fan" in docs/design/android-floating-ball.md) ----

    /**
     * The long press opens the fan with the finger still down: the buttons are laid out round the ball ([FanGeometry.layout]: the arcs centred on the screen's
     * edge at the ball's height when the ball rests as the line, else on the ball, slid along the edge into the free height), the ball follows the fan's
     * slide, and a full-screen window that takes no touch ([FanView]) draws the dim, the buttons, the column on the opposite edge and the label of the button
     * under the finger. The ball's own window stays as it is and keeps the touch stream (a finger that went down in a window stays with it wherever it
     * goes, as for every swipe), so nothing is resized and nothing intercepts a touch while the fan is closed.
     */
    private fun openFan() {
        if (view == null) return
        closeFan(fade = false)
        val area = area()
        val fanButtons = FanContent.fan(Build.VERSION.SDK_INT, canScreenshot())
        val columnButtons = FanContent.column(keyboardControl() != null)
        val shape = FanGeometry.layout(centreX, centreY, restDock(area), fanButtons.size, columnButtons.size, area, keyboardTop, density)
        val session = FanSession(shape, fanButtons, columnButtons, density)
        val wm = manager ?: return
        val drawing = FanView(this)
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT,
        )
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball fan"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        shots.dismiss() // a selection still shown goes
        // The ball follows the fan's slide along the edge, so its ring never covers a button; it goes home when the fan closes.
        moveTo(centreX, centreY + shape.shiftY)
        val keyboardShown = keyboardTop != null
        val hints = settings.fanHints
        val buttons = fanButtons + columnButtons
        drawing.layout = shape
        drawing.area = area
        drawing.ballX = centreX
        drawing.ballY = centreY
        drawing.icon = buttons.map { Words.fanIcon(it) }
        drawing.pills = buttons.map { button ->
            val under = Words.fanStay(button)?.let { getString(it) }
                ?: if (hints) FanContent.hint(button, assignment)?.let { getString(Words.gestureSlot(it)) } else null
            FanView.Pill(getString(Words.fanTitle(button, FloatBallHub.inFront, keyboardShown)), under, button.group)
        }
        try {
            wm.addView(drawing, layout)
        } catch (e: Exception) {
            goHome(animate = false)
            return // no drawing: the fan does not open (the touch ends as a long press that does nothing)
        }
        fanView = drawing
        fan = session
        haptic(Feel.LONG)
        // The first openings show every name for a moment.
        val before = settings.fanOpened
        if (FanContent.teaching(before)) {
            settings.fanOpened = before + 1
            drawing.teaching = true
            handler.postDelayed(endTeaching, FanRules.LABELS_FOR_MS)
        }
        if (ValueAnimator.areAnimatorsEnabled()) {
            drawing.alpha = 0f
            drawing.animate().alpha(1f).setDuration(FAN_FADE_MS).start()
        }
        // The finger is on the ball, not on a button: nothing is highlighted until it slides.
    }

    private val endTeaching = Runnable { fanView?.teaching = false }

    /** What the session asks for: a tick and the label as the finger comes onto a button, the stay's ring, the choice of a stay-down button, the lift's action. */
    private fun fanEffects(effects: List<FanEffect>) {
        for (effect in effects) when (effect) {
            is FanEffect.Over -> {
                if (effect.target != null) haptic(Feel.TICK)
                fanView?.over = effect.target
                fanView?.progress = 0f
                Choreographer.getInstance().removeFrameCallback(fanFrame)
                if (fan?.deadline() != null) Choreographer.getInstance().postFrameCallback(fanFrame)
            }
            is FanEffect.Chosen -> chooseFan(effect.button)
            is FanEffect.Run -> {
                closeFan(fade = true)
                goHome(animate = true)
                haptic(Feel.CLICK)
                runFan(effect.button)
            }
            FanEffect.Cancel -> {
                closeFan(fade = true)
                goHome(animate = true)
            }
        }
    }

    /** Every frame while a stay-down button is under the finger: the ring fills, and the stay's end chooses it. */
    private val fanFrame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            val session = fan ?: return
            val t = SystemClock.uptimeMillis()
            fanView?.progress = session.progress(t)
            fanEffects(session.tick(t))
            if (fan === session && session.deadline() != null) Choreographer.getInstance().postFrameCallback(this)
        }
    }

    /** The lift (or the system took the touch): a button's action runs, or the fan closes and nothing happens. */
    private fun endFan(x: Float, y: Float, t: Long, cancelled: Boolean) {
        val session = fan ?: return
        fanEffects(if (cancelled) session.cancel() else session.up(x, y, t))
        if (fan != null) closeFan(fade = true) // a session that gave nothing back
    }

    /**
     * A stay-down button was stayed on: the fan closes and the same touch carries on, as the select tool (the ball becomes the cursor under the finger,
     * [BallTouch.fanToTool]) or as the ball's move (the ball goes under the finger, the lift is its new home, [BallTouch.fanToMove]).
     */
    private fun chooseFan(button: FanButton) {
        closeFan(fade = false)
        val events = when (button) {
            FanButton.SELECT -> touch.fanToTool(SystemClock.uptimeMillis())
            FanButton.PLACE_BALL -> {
                snapGrab = true
                touch.fanToMove()
            }
            else -> emptyList()
        }
        for (e in events) act(e)
        scheduleTick()
    }

    /** Closes the fan's window (a 90 ms fade, at once with the system's animations off or when [fade] is false) and forgets the session. */
    private fun closeFan(fade: Boolean) {
        Choreographer.getInstance().removeFrameCallback(fanFrame)
        handler.removeCallbacks(endTeaching)
        fan = null
        val drawing = fanView ?: return
        fanView = null
        if (!fade || !ValueAnimator.areAnimatorsEnabled()) {
            removeFanWindow(drawing)
            return
        }
        drawing.animate().alpha(0f).setDuration(FAN_FADE_MS).withEndAction { removeFanWindow(drawing) }.start()
    }

    private fun removeFanWindow(drawing: FanView) {
        try {
            manager?.removeView(drawing)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    /** What a lift on a button does. The actions run through the same gate as a swipe's ([run]); the ball's own buttons are the service's. */
    private fun runFan(button: FanButton) {
        if (isLocked()) return
        when (button) {
            FanButton.HIDE_BALL -> handler.post {
                // The "Show the ball" switch of App settings turned off; the ball says where it comes back.
                settings.show = false
                refresh()
                shots.tell(R.string.fan_ball_hidden)
            }
            FanButton.BALL_SETTINGS -> openSettings()
            FanButton.KEYBOARD -> toggleKeyboard()
            FanButton.PLACE_BALL -> Unit // chosen by staying on it, not by lifting ([chooseFan])
            else -> button.action?.let { run(it) }
        }
    }

    /** "Ball settings": App settings' Floating ball screen. The service's third activity start (a named exception, with [openApp] and [openMusic]). */
    private fun openSettings() {
        val open = Intent(this, FloatBallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivity(open)
        } catch (e: Exception) {
            // Refused by the system: nothing happens.
        }
    }

    /** The accessibility service's soft keyboard controller (Android 7 and later; the app's minimum is 8), null when the system gives none. */
    private fun keyboardControl(): AccessibilityService.SoftKeyboardController? = try {
        softKeyboardController
    } catch (e: Exception) {
        null
    }

    /**
     * "Hide the keyboard" / "Show the keyboard": with a keyboard on screen the soft keyboard's show mode goes to hidden (the keyboard goes and stays away
     * for every app), and with none on screen it goes back to automatic (the keyboard comes again when a field asks for it; a service cannot make one
     * appear by itself). Android puts the mode back when this service stops, and so does [restoreKeyboard].
     */
    private fun toggleKeyboard() {
        val controller = keyboardControl()
        val hide = keyboardTop != null
        val done = try {
            controller?.setShowMode(if (hide) SHOW_MODE_HIDDEN else SHOW_MODE_AUTO) == true
        } catch (e: Exception) {
            false
        }
        if (done) keyboardHiddenByBall = hide else shots.tell(R.string.fan_keyboard_failed)
    }

    private fun restoreKeyboard() {
        if (!keyboardHiddenByBall) return
        keyboardHiddenByBall = false
        try {
            keyboardControl()?.setShowMode(SHOW_MODE_AUTO)
        } catch (e: Exception) {
            // The service is going away; Android restores the mode with it.
        }
    }

    // ---- The actions ("Gestures" in docs/design/android-floating-ball.md) ----

    /**
     * Runs a gesture's action. Nothing on the lock screen (the ball is hidden there; this guards a gesture in flight), and nothing for an action this
     * phone cannot do ([BallGestures.unavailable]: App settings shows it disabled with the reason). The tool comes only from the hold ([startMouse]).
     */
    private fun run(action: GestureAction) {
        if (!BallGestures.runs(action, isLocked(), Build.VERSION.SDK_INT, canScreenshot())) return
        when (action) {
            GestureAction.BACK -> performGlobalAction(GLOBAL_ACTION_BACK)
            GestureAction.HOME -> performGlobalAction(GLOBAL_ACTION_HOME)
            GestureAction.RECENTS -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            GestureAction.NOTIFICATIONS -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            GestureAction.QUICK_SETTINGS -> performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
            GestureAction.LOCK_SCREEN -> if (Build.VERSION.SDK_INT >= 28) performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            GestureAction.OPEN_APP -> openApp()
            GestureAction.OPEN_MUSIC -> openMusic()
            GestureAction.MEDIA_PLAY_PAUSE -> mediaKey(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            GestureAction.MEDIA_NEXT -> mediaKey(KeyEvent.KEYCODE_MEDIA_NEXT)
            GestureAction.MEDIA_PREVIOUS -> mediaKey(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            GestureAction.SCREENSHOT -> shots.screen()
            GestureAction.SELECT, GestureAction.NONE -> Unit
        }
    }

    /** Whether Android granted the screenshot capability (a ball turned on before it was declared lacks it until it is turned on again). */
    private fun canScreenshot(): Boolean =
        serviceInfo?.capabilities?.let { it and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT != 0 } ?: false

    /**
     * "Open T-Agent": with one of T-Agent's screens in front, back to the app before it (FloatBallHub.back: the task goes behind, the one below shows);
     * else T-Agent's task comes to the front as it is, the way the launcher icon brings it (the launcher's intent with RESET_TASK_IF_NEEDED: an
     * existing task is shown unchanged, nothing is loaded again). An activity start of the service ([openMusic] is the other): Android lets an app whose accessibility service
     * is bound start activities from the background (the system binds it with BIND_ALLOW_BACKGROUND_ACTIVITY_STARTS).
     */
    private fun openApp() {
        when (AppToggle.of(FloatBallHub.inFront, isLocked())) {
            AppToggle.NOTHING -> return
            AppToggle.BACK -> {
                FloatBallHub.back()
                return
            }
            AppToggle.OPEN -> Unit
        }
        val open = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClass(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        try {
            startActivity(open)
        } catch (e: Exception) {
            // Refused by the system: nothing happens.
        }
    }

    /**
     * "Open T-Music": T-Music's task comes to the front as its own launcher icon brings it (its screens ask for the app lock themselves, "Entry points"
     * in docs/design/android-music.md). The second activity the service starts, under the same background-start exception as [openApp].
     */
    private fun openMusic() {
        val music = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClass(this, MusicActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        try {
            startActivity(music)
        } catch (e: Exception) {
            // Refused by the system: nothing happens.
        }
    }

    /**
     * A media key, pressed and released, as a headset's button: Android hands it to the app whose media session plays now (or played last), which may be
     * T-Music or another player. Nothing is read and nothing needs a permission.
     */
    private fun mediaKey(code: Int) {
        val audio = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
    }

    private fun isLocked(): Boolean = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true

    // ---- The select-and-capture tool ("The select-and-capture tool" in docs/design/android-floating-ball.md) ----

    /**
     * One use of the tool, from the hold to the lift: the press point (one corner of the region), the hover's latest read, the press's element (its wait
     * and upgrade, [PressPick]) and whether the cursor left the press point (a region).
     */
    private inner class Mouse {
        var dwell = Dwell.IDLE
        var pressed = false
        var pressX = 0f
        var pressY = 0f
        /** The hover's latest read ([BallShots.pickAt]) and the point it was read at. Dropped with the tool. */
        var hover: NodeRead? = null
        var hoverX = 0f
        var hoverY = 0f
        /** The press: its element, the wait and the upgrade ([PressPick]); its latest read, for "Last selection". */
        var press: PressPick? = null
        var pressRead: NodeRead? = null
        /** The cursor left the press point: the lift is a region screenshot, not the card. */
        var region = false
        var cursorX = 0f
        var cursorY = 0f
        /** When the hover last asked for a read at the cursor without a move (the refresh while still). */
        var hoverAt = 0L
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

    /** The hold: the ball becomes the cursor at once (no stretch), the dwell starts counting, and the node reads begin. */
    private fun startMouse(x: Float, y: Float, t: Long) {
        cancelMouse()
        shots.dismiss() // a selection still shown goes
        animator?.cancel()
        val m = Mouse()
        mouse = m
        shots.beginReads()
        m.dwell = m.dwell.down(x, y, t)
        view?.mouseOut = true
        showMouseView()
        mouseView?.opacity = 1f
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        Choreographer.getInstance().postFrameCallback(mouseFrame)
    }

    /** The finger at (x, y): the ball follows it (natively, no lag), the cursor follows the ball, and the dwell counts. */
    private fun moveMouse(x: Float, y: Float, t: Long) {
        val m = mouse ?: return
        val (bx, by) = geometry.ballFor(x, y, area())
        moveTo(bx, by)
        val waiting = m.dwell.phase == Dwell.Phase.WAITING
        m.dwell = m.dwell.move(x, y, t, MouseRules.DWELL_SLOP * density)
        if (waiting && m.dwell.phase == Dwell.Phase.PRESSED) press(m, t)
        aim(m, bx, by)
    }

    // The cursor for the ball at (bx, by), anywhere on the screen; the region follows it after the press, the hover before.
    private fun aim(m: Mouse, bx: Float, by: Float) {
        val (cx, cy) = geometry.cursorFor(bx, by, area(), screen())
        m.cursorX = cx
        m.cursorY = cy
        if (m.pressed) {
            if (!m.region && hypot(cx - m.pressX, cy - m.pressY) > MouseRules.DWELL_SLOP * density) {
                m.region = true
                m.press?.startRegion()
                mouseView?.locked = null
            }
            if (m.region) mouseView?.selection = RegionRules.normalize(m.pressX, m.pressY, cx, cy)
        } else {
            hoverAt(m, cx, cy)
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
     * The dwell is over: the button goes down at the cursor and the tool locks the element under it (T-Agent's own page included: its accessibility
     * nodes, or the square).
     */
    private fun press(m: Mouse, t: Long) {
        haptic(Feel.CLICK)
        view?.buttonDown = true
        mouseView?.buttonDown = true
        m.pressed = true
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
     * The hover outline at the cursor, everywhere (T-Agent's own page included: its nodes, or nothing where it has none): the element of the latest read
     * while the cursor is still inside it; and a read at the cursor is asked for (the latest point wins).
     */
    private fun hoverAt(m: Mouse, cx: Float, cy: Float) {
        val view = mouseView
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
            if (m.pressed) return@pickAt
            mouseView?.let {
                it.hover = if (hypot(x - m.cursorX, y - m.cursorY) <= MouseRules.DWELL_SLOP * density) read.chain.lastOrNull()?.bounds else it.hover
                it.invalidate()
            }
            // The cursor moved on meanwhile: ask again where it is now.
            if (x != m.cursorX || y != m.cursorY) hoverAt(m, m.cursorX, m.cursorY)
        }
    }

    /** Every frame while the tool is out: the dwell's clock and ring, the press's wait, and the hover's refresh while still. */
    private val mouseFrame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            val m = mouse ?: return
            val t = SystemClock.uptimeMillis()
            if (m.dwell.phase == Dwell.Phase.WAITING) {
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
            if (!m.pressed && t - m.hoverAt >= HOVER_REFRESH_MS) {
                m.hoverAt = t
                hoverAt(m, m.cursorX, m.cursorY)
            }
            mouseView?.let {
                val p = m.dwell.progress(t)
                if (p != it.progress) {
                    it.progress = p
                    it.invalidate()
                }
            }
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    /** The lift (or the system took the touch): the region's screenshot or the element's card ([BallShots]); the ball glides home either way. */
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
        view?.let {
            it.buttonDown = false
            it.mouseOut = false
        }
        removeMouseView()
        goHome(animate = true)
        // The region's screenshot, or the card of the locked element (after the glide home has started: the ball is hidden for the capture). The nodes
        // go with the tool; only the card keeps the chain it shows.
        if (m.pressed && !cancelled) {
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
        shots.endReads()
    }

    /** Ends a tool that is out without a lift (rotation, the ball hidden, the service stopping). */
    private fun cancelMouse() {
        val m = mouse ?: return
        mouse = null
        m.press?.cancel()
        if (::shots.isInitialized) shots.endReads()
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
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
                it.sign = null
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
        layout.title = "T-Agent floating ball drawings"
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

    private enum class Feel { TICK, CLICK, LONG }

    /** A short vibration: a long threshold crossed and the tool coming out, a swipe's action and the tool's press, the move mode (the system's predefined effects where it has them). */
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

        /** The fan fades in and out in this time (at once with the system's animations off). */
        const val FAN_FADE_MS = 90L
        const val RETURN_MS = 220L

        /** The ball comes out of the line in this time (at once with the system's animations off), from [POP_FROM] of its size. */
        const val POP_MS = 120L
        const val POP_FROM = 0.4f

        /** The ball waits this long after the last touch and glide before it goes back to the line, so a second tap of a double tap finds it out. */
        const val SETTLE_MS = 300L
        const val KEYBOARD_MARGIN_DP = 16f
        /** Ticks closer than this are one. */
        const val TICK_GAP_MS = 30L
        /** While the cursor hovers still, the element under it is read again this often (the service is not told when content changes). */
        const val HOVER_REFRESH_MS = 1000L
    }
}
