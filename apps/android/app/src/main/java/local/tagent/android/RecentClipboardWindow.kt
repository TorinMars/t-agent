package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.animation.ValueAnimator
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Handler
import android.text.TextUtils
import android.text.format.DateUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.TouchDelegate
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.ClipAge
import local.tagent.android.core.ClipEntry
import local.tagent.android.core.ClipPanel
import local.tagent.android.core.LineEdge
import java.util.TimeZone
import kotlin.math.roundToInt

/**
 * The panel "Recent clipboard" beside the floating line ("The recent list at the floating line" in docs/design/shared-clipboard.md), owned by
 * [FloatBallService]: a full-screen window with a scrim (a tap on it closes) and a card with the newest entries; a tap on one copies it and closes.
 * The window never takes the input focus, so the app below keeps its focus and its keyboard. The list is kept in memory while the service runs, so the
 * panel opens at once. The rules are in core/ClipPanel.kt. Main thread only.
 */
class RecentClipboardWindow(private val service: AccessibilityService, private val handler: Handler, private val host: Host) {
    interface Host {
        /** The line's edge and centre height; null without a line. */
        fun line(): Pair<LineEdge, Float>?
        fun area(): Area
        fun keyboardTop(): Float?
        /** The vibration of a done action. */
        fun done()
        fun locked(): Boolean
    }

    private val manager = service.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private val density: Float get() = service.resources.displayMetrics.density

    private var root: Root? = null
    private var progress: View? = null
    private var rows: LinearLayout? = null
    private var failure: View? = null
    private var screenOff: BroadcastReceiver? = null

    /** The last list read, newest first; null while nothing is known. */
    private var entries: List<ClipEntry>? = null
    private val thumbnails = HashMap<String, Bitmap>()

    /** One more for every request and every opening or closing: an older answer is dropped. */
    private var turn = 0
    private var loading = false
    private var failed = false

    /** The entry being written, the one written ("Copied" shows) and the one that could not be. */
    private var copying: String? = null
    private var copied: String? = null
    private var refused: String? = null

    val isOpen: Boolean get() = root != null

    private val leave = Runnable { close(animate = true) }

    fun open() {
        val wm = manager ?: return
        close(animate = false)
        if (host.locked() || host.line() == null) return
        val view = Root()
        view.addView(card(), FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        val layout = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT,
        )
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = service.getString(R.string.gesture_recent_clipboard)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        try {
            wm.addView(view, layout)
        } catch (e: Exception) {
            return
        }
        root = view
        copying = null
        copied = null
        refused = null
        watchScreen()
        load()
    }

    /** The shared clipboard changed while the panel is open. */
    fun refresh() {
        if (root != null && copied == null) load()
    }

    /** The keyboard came or went. */
    fun place() {
        root?.requestLayout()
    }

    /** Out of a screenshot of the ball's tool. */
    fun setHidden(hidden: Boolean) {
        root?.visibility = if (hidden) View.INVISIBLE else View.VISIBLE
    }

    /** The service stops: nothing of the clipboard stays. */
    fun forget() {
        close(animate = false)
        entries = null
        thumbnails.clear()
    }

    fun close(animate: Boolean) {
        handler.removeCallbacks(leave)
        screenOff?.let {
            try {
                service.unregisterReceiver(it)
            } catch (e: IllegalArgumentException) {
                // Not registered any more.
            }
        }
        screenOff = null
        val view = root ?: return
        turn++
        root = null
        progress = null
        rows = null
        failure = null
        view.animate().cancel()
        if (animate && ValueAnimator.areAnimatorsEnabled()) {
            view.closing = true
            view.animate().alpha(0f).setDuration(ClipPanel.LEAVE_MS).withEndAction { remove(view) }.start()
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

    private fun watchScreen() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = close(animate = false)
        }
        ContextCompat.registerReceiver(service, receiver, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
        screenOff = receiver
    }

    // ---- The list ----

    private fun load() {
        val asked = ++turn
        loading = true
        failed = false
        render()
        ClipboardSync.recent(service) { list ->
            if (asked != turn || root == null) return@recent
            loading = false
            when {
                list == null -> failed = true
                // Turned off meanwhile, on the engine or for this phone: there is nothing to show here any more.
                !list.enabled || !list.share -> {
                    entries = null
                    close(animate = true)
                    return@recent
                }
                else -> entries = ClipPanel.listed(list.entries)
            }
            render()
        }
    }

    private fun tapped(entry: ClipEntry) {
        if (copying != null || copied != null) return
        if (host.locked()) {
            close(animate = false)
            return
        }
        copying = entry.id
        refused = null
        val asked = turn
        val newest = entries?.maxOfOrNull { it.createdAt } ?: entry.createdAt
        ClipboardSync.copy(service, entry, newest) { written ->
            copying = null
            if (root == null) return@copy
            if (!written) {
                refused = entry.id
                render()
                return@copy
            }
            if (asked != turn) turn++ // a list still on its way is not drawn over the answer
            copied = entry.id
            loading = false
            render()
            root?.announceForAccessibility(service.getString(R.string.clip_bubble_copied))
            host.done()
            handler.postDelayed(leave, ClipPanel.COPIED_MS)
        }
    }

    private fun render() {
        val list = rows ?: return
        progress?.visibility = if (loading && entries != null) View.VISIBLE else View.INVISIBLE
        failure?.visibility = if (failed) View.VISIBLE else View.GONE
        list.removeAllViews()
        val known = entries
        when {
            known == null -> if (loading) {
                progress?.visibility = View.VISIBLE
                repeat(3) { list.addView(placeholder()) }
            }
            known.isEmpty() -> list.addView(
                text(service.getString(R.string.clip_panel_empty), 14f, BallView.MUTED).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(12f), 0, dp(12f), 0)
                    minimumHeight = dp(56f)
                },
            )
            else -> {
                val current = ClipboardSync.current(service)
                for (entry in known) list.addView(row(entry, entry.id == current))
            }
        }
    }

    // ---- The views ----

    /** The scrim: the whole screen, with the card placed beside the line. */
    private inner class Root : FrameLayout(service) {
        var closing = false

        init {
            setBackgroundColor(Color.argb((FanView.DIM * 255).toInt(), 0, 0, 0))
            setOnClickListener { close(animate = true) }
            // The close button is TalkBack's way out; the scrim itself is not read.
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean = closing || super.dispatchTouchEvent(event)

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
            val card = getChildAt(0) ?: return
            val area = host.area()
            val box = ClipPanel.freeBox(area, host.keyboardTop(), density)
            card.measure(
                MeasureSpec.makeMeasureSpec(ClipPanel.width(area, density).roundToInt(), MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(ClipPanel.maxHeight(box).roundToInt(), MeasureSpec.AT_MOST),
            )
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            val card = getChildAt(0) ?: return
            val (edge, centre) = host.line() ?: return
            val area = host.area()
            val at = ClipPanel.place(
                edge, centre, card.measuredWidth.toFloat(), card.measuredHeight.toFloat(), area,
                ClipPanel.freeBox(area, host.keyboardTop(), density), density,
            )
            val origin = IntArray(2)
            getLocationOnScreen(origin)
            val x = at.x.roundToInt() - origin[0]
            val y = at.y.roundToInt() - origin[1]
            card.layout(x, y, x + card.measuredWidth, y + card.measuredHeight)
        }
    }

    private fun card(): View {
        val card = LinearLayout(service)
        card.orientation = LinearLayout.VERTICAL
        card.background = GradientDrawable().apply {
            cornerRadius = 8f * density
            setColor(BallView.SURFACE)
            setStroke(dp(1f).coerceAtLeast(1), BallView.EDGE)
        }
        card.clipToOutline = true
        card.isClickable = true // a tap on it is not the scrim's
        card.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES // one group, with its title
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) card.accessibilityPaneTitle = service.getString(R.string.gesture_recent_clipboard)

        val bar = LinearLayout(service)
        bar.gravity = Gravity.CENTER_VERTICAL
        val title = text(service.getString(R.string.gesture_recent_clipboard), 14f, BallView.INK)
        title.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        title.setPadding(dp(12f), 0, 0, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) title.isAccessibilityHeading = true
        bar.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val cross = ImageView(service)
        cross.setImageResource(R.drawable.ic_shot_close)
        cross.setColorFilter(BallView.INK)
        cross.scaleType = ImageView.ScaleType.CENTER_INSIDE
        cross.setPadding(dp(14f), dp(10f), dp(14f), dp(10f))
        cross.contentDescription = service.getString(R.string.ball_shot_close)
        cross.background = ripple()
        cross.setOnClickListener { close(animate = true) }
        bar.addView(cross, LinearLayout.LayoutParams(dp(48f), dp(40f)))
        card.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40f)))
        // The 40 dp row's button takes taps over 48 dp.
        bar.post { card.touchDelegate = TouchDelegate(Rect(cross.left, 0, cross.right, dp(48f)), cross) }

        val line = ProgressBar(service, null, android.R.attr.progressBarStyleHorizontal)
        line.isIndeterminate = true
        line.indeterminateTintList = ColorStateList.valueOf(ContextCompat.getColor(service, R.color.primary))
        line.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        card.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2f)))
        progress = line

        val list = LinearLayout(service)
        list.orientation = LinearLayout.VERTICAL
        val scroll = ScrollView(service)
        scroll.addView(list)
        // Weighted, so it gives way to the failure's row in a panel at its largest.
        card.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        rows = list

        val failed = LinearLayout(service)
        failed.gravity = Gravity.CENTER_VERTICAL
        failed.setPadding(dp(12f), 0, dp(4f), 0)
        failed.minimumHeight = dp(48f)
        failed.addView(
            text(service.getString(R.string.clip_panel_unreachable), 12f, BallView.MUTED),
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        val again = text(service.getString(R.string.clip_panel_retry), 14f, ContextCompat.getColor(service, R.color.primary))
        again.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        again.gravity = Gravity.CENTER
        again.minWidth = dp(64f)
        again.setPadding(dp(8f), 0, dp(8f), 0)
        again.background = ripple()
        again.isClickable = true
        again.isFocusable = true
        again.setOnClickListener { load() }
        failed.addView(again, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48f)))
        card.addView(failed)
        failure = failed
        return card
    }

    private fun row(entry: ClipEntry, current: Boolean): View {
        val picture = entry.kind == "image"
        val preview = if (picture) service.getString(R.string.clip_bubble_picture) else ClipPanel.preview(entry.text)
        val device = entry.sourceName.ifEmpty { service.getString(R.string.clip_bubble_other_device) }
        val age = ageWords(entry.createdAt)
        val row = LinearLayout(service)
        row.gravity = Gravity.CENTER_VERTICAL
        row.minimumHeight = dp(56f)
        row.setPadding(dp(12f), dp(4f), dp(12f), dp(4f))
        row.background = ripple()
        row.isClickable = true
        row.isFocusable = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) row.isScreenReaderFocusable = true
        row.setOnClickListener { tapped(entry) }

        if (picture) row.addView(thumbnail(entry), LinearLayout.LayoutParams(dp(40f), dp(40f)).apply { marginEnd = dp(8f) })

        val column = LinearLayout(service)
        column.orientation = LinearLayout.VERTICAL
        val first = text(preview, 14f, BallView.INK)
        first.maxLines = 2
        first.ellipsize = TextUtils.TruncateAt.END
        column.addView(first)
        val state = when (entry.id) {
            copied -> service.getString(R.string.clip_bubble_copied)
            refused -> service.getString(R.string.clip_panel_copy_failed)
            else -> null
        }
        val second = text(state ?: "$device \u00b7 $age", 12f, if (state == null) BallView.MUTED else BallView.INK)
        second.isSingleLine = true
        second.ellipsize = TextUtils.TruncateAt.END
        column.addView(second)
        row.addView(column, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        if (entry.id == copied || (copied == null && current)) {
            val check = ImageView(service)
            check.setImageResource(R.drawable.ic_bubble_check)
            check.setColorFilter(ContextCompat.getColor(service, R.color.primary))
            check.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            row.addView(check, LinearLayout.LayoutParams(dp(20f), dp(20f)).apply { marginStart = dp(8f) })
        }
        for (i in 0 until column.childCount) column.getChildAt(i).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        row.contentDescription = state ?: service.getString(R.string.clip_panel_row, device, age, preview)
        return row
    }

    /** The picture when its bytes are on the phone already (the newest received ones), else a picture glyph; nothing is fetched until a tap. */
    private fun thumbnail(entry: ClipEntry): ImageView {
        val image = ImageView(service)
        image.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        image.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, 4f * density)
        }
        image.clipToOutline = true
        fun show(bitmap: Bitmap) {
            image.scaleType = ImageView.ScaleType.CENTER_CROP
            image.clearColorFilter()
            image.setImageBitmap(bitmap)
        }
        val known = thumbnails[entry.id]
        if (known != null) {
            show(known)
        } else {
            image.scaleType = ImageView.ScaleType.CENTER
            image.setImageResource(R.drawable.ic_clip_picture)
            image.setColorFilter(BallView.MUTED)
            val app = service.applicationContext
            Live.background {
                val bitmap = ClipboardSync.cachedThumbnail(app, entry, 40) ?: return@background
                Live.post {
                    thumbnails[entry.id] = bitmap
                    show(bitmap)
                }
            }
        }
        return image
    }

    private fun placeholder(): View {
        val row = LinearLayout(service)
        row.orientation = LinearLayout.VERTICAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.setPadding(dp(12f), 0, dp(12f), 0)
        row.minimumHeight = dp(56f)
        row.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        for ((width, top) in listOf(200f to 0f, 96f to 8f)) {
            val bar = View(service)
            bar.background = GradientDrawable().apply {
                cornerRadius = 2f * density
                setColor(Color.argb(31, 255, 255, 255))
            }
            row.addView(bar, LinearLayout.LayoutParams(dp(width), dp(10f)).apply { topMargin = dp(top) })
        }
        return row
    }

    private fun ageWords(createdAt: Long): String {
        val age = ClipPanel.age(createdAt, System.currentTimeMillis(), TimeZone.getDefault())
        return when (age.kind) {
            ClipAge.Kind.JUST_NOW -> service.getString(R.string.ago_now)
            ClipAge.Kind.MINUTES -> service.getString(R.string.ago_minutes, age.count)
            ClipAge.Kind.HOURS -> service.getString(R.string.ago_hours, age.count)
            ClipAge.Kind.YESTERDAY -> service.getString(R.string.clip_panel_yesterday)
            ClipAge.Kind.DATE -> DateUtils.formatDateTime(service, createdAt, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)
        }
    }

    private fun text(words: String, sp: Float, colour: Int): TextView {
        val view = TextView(service)
        view.text = words
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        view.setTextColor(colour)
        return view
    }

    private fun ripple() = RippleDrawable(ColorStateList.valueOf(Color.argb(31, 255, 255, 255)), null, GradientDrawable().apply { setColor(Color.WHITE) })

    private fun dp(value: Float): Int = (value * density).roundToInt()
}
