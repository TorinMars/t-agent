package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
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
import local.tagent.android.core.NodeRead
import local.tagent.android.core.Probe
import local.tagent.android.core.RegionKind
import local.tagent.android.core.RegionRules
import local.tagent.android.core.ShotRules
import local.tagent.android.core.UiNode
import local.tagent.android.core.WindowChoice
import java.time.LocalDateTime
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating ball's select-and-capture tool, the hold's ("The select-and-capture tool" in docs/design/android-floating-ball.md), and the gesture
 * "Screenshot" ([screen]), part of FloatBallService and behind the same walls, with these exceptions, each only while the tool is out, at the person's
 * own tap or at the person's own gesture:
 * - [pickAt] and [lockAt] read the nodes (bounds and text) under the cursor while the mouse is out, for the hover and the lock, walking from each
 *   window's root only into the children under the cursor; nothing of it is kept after the card or bar closes;
 * - a press and drag is a region screenshot ([region]): the ball and its drawing are hidden, a frame later the screen is captured (`takeScreenshot`,
 *   Android 11 and later), cropped to the region and saved to the gallery (its own album, Pictures/T-Agent), and the compact bar offers Share and
 *   Copy text (the nodes in the region, read at the lift);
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

    init {
        // The node cache only while the mouse is out (Android 13 and later; see beginReads).
        worker.execute { cache(false) }
    }

    /** The card's element: the chain from the window's root to it, the link shown (Expand walks up), and the square when no element was found. */
    private var chain: List<UiNode> = emptyList()
    private var index = -1
    private var square: Area? = null
    private var selectionView: SelectionView? = null
    private var card: View? = null
    private var bar: View? = null
    private var counter: TextView? = null
    private var countdown = Countdown()
    private var capturing = false

    /** Node reads are allowed: the mouse is out ([beginReads] to [endReads]). Main thread. */
    private var reads = false

    /** The hover's read: one runs at a time ([picking]); the latest point asked for waits in [pickWanted]. Main thread. */
    private var picking = false
    private var pickWanted: Pair<Float, Float>? = null
    private var pickDone: ((Float, Float, NodeRead) -> Unit)? = null

    /** The press whose card is open (see [upgrade]). */
    private var opened: Any? = null

    // ---- Reading the nodes ("The live pick" in docs/design/android-floating-ball.md) ----

    /**
     * The mouse came out: node reads are allowed until [endReads]. From Android 13 on the node cache is turned on for them (it makes the repeated picks
     * of the hover cheap) and off again at [endReads]: a service that uses the cache is sent every app's content changes to keep it right ("The node
     * cache" in the design document), so it is on only while the mouse is out. Nothing on the lock screen.
     */
    fun beginReads() {
        if (host.locked()) return
        reads = true
        worker.execute { cache(true) }
    }

    /**
     * The mouse went back: no new reads. The cache goes off after the reads already queued (the lock's and the region's text), on the same worker
     * thread, so they finish first.
     */
    fun endReads() {
        reads = false
        pickWanted = null
        pickDone = null
        worker.execute { cache(false) }
    }

    private fun cache(on: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            service.setCacheEnabled(on)
        } catch (e: Exception) {
            // The service is going: nothing to turn off.
        }
    }

    /**
     * The hover: the element under (x, y), read on the worker thread and handed to [done] on the main thread. One read at a time; the latest point
     * wins (a point asked for while a read runs replaces any older one waiting).
     */
    fun pickAt(x: Float, y: Float, done: (Float, Float, NodeRead) -> Unit) {
        if (!reads || host.locked()) return
        pickWanted = x to y
        pickDone = done
        if (!picking) nextPick()
    }

    private fun nextPick() {
        val (x, y) = pickWanted ?: return
        val done = pickDone ?: return
        pickWanted = null
        picking = true
        worker.execute {
            val read = readOn(Probe.point(x, y), complete = false)
            handler.post {
                picking = false
                if (reads && !host.locked()) {
                    done(x, y, read)
                    nextPick()
                }
            }
        }
    }

    /**
     * The press at (x, y): the element there, read twice on the worker thread: first cut to the point ([first], as fast as a hover pick), then with
     * the whole content of the element and of the elements around it up to [COMPLETE_NODES] nodes ([completed]: the card's text and Expand). Both
     * on the main thread.
     */
    fun lockAt(x: Float, y: Float, first: (NodeRead) -> Unit, completed: (NodeRead) -> Unit) {
        if (!reads || host.locked()) return
        worker.execute {
            val quick = readOn(Probe.point(x, y), complete = false)
            handler.post { if (!host.locked()) first(quick) }
            if (quick.chain.isEmpty() || quick.denied) return@execute
            val full = readOn(Probe.point(x, y), complete = true)
            handler.post { if (!host.locked()) completed(full) }
        }
    }

    /**
     * Reads the windows on `probe` (the ball's own windows left out, the default display, the top window first), each from its root only into the
     * visible children on the probe, at most [MAX_DEPTH] deep and [MAX_NODES] nodes. At a point it also chooses the element ([WindowChoice]); with
     * `complete`, the chain's elements are read again whole from the element up, while [COMPLETE_NODES] last, and the chain starts at the largest
     * element read whole. Every Android call is guarded on its own: a node that throws costs that node, a window that throws costs that window.
     * Runs on the worker thread; reads nothing on the lock screen.
     */
    private fun readOn(probe: Area, complete: Boolean): NodeRead {
        val started = SystemClock.uptimeMillis()
        if (host.locked()) return NodeRead()
        val granted = try {
            service.serviceInfo?.capabilities?.let { it and AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT != 0 } ?: true
        } catch (e: Exception) {
            true
        }
        if (!granted) return NodeRead(denied = true)
        val walk = Walk(probe)
        val windows = try {
            service.windows
        } catch (e: SecurityException) {
            return NodeRead(denied = true, error = e.javaClass.simpleName)
        } catch (e: Exception) {
            return NodeRead(error = e.javaClass.simpleName, ms = SystemClock.uptimeMillis() - started)
        }
        val mine = windows.filter {
            guard(walk) { it.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY && (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || it.displayId == Display.DEFAULT_DISPLAY) } == true
        }.sortedByDescending { guard(walk) { it.layer } ?: 0 }
        val roots = mutableListOf<UiNode>()
        val apps = java.util.IdentityHashMap<UiNode, String?>()
        var asked = 0
        var empty = 0
        var denied = false
        var topApp: String? = null
        val bounds = Rect()
        for (window in mine) {
            if (walk.full()) break
            val onProbe = guard(walk) {
                window.getBoundsInScreen(bounds)
                Probe.touches(area(bounds), probe)
            } ?: true
            if (!onProbe) continue
            asked++
            val root = try {
                window.root
            } catch (e: SecurityException) {
                denied = true
                null
            } catch (e: Exception) {
                walk.failed++
                walk.error = walk.error ?: e.javaClass.simpleName
                null
            }
            if (root == null) {
                empty++
                continue
            }
            val tree = walk.cut(root, 0) ?: continue
            roots += tree
            val app = guard(walk) { root.packageName?.toString() }
            apps[tree] = app
            if (topApp == null && guard(walk) { window.type } == AccessibilityWindowInfo.TYPE_APPLICATION) topApp = app
        }
        var chain = if (Probe.isPoint(probe)) WindowChoice.choose(roots, probe.left, probe.top, host.screen()) else emptyList()
        val app = chain.firstOrNull()?.let { apps[it] } ?: topApp
        var whole = false
        if (complete && chain.isNotEmpty()) {
            val done = walk.complete(chain)
            if (done.isNotEmpty()) {
                chain = done
                whole = true
            }
        }
        return NodeRead(
            roots = roots, chain = chain, listed = windows.size, asked = asked, empty = empty, nodes = walk.count, failed = walk.failed,
            ms = SystemClock.uptimeMillis() - started, app = app, error = walk.error, denied = denied && roots.isEmpty(), complete = whole,
        )
    }

    private fun area(r: Rect) = Area(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), r.bottom.toFloat())

    /** One Android call, guarded: its exception is counted (and the first one's class kept), and it gives null. */
    private inline fun <T> guard(walk: Walk, call: () -> T): T? = try {
        call()
    } catch (e: Exception) {
        walk.failed++
        if (walk.error == null) walk.error = e.javaClass.simpleName
        null
    }

    /** One read's walk through the nodes: the count, the failures, and which Android node each read node came from (to read the chain whole). */
    private inner class Walk(private val probe: Area) {
        var count = 0
        var failed = 0
        var error: String? = null
        private val rect = Rect()
        private val sources = java.util.IdentityHashMap<UiNode, AccessibilityNodeInfo>()
        private val depths = java.util.IdentityHashMap<UiNode, Int>()

        fun full(): Boolean = count >= MAX_NODES

        /** The node as plain data (bounds, text or description) with its visible children on the probe; null when even its bounds cannot be read. */
        fun cut(node: AccessibilityNodeInfo, depth: Int): UiNode? {
            val (box, text) = describe(node) ?: return null
            val children = mutableListOf<UiNode>()
            if (depth < MAX_DEPTH) {
                val n = guard(this) { node.childCount } ?: 0
                for (i in 0 until n) {
                    if (full()) break
                    val child = guard(this) { node.getChild(i) } ?: continue
                    if (guard(this) { child.isVisibleToUser } != true) continue
                    val childBox = guard(this) {
                        child.getBoundsInScreen(rect)
                        area(rect)
                    } ?: continue
                    if (!Probe.touches(childBox, probe)) continue
                    cut(child, depth + 1)?.let { children += it }
                }
            }
            return UiNode(box, text, children).also {
                sources[it] = node
                depths[it] = depth
            }
        }

        /**
         * The chain read whole from its element up: each element with all its visible children, reusing the one below, while [COMPLETE_NODES] last.
         * The chain from the largest element read whole down to the element; empty when not even the element fits.
         */
        fun complete(chain: List<UiNode>): List<UiNode> {
            val budget = count + COMPLETE_NODES
            val done = ArrayDeque<UiNode>()
            var below: Pair<AccessibilityNodeInfo, UiNode>? = null
            for (i in chain.indices.reversed()) {
                val source = sources[chain[i]] ?: break
                val node = whole(source, depths[chain[i]] ?: 0, below, budget) ?: break
                done.addFirst(node)
                below = source to node
            }
            return done.toList()
        }

        private fun whole(node: AccessibilityNodeInfo, depth: Int, reuse: Pair<AccessibilityNodeInfo, UiNode>?, budget: Int): UiNode? {
            if (count >= budget) return null
            val (box, text) = describe(node) ?: return null
            val children = mutableListOf<UiNode>()
            if (depth < MAX_DEPTH) {
                val n = guard(this) { node.childCount } ?: 0
                for (i in 0 until n) {
                    val child = guard(this) { node.getChild(i) } ?: continue
                    if (reuse != null && guard(this) { child == reuse.first } == true) {
                        children += reuse.second
                        continue
                    }
                    if (guard(this) { child.isVisibleToUser } != true) continue
                    children += whole(child, depth + 1, null, budget) ?: return null
                }
            }
            return UiNode(box, text, children)
        }

        /** A node's bounds and text (or content description), each read guarded; null when the bounds cannot be read. */
        private fun describe(node: AccessibilityNodeInfo): Pair<Area, String?>? {
            count++
            val box = guard(this) {
                node.getBoundsInScreen(rect)
                area(rect)
            } ?: return null
            val text = guard(this) { (node.text ?: node.contentDescription)?.toString()?.take(MAX_TEXT) }
            return box to text
        }
    }

    // ---- What the lift opens ----

    /**
     * A press and drag: the region from (x1, y1) to (x2, y2) is captured; its text for Copy text is read on the worker thread meanwhile (the nodes
     * that overlap the region), before the picture is saved on the same thread. Too thin a region is nothing.
     */
    fun region(x1: Float, y1: Float, x2: Float, y2: Float) {
        dismiss()
        if (host.locked()) return
        val rect = RegionRules.normalize(x1, y1, x2, y2)
        if (RegionRules.kind(rect, RegionRules.MIN_DP * density) != RegionKind.REGION) return
        var text = ""
        if (reads) worker.execute { text = NodePick.textIn(readOn(rect, complete = false).roots, rect) }
        // The save runs on the same worker after the read, so the text is there when the bar shows.
        capture(rect) { uri, picture -> shotBar(uri, picture, text) }
    }

    /**
     * The gesture "Screenshot" ("Gestures" in the design document): the whole screen, the same way as a region (the ball hidden, the same album, the same
     * bar), with no text read (no reads are open outside the tool).
     */
    fun screen() {
        val all = host.screen()
        region(all.left, all.top, all.right, all.bottom)
    }

    /** A press and lift in place: the card of the locked element (`chain` to it); with none, of a square around (x, y). `press` names it for [upgrade]. */
    fun open(chain: List<UiNode>, x: Float, y: Float, press: Any) {
        dismiss()
        if (host.locked()) return
        this.chain = chain
        index = chain.lastIndex
        square = if (chain.isEmpty()) RegionRules.squareAround(x, y, RegionRules.SQUARE_DP * density, host.screen()) else null
        opened = press
        showCard()
    }

    /**
     * The element of `press` came, or came whole, after its card opened: the card shows it in place, still on the same element when it was expanded
     * (the same bounds), else on the element. Nothing when that card is gone (closed, a bar, another press).
     */
    fun upgrade(press: Any, found: List<UiNode>) {
        if (opened !== press || card == null || found.isEmpty() || host.locked()) return
        val now = chain.getOrNull(index)?.bounds
        chain = found
        index = found.indexOfLast { it.bounds == now }.takeIf { it >= 0 } ?: found.lastIndex
        square = null
        showCard()
    }

    /** Everything on screen goes, and what was read with it (the ball is hidden, the mouse comes out again, the service stops, the screen turned). */
    fun dismiss() {
        closeWindows()
        chain = emptyList()
        index = -1
        square = null
        opened = null
    }

    fun shutDown() {
        dismiss()
        // The service stops through onUnbind and then onDestroy: the second call finds the worker already stopped.
        if (worker.isShutdown) return
        reads = false
        worker.execute { cache(false) }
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

    /**
     * Saves the picture to the gallery (MediaStore, its own album [ShotRules.FOLDER]; Android 10 and later need no storage permission for it). Below
     * Android 10 nothing is saved: the screenshot itself needs Android 11, so that branch is never reached.
     */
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

    /** A short message (a Toast, as the screenshot's refusals); the service tells the fan's "The ball is hidden" through it too. */
    fun tell(message: Int) {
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
        /** The lock's second read: at most this many more nodes for the element's whole content and the elements around it (Expand). */
        const val COMPLETE_NODES = 1500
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
