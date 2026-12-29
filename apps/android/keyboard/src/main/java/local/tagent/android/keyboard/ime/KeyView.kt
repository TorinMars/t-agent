package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.widget.FrameLayout

/**
 * One key. The whole cell takes the touch; the drawn cap is inset, so the gaps between keys belong to the keys. It acts when the finger goes down,
 * and again and again while held if [repeats].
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
    private var downY = 0f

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
        cap.addView(view, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, android.view.Gravity.CENTER))
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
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

    // What a screen reader calls; a finger goes through onTouchEvent.
    override fun performClick(): Boolean {
        super.performClick()
        action()
        return true
    }

    override fun onDetachedFromWindow() {
        release()
        super.onDetachedFromWindow()
    }

    private fun release() {
        removeCallbacks(again)
        shape.setColor(capColor)
    }

    private companion object {
        const val FIRST_REPEAT_MS = 400L
        const val REPEAT_MS = 80L
    }
}
