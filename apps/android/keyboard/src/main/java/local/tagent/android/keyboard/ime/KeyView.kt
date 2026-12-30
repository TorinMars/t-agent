package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.widget.FrameLayout
import android.widget.PopupWindow
import local.tagent.android.keyboard.R
import local.tagent.android.keyboard.core.swipedUp

/**
 * One key. The whole cell takes the touch; the drawn cap is inset, so the gaps between keys belong to the keys. It acts when the finger goes down,
 * and again and again while held if [repeats]. A key with a [swipe] acts when the finger lifts instead, or as soon as another key goes down, so
 * that fast typing keeps its order.
 */
@SuppressLint("ViewConstructor")
class KeyView(context: Context, private val capColor: Int, private val pressedColor: Int, private val repeats: Boolean, private val action: () -> Unit) :
    FrameLayout(context) {

    /** A key that is held rather than pressed (the mic): told of the finger going down, how far it moved up in dp, and lifting ([HoldKey.up] false when taken away). */
    interface HoldKey {
        fun down()
        fun move(upDp: Float)
        fun up(lifted: Boolean)
    }

    var hold: HoldKey? = null
    private var downX = 0f
    private var downY = 0f

    /** A letter key: [symbol] is what a swipe up types, [type] types it. */
    class Swipe(val symbol: () -> String, val type: () -> Unit)

    var swipe: Swipe? = null
    private var swiping = false
    private var preview: PopupWindow? = null

    private val cap = FrameLayout(context)
    private val shape = GradientDrawable().apply {
        cornerRadius = context.dp(5).toFloat()
        setColor(capColor) // not `color`: inside apply that is the drawable's own property
    }
    private val again = object : Runnable {
        override fun run() {
            action()
            postDelayed(this, REPEAT_MS)
        }
    }

    init {
        setPadding(context.dp(2), context.dp(4), context.dp(2), context.dp(4))
        cap.background = shape
        addView(cap, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        isFocusable = true
        isClickable = true
    }

    fun face(view: android.view.View) {
        cap.addView(view, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }

    /** A small mark at the top right of the cap. */
    fun corner(view: android.view.View) {
        cap.addView(view, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        // The letter still held by another finger is typed first.
        if (event.actionMasked == MotionEvent.ACTION_DOWN) pending?.finishPress()
        val swiped = swipe
        if (swiped != null) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    shape.setColor(pressedColor)
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    downX = event.rawX
                    downY = event.rawY
                    swiping = false
                    pending = this
                }
                MotionEvent.ACTION_MOVE -> if (pending === this) {
                    val density = resources.displayMetrics.density
                    val now = swipedUp((event.rawX - downX) / density, (downY - event.rawY) / density)
                    if (now != swiping) {
                        swiping = now
                        if (now) showPreview(swiped.symbol()) else hidePreview()
                    }
                }
                MotionEvent.ACTION_UP -> finishPress()
                MotionEvent.ACTION_CANCEL -> drop()
            }
            return true
        }
        val held = hold
        if (held != null) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    shape.setColor(pressedColor)
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    downY = event.rawY
                    held.down()
                }
                MotionEvent.ACTION_MOVE -> held.move((downY - event.rawY) / resources.displayMetrics.density)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    release()
                    held.up(event.actionMasked == MotionEvent.ACTION_UP)
                }
            }
            return true
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                shape.setColor(pressedColor)
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                action()
                if (repeats) postDelayed(again, FIRST_REPEAT_MS)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> release()
        }
        return true
    }

    private fun finishPress() {
        if (pending !== this) return
        val up = swiping
        drop()
        val swiped = swipe ?: return
        if (up) swiped.type() else action()
    }

    private fun drop() {
        if (pending === this) pending = null
        swiping = false
        hidePreview()
        release()
    }

    // The symbol large above the finger, which covers the key itself.
    private fun showPreview(symbol: String) {
        val text = context.label(symbol, 30f, R.color.input_on_primary).apply {
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                cornerRadius = context.dp(8).toFloat()
                setColor(context.color(R.color.input_primary))
            }
        }
        val width = context.dp(48)
        val height = context.dp(56)
        val at = IntArray(2)
        getLocationInWindow(at)
        preview = PopupWindow(text, width, height).apply {
            isTouchable = false
            isClippingEnabled = false
            showAtLocation(this@KeyView, Gravity.NO_GRAVITY, at[0] + (this@KeyView.width - width) / 2, at[1] - height)
        }
    }

    private fun hidePreview() {
        preview?.dismiss()
        preview = null
    }

    // What a screen reader calls; a finger goes through onTouchEvent.
    override fun performClick(): Boolean {
        super.performClick()
        action()
        return true
    }

    override fun onDetachedFromWindow() {
        drop()
        super.onDetachedFromWindow()
    }

    private fun release() {
        removeCallbacks(again)
        shape.setColor(capColor)
    }

    private companion object {
        // The letter key that is down and has not typed yet.
        var pending: KeyView? = null

        const val FIRST_REPEAT_MS = 400L
        const val REPEAT_MS = 80L
    }
}
