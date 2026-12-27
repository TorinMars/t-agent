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
import android.os.PowerManager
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
import local.tagent.android.core.BubbleConditions
import local.tagent.android.core.ClipBubble
import local.tagent.android.core.AppToggle
import local.tagent.android.core.Area
import local.tagent.android.core.BallSize
import local.tagent.android.core.BallGestures
import local.tagent.android.core.BallPlace
import local.tagent.android.core.BallStatus
import local.tagent.android.core.Dwell
import local.tagent.android.core.EdgeParts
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
import local.tagent.android.core.Haptic
import local.tagent.android.core.LastPick
import local.tagent.android.core.LensLook
import local.tagent.android.core.LensMark
import local.tagent.android.core.LensSpec
import local.tagent.android.core.LineEdge
import local.tagent.android.core.LineEvent
import local.tagent.android.core.LineFade
import local.tagent.android.core.LineLook
import local.tagent.android.core.LinePlace
import local.tagent.android.core.LinePlan
import local.tagent.android.core.LineSettings
import local.tagent.android.core.LineTouch
import local.tagent.android.core.LineWire
import local.tagent.android.core.LongLine
import local.tagent.android.core.MouseGeometry
import local.tagent.android.core.MouseRules
import local.tagent.android.core.NodeKind
import local.tagent.android.core.NodeRead
import local.tagent.android.core.PageSize
import local.tagent.android.core.PickReport
import local.tagent.android.core.PlaceHandover
import local.tagent.android.core.PressPick
import local.tagent.android.core.PullRules
import local.tagent.android.core.PullStage
import local.tagent.android.core.Region
import local.tagent.android.core.RegionRules
import local.tagent.android.core.TapPass
import java.time.LocalDateTime
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball (docs/design/android-floating-ball.md): an accessibility service the person turns on in Android's settings, which draws a line at the
 * left or right edge of every app (an accessibility overlay, so no "draw over other apps" permission). There is no free ball: the line is the ball's only resting
 * form ([LineSettings], [LineLook]; "The pull from the line (rules)"), and the 48 dp ball window exists only while the fan or the select tool is open. What each
 * gesture does is the person's choice ("Gestures", [GestureAssignment], kept in [FloatBallSettings]); by default:
 * - a pull sideways quickly: Back, a long one Home; every pull shows the lens ([LensView], "The lens (look)"), and pulling on past the pull-out distance for a
 *   moment ([PullRules.RING_MS]) turns the lens into the ball and the select-and-capture tool ([BallShots]: the ball becomes a cursor by the rules of the page's
 *   mouse ball, core/FloatBall.kt `MouseRules`; a press in place selects the element under the cursor, a drag is a region screenshot);
 * - up: open T-Agent, or back to the app before it when T-Agent is in front; down: Recents, a long one the notification shade;
 * - a tap: performed for the person on the window below ([TapPasser]); double tap: nothing. The region the finger is in decides the gesture ([SwipeRules.regionAt]) and the stage of the pull ([LineTouch], [PullStage]) which slot.
 * A long press opens the fan of all actions ([openFan], "The long-press fan" in the design document) with the ball grown out of the line, or with that switch
 * off places the line ([PlaceStart]); the drop point becomes its home. It stays above the on-screen keyboard (it moves only when the keyboard would cover its
 * box) and hides while the phone is locked. Its segments show whether the app's three background parts work ([BallStatusWatch], "Status on the edge").
 *
 * Walled off like SkipAdService (test/android-app.test.js checks this file and BallShots.kt): no network, no web view, no engine or cookies, no logs. The
 * one gesture it performs is the person's own tap on the line, once, at the same point, through [TapPasser] only. It reads which windows are shown (their type and bounds: the keyboard); only while the tool is out, or for the gesture
 * "Screenshot", and only through [BallShots], does it read the nodes under the cursor or the region, take a screenshot, save it to the gallery, write
 * the clipboard (Copy text) or open the share sheet. It performs the system's global actions a gesture is set to, sends the media keys
 * ([mediaKey]), and starts two activities: T-Agent's own [MainActivity] for "Open T-Agent" ([openApp]) and [MusicActivity] for "Open T-Music"
 * ([openMusic]). It writes its own settings ([FloatBallSettings], [LineSettings]: one preferences file of its own).
 */
class FloatBallService : AccessibilityService(), FloatBallHub.Listener {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var settings: FloatBallSettings
    private lateinit var line: LineSettings
    private lateinit var touch: LineTouch
    private var manager: WindowManager? = null
    private val density: Float get() = resources.displayMetrics.density
    private val ballPx: Float get() = BallView.BALL_DP * density

    /** The ball and its inset from an edge on both sides: the ball at its docked place keeps the ball BallView.EDGE_INSET_DP in from the edge. */
    private val placePx: Float get() = (BallView.BALL_DP + 2f * BallView.EDGE_INSET_DP) * density
    private val windowPx: Int get() = (BallView.WINDOW_DP * density).roundToInt()

    /** The line's window: its touch box at the edge, which keeps the touch stream of every gesture (the points are raw screen points). */
    private var view: BallView? = null
    private var params: WindowManager.LayoutParams? = null

    /** Passes a tap on the line to the window below; while it does, the line's window takes no touch. */
    private val passer by lazy { TapPasser(this, handler, ::lineTouchable) }

    /** The edge the line rests at, its centre height in screen px and its touch box in screen px (null while there is no window). */
    private var lineEdge = LineEdge.LEFT
    private var lineY = 0f
    private var lineBox: Area? = null
    private var animator: ValueAnimator? = null

    /** The ball's window, only while the fan or the select tool is open: a 48 dp window that takes no touch, and its centre in screen px. */
    private var ball: BallView? = null
    private var ballParams: WindowManager.LayoutParams? = null
    private var ballX = 0f
    private var ballY = 0f
    private var growAnimator: ValueAnimator? = null

    /** The size App settings is choosing now (its dialog is open), null when none: what the line shows for it ([showMeasure]). */
    private var measuring: PageSize? = null

    /** The top of the on-screen keyboard, or null when none is shown. */
    private var keyboardTop: Float? = null
    private var locked = false
    private var lastTickMs = 0L

    /** A finger is on the line, and where it was last (raw screen px). */
    private var touching = false
    private var lifting = false
    private var downY = 0f
    private var lastRawX = 0f
    private var lastRawY = 0f

    /** The long-press fan while it is open: its session (the finger's highlight, the stay's clock) and its drawing in a full-screen window that takes no touch. */
    private var fan: FanSession? = null
    private var fanView: FanView? = null

    /** The ball's button "Hide the keyboard" put the soft keyboard in its hidden mode: the service puts it back when it stops ([toggleKeyboard]). */
    private var keyboardHiddenByBall = false

    /** The gestures and the plan as they were at the touch's start (read again at each touch, so a change in App settings takes effect at the next one). */
    private var assignment = GestureAssignment.DEFAULT
    private var plan: LinePlan? = null

    /** The pull's lens: its window ([LensView], full screen, no touch), the last frame it showed and whether a lens is shown. */
    private var lens: LensView? = null
    private var lensShown = false
    private var lensSpec: LensSpec? = null
    private var lensRegion: Region? = null
    private var lensStage = PullStage.NONE
    private var lensPullDp = 0f

    /** "Place the line" under the finger: the line's own edge until a hand-over from the fan has moved far enough. */
    private var placing = false
    private var placeEdge = LineEdge.LEFT
    private var handover: PlaceHandover? = null

    /** The select-and-capture tool while it is out, and the drawings around the ball (the tool's). */
    private lateinit var geometry: MouseGeometry
    private var mouse: Mouse? = null
    private var mouseView: MouseView? = null
    private lateinit var shots: BallShots

    /** The bubble that shows what another device copied, beside the line. */
    private var bubble: ClipBubbleWindow? = null

    /** The panel "Recent clipboard"; it keeps the last list in memory while the service runs. */
    private var recent: RecentClipboardWindow? = null

    /** The states behind the status on the edge, watched while the line's window exists and its switch is on (no timer: it is told of each change). */
    private var statusWatch: BallStatusWatch? = null

    /** The last status the watch reported, kept to draw again when the person changes which parts to show (the watch itself reports only on a change of a state). */
    private var status: BallStatus? = null
    private var edgeParts: EdgeParts? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        val store = PrefsStore(this, FloatBallSettings.PREFS)
        settings = FloatBallSettings(store)
        line = LineSettings(store)
        settings.dropOldKeys()
        touch = LineTouch(LineTouch.Config(density = density))
        geometry = MouseGeometry(density)
        shots = BallShots(this, handler, object : BallShots.Host {
            override fun hideForCapture(hidden: Boolean) {
                val visibility = if (hidden) View.INVISIBLE else View.VISIBLE
                view?.visibility = visibility
                ball?.visibility = visibility
                bubble?.setHidden(hidden)
                recent?.setHidden(hidden)
                if (hidden) removeMouseView()
            }

            override fun screen(): Area = this@FloatBallService.screen()

            override fun area(): Area = this@FloatBallService.area()

            override fun ballHome(): Area {
                val (x, y) = dockedBall()
                val half = windowPx / 2f
                return Area(x - half, y - half, x + half, y + half)
            }

            override fun locked(): Boolean = isLocked()
        })
        manager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        bubble = ClipBubbleWindow(this, handler, object : ClipBubbleWindow.Host {
            override fun line(): Triple<LineEdge, Area, Float>? = lineBox?.let { Triple(lineEdge, it, lineY) }

            override fun area(): Area = this@FloatBallService.area()

            override fun keyboardTop(): Float? = keyboardTop

            override fun done() = haptic(Haptic.CLICK)

            override fun locked(): Boolean = isLocked()
        })
        recent = RecentClipboardWindow(this, handler, object : RecentClipboardWindow.Host {
            override fun line(): Pair<LineEdge, Float>? = if (view == null) null else lineEdge to lineY

            override fun area(): Area = this@FloatBallService.area()

            override fun keyboardTop(): Float? = keyboardTop

            override fun done() = haptic(Haptic.CLICK)

            override fun locked(): Boolean = isLocked()
        })
        FloatBallHub.listener = this
        FloatBallHub.watch(application)
        readWindows()
        refresh()
        migrationNotice()
    }

    /**
     * A ball that was free in the middle of the screen became the line at its nearest edge when its home was read ([LineSettings.home]): tell it once, the way
     * "Hide the line" tells (a short message), then forget it.
     */
    private fun migrationNotice() {
        line.home // reading the stored home migrates a free ball and flags the notice
        if (!line.migrationNoticeDue) return
        line.clearMigrationNotice()
        handler.postDelayed({ shots.tell(R.string.line_migrated) }, MIGRATION_NOTICE_DELAY_MS)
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
        endPlace()
        endPull()
        if (::shots.isInitialized) shots.shutDown()
        handler.removeCallbacksAndMessages(null)
        removeLine()
        recent?.forget()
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
        if (keyboardBefore != keyboardTop && !busy()) placeLine(animate = true)
        if (keyboardBefore != keyboardTop) {
            bubble?.place()
            recent?.place()
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        view?.contentDescription = getString(R.string.float_ball_service_label) // a change of the app's language (Android 13 and later)
        // The other orientation: a pull, the tool or a place that is out ends (its points belong to the old screen); the home is a fraction of the screen, so
        // the line takes the same place on the new one. The touch is cancelled too, so a lift after the turn runs nothing.
        if (::touch.isInitialized) for (e in touch.cancel(SystemClock.uptimeMillis())) act(e)
        bubble?.dismiss(animate = false)
        recent?.close(animate = false)
        closeFan(fade = false)
        hideBall()
        cancelMouse()
        endPlace()
        endPull()
        if (::shots.isInitialized) shots.dismiss()
        handler.postDelayed({ if (view != null && !busy()) placeLine(animate = false) }, WINDOWS_DELAY_MS)
    }

    // ---- FloatBallHub.Listener ----

    override fun settingsChanged() {
        if (!::settings.isInitialized) return
        refresh()
        // A line at rest takes the touch box chosen now at once; one in use (a finger on it) takes it when the touch is over.
        if (measuring?.way != null) {
            drawMeasure() // a long distance being chosen: its line follows the slider
            return
        }
        if (view != null && !busy()) placeLine(animate = false)
    }

    /**
     * App settings shows what a size measures while its dialog is open, and hides it after: the outline of the line's touch box, or for a long distance a
     * line from the line's place toward the way, as long as the threshold ([drawMeasure]). One state, [measuring].
     */
    override fun showMeasure(size: PageSize?) {
        measuring = size
        view?.showBox = size != null && size.way == null
        if (size?.way != null) drawMeasure() else clearMeasureLine()
    }

    override fun reachDp(size: PageSize, dp: Int): Int? {
        val way = measureWay(size) ?: return null
        if (view == null || !::settings.isInitialized) return null
        val (x, y) = measureStart()
        return LongLine.effectiveDp(way, dp, x, y, screen(), density)
    }

    /**
     * The way a long distance measures from the line: a sideways pull goes only into the screen (away from the line's edge), so "left" and "right" both
     * measure that way; up and down as they are.
     */
    private fun measureWay(size: PageSize): Region? {
        val way = size.way ?: return null
        return if (way.sideways) (if (lineEdge == LineEdge.LEFT) Region.RIGHT else Region.LEFT) else way
    }

    /** Where the measuring line starts: the middle of the line's touch box. */
    private fun measureStart(): Pair<Float, Float> {
        val box = lineBox
        return if (box != null) (box.left + box.right) / 2f to lineY else dockedBall()
    }

    /**
     * The measuring line of the long distance being chosen ([measuring]): a line runs from the line's place toward the way, as long as the threshold the pull
     * needs there ([LongLine], read from the value stored now). Never while a finger is on the line.
     */
    private fun drawMeasure() {
        val size = measuring ?: return
        val way = measureWay(size) ?: return
        if (view == null || busy()) return
        val (x, y) = measureStart()
        if (mouseView == null) showMouseView()
        mouseView?.measure = LongLine.at(way, line.pullDistances.of(way), x, y, screen(), density)
    }

    /** Takes the measuring line away (a touch on the line, the dialog closing, the line hidden); the drawing window goes when nothing else needs it. */
    private fun clearMeasureLine() {
        mouseView?.measure = null
        if (mouse == null) removeMouseView()
    }

    // ---- The line's window ----

    /** Shows the line while its switch is on and the phone is not locked; hides it otherwise. */
    override fun showCopied(item: CopiedItem) {
        if (!::settings.isInitialized) return
        readWindows() // the keyboard and the lock as they are now
        refresh()
        val conditions = BubbleConditions(
            serviceRunning = true,
            lineShown = view != null,
            appOn = item.appOn,
            phoneShares = item.phoneShares,
            switchOn = ClipboardSync.bubbleOn(this),
            screenInteractive = (getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive == true,
            locked = isLocked(),
            entryKind = item.kind,
            ownEntry = item.ownEntry,
        )
        if (!ClipBubble.shows(conditions) || recent?.isOpen == true) return
        wakeLine()
        bubble?.show(item)
    }

    private fun refresh() {
        val wanted = settings.show && !locked
        if (wanted && view == null) addLine() else if (!wanted && view != null) removeLine()
        syncStatus()
    }

    /** Watches the status's states while the line is shown with the status on the edge on; stops watching otherwise. */
    private fun syncStatus() {
        val wanted = view != null && settings.statusEdge
        if (wanted && statusWatch == null) {
            statusWatch = BallStatusWatch(this, calm = true) { status = it; showStatus() }.also { it.start() }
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
        edgeParts = null
        view?.let {
            it.parts = null // the plain look
            ViewCompat.setStateDescription(it, null)
        }
        ball?.parts = null
    }

    /**
     * The look of the line and the ring from the last status and the parts the person chose to show, and for TalkBack the shown parts that are not working,
     * in words, the worst first (the drawing itself is not read).
     */
    private fun showStatus() {
        val line = view ?: return
        val shown = settings.statusParts
        val before = edgeParts
        edgeParts = EdgeParts.of(status, shown)
        line.parts = edgeParts
        ball?.parts = edgeParts
        if (before != edgeParts) wakeLine() // a new state is noticed: full again, then fading 3 s later
        val words = status?.problems(shown).orEmpty().joinToString(". ") { BallStatusWatch.words(this, it) }
        ViewCompat.setStateDescription(line, words.ifEmpty { null })
    }

    private fun addLine() {
        val wm = manager ?: return
        val bar = BallView(this)
        bar.contentDescription = getString(R.string.float_ball_service_label)
        bar.setOnTouchListener { _, event -> onTouch(event); true }
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_SPLIT_TOUCH or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(1, 1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        val (edge, y) = restLine()
        fitLine(layout, bar, edge, y)
        try {
            wm.addView(bar, layout)
        } catch (e: Exception) {
            // The system refused the overlay (the service is being turned off): nothing is shown.
            return
        }
        view = bar
        params = layout
        wakeLine()
    }

    /** The time the line was last touched, shown or changed in state ([LineFade]). */
    private var lineActiveMs = 0L

    private val fadeLine = Runnable { settleLine() }

    /** The line is full at once and its 3 s of rest start again (a touch, a new state, the line shown). */
    private fun wakeLine() {
        lineActiveMs = SystemClock.uptimeMillis()
        settleLine()
    }

    /** Puts the line at the opacity [LineFade] gives now (the fall is a short fade, the rise at once) and sets the one timer that makes the next fall. */
    private fun settleLine() {
        val bar = view ?: return
        handler.removeCallbacks(fadeLine)
        val now = SystemClock.uptimeMillis()
        val out = ball != null
        val goal = LineFade.target(lineActiveMs, now, touching, out)
        bar.animate().cancel()
        if (goal < bar.alpha && goal > 0f && ValueAnimator.areAnimatorsEnabled()) {
            bar.animate().alpha(goal).setDuration(LineFade.FADE_MS).start()
        } else {
            bar.alpha = goal
        }
        LineFade.fadeDelayMs(lineActiveMs, now, touching, out)?.let { handler.postDelayed(fadeLine, it) }
    }

    /** The line's window takes touches, or lets them through to the window below. */
    private fun lineTouchable(on: Boolean) {
        val bar = view ?: return
        val layout = params ?: return
        layout.flags = if (on) {
            layout.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        } else {
            layout.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        updateWindow(bar, layout)
    }

    /** A tap on the line, with "Pass to the app below": performed at the point of the finger's down, when [TapPass.allowed] says so. */
    private fun passTap(x: Float, y: Float) {
        // At the lift's own event the finger is up already although [touching] is still set ([lifting]).
        if (!TapPass.allowed(isLocked(), touching && !lifting, fan != null, mouse != null || ball != null, placing, passer.passing)) return
        passer.pass(x, y)
    }

    private fun removeLine() {
        stopStatus()
        closeFan(fade = false)
        passer.reset()
        bubble?.dismiss(animate = false)
        recent?.close(animate = false)
        hideBall()
        cancelMouse()
        endPlace()
        endPull()
        if (::shots.isInitialized) shots.dismiss()
        animator?.cancel()
        animator = null
        lineBox = null
        measuring = null
        mouseView?.measure = null
        val bar = view ?: return
        handler.removeCallbacks(fadeLine)
        bar.animate().cancel()
        view = null
        params = null
        try {
            manager?.removeView(bar)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    /** The screen without its system bars, where the line and the ball may be. */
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

    /** The line's inset from the screen's edge in px ([LineSettings.inset]: for a phone whose system ignores the Back gesture's exclusion). */
    private val insetPx: Float get() = line.inset * density

    /** The height of the line's touch box in px, as chosen in App settings (read now, so a change shows at once). */
    private val boxHeightPx: Float get() = settings.size(BallSize.LINE_HEIGHT) * density

    /**
     * The line's place at rest: the edge and the height of its home, the height moved up to just above the keyboard only when the keyboard would cover its
     * touch box ([LinePlace.centreY]).
     */
    private fun restLine(): Pair<LineEdge, Float> {
        val home = line.home
        val y = LinePlace.centreY(home, area(), placePx, boxHeightPx, keyboardTop, KEYBOARD_MARGIN_DP * density)
        return home.edge to y
    }

    /** Where the ball comes out beside the line: docked at the line's edge, its centre [BallView.EDGE_INSET_DP] plus its radius from the (inset) edge, at the line's height. */
    private fun dockedBall(): Pair<Float, Float> {
        val inside = LinePlace.insetArea(area(), insetPx)
        val x = if (lineEdge == LineEdge.LEFT) inside.left + placePx / 2f else inside.right - placePx / 2f
        return x to lineY
    }

    /** The line's touch box at [edge] for a height [y], in whole px, of the size chosen in App settings. */
    private fun lineBoxAt(edge: LineEdge, y: Float): Area {
        val raw = LinePlace.box(edge, y, area(), density, line.inset.toFloat(), settings.size(BallSize.LINE_WIDTH).toFloat(), settings.size(BallSize.LINE_HEIGHT).toFloat())
        return Area(raw.left.roundToInt().toFloat(), raw.top.roundToInt().toFloat(), raw.right.roundToInt().toFloat(), raw.bottom.roundToInt().toFloat())
    }

    /** Sets [layout] and [bar] for the line at [edge] with its centre at height [y]. The caller updates the window. */
    private fun fitLine(layout: WindowManager.LayoutParams, bar: BallView, edge: LineEdge, y: Float) {
        lineEdge = edge
        lineY = y
        val box = lineBoxAt(edge, y)
        layout.width = box.width.roundToInt()
        layout.height = box.height.roundToInt()
        layout.x = box.left.roundToInt()
        layout.y = box.top.roundToInt()
        lineBox = box
        bubble?.place()
        bar.lineBar = LineLook.bar(edge.dock, y, box, density)
        keepClear(bar, LineLook.exclusion(box, box))
    }

    /**
     * Asks the system to keep [part] (the view's own coordinates; null: nothing) out of its Back gesture, so a slide inward from the line is the line's pull
     * and not Back ("Limits" in the design document: the system may ignore it). The box is at most 160 dp tall ([BallSize.LINE_HEIGHT]), under the 200 dp the system allows.
     */
    private fun keepClear(bar: BallView, part: Area?) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        bar.systemGestureExclusionRects = if (part == null) emptyList() else listOf(Rect(part.left.roundToInt(), part.top.roundToInt(), part.right.roundToInt(), part.bottom.roundToInt()))
    }

    private fun updateWindow(target: View, layout: WindowManager.LayoutParams) {
        try {
            manager?.updateViewLayout(target, layout)
        } catch (e: Exception) {
            // The window is gone.
        }
    }

    /** The line's box and bar for a height [y] at the edge it has, without touching anything else (the glide of the line, [glideLine]). */
    private fun moveLine(y: Float) {
        val bar = view ?: return
        val layout = params ?: return
        lineY = y
        val box = lineBoxAt(lineEdge, y)
        layout.y = box.top.roundToInt()
        lineBox = box
        bar.lineBar = LineLook.bar(lineEdge.dock, y, box, density)
        updateWindow(bar, layout)
        bubble?.place()
    }

    /** The line glides to the height [y] in [RETURN_MS] (at once when the system's animations are off, as every animator). */
    private fun glideLine(y: Float) {
        animator?.cancel()
        val from = lineY
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = RETURN_MS
            interpolator = DecelerateInterpolator()
            addUpdateListener { moveLine(from + (y - from) * it.animatedFraction) }
            start()
        }
    }

    /**
     * The line at its place at rest: its home's edge and height, moved up to just above the keyboard only when the keyboard would cover it. A line at its
     * edge that only has to follow the keyboard glides ([animate]); any other change (a rotation, another edge, a new box) places it again at once. Never
     * while a finger is on it or the ball is out.
     */
    private fun placeLine(animate: Boolean) {
        val bar = view ?: return
        val layout = params ?: return
        animator?.cancel()
        val (edge, y) = restLine()
        if (animate && edge == lineEdge && lineBoxAt(edge, y).let { it.left.roundToInt() == layout.x && it.width.roundToInt() == layout.width && it.height.roundToInt() == layout.height }) {
            if (y != lineY) glideLine(y)
            return
        }
        fitLine(layout, bar, edge, y)
        updateWindow(bar, layout)
    }

    /** A finger is on the line, a pull, the place or the tool is under way, or the fan or the ball is out: the keyboard and a rotation wait. */
    private fun busy(): Boolean = touching || mouse != null || fan != null || placing || ball != null

    // ---- The ball's window (the fan and the select tool only) ----

    /**
     * The ball's 48 dp window at ([x], [y]), added over the line while the fan or the tool is open. It takes no touch (the line's window keeps the stream of
     * the touch that opened it). With [grow] it comes out of the line's edge in [POP_MS] (at once with the system's animations off).
     */
    private fun showBall(x: Float, y: Float, grow: Boolean) {
        if (ball != null) {
            moveBall(x, y)
            return
        }
        val wm = manager ?: return
        val drawing = BallView(this)
        drawing.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        drawing.parts = edgeParts
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(windowPx, windowPx, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball (out)"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        layout.x = (x - windowPx / 2f).roundToInt()
        layout.y = (y - windowPx / 2f).roundToInt()
        try {
            wm.addView(drawing, layout)
        } catch (e: Exception) {
            return // no ball: the tool still works with its cursor
        }
        ball = drawing
        ballParams = layout
        ballX = x
        ballY = y
        settleLine() // the line is not drawn while the ball is out (its window keeps the touch stream)
        if (grow) growBall(drawing)
    }

    /** The ball grows out of the screen's edge the line is at, from [POP_FROM] of its size, in [POP_MS]. */
    private fun growBall(drawing: BallView) {
        growAnimator?.cancel()
        growAnimator = null
        if (!ValueAnimator.areAnimatorsEnabled()) return
        val inside = area()
        val edge = if (lineEdge == LineEdge.RIGHT) inside.right else inside.left
        drawing.pivotX = edge - (ballParams?.x ?: 0)
        drawing.pivotY = windowPx / 2f
        val grow = ValueAnimator.ofFloat(0f, 1f)
        growAnimator = grow
        grow.duration = POP_MS
        grow.interpolator = DecelerateInterpolator()
        grow.addUpdateListener {
            val f = it.animatedFraction
            drawing.scaleX = POP_FROM + (1f - POP_FROM) * f
            drawing.scaleY = POP_FROM + (1f - POP_FROM) * f
            drawing.alpha = f
        }
        grow.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: Animator) {
                drawing.scaleX = 1f
                drawing.scaleY = 1f
                drawing.alpha = 1f
                if (growAnimator === grow) growAnimator = null
            }
        })
        grow.start()
    }

    private fun moveBall(x: Float, y: Float) {
        val drawing = ball ?: return
        val layout = ballParams ?: return
        ballX = x
        ballY = y
        layout.x = (x - windowPx / 2f).roundToInt()
        layout.y = (y - windowPx / 2f).roundToInt()
        updateWindow(drawing, layout)
    }

    /** The ball goes back into the line: its window is removed and the line is bright again. */
    private fun hideBall() {
        growAnimator?.cancel()
        growAnimator = null
        val drawing = ball ?: return
        ball = null
        ballParams = null
        wakeLine()
        try {
            manager?.removeView(drawing)
        } catch (e: Exception) {
            // Already gone.
        }
    }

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
        val bar = view ?: return
        // While a tap is being passed on, what still arrives here (the performed tap itself before the window is untouchable) is not acted on.
        if (passer.passing || event.downTime <= passer.endedAt) return
        val t = event.eventTime
        lifting = event.actionMasked == MotionEvent.ACTION_UP
        lastRawX = event.rawX
        lastRawY = event.rawY
        val events = when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                animator?.cancel()
                if (measuring != null) mouseView?.measure = null // no measuring line under a real touch
                touching = true
                wakeLine()
                downY = event.rawY
                assignment = settings.gestures
                val now = plan(event.rawX, event.rawY)
                plan = now
                touch.down(event.rawX, event.rawY, t, now)
            }
            MotionEvent.ACTION_MOVE -> touch.move(event.rawX, event.rawY, t)
            MotionEvent.ACTION_UP -> {
                // A lift at a deadline (the ring's end, the long press): the clock decides first, so a held pull is the tool and not a lift.
                touch.tick(t) + touch.up(event.rawX, event.rawY, t)
            }
            MotionEvent.ACTION_CANCEL -> {
                touch.cancel(t)
            }
            else -> emptyList() // a second finger on the line changes nothing
        }
        for (e in events) act(e)
        lifting = false
        scheduleTick()
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) touchOver()
    }

    /** The touch is over: the line takes its place again (the keyboard or a new setting may have changed it meanwhile). */
    private fun touchOver() {
        touching = false
        wakeLine()
        if (view != null && !busy()) placeLine(animate = true)
        if (measuring?.way != null) drawMeasure() // a long distance being chosen: its line comes back after the touch
    }

    /**
     * What this touch needs to know ("Recognition follows the assignment" in the design document): the recognition of the gestures as they are set now, each
     * way's long threshold from the distance chosen for it and the room the finger has to the screen's edge, and the pull-out distances (none where a way
     * has one action only or the hold does nothing). Read at each touch, so a change in App settings takes effect at the next one.
     */
    private fun plan(x: Float, y: Float): LinePlan =
        LinePlan.of(assignment, x, y, screen(), density, line.pullDistances, lineEdge, fan = settings.fanOnLongPress).copy(area = area())

    private val tick = Runnable {
        for (e in touch.tick(SystemClock.uptimeMillis())) act(e)
        scheduleTick()
    }

    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        val at = touch.deadline() ?: return
        handler.postDelayed(tick, (at - SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }

    private fun act(event: LineEvent) {
        if (view == null) return
        when (event) {
            is LineEvent.Tapped -> {
                val action = assignment[event.slot]
                if (action == GestureAction.PASS_TAP) passTap(event.x, event.y) else run(action)
            }
            is LineEvent.FanOpen -> openFan()
            is LineEvent.FanMove -> fan?.let { fanEffects(it.move(event.x, event.y, event.t)) }
            is LineEvent.FanEnd -> endFan(event.x, event.y, event.t, event.cancelled)
            is LineEvent.PlaceStart -> startPlace(event.edge, event.haptic)
            is LineEvent.PlaceMove -> movePlace(event.x, event.y, event.edge, event.haptic)
            is LineEvent.PlaceDrop -> dropPlace(event.x, event.y, event.edge, event.cancelled)
            LineEvent.PullStart -> startPull()
            is LineEvent.PullMove -> pullTo(event)
            is LineEvent.StageChanged -> {
                haptic(event.haptic)
                if (event.stage == PullStage.NONE) hideLens(shrink = true) // pulled back under the armed distance: the lens shrinks into the edge
            }
            is LineEvent.PullEnd -> {
                hideLens(shrink = true)
                val action = event.slot?.let { assignment[it] } ?: GestureAction.NONE
                if (!event.cancelled && action != GestureAction.NONE) run(action)
            }
            is LineEvent.ToolStart -> {
                hideLens() // the lens turns into the ball
                startMouse(event.x, event.y, SystemClock.uptimeMillis())
            }
            is LineEvent.ToolMove -> moveMouse(event.x, event.y, event.t)
            is LineEvent.ToolEnd -> endMouse(event.x, event.y, event.t, event.cancelled)
        }
    }

    // ---- The pull and its lens ("The pull from the line (rules)" and "The lens (look)" in docs/design/android-floating-ball.md) ----

    private val removeLens = Runnable { removeLensWindow() }

    /** The finger left the 10 dp circle: the lens window is added (a full-screen window that takes no touch); the line's own window keeps the touch stream. */
    private fun startPull() {
        handler.removeCallbacks(removeLens)
        lensShown = false
        lensSpec = null
        if (lens != null) return
        val wm = manager ?: return
        val drawing = LensView(this)
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT,
        )
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball lens"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        try {
            wm.addView(drawing, layout)
        } catch (e: Exception) {
            return // no lens: the pull still runs its action
        }
        lens = drawing
    }

    /** The mark of an action on the lens: the Back chevron for Back, the action's icon for another, nothing for None. */
    private fun markOf(action: GestureAction): LensMark {
        if (action == GestureAction.BACK) return LensMark.Chevron
        return MouseView.iconOf(action)?.let { LensMark.Icon(it) } ?: LensMark.None
    }

    /** The finger is [PullMove.pullDp] from where it touched, in a region and at a stage: the lens shows what a lift would run now. */
    private fun pullTo(event: LineEvent.PullMove) {
        val drawing = lens ?: return
        val now = plan ?: return
        val region = event.region
        lensRegion = region
        lensStage = event.stage
        lensPullDp = event.pullDp
        if (region == null || !now.active(region)) {
            hideLens(shrink = lensShown)
            return
        }
        val top = if (drawing.width > 0) IntArray(2).also { drawing.getLocationOnScreen(it) }[1] else 0
        val fingerY = (downY + event.dy - top) / density
        val shortMark = markOf(assignment[PullRules.shortSlot(region)])
        val longMark = markOf(assignment[PullRules.longSlot(region)])
        val longDp = now.longAt(region)?.let { it / density }
        val ring = touch.ringProgress(SystemClock.uptimeMillis())
        val spec = LineWire.spec(lineEdge, region, event.stage, event.pullDp, fingerY, longDp, shortMark, longMark, ring)
        if (spec == null) {
            hideLens(shrink = lensShown)
            return
        }
        lensSpec = spec
        lensShown = true
        drawing.update(spec)
        scheduleRing()
    }

    /** While the ring fills (the RING stage) the lens is drawn again every frame with the ring's progress. */
    private fun scheduleRing() {
        Choreographer.getInstance().removeFrameCallback(ringFrame)
        if (lensStage == PullStage.RING) Choreographer.getInstance().postFrameCallback(ringFrame)
    }

    private val ringFrame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            val spec = lensSpec ?: return
            if (lensStage != PullStage.RING || !lensShown) return
            lens?.update(spec.withRing(touch.ringProgress(SystemClock.uptimeMillis())))
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    /** The lens goes: shrinking back into the edge in [LensLook.SHRINK_MS] (a cancel, a lift), or at once when it turns into the ball. */
    private fun hideLens(shrink: Boolean = true) {
        Choreographer.getInstance().removeFrameCallback(ringFrame)
        val drawing = lens ?: return
        if (lensShown) {
            // A full ring does not shrink with the lens: the lens runs back into the edge as the ball comes out of it.
            lensSpec?.takeIf { it.ringProgress > 0f }?.let { drawing.update(it.withRing(0f)) }
            if (shrink) drawing.update(null, shrink = true) else drawing.update(null)
        }
        lensShown = false
        lensSpec = null
        handler.removeCallbacks(removeLens)
        handler.postDelayed(removeLens, LensLook.SHRINK_MS + LENS_LEAVE_MS)
    }

    private fun removeLensWindow() {
        Choreographer.getInstance().removeFrameCallback(ringFrame)
        handler.removeCallbacks(removeLens)
        val drawing = lens ?: return
        lens = null
        lensShown = false
        lensSpec = null
        try {
            manager?.removeView(drawing)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    /** The pull ends without the lift's own call (rotation, the line hidden, the service stopping): no lens. */
    private fun endPull() {
        hideLens(shrink = false)
        removeLensWindow()
    }

    // ---- Place the line ("Place the line" in "The pull from the line (rules)") ----

    /** The line is picked up: it follows the finger's height, and the half of the screen the finger is in is its edge. */
    private fun startPlace(edge: LineEdge, feel: Haptic) {
        placing = true
        animator?.cancel()
        handler.removeCallbacks(removeLens)
        view?.moving = true
        haptic(feel)
        placeEdge = lineEdge
        val shown = handover?.edge(lastRawX, lastRawY, edge) ?: edge
        placeEdge = shown
        movePlaceLine(shown, lastRawY)
    }

    private fun movePlace(x: Float, y: Float, edge: LineEdge, feel: Haptic) {
        if (!placing) return
        val shown = handover?.edge(x, y, edge) ?: edge
        // The tick is the edge changing as the person sees it: with the hand-over the line stays at its edge for a while, so the rule's tick would be too early.
        haptic(if (handover != null) (if (shown != placeEdge) Haptic.TICK else Haptic.NONE) else feel)
        placeEdge = shown
        movePlaceLine(shown, y)
    }

    private fun movePlaceLine(edge: LineEdge, fingerY: Float) {
        val bar = view ?: return
        val layout = params ?: return
        fitLine(layout, bar, edge, LinePlace.followY(fingerY, area(), placePx))
        updateWindow(bar, layout)
    }

    /** The lift: the line is dropped at its edge and height and that is its home; a cancelled touch keeps the old home. */
    private fun dropPlace(x: Float, y: Float, edge: LineEdge, cancelled: Boolean) {
        if (!placing) return
        val shown = handover?.edge(x, y, edge) ?: edge
        if (!cancelled) {
            line.home = LinePlace.dropped(shown, y, area(), placePx, keyboardTop, KEYBOARD_MARGIN_DP * density)
        }
        endPlace()
        placeLine(animate = false)
    }

    private fun endPlace() {
        placing = false
        handover = null
        view?.moving = false
    }

    // ---- The long-press fan ("The long-press fan" in docs/design/android-floating-ball.md) ----

    /**
     * The long press opens the fan with the finger still down: the ball grows out of the line at its docked place, the buttons are laid out round it
     * ([FanGeometry.layout]: the arcs centred on the screen's edge at the line's height, slid along the edge into the free height), the ball follows the fan's
     * slide, and a full-screen window that takes no touch ([FanView]) draws the dim, the buttons, the column on the opposite edge and the label of the button
     * under the finger. The line's own window stays as it is and keeps the touch stream (a finger that went down in a window stays with it wherever it
     * goes, as for every gesture), so nothing is resized and nothing intercepts a touch while the fan is closed.
     */
    private fun openFan() {
        bubble?.dismiss(animate = true)
        recent?.close(animate = false)
        if (view == null) return
        closeFan(fade = false)
        val area = area()
        val fanButtons = FanContent.fan(Build.VERSION.SDK_INT, canScreenshot(), ClipboardSync.active(this))
        val columnButtons = FanContent.column(keyboardControl() != null)
        val (dockX, dockY) = dockedBall()
        val shape = FanGeometry.layout(dockX, dockY, lineEdge.dock, fanButtons.size, columnButtons.size, area, keyboardTop, density)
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
        // The ball grows out of the line and follows the fan's slide along the edge, so its ring never covers a button; it goes back into the line when the fan closes.
        showBall(dockX, dockY + shape.shiftY, grow = true)
        val keyboardShown = keyboardTop != null
        val hints = settings.fanHints
        val buttons = fanButtons + columnButtons
        drawing.layout = shape
        drawing.area = area
        drawing.ballX = ballX
        drawing.ballY = ballY
        drawing.icon = buttons.map { Words.fanIcon(it) }
        drawing.pills = buttons.map { button ->
            val under = Words.fanStay(button)?.let { getString(it) }
                ?: if (hints) FanContent.hint(button, assignment)?.let { getString(Words.gestureSlot(it)) } else null
            FanView.Pill(getString(Words.fanTitle(button, FloatBallHub.inFront, keyboardShown)), under, button.group)
        }
        try {
            wm.addView(drawing, layout)
        } catch (e: Exception) {
            hideBall()
            return // no drawing: the fan does not open (the touch ends as a long press that does nothing)
        }
        fanView = drawing
        fan = session
        haptic(Haptic.HEAVY_CLICK)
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
                if (effect.target != null) haptic(Haptic.TICK)
                fanView?.over = effect.target
                fanView?.progress = 0f
                Choreographer.getInstance().removeFrameCallback(fanFrame)
                if (fan?.deadline() != null) Choreographer.getInstance().postFrameCallback(fanFrame)
            }
            is FanEffect.Chosen -> chooseFan(effect.button)
            is FanEffect.Run -> {
                closeFan(fade = true)
                hideBall()
                haptic(Haptic.CLICK)
                runFan(effect.button)
            }
            FanEffect.Cancel -> {
                closeFan(fade = true)
                hideBall()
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
     * [LineTouch.fanToTool]) or as "Place the line" (the ball goes back into the line, which follows the finger's height; the lift is its new home,
     * [LineTouch.fanToPlace]). The Place button is on the far edge, so the line keeps its edge until the finger has moved [PlaceHandover.RELEASE_DP], then
     * follows the half of the screen the finger is in ([PlaceHandover]).
     */
    private fun chooseFan(button: FanButton) {
        closeFan(fade = false)
        val events = when (button) {
            FanButton.SELECT -> {
                haptic(Haptic.TICK)
                touch.fanToTool(SystemClock.uptimeMillis())
            }
            FanButton.PLACE_LINE -> {
                hideBall()
                handover = PlaceHandover(lastRawX, lastRawY, lineEdge, PlaceHandover.RELEASE_DP * density)
                touch.fanToPlace()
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

    /** What a lift on a button does. The actions run through the same gate as a pull's ([run]); the line's own buttons are the service's. */
    private fun runFan(button: FanButton) {
        if (isLocked()) return
        when (button) {
            FanButton.HIDE_LINE -> handler.post {
                // The "Show the ball" switch of App settings turned off; the message says where the line comes back.
                settings.show = false
                refresh()
                shots.tell(R.string.fan_line_hidden)
            }
            FanButton.BALL_SETTINGS -> openSettings()
            FanButton.KEYBOARD -> toggleKeyboard()
            FanButton.PLACE_LINE -> Unit // chosen by staying on it, not by lifting ([chooseFan])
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
     * phone cannot do ([BallGestures.unavailable]: App settings shows it disabled with the reason). The tool comes only from the pull-out or the fan ([startMouse]).
     */
    private fun run(action: GestureAction) {
        if (!BallGestures.runs(action, isLocked(), Build.VERSION.SDK_INT, canScreenshot(), ClipboardSync.active(this))) return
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
            GestureAction.SEND_CLIPBOARD -> sendClipboard()
            GestureAction.RECENT_CLIPBOARD -> openRecentClipboard()
            GestureAction.SELECT, GestureAction.NONE, GestureAction.PASS_TAP -> Unit
        }
    }

    override fun openRecentClipboard() {
        if (view == null || isLocked()) return
        bubble?.dismiss(animate = false)
        shots.dismiss() // a selection still shown goes
        readWindows() // the keyboard as it is now
        recent?.open()
    }

    override fun clipboardChanged() {
        recent?.refresh()
    }

    /** The send activity reads the clipboard while it is in front; the service itself never does. */
    private fun sendClipboard() {
        try {
            startActivity(ClipboardSendActivity.intent(this))
        } catch (e: RuntimeException) {
            // Refused by the system: the tile and the share sheet remain.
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

    /**
     * The pull-out (or the fan's Select and capture): the ball appears under the finger, at least [LineWire.BALL_INSET_DP] inside the glass, and becomes the
     * cursor at once; the cursor leads up and left and is held at the edge until the finger moves inward. The dwell starts counting, and the node reads begin.
     */
    private fun startMouse(x: Float, y: Float, t: Long) {
        bubble?.dismiss(animate = true)
        recent?.close(animate = false)
        cancelMouse()
        shots.dismiss() // a selection still shown goes
        animator?.cancel()
        val m = Mouse()
        mouse = m
        shots.beginReads()
        m.dwell = m.dwell.down(x, y, t)
        val (bx, by) = ballFor(x, y)
        showBall(bx, by, grow = false)
        ball?.mouseOut = true
        showMouseView()
        mouseView?.opacity = 1f
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        Choreographer.getInstance().postFrameCallback(mouseFrame)
    }

    /** The ball for the finger at (x, y): under it, kept inside the area and at least [LineWire.BALL_INSET_DP] from the left and right edges. */
    private fun ballFor(x: Float, y: Float): Pair<Float, Float> {
        val (_, by) = geometry.ballFor(x, y, area())
        return LineWire.ballX(x, area(), density) to by
    }

    /** The finger at (x, y): the ball follows it (natively, no lag), the cursor follows the ball, and the dwell counts. */
    private fun moveMouse(x: Float, y: Float, t: Long) {
        val m = mouse ?: return
        val (bx, by) = ballFor(x, y)
        moveBall(bx, by)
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
        haptic(Haptic.CLICK)
        ball?.buttonDown = true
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

    /** The lift (or the system took the touch): the region's screenshot or the element's card ([BallShots]); the ball goes back into the line either way. */
    private fun endMouse(x: Float, y: Float, t: Long, cancelled: Boolean) {
        val m = mouse
        if (m == null) {
            hideBall()
            return
        }
        if (!cancelled) moveMouse(x, y, t)
        mouse = null
        if (cancelled) m.press?.cancel()
        Choreographer.getInstance().removeFrameCallback(mouseFrame)
        ball?.let {
            it.buttonDown = false
            it.mouseOut = false
        }
        removeMouseView()
        hideBall()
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
        ball?.let {
            it.buttonDown = false
            it.mouseOut = false
        }
        removeMouseView()
        hideBall()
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

    /**
     * The vibration the rules ask for ([Haptic]: a tick at a stage, a click for the ball, a heavy click for a pick-up) or the tool's press and the fan's own
     * (the system's predefined effects where it has them). The rules decide when ([LineTouch]); the service only plays it.
     */
    private fun haptic(feel: Haptic) {
        if (feel == Haptic.NONE) return
        val now = SystemClock.uptimeMillis()
        if (feel == Haptic.TICK) {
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
                    Haptic.TICK -> VibrationEffect.EFFECT_TICK
                    Haptic.CLICK -> VibrationEffect.EFFECT_CLICK
                    else -> VibrationEffect.EFFECT_HEAVY_CLICK
                },
            )
        } else {
            VibrationEffect.createOneShot(if (feel == Haptic.TICK) 8L else if (feel == Haptic.HEAVY_CLICK) 40L else 20L, VibrationEffect.DEFAULT_AMPLITUDE)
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

        /** The lens window goes this long after the lens has shrunk. */
        const val LENS_LEAVE_MS = 40L

        /** The one notice of the migration waits for the service to settle (the line's window and the message's own timing). */
        const val MIGRATION_NOTICE_DELAY_MS = 1000L
        const val KEYBOARD_MARGIN_DP = 16f
        /** Ticks closer than this are one. */
        const val TICK_GAP_MS = 30L
        /** While the cursor hovers still, the element under it is read again this often (the service is not told when content changes). */
        const val HOVER_REFRESH_MS = 1000L
    }
}
