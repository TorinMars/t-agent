package local.tagent.android

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import android.view.animation.DecelerateInterpolator
import androidx.core.content.ContextCompat
import local.tagent.android.core.BallBadge
import local.tagent.android.core.BallDot
import local.tagent.android.core.BallForm
import local.tagent.android.core.DotColor

/**
 * The drawing of the floating ball ("Look" in docs/design/android-floating-ball.md): a plain, see-through grey disc with no icon (the user,
 * 2026-12-10), a hairline ring outside and inside its edge so it shows on any background, drawn in a window of [WINDOW_DP] (the touch box) with the
 * [BALL_DP] ball in its middle. The Wheel form adds a plain primary-blue badge on its edge at the top left ([BallBadge]), the status dot ([dot]) sits on
 * its edge at the top right; neither is drawn while the ball is out as the mouse. Touches are FloatBallService's.
 */
class BallView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var badgeAnimator: ValueAnimator? = null

    /** How large the Wheel badge is drawn (0 to 1): it scales in when the ball becomes the wheel. */
    private var badgeScale = 0f

    var form = BallForm.NORMAL
        set(value) {
            if (field == value) return
            field = value
            badgeAnimator?.cancel()
            badgeAnimator = null
            if (value == BallForm.WHEEL && isAttachedToWindow && ValueAnimator.areAnimatorsEnabled()) {
                // A short scale-in so the switch is seen (none with the system's animations off: the animator's duration scale is 0 then).
                badgeAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
                    duration = BallBadge.SCALE_IN_MS
                    interpolator = DecelerateInterpolator()
                    addUpdateListener {
                        badgeScale = it.animatedValue as Float
                        invalidate()
                    }
                    start()
                }
            } else {
                badgeScale = if (value == BallForm.WHEEL) 1f else 0f
            }
            invalidate()
        }

    /** The ball is out as the mouse (a sideways drag of either form): the plain disc only, no badge and no dot. */
    var mouseOut = false
        set(value) {
            field = value
            invalidate()
        }

    /** The mouse's button is down: the ball is the notice blue, opaque, as the page's pressed mouse ball. */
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

    /** A finger is on the ball: its fill is more opaque, so the person sees it took the touch. */
    var touched = false
        set(value) {
            field = value
            invalidate()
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

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val fill = when {
            buttonDown -> ContextCompat.getColor(context, R.color.notice)
            touched || moving -> withAlpha(FILL, TOUCHED_ALPHA)
            else -> withAlpha(FILL, REST_ALPHA)
        }
        drawDisc(canvas, paint, cx, cy, BALL_DP / 2f * density, fill, density)
        if (moving) {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 2f * density
            paint.color = ContextCompat.getColor(context, R.color.primary)
            canvas.drawCircle(cx, cy, BALL_DP / 2f * density - density, paint)
        }
        if (form == BallForm.WHEEL && badgeScale > 0f && !mouseOut) {
            val (bx, by) = BallBadge.centre(BALL_DP)
            drawBadge(context, canvas, paint, cx + bx * density, cy + by * density, density * badgeScale)
        }
        val status = dot
        if (status != null && !mouseOut) {
            val (dx, dy) = BallDot.centre(BALL_DP)
            drawDot(context, canvas, paint, cx + dx * density, cy + dy * density, status, density)
        }
    }

    override fun onDetachedFromWindow() {
        badgeAnimator?.cancel()
        badgeAnimator = null
        super.onDetachedFromWindow()
    }

    companion object {
        /**
         * The plain disc of [radius] px at ([x], [y]) in [fill], with its two hairlines: a dark one just outside the edge (it shows on white) and a
         * light one just inside (it shows on black and on a photo). The settings screen's drawings of the forms use it too.
         */
        fun drawDisc(canvas: Canvas, paint: Paint, x: Float, y: Float, radius: Float, fill: Int, density: Float) {
            val hair = HAIRLINE_DP * density * (radius / (BALL_DP / 2f * density))
            paint.style = Paint.Style.FILL
            paint.color = fill
            canvas.drawCircle(x, y, radius, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = hair
            paint.color = OUTER_HAIRLINE
            canvas.drawCircle(x, y, radius + hair / 2f, paint)
            paint.color = INNER_HAIRLINE
            canvas.drawCircle(x, y, radius - hair / 2f, paint)
            paint.style = Paint.Style.FILL
        }

        /** The Wheel badge at ([x], [y]): a plain primary-blue disc in a dark ring ([BallBadge] has the sizes; [scale] is px per dp). */
        fun drawBadge(context: Context, canvas: Canvas, paint: Paint, x: Float, y: Float, scale: Float) {
            paint.style = Paint.Style.FILL
            paint.color = RING
            canvas.drawCircle(x, y, BallBadge.outerRadius * scale, paint)
            paint.color = ContextCompat.getColor(context, R.color.primary)
            canvas.drawCircle(x, y, BallBadge.DIAMETER_DP / 2f * scale, paint)
        }

        /**
         * One status dot at ([x], [y]): a dark ring around a filled circle of the dot's colour ([BallDot] has the sizes). Also the legend's dots in App
         * settings, so they are the same drawing.
         */
        fun drawDot(context: Context, canvas: Canvas, paint: Paint, x: Float, y: Float, color: DotColor, density: Float) {
            paint.style = Paint.Style.FILL
            paint.color = RING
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

        private fun withAlpha(color: Int, alpha: Float): Int = Color.argb((alpha * 255).toInt(), Color.red(color), Color.green(color), Color.blue(color))

        /** The ball: 32 dp, the size of the reference ball the person asked for (8% of a 392 dp wide phone). */
        const val BALL_DP = 32f

        /** Its window, the touch box (at least 48 dp, centred on the ball), with room for the move mode's larger ball. */
        const val WINDOW_DP = 48f

        /** A home at an edge keeps the ball this far in from it. */
        const val EDGE_INSET_DP = 4f
        const val MOVE_SCALE = 1.1f

        /** The fill: a neutral grey (grey 500), 60% opaque at rest so the app behind shows through, 85% while a finger is on it. */
        val FILL = Color.parseColor("#9E9E9E")
        const val REST_ALPHA = 0.6f
        const val TOUCHED_ALPHA = 0.85f

        /** The two hairlines of the edge, 1 dp each: black 30% outside, white 70% inside. */
        const val HAIRLINE_DP = 1f
        val OUTER_HAIRLINE = Color.parseColor("#4D000000")
        val INNER_HAIRLINE = Color.parseColor("#B3FFFFFF")

        /** The ring that separates the status dot and the Wheel badge from the see-through ball (grey 900). */
        val RING = Color.parseColor("#212121")

        /** The card's and the compact bar's colours (BallShots): the dark theme's surface at 6 dp of elevation, its edge, text and muted text. */
        val SURFACE = Color.parseColor("#2D2D2D")
        val EDGE = Color.parseColor("#33FFFFFF")
        val INK = Color.parseColor("#DEFFFFFF")

        /** Medium-emphasis text and icons on the surface (60% white). */
        val MUTED = Color.parseColor("#99FFFFFF")
    }
}
