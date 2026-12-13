package local.tagent.android

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.view.View
import android.view.animation.DecelerateInterpolator
import androidx.core.content.ContextCompat
import local.tagent.android.core.LensLook
import local.tagent.android.core.LensMark
import local.tagent.android.core.LensSide
import local.tagent.android.core.LensSpec

/**
 * The pull indicator's drawing ("The lens (look)" in docs/design/android-floating-ball.md): the dark lens that grows out of the left or right screen edge, with
 * the Back chevron or an action's icon on it, the dashed ghost of a cancelled pull and the ring that fills during the hold. It is a child of the overlay (no
 * window of its own) and is as wide as the screen: its left edge is the screen's left edge and its right edge the screen's right edge, its y is its own. What
 * it draws is a [LensSpec] from [LensLook] (the numbers, tested on the JVM); everything is vectors on the canvas ([Path], [Canvas.drawArc] and the action's
 * vector icon), so it is sharp at every density, and nothing is allocated in [onDraw]. [density] turns the spec's dp into px.
 *
 * It animates nothing by itself: [update] shows the frame it is given at once, and the caller gives a new one as the finger moves. The one animation is
 * the shrink of a cancel ([update] with `shrink`): [LensLook.SHRINK_MS] ms during which the lens runs back into the edge and its dashed ghost fades,
 * unless the system's animations are off (then it is gone at once). A touch is never taken: the view is not clickable.
 */
class LensView(context: Context, private val density: Float = context.resources.displayMetrics.density) : View(context) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = LensLook.FILL
    }
    private val mark = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val ghostLine = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f * density
        color = LensLook.WHITE
        pathEffect = DashPathEffect(floatArrayOf(LensLook.GHOST_DASH_DP * density, LensLook.GHOST_DASH_DP * density), 0f)
    }
    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = LensLook.RING_WIDTH_DP * density
        color = BallView.withAlpha(LensLook.WHITE, LensLook.RING_TRACK_ALPHA)
    }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = LensLook.RING_WIDTH_DP * density
        strokeCap = Paint.Cap.ROUND
        color = ContextCompat.getColor(context, R.color.primary)
    }
    private val lens = Path()
    private val ghost = Path()
    private val chevron = Path()
    private val ringBox = RectF()
    private var showChevron = false

    /** The icon drawn in this frame (null: none) and the last icon made, kept with its id and colour so a frame that keeps them makes no new drawable. */
    private var icon: Drawable? = null
    private var made: Drawable? = null
    private var madeId = 0
    private var madeColour = 0
    private var ringCentreX = 0f
    private var ringCentreY = 0f
    private var ringSweep = 0f

    /** 0 to 1 while a cancel's shrink runs: the ghost and the mark are this opaque (the ghost's own opacity times it). */
    private var fade = 1f
    private var ghosted = false
    private var shrinking: Animator? = null

    /** The frame that is drawn (null: nothing). While a shrink runs it is the frame the shrink started from. The cross-over to the ball reads its last frame here. */
    var spec: LensSpec? = null
        private set

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /**
     * Shows [next] at once (null: nothing). With [shrink] and a null [next] the lens that is drawn runs back into the edge in [LensLook.SHRINK_MS] ms with its
     * dashed ghost fading, as the cancel of a pull; with the system's animations off, or nothing drawn, it is just gone. Any call ends a shrink in progress.
     */
    fun update(next: LensSpec?, shrink: Boolean = false) {
        endShrink()
        val from = spec
        if (next == null && shrink && from != null && from.depthDp > 0f && !from.ghost && ValueAnimator.areAnimatorsEnabled()) {
            shrinkFrom(from)
            return
        }
        spec = next
        fade = 1f
        build(next, next?.depthDp ?: 0f, withGhost = false)
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (shrinking == null) build(spec, spec?.depthDp ?: 0f, withGhost = false)
    }

    override fun onDetachedFromWindow() {
        endShrink()
        super.onDetachedFromWindow()
    }

    private fun shrinkFrom(from: LensSpec) {
        spec = from
        // The dashed ghost keeps the shape the pull had; the solid lens runs back into the edge.
        buildOutline(from, from.depthDp, ghost)
        ghosted = true
        val animator = ValueAnimator.ofFloat(0f, 1f)
        shrinking = animator
        animator.duration = LensLook.SHRINK_MS
        animator.interpolator = DecelerateInterpolator()
        animator.addUpdateListener {
            val f = it.animatedFraction
            fade = 1f - f
            build(from, from.depthDp * (1f - f), withGhost = true)
            invalidate()
        }
        animator.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: Animator) {
                if (shrinking !== animation) return
                shrinking = null
                spec = null
                fade = 1f
                build(null, 0f, withGhost = false)
                invalidate()
            }
        })
        animator.start()
    }

    private fun endShrink() {
        val running = shrinking ?: return
        shrinking = null
        running.removeAllListeners()
        running.cancel()
        ghosted = false
    }

    /** Fills [into] with [s]'s outline at [depth] in px, cut at the view's top and bottom. */
    private fun buildOutline(s: LensSpec, depth: Float, into: Path) {
        into.reset()
        val edge = if (s.side == LensSide.RIGHT) width / density else 0f
        val points = LensLook.profile(s.side, edge, s.centreY, depth, s.sigmaDp, 0f, height / density)
        var i = 0
        while (i < points.size) {
            if (i == 0) into.moveTo(points[i] * density, points[i + 1] * density) else into.lineTo(points[i] * density, points[i + 1] * density)
            i += 2
        }
        if (points.isNotEmpty()) into.close()
    }

    /** Prepares everything [onDraw] draws for [s] at [depth] dp deep (the lens, the mark, the ring); nothing is created while drawing. */
    private fun build(s: LensSpec?, depth: Float, withGhost: Boolean) {
        lens.reset()
        chevron.reset()
        showChevron = false
        icon = null
        ringSweep = 0f
        if (!withGhost) {
            ghost.reset()
            ghosted = false
        }
        if (s == null) return
        val edge = if (s.side == LensSide.RIGHT) width / density else 0f
        buildOutline(s, depth, if (s.ghost) ghost else lens)
        if (s.ghost) ghosted = true
        when (val m = s.mark) {
            LensMark.None -> Unit
            LensMark.Chevron -> {
                val p = LensLook.chevron(s.side, edge, s.centreY, depth, s.markWay, s.markScale)
                chevron.moveTo(p[0] * density, p[1] * density)
                chevron.lineTo(p[2] * density, p[3] * density)
                chevron.lineTo(p[4] * density, p[5] * density)
                mark.strokeWidth = LensLook.CHEVRON_STROKE_DP * s.markScale * density
                mark.color = s.markColour
                showChevron = true
            }
            is LensMark.Icon -> {
                if (madeId != m.id || madeColour != s.markColour || made == null) {
                    made = ContextCompat.getDrawable(context, m.id)?.mutate()?.also { it.setTint(s.markColour) }
                    madeId = m.id
                    madeColour = s.markColour
                }
                val d = made
                if (d != null) {
                    val half = LensLook.ICON_DP * s.markScale * density / 2f
                    val x = LensLook.middleX(s.side, edge, depth) * density
                    val y = s.centreY * density
                    d.setBounds(Math.round(x - half), Math.round(y - half), Math.round(x + half), Math.round(y + half))
                    icon = d
                }
            }
        }
        if (s.ringProgress > 0f) {
            ringCentreX = LensLook.middleX(s.side, edge, depth) * density
            ringCentreY = s.centreY * density
            val r = LensLook.RING_RADIUS_DP * density
            ringBox.set(ringCentreX - r, ringCentreY - r, ringCentreX + r, ringCentreY + r)
            ringSweep = 360f * s.ringProgress.coerceIn(0f, 1f)
        }
    }

    override fun onDraw(canvas: Canvas) {
        val s = spec ?: return
        if (s.ghost) {
            ghostLine.alpha = (LensLook.GHOST_ALPHA * 255f).toInt()
            canvas.drawPath(ghost, ghostLine)
        } else {
            if (ghosted) {
                ghostLine.alpha = (LensLook.GHOST_ALPHA * fade * 255f).toInt()
                canvas.drawPath(ghost, ghostLine)
            }
            canvas.drawPath(lens, fill)
        }
        val markAlpha = if (s.ghost) LensLook.GHOST_ALPHA else fade
        if (showChevron) {
            mark.alpha = (markAlpha * 255f).toInt().coerceIn(0, 255)
            canvas.drawPath(chevron, mark)
        }
        icon?.let {
            it.alpha = (markAlpha * 255f).toInt().coerceIn(0, 255)
            it.draw(canvas)
        }
        if (ringSweep > 0f) {
            canvas.drawCircle(ringCentreX, ringCentreY, LensLook.RING_RADIUS_DP * density, track)
            canvas.drawArc(ringBox, -90f, ringSweep, false, ring)
        }
    }
}
