package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.provider.MediaStore
import android.text.TextUtils
import android.util.TypedValue
import android.view.Choreographer
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.BarPlace
import local.tagent.android.core.NodePick
import local.tagent.android.core.RegionKind
import local.tagent.android.core.RegionRules
import local.tagent.android.core.ShotRules
import local.tagent.android.core.UiNode
import java.time.LocalDateTime
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball's mouse outside the terminal ("The mouse outside the terminal" in docs/design/android-floating-ball.md), part of FloatBallService and
 * behind the same walls, with these exceptions, each only at the person's own gesture or tap:
 * - a press and drag is a region screenshot: at the lift the ball and its drawing are hidden, a frame later the screen is captured
 *   (`takeScreenshot`, Android 11 and later), cropped to the region and saved to the gallery (Pictures/Screenshots); a preview bar offers Share, Send
 *   to T-Agent and, when the region holds text, Copy text;
 * - a press and lift in place selects the element under the cursor, read from the accessibility node tree at that moment (never at any other time),
 *   with an action bar: Screenshot, Copy text, Expand (the parent element), Close;
 * - Copy text writes the clipboard; Share opens the system share sheet; Send to T-Agent opens the app, which hands the picture to its page.
 * It has no network, logs no text or picture, keeps nothing but the saved file and sends nothing anywhere. Never on the lock screen.
 */
class BallShots(private val service: AccessibilityService, private val handler: Handler, private val host: Host) {
    interface Host {
        /** Hides (true) or shows again (false) the ball and the mouse's drawing, so they are not in the picture. */
        fun hideForCapture(hidden: Boolean)

        /** The whole screen (px). */
        fun screen(): Area

        /** The screen without the system bars, where the bars may go (px). */
        fun area(): Area

        /** The phone is locked: nothing is read or captured. */
        fun locked(): Boolean
    }

    private val density = service.resources.displayMetrics.density
    private val manager = service.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private val saver = Executors.newSingleThreadExecutor()
    private val onMain = Executor { handler.post(it) }

    /** The selection of a press in place: the chain from the window's root to the element, which link is selected, and its rectangle. */
    private var chain: List<UiNode> = emptyList()
    private var index = -1
    private var selected: Area? = null
    private var selectionView: SelectionView? = null
    private var bar: View? = null
    private var capturing = false

    /** The lift of a press outside the terminal: from the press point (x1, y1) to the cursor (x2, y2). */
    fun lift(x1: Float, y1: Float, x2: Float, y2: Float) {
        dismiss()
        if (host.locked()) return
        val rect = RegionRules.normalize(x1, y1, x2, y2)
        when (RegionRules.kind(rect, RegionRules.MIN_DP * density)) {
            RegionKind.IN_PLACE -> select(x2, y2)
            RegionKind.TOO_SMALL -> Unit
            RegionKind.REGION -> capture(rect, NodePick.textIn(roots(rect), rect))
        }
    }

    /** Everything on screen goes (the ball is hidden, the service stops, the screen turned). */
    fun dismiss() {
        handler.removeCallbacks(dismissRunnable)
        removeWindow(bar)
        bar = null
        removeWindow(selectionView)
        selectionView = null
        selected = null
        chain = emptyList()
        index = -1
    }

    fun shutDown() {
        dismiss()
        saver.shutdown()
    }

    private val dismissRunnable = Runnable { dismiss() }

    // ---- The element under the cursor ----

    private fun select(x: Float, y: Float) {
        chain = elementAt(x, y)
        index = chain.lastIndex
        val rect = if (index >= 0) chain[index].bounds else RegionRules.squareAround(x, y, RegionRules.SQUARE_DP * density, host.screen())
        showSelection(rect)
    }

    private fun showSelection(rect: Area) {
        selected = rect
        val view = selectionView ?: SelectionView(service).also {
            if (!addWindow(it, fullScreen = true, touchable = false)) return
            selectionView = it
        }
        view.rect = rect
        view.invalidate()
        val node = chain.getOrNull(index)
        val text = node?.let { NodePick.textOf(it) }.orEmpty()
        val actions = mutableListOf<Pair<Int, () -> Unit>>()
        actions += R.string.ball_shot_screenshot to { val r = rect; dismiss(); capture(r, text) }
        if (text.isNotEmpty()) actions += R.string.ball_shot_copy_text to { dismiss(); copy(text) }
        if (NodePick.expand(chain, index) != null) actions += R.string.ball_shot_expand to { expand() }
        actions += R.string.ball_shot_close to { dismiss() }
        showBar(actionBar(actions), rect, closeOnOutside = true, lifetimeMs = ACTION_BAR_MS)
    }

    private fun expand() {
        val next = NodePick.expand(chain, index) ?: return
        index = next
        showSelection(chain[index].bounds)
    }

    /** The element under (x, y): the window on top there that is not one of the ball's own, read at this moment, as a chain to the element. */
    private fun elementAt(x: Float, y: Float): List<UiNode> {
        val bounds = Rect()
        for (window in appWindows().sortedByDescending { it.layer }) {
            window.getBoundsInScreen(bounds)
            if (!bounds.contains(x.toInt(), y.toInt())) continue
            val tree = tree(window) ?: return emptyList()
            return NodePick.chain(tree, x, y)
        }
        return emptyList()
    }

    /** The trees of the windows that a region touches, for its text. */
    private fun roots(rect: Area): List<UiNode> {
        val bounds = Rect()
        return appWindows().mapNotNull { window ->
            window.getBoundsInScreen(bounds)
            if (bounds.right <= rect.left || bounds.left >= rect.right || bounds.bottom <= rect.top || bounds.top >= rect.bottom) null else tree(window)
        }
    }

    private fun appWindows(): List<AccessibilityWindowInfo> {
        val list = try {
            service.windows
        } catch (e: Exception) {
            emptyList()
        }
        return list.filter {
            it.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY &&
                (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || it.displayId == Display.DEFAULT_DISPLAY)
        }
    }

    /** A window's tree as plain data (bounds, text or description, children), visible nodes only, cut at MAX_DEPTH and MAX_NODES; null when it cannot be read. */
    private fun tree(window: AccessibilityWindowInfo): UiNode? {
        val root = try {
            window.root
        } catch (e: Exception) {
            null
        } ?: return null
        var count = 0
        val rect = Rect()
        fun read(node: AccessibilityNodeInfo, depth: Int): UiNode {
            count++
            node.getBoundsInScreen(rect)
            val text = (node.text ?: node.contentDescription)?.toString()?.take(MAX_TEXT)
            val children = mutableListOf<UiNode>()
            if (depth < MAX_DEPTH) {
                for (i in 0 until node.childCount) {
                    if (count >= MAX_NODES) break
                    val child = try {
                        node.getChild(i)
                    } catch (e: Exception) {
                        null
                    } ?: continue
                    if (child.isVisibleToUser) children += read(child, depth + 1)
                    @Suppress("DEPRECATION")
                    if (Build.VERSION.SDK_INT < 33) child.recycle()
                }
            }
            return UiNode(Area(rect.left.toFloat(), rect.top.toFloat(), rect.right.toFloat(), rect.bottom.toFloat()), text, children)
        }
        val out = read(root, 0)
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 33) root.recycle()
        return out
    }

    // ---- The screenshot ----

    /** Captures `rect` (the ball and its drawing hidden first), saves it and shows the preview bar; `text`: the region's text, for Copy text. */
    private fun capture(rect: Area, text: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            tell(R.string.ball_shot_needs_android_11)
            return
        }
        if (capturing || host.locked()) return
        capturing = true
        host.hideForCapture(true)
        // Two frames and a moment for the hidden windows to leave the screen before it is captured.
        Choreographer.getInstance().postFrameCallback {
            Choreographer.getInstance().postFrameCallback { handler.postDelayed({ take(rect, text) }, CAPTURE_DELAY_MS) }
        }
    }

    private fun take(rect: Area, text: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        if (host.locked()) {
            finishCapture()
            return
        }
        try {
            service.takeScreenshot(
                Display.DEFAULT_DISPLAY, onMain,
                object : AccessibilityService.TakeScreenshotCallback {
                    override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                        finishCapture()
                        val buffer = result.hardwareBuffer
                        val picture = try {
                            Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                        } catch (e: Exception) {
                            null
                        } finally {
                            buffer.close()
                        }
                        if (picture == null) {
                            tell(R.string.ball_shot_failed)
                            return
                        }
                        cropAndSave(picture, rect, text)
                    }

                    override fun onFailure(errorCode: Int) {
                        finishCapture()
                        tell(
                            when (errorCode) {
                                AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT -> R.string.ball_shot_too_soon
                                AccessibilityService.ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS -> R.string.ball_shot_no_access
                                SECURE_WINDOW_ERROR -> R.string.ball_shot_secure
                                else -> R.string.ball_shot_failed
                            },
                        )
                    }
                },
            )
        } catch (e: Exception) {
            finishCapture()
            tell(R.string.ball_shot_no_access) // the service lacks the screenshot capability (turned on before it had it)
        }
    }

    private fun finishCapture() {
        capturing = false
        host.hideForCapture(false)
    }

    private fun cropAndSave(picture: Bitmap, rect: Area, text: String) {
        val box = RegionRules.crop(rect, picture.width, picture.height)
        if (box == null) {
            tell(R.string.ball_shot_failed)
            return
        }
        val crop = Bitmap.createBitmap(picture, box[0], box[1], box[2], box[3])
        if (ShotRules.allBlack(samples(crop))) {
            tell(R.string.ball_shot_secure) // a secure window is black in a screenshot: no black file
            return
        }
        val name = ShotRules.fileName(LocalDateTime.now())
        saver.execute {
            val uri = save(crop, name)
            handler.post {
                if (uri == null) tell(R.string.ball_shot_save_failed) else preview(uri, crop, text)
            }
        }
    }

    private fun samples(bitmap: Bitmap): IntArray {
        val n = ShotRules.SAMPLES
        val out = IntArray(n * n)
        for (j in 0 until n) for (i in 0 until n) {
            out[j * n + i] = bitmap.getPixel((bitmap.width - 1) * i / (n - 1).coerceAtLeast(1), (bitmap.height - 1) * j / (n - 1).coerceAtLeast(1))
        }
        return out
    }

    /** Saves the picture to the gallery (MediaStore, Pictures/Screenshots; Android 10 and later need no storage permission for it). */
    private fun save(bitmap: Bitmap, name: String): Uri? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val resolver = service.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, ShotRules.FOLDER)
            put(MediaStore.Images.Media.DATE_TAKEN, System.currentTimeMillis())
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = try {
            resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
        } catch (e: Exception) {
            null
        } ?: return null
        return try {
            resolver.openOutputStream(uri)?.use { out -> if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) throw IllegalStateException() }
                ?: throw IllegalStateException()
            resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
            uri
        } catch (e: Exception) {
            try {
                resolver.delete(uri, null, null)
            } catch (ignored: Exception) {
                // Nothing to clean up.
            }
            null
        }
    }

    // ---- The preview bar ----

    private fun preview(uri: Uri, picture: Bitmap, text: String) {
        val actions = mutableListOf<Pair<Int, () -> Unit>>(
            R.string.ball_shot_share to { dismiss(); share(uri) },
            R.string.ball_shot_send to { dismiss(); send(uri) },
        )
        if (text.isNotEmpty()) actions += R.string.ball_shot_copy_text to { dismiss(); copy(text) }
        val view = actionBar(actions, thumbnail = picture)
        val area = host.area()
        view.measure(View.MeasureSpec.makeMeasureSpec((area.width - 2 * dp(16)).toInt(), View.MeasureSpec.AT_MOST), View.MeasureSpec.UNSPECIFIED)
        val x = area.left + (area.width - view.measuredWidth) / 2f
        val y = area.bottom - dp(16) - view.measuredHeight
        showBarAt(view, x, y, closeOnOutside = false, lifetimeMs = PREVIEW_MS)
    }

    private fun share(uri: Uri) {
        val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            service.startActivity(chooser)
        } catch (e: Exception) {
            tell(R.string.ball_shot_failed)
        }
    }

    /** Send to T-Agent: the picture waits in FloatBallHub behind a single-use id, and the app comes to the front to hand it to its page. */
    private fun send(uri: Uri) {
        FloatBallHub.offerShot(uri.toString())
        val open = Intent(service, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_BALL_SHOT, true)
        try {
            service.startActivity(open)
        } catch (e: Exception) {
            tell(R.string.ball_shot_failed)
        }
    }

    private fun copy(text: String) {
        val clipboard = service.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        try {
            clipboard.setPrimaryClip(ClipData.newPlainText("T-Agent", text))
        } catch (e: Exception) {
            return
        }
        val count = text.codePointCount(0, text.length)
        Toast.makeText(service, service.resources.getQuantityString(R.plurals.ball_shot_copied, count, count), Toast.LENGTH_SHORT).show()
    }

    private fun tell(message: Int) {
        Toast.makeText(service, message, Toast.LENGTH_SHORT).show()
    }

    // ---- The bars ----

    /** A bar on the dark theme's 6 dp surface with text buttons (sentence case, primary colour, 48 dp tall) and, for the preview, a thumbnail and "Saved". */
    private fun actionBar(actions: List<Pair<Int, () -> Unit>>, thumbnail: Bitmap? = null): View {
        val row = SwipeBar(service) { dismiss() }
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.setPadding(dp(8).toInt(), dp(4).toInt(), dp(4).toInt(), dp(4).toInt())
        row.background = GradientDrawable().apply {
            cornerRadius = dp(8)
            setColor(BallView.SURFACE)
            setStroke(dp(1).roundToInt().coerceAtLeast(1), BallView.EDGE)
        }
        row.elevation = dp(6)
        if (thumbnail != null) {
            val image = ImageView(service)
            val side = dp(40).toInt()
            image.setImageBitmap(Bitmap.createScaledBitmap(thumbnail, side, (side * thumbnail.height / thumbnail.width.coerceAtLeast(1)).coerceIn(1, side * 2), true))
            image.scaleType = ImageView.ScaleType.CENTER_CROP
            image.layoutParams = LinearLayout.LayoutParams(side, side).apply { marginEnd = dp(12).toInt() }
            image.contentDescription = service.getString(R.string.ball_shot_saved)
            row.addView(image)
            val saved = TextView(service)
            saved.text = service.getString(R.string.ball_shot_saved)
            saved.setTextColor(BallView.INK)
            saved.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            saved.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8).toInt() }
            row.addView(saved)
        }
        for ((label, action) in actions) {
            val button = TextView(service)
            button.text = service.getString(label)
            button.setTextColor(ContextCompat.getColor(service, R.color.primary))
            button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            button.typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
            button.gravity = Gravity.CENTER
            button.minHeight = dp(48).toInt()
            button.minWidth = dp(48).toInt()
            button.maxLines = 1
            button.ellipsize = TextUtils.TruncateAt.END
            button.setPadding(dp(8).toInt(), 0, dp(8).toInt(), 0)
            button.isClickable = true
            button.isFocusable = true
            button.setOnClickListener { action() }
            row.addView(button)
        }
        return row
    }

    private fun showBar(view: View, sel: Area, closeOnOutside: Boolean, lifetimeMs: Long) {
        val screen = host.area()
        view.measure(View.MeasureSpec.makeMeasureSpec((screen.width - 2 * dp(8)).toInt(), View.MeasureSpec.AT_MOST), View.MeasureSpec.UNSPECIFIED)
        val (x, y) = BarPlace.place(sel, view.measuredWidth.toFloat(), view.measuredHeight.toFloat(), screen, dp(8))
        showBarAt(view, x, y, closeOnOutside, lifetimeMs)
    }

    private fun showBarAt(view: View, x: Float, y: Float, closeOnOutside: Boolean, lifetimeMs: Long) {
        removeWindow(bar)
        bar = null
        // A tap outside the action bar closes it (and still reaches the app under it); any touch on a bar keeps it a while longer.
        view.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                if (closeOnOutside) dismiss()
            } else {
                handler.removeCallbacks(dismissRunnable)
                handler.postDelayed(dismissRunnable, lifetimeMs)
            }
            false
        }
        if (!addWindow(view, fullScreen = false, touchable = true, x = x, y = y)) return
        bar = view
        handler.removeCallbacks(dismissRunnable)
        handler.postDelayed(dismissRunnable, lifetimeMs)
    }

    private fun addWindow(view: View, fullScreen: Boolean, touchable: Boolean, x: Float = 0f, y: Float = 0f): Boolean {
        val wm = manager ?: return false
        var flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        flags = flags or if (touchable) {
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
        } else {
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        val size = if (fullScreen) WindowManager.LayoutParams.MATCH_PARENT else WindowManager.LayoutParams.WRAP_CONTENT
        val layout = WindowManager.LayoutParams(size, size, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball selection"
        layout.x = x.roundToInt()
        layout.y = y.roundToInt()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        return try {
            wm.addView(view, layout)
            true
        } catch (e: Exception) {
            false
        }
    }

    private fun removeWindow(view: View?) {
        if (view == null) return
        try {
            manager?.removeView(view)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    private fun dp(value: Int): Float = value * density

    /** The selection's rectangle, drawn in a full-screen window that takes no touches. */
    private class SelectionView(context: Context) : View(context) {
        private val look = RegionLook(context)
        private val at = IntArray(2)
        var rect: Area? = null

        override fun onDraw(canvas: Canvas) {
            val r = rect ?: return
            getLocationOnScreen(at)
            canvas.save()
            canvas.translate(-at[0].toFloat(), -at[1].toFloat())
            look.draw(canvas, r)
            canvas.restore()
        }
    }

    /** A bar that a sideways swipe dismisses (its buttons keep their taps). */
    private class SwipeBar(context: Context, private val gone: () -> Unit) : LinearLayout(context) {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var swiping = false

        override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    swiping = false
                }
                MotionEvent.ACTION_MOVE -> if (abs(event.rawX - downX) > slop) swiping = true
            }
            return swiping
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> downX = event.rawX
                MotionEvent.ACTION_MOVE -> {
                    translationX = event.rawX - downX
                    alpha = (1f - min(1f, abs(translationX) / width.coerceAtLeast(1))).coerceAtLeast(0.2f)
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (abs(translationX) > width / 3f) gone() else {
                        translationX = 0f
                        alpha = 1f
                    }
                    swiping = false
                }
            }
            return true
        }
    }

    private companion object {
        const val MAX_DEPTH = 40
        const val MAX_NODES = 3000
        const val MAX_TEXT = 4000
        const val CAPTURE_DELAY_MS = 32L
        const val PREVIEW_MS = 5000L
        const val ACTION_BAR_MS = 6000L
        /** AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW (Android 14): the window in front does not allow screenshots. */
        const val SECURE_WINDOW_ERROR = 5
    }
}
