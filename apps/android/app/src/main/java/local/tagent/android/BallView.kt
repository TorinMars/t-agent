package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import androidx.core.content.ContextCompat
import local.tagent.android.core.Area
import local.tagent.android.core.BallEdge
import local.tagent.android.core.BallLook
import local.tagent.android.core.LineLook

/**
 * The drawing of the floating ball ("Look" in docs/design/android-floating-ball.md), after the user's first picture (2026-12-10): a slate disc with a light
 * ring just inside its edge. While the connection is not working the ring is orange or red ([edge], "Status on the edge"). All drawn as vectors on the
 * canvas with [BallLook]'s sizes (no bitmap, sharp at every density), in a window of [WINDOW_DP] (the touch box) with the [BALL_DP] ball in its middle.
 * No marks. Touches are FloatBallService's. While the ball rests at the left or right screen edge it is a thin line instead ([lineBar], [drawLine]; "Look"
 * in the design document), in a narrow window of its own.
 */
class BallView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    /** The ball is out as the select tool (the hold): the ring is the plain light one, whatever the status. */
    var mouseOut = false
        set(value) {
            field = value
            invalidate()
        }

    /** The tool's button is down: the disc is the notice blue, opaque, as the page's pressed mouse ball; the ring stays. */
    var buttonDown = false
        set(value) {
            field = value
            invalidate()
        }

    /** The ball is being moved to a new home: larger, with a primary ring on its rim. */
    var moving = false
        set(value) {
            field = value
            scaleX = if (value) MOVE_SCALE else 1f
            scaleY = if (value) MOVE_SCALE else 1f
            invalidate()
        }

    /** A finger is on the ball: the disc is opaque and a touch lighter, so the person sees it took the touch. */
    var touched = false
        set(value) {
            field = value
            invalidate()
        }

    /**
     * The status on the ring ("Status on the edge" in docs/design/android-floating-ball.md): orange or red, NONE for the plain look. One redraw when it
     * changes (no animation), and not shown while the mouse is out of the ball.
     */
    var edge = BallEdge.NONE
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /**
     * The bar of the line, in this view's coordinates ([LineLook.bar]), while the ball rests at an edge; null: the ball is drawn. The line takes the
     * [edge]'s colour like the ball's ring. No animation: one redraw per change.
     */
    var lineBar: Area? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /**
     * While App settings is choosing the size of the line's touch box: the box's outline is drawn around the line (the view is the box). Nothing for the
     * ball; one redraw per change.
     */
    var showBox = false
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        lineBar?.let {
            drawLine(context, canvas, paint, it, density, edge)
            if (showBox) drawBox(canvas)
            return
        }
        val fill = when {
            buttonDown -> ContextCompat.getColor(context, R.color.notice)
            touched || moving -> DISC_TOUCHED
            else -> withAlpha(DISC, REST_ALPHA)
        }
        drawBall(context, canvas, paint, width / 2f, height / 2f, density, fill, if (mouseOut) BallEdge.NONE else edge)
        if (moving) {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = BallLook.MOVE_RING_DP * density
            paint.color = ContextCompat.getColor(context, R.color.primary)
            canvas.drawCircle(width / 2f, height / 2f, BallLook.RADIUS_DP * density, paint)
            paint.style = Paint.Style.FILL
        }
    }

    /** The outline of the touch box (the whole view): the primary colour, 2 dp, inside the view's bounds. */
    private fun drawBox(canvas: Canvas) {
        val stroke = BOX_OUTLINE_DP * density
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = stroke
        paint.color = ContextCompat.getColor(context, R.color.primary)
        canvas.drawRect(stroke / 2f, stroke / 2f, width - stroke / 2f, height - stroke / 2f, paint)
        paint.style = Paint.Style.FILL
    }

    companion object {
        /** The width of the touch box's outline while a size is chosen ([showBox]). */
        const val BOX_OUTLINE_DP = 2f

        /**
         * The ball at ([x], [y]), [scale] px per dp: the disc in [fill] and the ring (light, or the [edge]'s colour and width). The ring is always
         * opaque; only [fill] may be see-through. The settings screen's drawings use it too.
         */
        fun drawBall(context: Context, canvas: Canvas, paint: Paint, x: Float, y: Float, scale: Float, fill: Int, edge: BallEdge) {
            paint.style = Paint.Style.FILL
            paint.color = fill
            canvas.drawCircle(x, y, BallLook.RADIUS_DP * scale, paint)
            val width = BallLook.ringWidth(edge)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = width * scale
            paint.color = edgeColor(context, edge)
            canvas.drawCircle(x, y, (BallLook.ringOuter - width / 2f) * scale, paint)
            paint.style = Paint.Style.FILL
        }

        /**
         * The line in [bar] (px, from [LineLook.bar]), [scale] px per dp: a round-ended bar in the light colour, or the [edge]'s orange or red, with a dark
         * outline just outside it (stroked on the bar's grown edge, so the fill's see-through light never mixes with the dark).
         */
        fun drawLine(context: Context, canvas: Canvas, paint: Paint, bar: Area, scale: Float, edge: BallEdge) {
            val rect = RectF(bar.left, bar.top, bar.right, bar.bottom)
            val radius = LineLook.radiusPx(scale)
            paint.style = Paint.Style.FILL
            paint.color = withAlpha(edgeColor(context, edge), LineLook.fillAlpha(edge))
            canvas.drawRoundRect(rect, radius, radius, paint)
            val half = LineLook.OUTLINE_DP * scale / 2f
            rect.inset(-half, -half)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = LineLook.OUTLINE_DP * scale
            paint.color = LINE_OUTLINE
            canvas.drawRoundRect(rect, radius + half, radius + half, paint)
            paint.style = Paint.Style.FILL
        }

        /** The light ring's colour, or the state's orange or red. */
        private fun edgeColor(context: Context, edge: BallEdge): Int = when (edge) {
            BallEdge.NONE -> RING
            BallEdge.ORANGE -> ContextCompat.getColor(context, R.color.ball_edge_orange)
            BallEdge.RED -> ContextCompat.getColor(context, R.color.ball_edge_red)
        }

        fun withAlpha(color: Int, alpha: Float): Int = Color.argb((alpha * 255).toInt(), Color.red(color), Color.green(color), Color.blue(color))

        /** The ball: 32 dp, the size of the reference ball the person asked for (8% of a 392 dp wide phone). */
        const val BALL_DP = 32f

        /** Its window, the touch box (at least 48 dp, centred on the ball), with room for the move mode's larger ball. */
        const val WINDOW_DP = 48f

        /** A home at an edge keeps the ball this far in from it. */
        const val EDGE_INSET_DP = 4f
        const val MOVE_SCALE = 1.1f

        /**
         * The disc: the pictures' blue-grey slate, 80% opaque at rest so the app behind shows a little through it (the person asked for a see-through ball
         * before), opaque and a touch lighter while a finger is on it.
         */
        val DISC = Color.parseColor("#323946")
        val DISC_TOUCHED = Color.parseColor("#3A4250")
        const val REST_ALPHA = 0.8f

        /** The light ring: the picture's near-white. */
        val RING = Color.parseColor("#E3E8F0")

        /** The line's dark outline ([LineLook.OUTLINE_RGB]). */
        val LINE_OUTLINE = Color.rgb(LineLook.OUTLINE_RGB shr 16 and 0xFF, LineLook.OUTLINE_RGB shr 8 and 0xFF, LineLook.OUTLINE_RGB and 0xFF)

        /** The card's and the compact bar's colours (BallShots): the dark theme's surface at 6 dp of elevation, its edge, text and muted text. */
        val SURFACE = Color.parseColor("#2D2D2D")
        val EDGE = Color.parseColor("#33FFFFFF")
        val INK = Color.parseColor("#DEFFFFFF")

        /** Medium-emphasis text and icons on the surface (60% white). */
        val MUTED = Color.parseColor("#99FFFFFF")
    }
}
