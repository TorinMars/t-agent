package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.animation.ValueAnimator
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.SystemClock
import android.text.TextUtils
import android.util.TypedValue
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.BubbleClock
import local.tagent.android.core.BubbleOutcome
import local.tagent.android.core.ClipBubble
import local.tagent.android.core.LineEdge
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/** An entry of another device that was just put on the clipboard, as the bubble needs it. */
class CopiedItem(
    /** The clip as it was written (label and extra included), so a tap can write it again. */
    val clip: ClipData,
    val id: String,
    /** `text` or `image`. */
    val kind: String,
    /** [ClipBubble.preview] of a text; empty for a picture. */
    val preview: String,
    /** The device that copied it; may be empty. */
    val device: String,
    val thumbnail: Bitmap?,
    val appOn: Boolean,
    val phoneShares: Boolean,
    val ownEntry: Boolean,
)

/**
 * The window of the bubble beside the floating line ("The bubble at the floating line" in docs/design/shared-clipboard.md), owned by
 * [FloatBallService]: a pill in the dark surface of the fan's pills. It never takes the input focus, so the keyboard and the focused field stay; touches
 * outside it go to the app below. The rules are in core/ClipBubble.kt. Main thread only.
 */
class ClipBubbleWindow(private val service: AccessibilityService, private val handler: Handler, private val host: Host) {
    interface Host {
        /** The line's edge, touch box and centre height now; null without a line. */
        fun line(): Triple<LineEdge, Area, Float>?
        fun area(): Area
        fun keyboardTop(): Float?
        /** The vibration of a done action. */
        fun done()
        fun locked(): Boolean
    }

    private val manager = service.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private val density: Float get() = service.resources.displayMetrics.density

    private var pill: Pill? = null
    private var params: WindowManager.LayoutParams? = null
    private var item: CopiedItem? = null
    private var clock = BubbleClock()
    /** "Pasted" or "Copied" is showing: no more taps. */
    private var answered = false
    private var screenOff: BroadcastReceiver? = null

    private val expire = Runnable { dismiss(animate = true) }

    /** Shows [copied], replacing a bubble that is there (without motion then) and starting its time again. */
    fun show(copied: CopiedItem) {
        val wm = manager ?: return
        val replaced = pill != null
        dismiss(animate = false)
        val view = Pill()
        val name = copied.device.ifEmpty { service.getString(R.string.clip_bubble_other_device) }
        val preview = if (copied.kind == "image") service.getString(R.string.clip_bubble_picture) else copied.preview
        fill(view, copied.thumbnail, R.drawable.ic_clipboard, preview)
        view.contentDescription = service.getString(R.string.clip_bubble_description, name, preview)
        view.setOnClickListener { tapped() }
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(1, 1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent copied bubble"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        if (!fit(view, layout)) return
        val animate = !replaced && ValueAnimator.areAnimatorsEnabled()
        if (animate) {
            view.alpha = 0f
            view.translationX = (if (host.line()?.first == LineEdge.RIGHT) 1f else -1f) * 8f * density
        }
        try {
            wm.addView(view, layout)
        } catch (e: Exception) {
            return
        }
        if (animate) view.animate().alpha(1f).translationX(0f).setDuration(ClipBubble.APPEAR_MS).start()
        pill = view
        params = layout
        item = copied
        answered = false
        watchScreen()
        clock = BubbleClock().release(SystemClock.uptimeMillis())
        schedule()
    }

    /** The line moved, or the keyboard came or went: the bubble follows. */
    fun place() {
        val view = pill ?: return
        val layout = params ?: return
        if (!fit(view, layout)) return
        update(view, layout)
    }

    /** Out of a screenshot of the ball's tool. */
    fun setHidden(hidden: Boolean) {
        pill?.visibility = if (hidden) View.INVISIBLE else View.VISIBLE
    }

    fun dismiss(animate: Boolean) {
        handler.removeCallbacks(expire)
        screenOff?.let {
            try {
                service.unregisterReceiver(it)
            } catch (e: IllegalArgumentException) {
                // Not registered any more.
            }
        }
        screenOff = null
        val view = pill ?: return
        pill = null
        params = null
        item = null
        view.animate().cancel()
        if (animate && ValueAnimator.areAnimatorsEnabled()) {
            view.isEnabled = false
            view.animate().alpha(0f).setDuration(ClipBubble.LEAVE_MS).withEndAction { remove(view) }.start()
        } else {
            remove(view)
        }
    }

    private fun remove(view: View) {
        try {
            manager?.removeView(view)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    private fun update(view: View, layout: WindowManager.LayoutParams) {
        try {
            manager?.updateViewLayout(view, layout)
        } catch (e: Exception) {
            // The window is gone.
        }
    }

    /** The window's size from the content and its place beside the line; false without a line. */
    private fun fit(view: View, layout: WindowManager.LayoutParams): Boolean {
        val (edge, box, centre) = host.line() ?: return false
        val area = host.area()
        val height = dp(ClipBubble.HEIGHT_DP)
        val most = min(dp(ClipBubble.MAX_WIDTH_DP), area.width.toInt())
        view.measure(
            View.MeasureSpec.makeMeasureSpec(most, View.MeasureSpec.AT_MOST),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY),
        )
        layout.width = view.measuredWidth
        layout.height = height
        val at = ClipBubble.place(edge, box, centre, layout.width.toFloat(), height.toFloat(), area, host.keyboardTop(), density)
        layout.x = at.x.roundToInt()
        layout.y = at.y.roundToInt()
        return true
    }

    private fun schedule() {
        handler.removeCallbacks(expire)
        if (clock.since != null) handler.postDelayed(expire, clock.remaining(SystemClock.uptimeMillis()))
    }

    private fun watchScreen() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = dismiss(animate = false)
        }
        ContextCompat.registerReceiver(service, receiver, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
        screenOff = receiver
    }

    // ---- The tap ----

    private fun tapped() {
        val view = pill ?: return
        val copied = item ?: return
        val layout = params ?: return
        if (answered) return
        if (host.locked()) {
            dismiss(animate = false)
            return
        }
        // Written again: the person may have copied something else since.
        try {
            (service.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(copied.clip)
        } catch (e: Exception) {
            dismiss(animate = true)
            return
        }
        ClipboardSync.setCurrent(service, copied.id)
        val field = focusedField()
        val accepted = field?.performAction(AccessibilityNodeInfo.ACTION_PASTE) == true
        val words = service.getString(
            if (ClipBubble.outcome(field != null, accepted) == BubbleOutcome.PASTED) R.string.clip_bubble_pasted else R.string.clip_bubble_copied,
        )
        answered = true
        fill(view, null, R.drawable.ic_bubble_check, words)
        view.contentDescription = words
        view.announceForAccessibility(words)
        if (fit(view, layout)) update(view, layout)
        host.done()
        clock = BubbleClock(ClipBubble.FEEDBACK_MS).release(SystemClock.uptimeMillis())
        schedule()
    }

    /** The field that has the input focus and takes text, in the app's windows (not the keyboard's, not an overlay); null when there is none. */
    private fun focusedField(): AccessibilityNodeInfo? {
        val windows = try {
            service.windows
        } catch (e: Exception) {
            emptyList()
        }
        val apps = windows.filter {
            it.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD && it.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY &&
                (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || it.displayId == Display.DEFAULT_DISPLAY)
        }.sortedByDescending { (if (it.isFocused) 2 else 0) + (if (it.isActive) 1 else 0) }
        for (window in apps) {
            val node = try {
                window.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            } catch (e: Exception) {
                null
            } ?: continue
            if (node.isEditable && node.isEnabled) return node
        }
        return null
    }

    // ---- The view ----

    /** The icon or the thumbnail, then one line. The children are not read by TalkBack: the pill is one item. */
    private fun fill(view: LinearLayout, thumbnail: Bitmap?, icon: Int, words: String) {
        view.removeAllViews()
        val image = ImageView(service)
        image.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        val side: Int
        if (thumbnail != null) {
            side = dp(32f)
            image.setImageBitmap(thumbnail)
            image.scaleType = ImageView.ScaleType.CENTER_CROP
            image.outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, 16f * density)
            }
            image.clipToOutline = true
        } else {
            side = dp(20f)
            image.setImageResource(icon)
            image.setColorFilter(BallView.INK)
        }
        // A thumbnail sits 4 dp in from the round end, the icon 12 dp.
        view.setPadding(dp(if (thumbnail != null) 4f else 12f), 0, dp(16f), 0)
        view.addView(image, LinearLayout.LayoutParams(side, side).apply { marginEnd = dp(8f) })
        val text = TextView(service)
        text.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        text.text = words
        text.isSingleLine = true
        text.ellipsize = TextUtils.TruncateAt.END
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        text.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        text.setTextColor(BallView.INK)
        view.addView(text, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    /** The pill itself: it follows a sideways finger ([ClipBubble.swiped] removes it) and stops the clock while touched. */
    private inner class Pill : LinearLayout(service) {
        private val slop = ViewConfiguration.get(service).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var dragging = false
        private var moved = false

        init {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = dp(ClipBubble.HEIGHT_DP) / 2f
                setColor(BallView.SURFACE)
                setStroke(dp(1f).coerceAtLeast(1), BallView.EDGE)
            }
            isClickable = true
            isFocusable = true
            // The system's focus highlight is a rectangle, which would show around the pill.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) isScreenReaderFocusable = true
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (!isEnabled) return true
            val dx = event.rawX - downX
            val dy = event.rawY - downY
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    dragging = false
                    moved = false
                    animate().cancel()
                    alpha = 1f
                    translationX = 0f
                    clock = clock.hold(SystemClock.uptimeMillis())
                    schedule()
                }
                MotionEvent.ACTION_MOVE -> {
                    if (abs(dx) > slop || abs(dy) > slop) moved = true
                    if (abs(dx) > slop && abs(dx) > abs(dy)) dragging = true
                    if (dragging) {
                        translationX = dx
                        alpha = (1f - abs(dx) / width.coerceAtLeast(1)).coerceAtLeast(0.2f)
                    }
                }
                MotionEvent.ACTION_UP -> {
                    if (ClipBubble.swiped(dx, dy, ClipBubble.SWIPE_DP * density)) {
                        dismiss(animate = true)
                    } else {
                        rest()
                        if (!moved) performClick()
                    }
                }
                MotionEvent.ACTION_CANCEL -> rest()
            }
            return true
        }

        private fun rest() {
            translationX = 0f
            alpha = 1f
            clock = clock.release(SystemClock.uptimeMillis())
            schedule()
        }
    }

    private fun dp(value: Float): Int = (value * density).roundToInt()
}
