package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.GestureAction
import local.tagent.android.core.MeasureLine
import local.tagent.android.core.NodeKind
import kotlin.math.hypot

/**
 * The drawings around the floating ball, in a full-screen window that takes no touches (FloatBallService adds it only while a swipe or the tool is out).
 * During a swipe: the sign of what a lift would do ([sign], "The drag sign" in docs/design/android-floating-ball.md). While the hold's select-and-capture
 * tool is out ("The select-and-capture tool"): the page's mouse ball cursor (a plus [CURSOR_ARM_DP] * 2 = 11 dp across centred on the mouse
 * position, a white core over a black outline, primary blue while the button is down; one shape with MouseBall.jsx), the dashed line from the cursor to the ball's edge, the ring that fills around the ball while
 * it is held still; the element under the cursor (the hover outline, then the locked highlight with its kind badge: [NodeLook]) and the region from the
 * press point to the cursor ([RegionLook]). Points are screen px.
 */
class MouseView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val primary = ContextCompat.getColor(context, R.color.primary)
    private val region = RegionLook(context)
    private val node = NodeLook(context)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
        color = Color.argb(115, 255, 255, 255)
        pathEffect = DashPathEffect(floatArrayOf(3f * density, 4f * density), 0f)
    }
    private val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = CURSOR_OUTLINE_DP * density
        color = Color.BLACK
        strokeCap = Paint.Cap.BUTT
        strokeJoin = Paint.Join.MITER
    }
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = CURSOR_CORE_DP * density
        strokeCap = Paint.Cap.BUTT
        strokeJoin = Paint.Join.MITER
    }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 3f * density
        color = primary
    }
    private val cursorPath = Path().apply {
        // The page's CURSOR, "M-5.5 0H5.5M0 -5.5V5.5": a plus 11 dp across, its centre at the mouse position.
        val arm = CURSOR_ARM_DP * density
        moveTo(-arm, 0f)
        lineTo(arm, 0f)
        moveTo(0f, -arm)
        lineTo(0f, arm)
    }
    private val signFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = BallView.withAlpha(BallView.SURFACE, SIGN_ALPHA)
    }
    private val signEdge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f * density
        color = BallView.EDGE
    }
    private val measureStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = MEASURE_STROKE_DP * density
        strokeCap = Paint.Cap.ROUND
        color = primary
    }
    private val measureDot = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = primary
    }
    private val arc = RectF()
    private val at = IntArray(2)

    var ballX = 0f
    var ballY = 0f
    var cursorX = 0f
    var cursorY = 0f

    /** How visible the cursor and the line are: 0 during a swipe, 1 while the tool is out. */
    var opacity = 0f

    /** The ring's fill (0 to 1). */
    var progress = 0f

    /** The button is down: the cursor is primary blue. */
    var buttonDown = false

    /** The region of the press, from the press point to the cursor (null: none). */
    var selection: Area? = null

    /** Before the press: the element under the cursor (a thin outline). */
    var hover: Area? = null

    /** The element locked by the press, and its kind (the highlight and the badge); it goes when the drag starts a region. */
    var locked: Pair<Area, NodeKind>? = null

    /** During a swipe: the action a lift would run, beside the ball in the drag's way; null: none (the lift does nothing). */
    var sign: Sign? = null
        set(value) {
            if (field == value) return
            field = value
            contentDescription = value?.let { context.getString(it.words) }
            invalidate()
        }

    /** While App settings is choosing a long swipe's distance: the line from the ball to the threshold ("Touch and distances"); null: none. */
    var measure: MeasureLine? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** The sign's centre in screen px, the action's icon and its words (the content description: "Back", "Home", ...). */
    data class Sign(val x: Float, val y: Float, val icon: Int, val words: Int)

    override fun onDraw(canvas: Canvas) {
        getLocationOnScreen(at)
        canvas.save()
        canvas.translate(-at[0].toFloat(), -at[1].toFloat())
        val radius = BallView.BALL_DP / 2f * density
        hover?.let { node.outline(canvas, it) }
        locked?.let { (box, kind) -> node.highlight(canvas, box, kind) }
        selection?.let { region.draw(canvas, it) }
        sign?.let { drawSign(canvas, it) }
        measure?.let { drawMeasure(canvas, it) }
        if (opacity > 0f) {
            val alpha = (opacity * 255).toInt().coerceIn(0, 255)
            // The dashed line, from the cursor to the ball's edge (the ball's own window is under this one).
            val distance = hypot(cursorX - ballX, cursorY - ballY)
            if (distance > radius) {
                val endX = ballX + (cursorX - ballX) / distance * radius
                val endY = ballY + (cursorY - ballY) / distance * radius
                line.alpha = (alpha * 115 / 255)
                canvas.drawLine(cursorX, cursorY, endX, endY, line)
            }
            canvas.save()
            canvas.translate(cursorX, cursorY)
            outline.alpha = alpha
            ink.color = if (buttonDown) primary else Color.WHITE
            ink.alpha = alpha
            canvas.drawPath(cursorPath, outline)
            canvas.drawPath(cursorPath, ink)
            canvas.restore()
        }
        if (progress > 0f) {
            val r = radius + 3f * density
            arc.set(ballX - r, ballY - r, ballX + r, ballY + r)
            canvas.drawArc(arc, -90f, 360f * progress.coerceIn(0f, 1f), false, ring)
        }
        canvas.restore()
    }

    // The measuring line: 2 dp in the primary colour with round caps, the end tick across it at the threshold and a dot at the start (vectors, no bitmap).
    private fun drawMeasure(canvas: Canvas, m: MeasureLine) {
        canvas.drawLine(m.startX, m.startY, m.endX, m.endY, measureStroke)
        canvas.drawLine(m.tickAX, m.tickAY, m.tickBX, m.tickBY, measureStroke)
        canvas.drawCircle(m.startX, m.startY, MEASURE_DOT_DP * density, measureDot)
    }

    // The sign: a 28 dp disc of the card's surface with its hairline edge, and the action's 18 dp icon in the light ink.
    private fun drawSign(canvas: Canvas, sign: Sign) {
        val r = SIGN_DP / 2f * density
        canvas.drawCircle(sign.x, sign.y, r, signFill)
        canvas.drawCircle(sign.x, sign.y, r - 0.5f * density, signEdge)
        val icon = ContextCompat.getDrawable(context, sign.icon)?.mutate() ?: return
        val half = (SIGN_ICON_DP / 2f * density).toInt()
        icon.setBounds((sign.x - half).toInt(), (sign.y - half).toInt(), (sign.x + half).toInt(), (sign.y + half).toInt())
        icon.setTint(BallView.INK)
        icon.draw(canvas)
    }

    companion object {
        /** The sign's disc and icon, and how far its centre is from the ball's centre along the drag (the ball's radius, a 6 dp gap, the disc's radius). */
        const val SIGN_DP = 28f
        const val SIGN_ICON_DP = 18f
        const val SIGN_GAP_DP = 36f
        const val SIGN_ALPHA = 0.92f

        /** The measuring line's width and the radius of the dot at its start ([measure]). */
        const val MEASURE_STROKE_DP = 2f
        const val MEASURE_DOT_DP = 3f

        /** The icon of each action's sign (self-drawn 24 dp vectors, outlined, 1.5 stroke); null for None and the tool (no sign). */
        fun iconOf(action: GestureAction): Int? = when (action) {
            GestureAction.NONE, GestureAction.SELECT -> null
            GestureAction.BACK -> R.drawable.ic_gesture_back
            GestureAction.HOME -> R.drawable.ic_gesture_home
            GestureAction.RECENTS -> R.drawable.ic_gesture_recents
            GestureAction.NOTIFICATIONS -> R.drawable.ic_gesture_notifications
            GestureAction.QUICK_SETTINGS -> R.drawable.ic_gesture_quick_settings
            GestureAction.OPEN_APP -> R.drawable.ic_gesture_open_app
            GestureAction.SCREENSHOT -> R.drawable.ic_shot_screenshot
            GestureAction.LOCK_SCREEN -> R.drawable.ic_gesture_lock
            GestureAction.OPEN_MUSIC -> R.drawable.ic_music_note
            GestureAction.MEDIA_PLAY_PAUSE -> R.drawable.ic_gesture_play_pause
            GestureAction.MEDIA_NEXT -> R.drawable.ic_music_next
            GestureAction.MEDIA_PREVIOUS -> R.drawable.ic_music_previous
        }

        /** The words of each action (the sign's content description, the settings' rows). */
        fun wordsOf(action: GestureAction): Int = when (action) {
            GestureAction.NONE -> R.string.gesture_none
            GestureAction.BACK -> R.string.gesture_back
            GestureAction.HOME -> R.string.gesture_home
            GestureAction.RECENTS -> R.string.gesture_recents
            GestureAction.NOTIFICATIONS -> R.string.gesture_notifications
            GestureAction.QUICK_SETTINGS -> R.string.gesture_quick_settings
            GestureAction.OPEN_APP -> R.string.gesture_open_app
            GestureAction.SELECT -> R.string.gesture_select
            GestureAction.SCREENSHOT -> R.string.gesture_screenshot
            GestureAction.LOCK_SCREEN -> R.string.gesture_lock_screen
            GestureAction.OPEN_MUSIC -> R.string.gesture_open_music
            GestureAction.MEDIA_PLAY_PAUSE -> R.string.gesture_media_play_pause
            GestureAction.MEDIA_NEXT -> R.string.gesture_media_next
            GestureAction.MEDIA_PREVIOUS -> R.string.gesture_media_previous
        }

        /**
         * The cursor's size (2026-12-10, the user: the size of the football's cross, measured in its screen recording at 30 px across with arms 4 to 5
         * px thick on a 1080 px wide screen, about 11 dp and 1.75 dp): the arm from the centre, the light core and the dark outline under it (0.75 dp
         * on each side). The page's CURSOR and its strokes are the same numbers (test/android-app.test.js compares them).
         */
        const val CURSOR_ARM_DP = 5.5f
        const val CURSOR_CORE_DP = 1.75f
        const val CURSOR_OUTLINE_DP = 3.25f
    }
}

/**
 * The look of a selected region (the reference: the "fv floating ball" app's region screenshot): a 2 dp amber edge (the theme's warning colour) over a
 * faint amber fill, with a dark hairline outside the edge so it reads on light screens too.
 */
class RegionLook(context: Context) {
    private val density = context.resources.displayMetrics.density
    private val amber = ContextCompat.getColor(context, R.color.warning)
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f * density
        color = amber
    }
    private val hairline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f * density
        color = Color.argb(140, 0, 0, 0)
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(31, Color.red(amber), Color.green(amber), Color.blue(amber))
    }
    private val box = RectF()

    fun draw(canvas: Canvas, area: Area) {
        box.set(area.left, area.top, area.right, area.bottom)
        canvas.drawRect(box, fill)
        val out = 1.5f * density
        canvas.drawRect(box.left - out, box.top - out, box.right + out, box.bottom + out, hairline)
        canvas.drawRect(box, edge)
    }
}

/**
 * The look of the element under the cursor ("Hover, lock, card" in docs/design/android-floating-ball.md): the hover is a 1.5 dp primary outline; the
 * locked element is a low tint of primary with a 2 dp edge and, at its top-right corner, a 20 dp badge in the notice colour telling its kind ("A" for
 * text, a picture glyph for an element without text).
 */
class NodeLook(context: Context) {
    private val density = context.resources.displayMetrics.density
    private val primary = ContextCompat.getColor(context, R.color.primary)
    private val notice = ContextCompat.getColor(context, R.color.notice)
    private val thin = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
        color = primary
    }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f * density
        color = primary
    }
    private val tint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(51, Color.red(primary), Color.green(primary), Color.blue(primary))
    }
    private val badge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = notice
    }
    private val letter = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        textSize = 12f * density
        typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.BOLD)
    }
    private val glyph = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
        color = Color.WHITE
    }
    private val box = RectF()
    private val picture = Path()

    fun outline(canvas: Canvas, area: Area) {
        box.set(area.left, area.top, area.right, area.bottom)
        canvas.drawRect(box, thin)
    }

    fun highlight(canvas: Canvas, area: Area, kind: NodeKind) {
        box.set(area.left, area.top, area.right, area.bottom)
        canvas.drawRect(box, tint)
        canvas.drawRect(box, edge)
        val r = 10f * density
        // The badge's centre on the corner, kept on the screen.
        val cx = (area.right).coerceIn(r, canvas.width.toFloat().coerceAtLeast(2 * r) - r)
        val cy = (area.top).coerceAtLeast(r)
        canvas.drawCircle(cx, cy, r, badge)
        if (kind == NodeKind.TEXT) {
            canvas.drawText("A", cx, cy - (letter.ascent() + letter.descent()) / 2f, letter)
        } else {
            // A picture: a frame with a mountain, 12 dp wide.
            val h = 5f * density
            box.set(cx - 6f * density, cy - h, cx + 6f * density, cy + h)
            canvas.drawRoundRect(box, 1.5f * density, 1.5f * density, glyph)
            picture.reset()
            picture.moveTo(cx - 4.5f * density, cy + 3f * density)
            picture.lineTo(cx - 1f * density, cy - 1f * density)
            picture.lineTo(cx + 1.5f * density, cy + 1.5f * density)
            picture.lineTo(cx + 3f * density, cy)
            picture.lineTo(cx + 4.5f * density, cy + 3f * density)
            canvas.drawPath(picture, glyph)
        }
    }
}
