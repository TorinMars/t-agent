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
import android.os.SystemClock
import android.provider.MediaStore
import android.text.TextUtils
import android.util.TypedValue
import android.view.Choreographer
import android.view.Display
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.BarPlace
import local.tagent.android.core.CardAction
import local.tagent.android.core.CardModel
import local.tagent.android.core.Countdown
import local.tagent.android.core.NodeKind
import local.tagent.android.core.NodePick
import local.tagent.android.core.NodeSnapshot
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
 * The floating ball's mouse outside the terminal ("The mouse outside the terminal" in docs/design/android-floating-ball.md), part of FloatBallService
 * and behind the same walls, with these exceptions, each only while the mouse is out or at the person's own tap:
 * - [snapshot] reads the visible windows' nodes (bounds and text) when the mouse comes out, for the hover and the lock; nothing of it is kept after the
 *   card or bar closes;
 * - a press and drag is a region screenshot ([region]): the ball and its drawing are hidden, a frame later the screen is captured (`takeScreenshot`,
 *   Android 11 and later), cropped to the region and saved to the gallery (Pictures/Screenshots), and the compact bar offers Share and Copy text;
 * - a press and lift in place opens the card of the locked element ([open]): Copy, Share, Screenshot, Expand, Close; after an action it shrinks to
 *   the compact bar at the top, which counts down and goes;
 * - Copy writes the clipboard; Share opens the system share sheet.
 * It has no network, logs no text or picture, keeps nothing but the saved file and sends nothing anywhere. Never on the lock screen.
 */
class BallShots(private val service: AccessibilityService, private val handler: Handler, private val host: Host) {
    interface Host {
        /** Hides (true) or shows again (false) the ball and the mouse's drawing, so they are not in the picture. */
        fun hideForCapture(hidden: Boolean)

        /** The whole screen (px). */
        fun screen(): Area

        /** The screen without the system bars, where the card and the bar may go (px). */
        fun area(): Area

        /** Where the ball rests: the card never covers it when it can go elsewhere. */
        fun ballHome(): Area?

        /** The phone is locked: nothing is read or captured. */
        fun locked(): Boolean
    }

    private val density = service.resources.displayMetrics.density
    private val manager = service.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private val worker = Executors.newSingleThreadExecutor()
    private val onMain = Executor { handler.post(it) }

    /** The card's element: the chain from the window's root to it, the link shown (Expand walks up), and the square when no element was found. */
    private var chain: List<UiNode> = emptyList()
    private var index = -1
    private var square: Area? = null
    private var selectionView: SelectionView? = null
    private var card: View? = null
    private var bar: View? = null
    private var counter: TextView? = null
    private var countdown = Countdown()
    private var reading = false
    private var capturing = false

    // ---- The snapshot of the nodes ----

    /**
     * Reads the visible windows' trees (the top window first, the ball's own windows left out) on a worker thread and hands them to [done] on the main
     * thread. One read at a time; nothing on the lock screen.
     */
    fun snapshot(done: (NodeSnapshot) -> Unit) {
        if (reading || host.locked()) return
        reading = true
        worker.execute {
            val windows = try {
                appWindows().sortedByDescending { it.layer }.mapNotNull { tree(it) }
            } catch (e: Exception) {
                emptyList()
            }
            handler.post {
                reading = false
                if (!host.locked()) done(NodeSnapshot(windows, SystemClock.uptimeMillis()))
            }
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

    // ---- What the lift opens ----

    /** A press and drag: the region from (x1, y1) to (x2, y2) is captured, with its text from the snapshot for Copy text. Too thin a region is nothing. */
    fun region(x1: Float, y1: Float, x2: Float, y2: Float, nodes: NodeSnapshot?) {
        dismiss()
        if (host.locked()) return
        val rect = RegionRules.normalize(x1, y1, x2, y2)
        if (RegionRules.kind(rect, RegionRules.MIN_DP * density) != RegionKind.REGION) return
        val text = NodePick.textIn(nodes?.windows.orEmpty(), rect)
        capture(rect) { uri, picture -> shotBar(uri, picture, text) }
    }

    /** A press and lift in place: the card of the locked element (`chain` to it, from the snapshot); with none, of a square around (x, y). */
    fun open(chain: List<UiNode>, x: Float, y: Float) {
        dismiss()
        if (host.locked()) return
        this.chain = chain
        index = chain.lastIndex
        square = if (chain.isEmpty()) RegionRules.squareAround(x, y, RegionRules.SQUARE_DP * density, host.screen()) else null
        showCard()
    }

    /** Everything on screen goes, and what was read with it (the ball is hidden, the mouse comes out again, the service stops, the screen turned). */
    fun dismiss() {
        closeWindows()
        chain = emptyList()
        index = -1
        square = null
    }

    fun shutDown() {
        dismiss()
        worker.shutdown()
    }

    private fun closeWindows() {
        handler.removeCallbacks(cardTimeout)
        handler.removeCallbacks(tick)
        removeWindow(card)
        card = null
        removeWindow(bar)
        bar = null
        counter = null
        removeWindow(selectionView)
        selectionView = null
    }

    private val cardTimeout = Runnable { dismiss() }

    // ---- The card ----

    private fun selected(): Area? = chain.getOrNull(index)?.bounds ?: square

    private fun model(): CardModel = CardModel.of(chain.getOrNull(index), canExpand = NodePick.expand(chain, index) != null, canSend = false)

    /** The card next to the element (below, else above, never over the ball's home), with the element highlighted under it. */
    private fun showCard() {
        val rect = selected() ?: return
        val model = model()
        closeWindows()
        val selection = SelectionView(service).also { it.locked = rect to model.kind }
        if (addWindow(selection, full = true, touchable = false, focusable = false)) selectionView = selection
        val view = cardView(model, rect)
        val area = host.area()
        val width = min(area.width - 2 * dp(16f), dp(CARD_MAX_DP)).toInt()
        view.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.AT_MOST),
            View.MeasureSpec.makeMeasureSpec((area.height * CARD_MAX_SHARE).toInt(), View.MeasureSpec.AT_MOST),
        )
        val (x, y) = BarPlace.place(rect, view.measuredWidth.toFloat(), view.measuredHeight.toFloat(), area, dp(8f), host.ballHome())
        // A tap outside closes the card (and still reaches the app under it); Back closes it (the card takes the focus for that); any touch keeps it.
        view.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_OUTSIDE) dismiss() else keepCard()
            false
        }
        if (!addWindow(view, full = false, touchable = true, focusable = true, x = x, y = y, height = view.measuredHeight)) return
        card = view
        keepCard()
    }

    private fun keepCard() {
        handler.removeCallbacks(cardTimeout)
        handler.postDelayed(cardTimeout, CARD_MS)
    }

    private fun act(action: CardAction, model: CardModel, rect: Area) {
        when (action) {
            CardAction.COPY -> {
                copy(model.text)
                textBar(model, action, rect)
            }
            CardAction.SHARE -> if (model.kind == NodeKind.TEXT) {
                shareText(model.text)
                textBar(model, action, rect)
            } else {
                capture(rect) { uri, picture ->
                    shareUri(uri)
                    shotBar(uri, picture, "")
                }
            }
            CardAction.SCREENSHOT -> capture(rect) { uri, picture -> shotBar(uri, picture, model.text) }
            CardAction.EXPAND -> NodePick.expand(chain, index)?.let {
                index = it
                showCard()
            }
            CardAction.SEND, CardAction.CLOSE -> dismiss()
        }
    }

    /** The card on the dark theme's surface (elevation 8 dp, 8 dp corners): the kind as an overline, the text (it scrolls when long), the actions. */
    private fun cardView(model: CardModel, rect: Area): View {
        val column = object : LinearLayout(service) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (event.action == KeyEvent.ACTION_UP) dismiss()
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }
        column.orientation = LinearLayout.VERTICAL
        column.background = surface()
        column.elevation = dp(8f)
        column.setPadding(dp(16f).toInt(), dp(12f).toInt(), dp(8f).toInt(), dp(4f).toInt())
        val overline = TextView(service)
        overline.text = service.getString(if (model.kind == NodeKind.TEXT) R.string.ball_card_text else R.string.ball_card_image).uppercase()
        overline.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
        overline.letterSpacing = 0.15f
        overline.setTextColor(BallView.MUTED)
        column.addView(overline)
        val body = TextView(service)
        if (model.text.isNotEmpty()) {
            body.text = model.text
            body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            body.setTextColor(BallView.INK)
        } else {
            body.text = service.getString(R.string.ball_card_size, rect.width.roundToInt(), rect.height.roundToInt())
            body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            body.setTextColor(BallView.MUTED)
        }
        body.setPadding(0, dp(4f).toInt(), dp(8f).toInt(), dp(8f).toInt())
        val scroll = ScrollView(service)
        scroll.addView(body)
        // The text takes what is left of the card's height once the action row is placed, and scrolls.
        column.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val row = LinearLayout(service)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.END or Gravity.CENTER_VERTICAL
        for (action in model.actions) row.addView(iconButton(action) { act(action, model, rect) })
        column.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0f))
        return column
    }

    // ---- The compact bar ----

    /** After Copy or Share of a text: the bar at the top with the text on one line and the actions left; a tap on its text brings the card back. */
    private fun textBar(model: CardModel, done: CardAction, rect: Area) {
        val actions = model.afterAction(done).map { action -> action to { act(action, model, rect) } }
        showBar(null, model.text, actions) { showCard() }
    }

    /** After a screenshot: the bar with its thumbnail, "Saved", Share and (when the region has text) Copy text; a tap on its text opens the picture. */
    private fun shotBar(uri: Uri, picture: Bitmap, text: String) {
        chain = emptyList()
        index = -1
        square = null
        val actions = mutableListOf<Pair<CardAction, () -> Unit>>(CardAction.SHARE to { shareUri(uri) })
        if (text.isNotEmpty()) actions += CardAction.COPY to { copy(text) }
        showBar(picture, service.getString(R.string.ball_shot_saved), actions) { view(uri) }
    }

    /**
     * The compact bar, one at a time, at the top of the screen below the status bar and the cutout: a thumbnail or nothing, one line of text, the
     * actions and a countdown of [Countdown.SECONDS] (it stops while a finger is on the bar); a sideways swipe dismisses it, a tap on its text [reopen]s.
     */
    private fun showBar(thumbnail: Bitmap?, line: String, actions: List<Pair<CardAction, () -> Unit>>, reopen: () -> Unit) {
        closeWindows()
        val row = SwipeBar(service) { dismiss() }
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.background = surface()
        row.elevation = dp(8f)
        row.setPadding(dp(12f).toInt(), dp(4f).toInt(), dp(8f).toInt(), dp(4f).toInt())
        if (thumbnail != null) {
            val image = ImageView(service)
            val side = dp(40f).toInt()
            image.setImageBitmap(Bitmap.createScaledBitmap(thumbnail, side, (side * thumbnail.height / thumbnail.width.coerceAtLeast(1)).coerceIn(1, side * 2), true))
            image.scaleType = ImageView.ScaleType.CENTER_CROP
            image.contentDescription = line
            row.addView(image, LinearLayout.LayoutParams(side, side).apply { marginEnd = dp(12f).toInt() })
        }
        val text = TextView(service)
        text.text = line
        text.maxLines = 1
        text.ellipsize = TextUtils.TruncateAt.END
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        text.setTextColor(BallView.INK)
        text.minHeight = dp(48f).toInt()
        text.gravity = Gravity.CENTER_VERTICAL
        text.setOnClickListener {
            closeWindows()
            reopen()
        }
        row.addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        for ((action, run) in actions) {
            row.addView(
                iconButton(action) {
                    closeWindows()
                    run()
                },
            )
        }
        val count = TextView(service)
        count.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        count.setTextColor(BallView.MUTED)
        count.gravity = Gravity.CENTER
        count.minWidth = dp(20f).toInt()
        row.addView(count)
        countdown = Countdown()
        count.text = countdown.left.toString()
        row.onHold = { held ->
            countdown = if (held) countdown.hold() else countdown.release()
            count.text = countdown.left.toString()
        }
        val area = host.area()
        val width = min(area.width - 2 * dp(8f), dp(BAR_MAX_DP)).toInt()
        val frame = FrameLayout(service)
        frame.addView(row, FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT))
        frame.setPadding(0, 0, 0, dp(8f).toInt()) // room for the shadow
        if (!addWindow(frame, full = false, touchable = true, focusable = false, x = area.left + (area.width - width) / 2f, y = area.top + dp(8f))) return
        bar = frame
        counter = count
        handler.postDelayed(tick, 1000L)
    }

    private val tick = object : Runnable {
        override fun run() {
            countdown = countdown.tick()
            counter?.text = countdown.left.toString()
            if (countdown.done) dismiss() else handler.postDelayed(this, 1000L)
        }
    }

    // ---- The screenshot ----

    /** Captures `rect` (the ball, its drawing and the card hidden first), saves it to the gallery and hands it to [then]. */
    private fun capture(rect: Area, then: (Uri, Bitmap) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            tell(R.string.ball_shot_needs_android_11)
            return
        }
        if (capturing || host.locked()) return
        capturing = true
        closeWindows()
        host.hideForCapture(true)
        // Two frames and a moment for the hidden windows to leave the screen before it is captured.
        Choreographer.getInstance().postFrameCallback {
            Choreographer.getInstance().postFrameCallback { handler.postDelayed({ take(rect, then) }, CAPTURE_DELAY_MS) }
        }
    }

    private fun take(rect: Area, then: (Uri, Bitmap) -> Unit) {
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
                        if (picture == null) tell(R.string.ball_shot_failed) else cropAndSave(picture, rect, then)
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

    private fun cropAndSave(picture: Bitmap, rect: Area, then: (Uri, Bitmap) -> Unit) {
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
        worker.execute {
            val uri = save(crop, name)
            handler.post { if (uri == null) tell(R.string.ball_shot_save_failed) else then(uri, crop) }
        }
    }

    private fun samples(bitmap: Bitmap): IntArray {
        val n = ShotRules.SAMPLES
        val out = IntArray(n * n)
        for (j in 0 until n) for (i in 0 until n) {
            out[j * n + i] = bitmap.getPixel((bitmap.width - 1) * i / (n - 1), (bitmap.height - 1) * j / (n - 1))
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

    // ---- Copy, Share, open ----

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

    private fun shareText(text: String) = start(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))

    private fun shareUri(uri: Uri) = start(
        Intent.createChooser(
            Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
            null,
        ),
    )

    private fun view(uri: Uri) = start(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "image/png").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))

    private fun start(intent: Intent) {
        try {
            service.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            tell(R.string.ball_shot_no_app)
        }
    }

    private fun tell(message: Int) {
        Toast.makeText(service, message, Toast.LENGTH_SHORT).show()
    }

    // ---- Views and windows ----

    private fun surface() = GradientDrawable().apply {
        cornerRadius = dp(8f)
        setColor(BallView.SURFACE)
        setStroke(dp(1f).roundToInt().coerceAtLeast(1), BallView.EDGE)
    }

    /** A 48 dp icon button in the primary colour; its label is the content description, shown on a long press (the tooltip). */
    private fun iconButton(action: CardAction, run: () -> Unit): View {
        val (icon, label) = when (action) {
            CardAction.COPY -> R.drawable.ic_shot_copy to R.string.ball_shot_copy_text
            CardAction.SHARE -> R.drawable.ic_shot_share to R.string.ball_shot_share
            CardAction.SCREENSHOT -> R.drawable.ic_shot_screenshot to R.string.ball_shot_screenshot
            CardAction.EXPAND -> R.drawable.ic_shot_expand to R.string.ball_shot_expand
            CardAction.SEND -> R.drawable.ic_shot_send to R.string.ball_shot_send
            CardAction.CLOSE -> R.drawable.ic_shot_close to R.string.ball_shot_close
        }
        val button = ImageView(service)
        button.setImageResource(icon)
        button.setColorFilter(if (action == CardAction.CLOSE) BallView.MUTED else ContextCompat.getColor(service, R.color.primary))
        button.scaleType = ImageView.ScaleType.CENTER
        val name = service.getString(label)
        button.contentDescription = name
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) button.tooltipText = name
        button.isClickable = true
        button.isFocusable = true
        val ripple = TypedValue()
        service.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true)
        if (ripple.resourceId != 0) button.setBackgroundResource(ripple.resourceId)
        button.setOnClickListener { run() }
        button.layoutParams = LinearLayout.LayoutParams(dp(48f).toInt(), dp(48f).toInt())
        return button
    }

    private fun addWindow(
        view: View,
        full: Boolean,
        touchable: Boolean,
        focusable: Boolean,
        x: Float = 0f,
        y: Float = 0f,
        height: Int = WindowManager.LayoutParams.WRAP_CONTENT,
    ): Boolean {
        val wm = manager ?: return false
        var flags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        if (!focusable) flags = flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        flags = flags or if (touchable) {
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
        } else {
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        val layout = if (full) {
            WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT,
            )
        } else {
            WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, height, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
        }
        layout.gravity = Gravity.TOP or Gravity.START
        layout.title = "T-Agent floating ball card"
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

    private fun dp(value: Float): Float = value * density

    /** The card's element, highlighted as at the lock, in a full-screen window that takes no touches. */
    private class SelectionView(context: Context) : View(context) {
        private val look = NodeLook(context)
        private val at = IntArray(2)
        var locked: Pair<Area, NodeKind>? = null

        override fun onDraw(canvas: Canvas) {
            val (r, kind) = locked ?: return
            getLocationOnScreen(at)
            canvas.save()
            canvas.translate(-at[0].toFloat(), -at[1].toFloat())
            look.highlight(canvas, r, kind)
            canvas.restore()
        }
    }

    /** A bar that a sideways swipe dismisses (its buttons keep their taps); [onHold] hears a finger go down on it (true) and leave it (false). */
    private class SwipeBar(context: Context, private val gone: () -> Unit) : LinearLayout(context) {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var swiping = false
        var onHold: (Boolean) -> Unit = {}

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> onHold(true)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> onHold(false)
            }
            return super.dispatchTouchEvent(event)
        }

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
        /** The card closes after this long without a touch. */
        const val CARD_MS = 8000L
        const val CARD_MAX_DP = 360f
        const val BAR_MAX_DP = 480f
        /** The card is at most this share of the screen's height (its text scrolls). */
        const val CARD_MAX_SHARE = 0.6f
        /** AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW (Android 14): the window in front does not allow screenshots. */
        const val SECURE_WINDOW_ERROR = 5
    }
}
