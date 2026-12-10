package local.tagent.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import androidx.core.content.ContextCompat
import local.tagent.android.core.BallEdge
import local.tagent.android.core.BallForm
import local.tagent.android.core.BallLook
import local.tagent.android.core.Capsule

/**
 * The drawing of the floating ball ("Look" in docs/design/android-floating-ball.md), after the user's two pictures (2026-12-10): a slate disc with a light
 * ring just inside its edge; in the Wheel form a scroll wheel seen from the front in its middle. While the connection is not working the ring is orange or
 * red ([edge], "Status on the edge"). All drawn as vectors on the canvas with [BallLook]'s sizes (no bitmap, sharp at every density), in a window of
 * [WINDOW_DP] (the touch box) with the [BALL_DP] ball in its middle. No marks: the forms are told apart by the middle. Touches are FloatBallService's.
 */
class BallView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rect = RectF()

    var form = BallForm.NORMAL
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** The ball is out as the mouse (a sideways drag of either form): the ring is the plain light one, whatever the status. */
    var mouseOut = false
        set(value) {
            field = value
            invalidate()
        }

    /** The mouse's button is down: the disc is the notice blue, opaque, as the page's pressed mouse ball; the ring and the wheel stay. */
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

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        val fill = when {
            buttonDown -> ContextCompat.getColor(context, R.color.notice)
            touched || moving -> DISC_TOUCHED
            else -> withAlpha(DISC, REST_ALPHA)
        }
        drawBall(context, canvas, paint, rect, width / 2f, height / 2f, density, fill, form == BallForm.WHEEL, if (mouseOut) BallEdge.NONE else edge)
        if (moving) {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = BallLook.MOVE_RING_DP * density
            paint.color = ContextCompat.getColor(context, R.color.primary)
            canvas.drawCircle(width / 2f, height / 2f, BallLook.RADIUS_DP * density, paint)
            paint.style = Paint.Style.FILL
        }
    }

    companion object {
        /**
         * The ball at ([x], [y]), [scale] px per dp: the disc in [fill], the ring (light, or the [edge]'s colour and width), and the scroll wheel when
         * [wheel]. The ring and the wheel are always opaque; only [fill] may be see-through. The settings screen's drawings use it too.
         */
        fun drawBall(context: Context, canvas: Canvas, paint: Paint, rect: RectF, x: Float, y: Float, scale: Float, fill: Int, wheel: Boolean, edge: BallEdge) {
            paint.style = Paint.Style.FILL
            paint.color = fill
            canvas.drawCircle(x, y, BallLook.RADIUS_DP * scale, paint)
            val width = BallLook.ringWidth(edge)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = width * scale
            paint.color = when (edge) {
                BallEdge.NONE -> RING
                BallEdge.ORANGE -> ContextCompat.getColor(context, R.color.ball_edge_orange)
                BallEdge.RED -> ContextCompat.getColor(context, R.color.ball_edge_red)
            }
            canvas.drawCircle(x, y, (BallLook.ringOuter - width / 2f) * scale, paint)
            paint.style = Paint.Style.FILL
            if (wheel) drawWheel(canvas, paint, rect, x, y, scale)
        }

        /** The scroll wheel ([BallLook]'s shapes): outline, light tabs; outline, light rims; outline, the slate body; the dark ribs. */
        private fun drawWheel(canvas: Canvas, paint: Paint, rect: RectF, x: Float, y: Float, scale: Float) {
            fun capsule(shape: Capsule, color: Int) {
                paint.color = color
                rect.set(x - shape.halfWidth * scale, y - shape.halfHeight * scale, x + shape.halfWidth * scale, y + shape.halfHeight * scale)
                canvas.drawRoundRect(rect, shape.corner * scale, shape.corner * scale, paint)
            }
            paint.style = Paint.Style.FILL
            capsule(BallLook.tabOut, OUTLINE)
            capsule(BallLook.tabIn, RING)
            capsule(BallLook.rimOut, OUTLINE)
            capsule(BallLook.rimIn, RING)
            capsule(BallLook.bodyOut, OUTLINE)
            capsule(BallLook.body, WHEEL_BODY)
            paint.style = Paint.Style.STROKE
            paint.strokeCap = Paint.Cap.ROUND
            paint.strokeWidth = BallLook.RIB_DP * scale
            paint.color = OUTLINE
            for (rib in BallLook.ribs()) {
                canvas.drawLine(x - BallLook.RIB_HALF_DP * scale, y + rib * scale, x + BallLook.RIB_HALF_DP * scale, y + rib * scale, paint)
            }
            paint.strokeCap = Paint.Cap.BUTT
            paint.style = Paint.Style.FILL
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

        /** The light ring and the wheel's rims and tabs: the pictures' near-white. */
        val RING = Color.parseColor("#E3E8F0")

        /** The wheel's dark outline and ribs, and its body (a slate lighter than the disc). */
        val OUTLINE = Color.parseColor("#1C2229")
        val WHEEL_BODY = Color.parseColor("#4A5462")

        /** The card's and the compact bar's colours (BallShots): the dark theme's surface at 6 dp of elevation, its edge, text and muted text. */
        val SURFACE = Color.parseColor("#2D2D2D")
        val EDGE = Color.parseColor("#33FFFFFF")
        val INK = Color.parseColor("#DEFFFFFF")

        /** Medium-emphasis text and icons on the surface (60% white). */
        val MUTED = Color.parseColor("#99FFFFFF")
    }
}
