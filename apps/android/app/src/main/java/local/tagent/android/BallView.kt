package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.view.View
import android.view.ViewOutlineProvider
import androidx.core.content.ContextCompat
import local.tagent.android.core.BallForm

/**
 * The drawing of the floating ball ("Look" in docs/design/android-floating-ball.md): a round MD2 surface with an elevation shadow and the icon of its
 * form, drawn in a window of [WINDOW_DP] with the [BALL_DP] ball in its middle (the rest is room for the shadow and the move mode's larger ball).
 * The Wheel form draws its icon itself, so its ribs roll with the scroll ([wheelPhase]). Touches are FloatBallService's.
 */
class BallView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val normalIcon = ContextCompat.getDrawable(context, R.drawable.ic_ball_normal)
    private val mouseIcon = ContextCompat.getDrawable(context, R.drawable.ic_ball_mouse)
    private val body = RectF()

    var form = BallForm.NORMAL
        set(value) {
            field = value
            invalidate()
        }

    /** The mouse is out of the ball (the Wheel form's sideways drag): it shows the mouse icon. */
    var mouseOut = false
        set(value) {
            field = value
            invalidate()
        }

    /** The mouse's button is down: the ball is the notice blue, as the page's pressed mouse ball. */
    var buttonDown = false
        set(value) {
            field = value
            invalidate()
        }

    /** The ball is being moved to a new home: larger, with a primary ring. */
    var moving = false
        set(value) {
            field = value
            scaleX = if (value) MOVE_SCALE else 1f
            scaleY = if (value) MOVE_SCALE else 1f
            invalidate()
        }

    /** A finger is on the ball (it is shown at full opacity; at rest it is a little see-through). */
    var touched = false
        set(value) {
            field = value
            alpha = if (value || moving) 1f else REST_ALPHA
        }

    /** How far the wheel has rolled, in units of the 24 grid (the ribs are 4 apart). */
    var wheelPhase = 0f
        set(value) {
            field = ((value % 4f) + 4f) % 4f
            if (form == BallForm.WHEEL && !mouseOut) invalidate()
        }

    init {
        alpha = REST_ALPHA
        elevation = 6f * density
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                val inset = ((WINDOW_DP - BALL_DP) / 2f * density).toInt()
                outline.setOval(inset, inset, view.width - inset, view.height - inset)
            }
        }
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = BALL_DP / 2f * density
        fill.color = if (buttonDown) ContextCompat.getColor(context, R.color.notice) else SURFACE
        canvas.drawCircle(cx, cy, r, fill)
        edge.strokeWidth = (if (moving) 2f else 1f) * density
        edge.color = if (moving) ContextCompat.getColor(context, R.color.primary) else EDGE
        canvas.drawCircle(cx, cy, r - edge.strokeWidth / 2f, edge)
        val ink = if (buttonDown) Color.WHITE else INK
        val size = ICON_DP * density
        when {
            mouseOut -> mouseIcon?.let { drawIcon(canvas, it, cx, cy, size, ink) }
            form == BallForm.WHEEL -> drawWheel(canvas, cx - size / 2f, cy - size / 2f, size / 24f, ink)
            else -> normalIcon?.let { drawIcon(canvas, it, cx, cy, size, ink) }
        }
    }

    private fun drawIcon(canvas: Canvas, icon: Drawable, cx: Float, cy: Float, size: Float, ink: Int) {
        icon.setTint(ink)
        icon.setBounds((cx - size / 2f).toInt(), (cy - size / 2f).toInt(), (cx + size / 2f).toInt(), (cy + size / 2f).toInt())
        icon.draw(canvas)
    }

    // The shape of ic_ball_wheel.xml (a body from (7.75, 3.75) to (16.25, 20.25) with round ends, ribs from x 10 to 14 every 4), the ribs moved
    // by the phase and kept inside the body.
    private fun drawWheel(canvas: Canvas, left: Float, top: Float, unit: Float, ink: Int) {
        stroke.color = ink
        body.set(left + 7.75f * unit, top + 3.75f * unit, left + 16.25f * unit, top + 20.25f * unit)
        canvas.drawRoundRect(body, 4.25f * unit, 4.25f * unit, stroke)
        var y = 4f + wheelPhase
        while (y <= 20f) {
            if (y >= 6.5f && y <= 17.5f) canvas.drawLine(left + 10f * unit, top + y * unit, left + 14f * unit, top + y * unit, stroke)
            y += 4f
        }
    }

    companion object {
        /** The ball (an MD2 floating action button's 56 dp). */
        const val BALL_DP = 56f

        /** Its window: the ball and room for the shadow and the move mode. */
        const val WINDOW_DP = 72f
        const val ICON_DP = 24f
        const val MOVE_SCALE = 1.1f
        const val REST_ALPHA = 0.85f

        /** The dark theme's surface at 6 dp of elevation (#121212 with 11% white), and the edge and icon colours on it. */
        val SURFACE = Color.parseColor("#2D2D2D")
        val EDGE = Color.parseColor("#33FFFFFF")
        val INK = Color.parseColor("#DEFFFFFF")
    }
}
