package local.tagent.android.browser.ui

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import androidx.interpolator.view.animation.FastOutSlowInInterpolator
import local.tagent.android.browser.core.dragBars
import local.tagent.android.browser.core.isAtEdge
import local.tagent.android.browser.core.isVerticalDrag
import local.tagent.android.browser.core.settleBars

/**
 * The page with the top and bottom bars over it, which slide away as the page is scrolled down ("Bars that hide" in
 * docs/design/android-app.md). While they move the page only moves with them ([View.setTranslationY]); its height changes once when
 * they leave their place and once when they are back, never at every step.
 */
@SuppressLint("ViewConstructor")
class BarLayout(context: Context, private val content: View, private val top: View, private val bottom: View, private val page: Page) : FrameLayout(context) {
    interface Page {
        /** The bars may leave now. */
        fun canHide(): Boolean
        /** The bars must stay, or come back. */
        fun locked(): Boolean
        /** Asks whether the point (in pixels of the page area) is in a part that scrolls by itself. */
        fun scrollsInside(x: Float, y: Float, answer: (Boolean) -> Unit)
    }

    /** How far the top bar is out of the screen, in pixels. */
    var hidden = 0f
        private set

    private val slop = ViewConfiguration.get(context).scaledTouchSlop * 1.25f // past the WebView's own, so it has given up the tap
    private val edge = context.dp(12)
    private var animator: ValueAnimator? = null
    private var gesture = 0
    private var downX = 0f
    private var downY = 0f
    private var lastY = 0f
    private var follows = false
    private var dragging = false
    private var edgeTap = false
    /** Unknown until the page answers. */
    private var inside: Boolean? = null

    init {
        addView(content, LayoutParams(MATCH, MATCH))
        addView(top, LayoutParams(MATCH, WRAP, Gravity.TOP))
        addView(bottom, LayoutParams(MATCH, WRAP, Gravity.BOTTOM))
    }

    private val topHeight get() = top.measuredHeight
    private val bottomHeight get() = if (bottom.visibility == View.GONE) 0 else bottom.measuredHeight
    val barsHeight get() = topHeight + bottomHeight

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val wide = MeasureSpec.makeMeasureSpec(MeasureSpec.getSize(widthSpec), MeasureSpec.EXACTLY)
        val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        top.measure(wide, free)
        if (bottom.visibility != View.GONE) bottom.measure(wide, free)
        // Settled and shown, the page ends where the bottom bar begins; else it has the whole height.
        (content.layoutParams as LayoutParams).bottomMargin = if (hidden == 0f) barsHeight else 0
        super.onMeasure(widthSpec, heightSpec)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        place()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (oldh != 0) post { show(false) }
    }

    private fun place() {
        val height = topHeight
        content.translationY = height - hidden
        top.translationY = -hidden
        bottom.translationY = if (height == 0) 0f else hidden / height * bottomHeight
    }

    private fun move(to: Float) {
        if (to == hidden) return
        val relayout = to == 0f || hidden == 0f
        hidden = to
        place()
        if (relayout) requestLayout()
    }

    private fun glide(to: Float) {
        animator?.cancel()
        if (to == hidden) return
        animator = ValueAnimator.ofFloat(hidden, to).apply {
            duration = 200 // MD2; the system's animation setting scales it
            interpolator = FastOutSlowInInterpolator()
            addUpdateListener { move(it.animatedValue as Float) }
            start()
        }
    }

    fun show(animate: Boolean = true) {
        if (animate && isLaidOut) glide(0f) else {
            animator?.cancel()
            move(0f)
        }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                gesture++
                downX = event.x
                downY = event.y
                dragging = false
                inside = null
                // A touch on a bar is the bar's.
                follows = event.y >= topHeight - hidden && event.y < height - bottomHeight + bottomHeight * (if (topHeight == 0) 0f else hidden / topHeight)
                edgeTap = follows && hidden > 0 && isAtEdge(event.y, height, edge)
                if (follows) {
                    animator?.cancel()
                    val mine = gesture
                    page.scrollsInside(event.x, event.y - (topHeight - hidden)) { if (mine == gesture) inside = it }
                }
            }
            MotionEvent.ACTION_POINTER_DOWN -> { // two fingers zoom the page
                follows = false
                edgeTap = false
                settle()
            }
            MotionEvent.ACTION_MOVE -> if (follows) {
                if (!dragging && isVerticalDrag(event.x - downX, event.y - downY, slop)) {
                    dragging = true
                    lastY = event.y
                }
                if (Math.abs(event.x - downX) > slop || Math.abs(event.y - downY) > slop) edgeTap = false
                if (dragging) {
                    val dy = lastY - event.y
                    lastY = event.y
                    if (inside == false && !page.locked()) move(dragBars(hidden, dy, topHeight, page.canHide()))
                }
            }
            MotionEvent.ACTION_UP -> {
                if (edgeTap && event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout()) {
                    // The tap was for the bars: the page must not get a click.
                    val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
                    super.dispatchTouchEvent(cancel)
                    cancel.recycle()
                    show()
                    return true
                }
                settle()
            }
            MotionEvent.ACTION_CANCEL -> settle()
        }
        // The page is moved before it gets the event: in its own coordinates the finger stands still while the bars take the movement,
        // so the page does not scroll twice.
        return super.dispatchTouchEvent(event)
    }

    private fun settle() {
        if (hidden > 0f && hidden < topHeight) glide(settleBars(hidden, topHeight))
    }
}
