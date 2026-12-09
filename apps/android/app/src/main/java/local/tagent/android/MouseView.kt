package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.SystemClock
import android.view.View
import androidx.core.content.ContextCompat
import kotlin.math.hypot

/**
 * The drawing of the floating ball's mouse ("The mouse" in docs/design/android-floating-ball.md), in a full-screen window that takes no touches
 * (FloatBallService adds it only while the mouse is out): the page's mouse ball cursor (the top-left corner of a square, two 19 dp lines, white over a
 * black outline, primary blue while the button is down), the dashed line from the cursor to the ball's edge, the ring that fills around the ball while
 * it is held still, the start of the path that will be played outside the terminal (a dot) and the ripple when it plays. Points are screen px.
 */
class MouseView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val primary = ContextCompat.getColor(context, R.color.primary)
    private val error = ContextCompat.getColor(context, R.color.error)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
        color = Color.argb(115, 255, 255, 255)
        pathEffect = DashPathEffect(floatArrayOf(3f * density, 4f * density), 0f)
    }
    private val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 5f * density
        color = Color.BLACK
        strokeCap = Paint.Cap.BUTT
        strokeJoin = Paint.Join.MITER
    }
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2.5f * density
        strokeCap = Paint.Cap.BUTT
        strokeJoin = Paint.Join.MITER
    }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 3f * density
        color = primary
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val cursorPath = Path().apply {
        // The page's CURSOR, "M0 19V0H19": 19 dp of a square's left and top edges, the corner at the mouse position.
        moveTo(0f, 19f * density)
        lineTo(0f, 0f)
        lineTo(19f * density, 0f)
    }
    private val arc = RectF()
    private val at = IntArray(2)

    var ballX = 0f
    var ballY = 0f
    var cursorX = 0f
    var cursorY = 0f

    /** How visible the cursor and the line are: the stretch's progress before the ball lets go, then 1. */
    var opacity = 0f

    /** The ring's fill (0 to 1). */
    var progress = 0f

    /** The button is down: the cursor is primary blue. */
    var buttonDown = false

    /** Where the gesture played outside the terminal starts (its press point), or null. */
    var dot: Pair<Float, Float>? = null

    private var ripple: Triple<Float, Float, Boolean>? = null
    private var rippleAt = 0L

    /** A ripple at (x, y) when the gesture plays (`failed`: the error colour, Android refused it). */
    fun ripple(x: Float, y: Float, failed: Boolean) {
        ripple = Triple(x, y, failed)
        rippleAt = SystemClock.uptimeMillis()
        postInvalidateOnAnimation()
    }

    override fun onDraw(canvas: Canvas) {
        getLocationOnScreen(at)
        canvas.save()
        canvas.translate(-at[0].toFloat(), -at[1].toFloat())
        val radius = BallView.BALL_DP / 2f * density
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
        dot?.let { (x, y) ->
            fill.color = Color.BLACK
            canvas.drawCircle(x, y, 5f * density, fill)
            fill.color = primary
            canvas.drawCircle(x, y, 4f * density, fill)
        }
        ripple?.let { (x, y, failed) ->
            val f = ((SystemClock.uptimeMillis() - rippleAt).toFloat() / RIPPLE_MS).coerceIn(0f, 1f)
            val colour = if (failed) error else primary
            fill.color = colour
            fill.alpha = ((1f - f) * 90).toInt()
            canvas.drawCircle(x, y, (8f + 20f * f) * density, fill)
            if (f < 1f) postInvalidateOnAnimation() else ripple = null
        }
        canvas.restore()
    }

    companion object {
        const val RIPPLE_MS = 350L
    }
}
