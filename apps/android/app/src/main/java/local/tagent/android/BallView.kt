package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.drawable.Drawable
import android.view.View
import android.view.ViewOutlineProvider
import androidx.core.content.ContextCompat
import local.tagent.android.core.BallDot
import local.tagent.android.core.BallForm
import local.tagent.android.core.DotColor

/**
 * The drawing of the floating ball ("Look" in docs/design/android-floating-ball.md): a round MD2 surface with an elevation shadow and the glyph of its
 * form filling it (its outermost stroke [GLYPH_MARGIN_DP] inside the edge), drawn in a window of [WINDOW_DP] (the touch box) with the [BALL_DP] ball
 * in its middle. The Normal form is ic_ball_normal.xml scaled up; the Wheel form is a wheel seen from its side across the whole ball, its ribs rolling
 * with the scroll ([wheelPhase]); with the mouse out the ball shows the mouse's plus (ic_ball_cursor.xml). The status dot ([dot]) sits on its edge at the
 * top right. Touches are FloatBallService's.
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
    private val cursorIcon = ContextCompat.getDrawable(context, R.drawable.ic_ball_cursor)
    private val clip = android.graphics.Path()

    var form = BallForm.NORMAL
        set(value) {
            field = value
            invalidate()
        }

    /** The mouse is out of the ball (the Wheel form's sideways drag): it shows the mouse's plus. */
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

    /**
     * The status dot ("Status dot" in docs/design/android-floating-ball.md): its colour, null for none. Drawn only when it changes (no animation), and
     * not while the mouse is out of the ball.
     */
    var dot: DotColor? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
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
        // A 24-grid glyph whose farthest point (its stroke included) is `reach` grid units from the grid's centre, scaled so that point sits
        // GLYPH_MARGIN_DP inside the ball's edge.
        fun size(reach: Float): Float = 24f * (r - GLYPH_MARGIN_DP * density) / reach
        when {
            mouseOut -> cursorIcon?.let { drawIcon(canvas, it, cx, cy, size(CURSOR_REACH), ink) }
            form == BallForm.WHEEL -> drawWheel(canvas, cx, cy, r, ink)
            else -> normalIcon?.let { drawIcon(canvas, it, cx, cy, size(NORMAL_REACH), ink) }
        }
        val status = dot
        if (status != null && !mouseOut) {
            val (dx, dy) = BallDot.centre(BALL_DP)
            drawDot(context, canvas, fill, cx + dx * density, cy + dy * density, status, density)
        }
    }

    private fun drawIcon(canvas: Canvas, icon: Drawable, cx: Float, cy: Float, size: Float, ink: Int) {
        icon.setTint(ink)
        icon.setBounds((cx - size / 2f).toInt(), (cy - size / 2f).toInt(), (cx + size / 2f).toInt(), (cy + size / 2f).toInt())
        icon.draw(canvas)
    }

    /**
     * The wheel seen from its side, across the whole ball: ribs on a cylinder whose axis is level, each at an angle on it (RIB_STEP apart, moved by
     * the phase: a whole step is 4 units of the phase), drawn where the cylinder shows it (y = r sin angle), fainter toward the top and bottom, and
     * clipped to the ball inside its edge.
     */
    private fun drawWheel(canvas: Canvas, cx: Float, cy: Float, r: Float, ink: Int) {
        val inner = r - 1.5f * density
        canvas.save()
        clip.reset()
        clip.addCircle(cx, cy, inner, android.graphics.Path.Direction.CW)
        canvas.clipPath(clip)
        stroke.strokeWidth = RIB_DP * density
        stroke.strokeCap = Paint.Cap.BUTT
        val offset = wheelPhase / 4f * RIB_STEP
        var angle = -90f + offset
        while (angle < 90f) {
            val rad = Math.toRadians(angle.toDouble())
            val y = cy + inner * Math.sin(rad).toFloat()
            val shade = Math.cos(rad).toFloat().coerceIn(0f, 1f)
            stroke.color = ink
            stroke.alpha = (Color.alpha(ink) * (0.25f + 0.75f * shade)).toInt()
            canvas.drawLine(cx - inner, y, cx + inner, y, stroke)
            angle += RIB_STEP
        }
        stroke.alpha = 255
        stroke.strokeWidth = 1.5f * density
        stroke.strokeCap = Paint.Cap.ROUND
        canvas.restore()
    }

    companion object {
        /**
         * One status dot at ([x], [y]): a ring in the ball's surface colour around a filled circle of the dot's colour ([BallDot] has the sizes). Also the
         * legend's dots in App settings, so they are the same drawing.
         */
        fun drawDot(context: Context, canvas: Canvas, paint: Paint, x: Float, y: Float, color: DotColor, density: Float) {
            paint.style = Paint.Style.FILL
            paint.color = SURFACE
            canvas.drawCircle(x, y, BallDot.outerRadius(color) * density, paint)
            paint.color = ContextCompat.getColor(context, dotColor(color))
            canvas.drawCircle(x, y, BallDot.diameter(color) / 2f * density, paint)
        }

        /** The colour resource of a dot: green 300, orange 300 (the app's warning), MD2's dark theme error. */
        fun dotColor(color: DotColor): Int = when (color) {
            DotColor.GREEN -> R.color.ball_dot_green
            DotColor.AMBER -> R.color.ball_dot_amber
            DotColor.RED -> R.color.ball_dot_red
        }

        /** The ball: 32 dp, the size of the reference ball the person asked for (8% of a 392 dp wide phone). */
        const val BALL_DP = 32f

        /** Its window, the touch box (at least 48 dp, centred on the ball), with room for the shadow and the move mode's larger ball. */
        const val WINDOW_DP = 48f

        /** A home at an edge keeps the ball this far in from it. */
        const val EDGE_INSET_DP = 4f

        /** The glyph's outermost stroke stays this far inside the ball's edge. */
        const val GLYPH_MARGIN_DP = 3f

        /** How far ic_ball_normal.xml reaches from the 24 grid's centre: its chevrons' tips at 7.5 plus half their 1.5 stroke. */
        const val NORMAL_REACH = 8.25f

        /** How far ic_ball_cursor.xml reaches: its arms' ends at 8 (butt caps, no stroke past them) and their half width. */
        const val CURSOR_REACH = 8.1f

        /** The Wheel's ribs: their width and the angle between them on the cylinder. */
        const val RIB_DP = 1.5f
        const val RIB_STEP = 22.5f
        const val MOVE_SCALE = 1.1f
        const val REST_ALPHA = 0.85f

        /** The dark theme's surface at 6 dp of elevation (#121212 with 11% white), and the edge and icon colours on it. */
        val SURFACE = Color.parseColor("#2D2D2D")
        val EDGE = Color.parseColor("#33FFFFFF")
        val INK = Color.parseColor("#DEFFFFFF")

        /** Medium-emphasis text and icons on the surface (60% white). */
        val MUTED = Color.parseColor("#99FFFFFF")
    }
}
