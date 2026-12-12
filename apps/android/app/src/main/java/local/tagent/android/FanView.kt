package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.text.TextPaint
import android.text.TextUtils
import android.util.TypedValue
import android.view.View
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.BallLook
import local.tagent.android.core.FanGroup
import local.tagent.android.core.FanLayout
import local.tagent.android.core.FanRules
import local.tagent.android.core.FanTarget
import kotlin.math.max

/**
 * The drawing of the long-press fan ("The long-press fan" in docs/design/android-floating-ball.md), in a full-screen window that takes no touches
 * (FloatBallService adds it only while the fan is open; the ball's own window keeps the finger's touch stream): the screen dimmed a little, the fan's
 * buttons and the column on the opposite edge (round, 36 dp, the one under the finger 48 dp with a primary ring, each in its group's colour with a white
 * 18 dp icon), the ring that fills while a stay-down button is stayed on, the open ball (the five colours of the groups) at the ball's place, and the label
 * pill of the button under the finger. In the fan's first openings every button also shows its name for a moment ([teaching]). Vectors on the canvas, no
 * bitmap; the buttons are not for TalkBack (the gestures and the settings reach every action), so the view is hidden from accessibility. Points are screen px.
 */
class FanView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private fun sp(value: Float): Float = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, value, resources.displayMetrics)
    private val primary = ContextCompat.getColor(context, R.color.primary)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val title = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = BallView.INK
        textSize = sp(TITLE_SP)
        typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
    }
    private val subtitle = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = BallView.MUTED
        textSize = sp(SUBTITLE_SP)
    }
    private val small = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = BallView.INK
        textSize = sp(SMALL_SP)
        typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
    }
    private val rect = RectF()
    private val at = IntArray(2)
    private val icons = HashMap<Int, Drawable>()

    /** What a label says: the name, the line under it (the gesture that does the same, or how a stay-down button is chosen; null: none) and the group's colour. */
    data class Pill(val title: String, val subtitle: String?, val group: FanGroup)

    /** The fan's places and the usable area (where the pill may be), the buttons' icons and pills in the order of [FanLayout.fan] then [FanLayout.column]. */
    var layout: FanLayout? = null
    var area: Area = Area(0f, 0f, 0f, 0f)
    var icon: List<Int> = emptyList()
    var pills: List<Pill> = emptyList()

    /** The ball's centre (where the open ring is drawn). */
    var ballX = 0f
    var ballY = 0f

    /** The button under the finger (null: none), which shows its pill and grows. */
    var over: FanTarget? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** How full the stay's ring is (0 to 1), around the button under the finger. */
    var progress = 0f
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** The first openings: every button shows its name. */
    var teaching = false
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    private fun index(target: FanTarget): Int = if (target.inColumn) (layout?.fan?.size ?: 0) + target.index else target.index

    override fun onDraw(canvas: Canvas) {
        val shape = layout ?: return
        getLocationOnScreen(at)
        canvas.save()
        canvas.translate(-at[0].toFloat(), -at[1].toFloat())
        canvas.drawColor(Color.argb((DIM * 255).toInt(), 0, 0, 0))
        for (target in shape.targets) drawButton(canvas, shape, target)
        over?.let { drawStay(canvas, shape.point(it)) }
        drawBall(canvas)
        if (teaching) for (target in shape.targets) drawName(canvas, shape, target)
        over?.let { drawPill(canvas, shape, it) }
        canvas.restore()
    }

    private fun colour(group: FanGroup): Int = ContextCompat.getColor(context, Words.fanColour(group))

    private fun drawButton(canvas: Canvas, shape: FanLayout, target: FanTarget) {
        val p = shape.point(target)
        val i = index(target)
        val hovered = over == target
        val r = (if (hovered) FanRules.HOVER_DP else FanRules.BUTTON_DP) / 2f * density
        fill.color = pills.getOrNull(i)?.let { colour(it.group) } ?: BallView.DISC
        canvas.drawCircle(p.x, p.y, r, fill)
        stroke.strokeWidth = 1f * density
        stroke.color = Color.argb(70, 0, 0, 0)
        canvas.drawCircle(p.x, p.y, r - 0.5f * density, stroke)
        if (hovered) {
            stroke.strokeWidth = 2f * density
            stroke.color = primary
            canvas.drawCircle(p.x, p.y, r + 2f * density, stroke)
        }
        val drawable = icons.getOrPut(icon.getOrNull(i) ?: return) { ContextCompat.getDrawable(context, icon[i])?.mutate() ?: return }
        val half = ((if (hovered) ICON_HOVER_DP else ICON_DP) / 2f * density).toInt()
        drawable.setTint(Color.WHITE)
        drawable.setBounds((p.x - half).toInt(), (p.y - half).toInt(), (p.x + half).toInt(), (p.y + half).toInt())
        drawable.draw(canvas)
    }

    // The ring of a stay-down button (the select tool, placing the ball): a track and the filled part from 12 o'clock, outside the grown button.
    private fun drawStay(canvas: Canvas, p: local.tagent.android.core.FanPoint) {
        if (progress <= 0f) return
        val r = (FanRules.HOVER_DP / 2f + 5f) * density
        rect.set(p.x - r, p.y - r, p.x + r, p.y + r)
        stroke.strokeWidth = 3f * density
        stroke.strokeCap = Paint.Cap.ROUND
        stroke.color = Color.argb(64, 255, 255, 255)
        canvas.drawArc(rect, -90f, 360f, false, stroke)
        stroke.color = primary
        canvas.drawArc(rect, -90f, 360f * progress.coerceIn(0f, 1f), false, stroke)
        stroke.strokeCap = Paint.Cap.BUTT
    }

    // The open ball at the ball's place: the slate disc and a ring in the five groups' colours (one arc each, with gaps), the picture's "open ring".
    private fun drawBall(canvas: Canvas) {
        fill.color = BallView.DISC
        canvas.drawCircle(ballX, ballY, BallLook.RADIUS_DP * density, fill)
        val r = (BallLook.RADIUS_DP - 2.5f) * density
        rect.set(ballX - r, ballY - r, ballX + r, ballY + r)
        stroke.strokeWidth = 3f * density
        stroke.strokeCap = Paint.Cap.BUTT
        for ((i, group) in FanGroup.entries.withIndex()) {
            stroke.color = colour(group)
            canvas.drawArc(rect, -90f + i * RING_STEP + RING_GAP / 2f, RING_STEP - RING_GAP, false, stroke)
        }
    }

    // The label of the button under the finger: on the ball's side above the fan (the finger never covers it); beside the button for the column's.
    private fun drawPill(canvas: Canvas, shape: FanLayout, target: FanTarget) {
        val pill = pills.getOrNull(index(target)) ?: return
        val p = shape.point(target)
        val d = density
        val pad = 14f * d
        val dot = 8f * d
        val room = max(0f, area.width - 2f * 8f * d - 2f * pad - dot - 8f * d)
        val first = TextUtils.ellipsize(pill.title, title, room, TextUtils.TruncateAt.END).toString()
        val second = pill.subtitle?.let { TextUtils.ellipsize(it, subtitle, room, TextUtils.TruncateAt.END).toString() }
        val width = 2f * pad + dot + 8f * d + max(title.measureText(first), second?.let { subtitle.measureText(it) } ?: 0f)
        val height = (if (second == null) 36f else 48f) * d
        val hoverR = FanRules.HOVER_DP / 2f * d
        val left: Float
        val top: Float
        if (target.inColumn) {
            left = if (shape.opensLeft) p.x + hoverR + 8f * d else p.x - hoverR - 8f * d - width
            top = p.y - height / 2f
        } else {
            val highest = shape.fan.minOfOrNull { it.y } ?: p.y
            left = if (shape.opensLeft) area.right - 8f * d - width else area.left + 8f * d
            top = highest - hoverR - 8f * d - height
        }
        val x = left.coerceIn(area.left + 8f * d, max(area.left + 8f * d, area.right - 8f * d - width))
        val y = top.coerceIn(area.top + 8f * d, max(area.top + 8f * d, area.bottom - 8f * d - height))
        rect.set(x, y, x + width, y + height)
        fill.color = BallView.withAlpha(BallView.SURFACE, SURFACE_ALPHA)
        canvas.drawRoundRect(rect, height / 2f, height / 2f, fill)
        stroke.strokeWidth = 1f * d
        stroke.color = BallView.EDGE
        canvas.drawRoundRect(rect, height / 2f, height / 2f, stroke)
        fill.color = colour(pill.group)
        canvas.drawCircle(x + pad + dot / 2f, y + height / 2f, dot / 2f, fill)
        val textX = x + pad + dot + 8f * d
        if (second == null) {
            canvas.drawText(first, textX, y + height / 2f - (title.ascent() + title.descent()) / 2f, title)
        } else {
            canvas.drawText(first, textX, y + height / 2f - 3f * d, title)
            canvas.drawText(second, textX, y + height / 2f + 15f * d, subtitle)
        }
    }

    // The first openings' names: a small capsule next to each button on the side away from the edge it is on, over the buttons (the inner arc's names run over the outer arc's buttons for a moment, so that every name can be read).
    private fun drawName(canvas: Canvas, shape: FanLayout, target: FanTarget) {
        val pill = pills.getOrNull(index(target)) ?: return
        val p = shape.point(target)
        val d = density
        val text = TextUtils.ellipsize(pill.title, small, 150f * d, TextUtils.TruncateAt.END).toString()
        val width = small.measureText(text) + 14f * d
        val height = 22f * d
        // The fan's labels run outward (away from the edge the arcs are centred on), the column's toward the middle of the screen.
        val outward = if (target.inColumn) !shape.opensLeft else shape.opensLeft
        val gap = FanRules.BUTTON_DP / 2f * d + 4f * d
        val left = if (outward) p.x - gap - width else p.x + gap
        rect.set(left, p.y - height / 2f, left + width, p.y + height / 2f)
        fill.color = BallView.withAlpha(BallView.SURFACE, SURFACE_ALPHA)
        canvas.drawRoundRect(rect, height / 2f, height / 2f, fill)
        canvas.drawText(text, left + 7f * d, p.y - (small.ascent() + small.descent()) / 2f, small)
    }

    companion object {
        /** The dim over the screen while the fan is open. */
        const val DIM = 0.32f
        const val ICON_DP = 18f
        const val ICON_HOVER_DP = 22f
        const val TITLE_SP = 14f
        const val SUBTITLE_SP = 12f
        const val SMALL_SP = 11f
        const val SURFACE_ALPHA = 0.95f

        /** The open ring: five arcs of 72 degrees with 8 degree gaps. */
        const val RING_STEP = 72f
        const val RING_GAP = 8f
    }
}
