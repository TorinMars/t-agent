package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import local.tagent.android.keyboard.core.CursorDrag
import local.tagent.android.keyboard.core.SpacePress
import local.tagent.android.keyboard.core.swipedUp

/**
 * One key. The whole cell takes the touch; the drawn cap is inset, so the gaps between keys belong to the keys. It acts when the finger goes down,
 * and again and again while held if [repeats]. A key with a [swipe] or a [hold] acts when the finger lifts instead, or as soon as another key goes
 * down, so that fast typing keeps its order. A key with [bubbleText] shows it large above itself while it is down.
 * A key with [cursor] that is dragged sideways moves the cursor and types nothing.
 */
@SuppressLint("ViewConstructor")
class KeyView(context: Context, private val capColor: Int, private val pressedColor: Int, private val repeats: Boolean,
    private val bubble: KeyBubble, private val action: () -> Unit) :
    FrameLayout(context) {

    /** What holding a key does (voice input on the space bar): told when the hold begins, how far the finger is above where it went down, and its end. */
    interface HoldKey {
        /** Whether a hold does anything here; where not, the key is only tapped. */
        val offered: Boolean

        /** A screen reader's recording is running: the next activation ends it. */
        val recording: Boolean

        fun down()
        fun move(upDp: Float)

        /** [lifted] false: the touch was taken away. */
        fun up(lifted: Boolean)

        /** A screen reader has no hold: the first call starts, the second ends. */
        fun toggle()
    }

    var hold: HoldKey? = null
    private val press = SpacePress()
    private val held = Runnable {
        val holder = hold ?: return@Runnable
        if (!isShown || !press.held(holder.offered)) return@Runnable
        if (pending === this) pending = null
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        holder.down()
    }
    private var downX = 0f
    private var downY = 0f

    /** A letter key: [symbol] is what a swipe up types, [type] types it. */
    class Swipe(val symbol: () -> String, val type: () -> Unit)

    var swipe: Swipe? = null
    private var swiping = false

    /** A sideways drag from this key: called with 0 as it begins, then with each step's characters (negative: left). */
    var cursor: ((Int) -> Unit)? = null
    private val drag by lazy { CursorDrag(swipes = swipe != null) }
    private val dragging get() = drag.way == CursorDrag.Way.SIDE

    /** What the bubble says when the finger goes down; null: this key has none, or not now. */
    var bubbleText: (() -> CharSequence?)? = null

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
                    drag.down()
                    pending = this
                    showBubble()
                }
                MotionEvent.ACTION_MOVE -> if (pending === this && !moveCursor(event)) {
                    val density = resources.displayMetrics.density
                    val now = swipedUp((event.rawX - downX) / density, (downY - event.rawY) / density)
                    if (now != swiping) {
                        swiping = now
                        showBubble()
                    }
                }
                MotionEvent.ACTION_UP -> finishPress()
                MotionEvent.ACTION_CANCEL -> {
                    drop()
                    bubble.remove(this)
                }
            }
            return true
        }
        val holder = hold
        if (holder != null) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    shape.setColor(pressedColor)
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    downX = event.rawX
                    downY = event.rawY
                    drag.down()
                    press.down()
                    pending = this
                    postDelayed(held, ViewConfiguration.getLongPressTimeout().toLong())
                }
                MotionEvent.ACTION_MOVE -> if (press.speaking) holder.move((downY - event.rawY) / resources.displayMetrics.density)
                    else if (pending === this) moveCursor(event)
                MotionEvent.ACTION_UP -> endHold(lifted = true)
                MotionEvent.ACTION_CANCEL -> endHold(lifted = false)
            }
            return true
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                shape.setColor(pressedColor)
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                showBubble()
                action()
                if (repeats) postDelayed(again, FIRST_REPEAT_MS)
            }
            MotionEvent.ACTION_UP -> {
                release()
                bubble.lift(this)
            }
            MotionEvent.ACTION_CANCEL -> {
                release()
                bubble.remove(this)
            }
        }
        return true
    }

    // True once the finger is moving the cursor. Only for the last key that went down: another key ends it (finishPress).
    private fun moveCursor(event: MotionEvent): Boolean {
        val move = cursor ?: return false
        val density = resources.displayMetrics.density
        val before = drag.way
        val steps = drag.move((event.rawX - downX) / density, (downY - event.rawY) / density)
        if (!dragging) return false
        if (before != CursorDrag.Way.SIDE) {
            removeCallbacks(held)
            press.drag()
            bubble.remove(this)
            move(0)
        }
        if (steps != 0) {
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            move(steps)
        }
        return true
    }

    private fun endHold(lifted: Boolean) {
        removeCallbacks(held)
        if (pending === this) pending = null
        release()
        when (press.end(lifted)) {
            SpacePress.End.SPACE -> action()
            SpacePress.End.VOICE_RELEASE -> hold?.up(true)
            SpacePress.End.VOICE_CANCEL -> hold?.up(false)
            SpacePress.End.NOTHING -> {}
        }
    }

    // Another key goes down: what this one still owes is typed first.
    private fun finishPress() {
        if (pending !== this) return
        // A drag that moved the cursor types nothing.
        if (dragging) {
            drop()
            return
        }
        if (hold != null) {
            if (!press.otherKey()) return
            removeCallbacks(held)
            pending = null
            release()
            action()
            return
        }
        val up = swiping
        drop()
        bubble.lift(this)
        val swiped = swipe ?: return
        if (up) swiped.type() else action()
    }

    private fun drop() {
        if (pending === this) pending = null
        swiping = false
        release()
    }

    // The key's own character, or the swipe symbol once the finger is past the threshold.
    private fun showBubble() {
        val text = bubbleText?.invoke() ?: return
        bubble.show(this, if (swiping) swipe?.symbol?.invoke() ?: text else text)
    }

    // What a screen reader calls; a finger goes through onTouchEvent.
    override fun performClick(): Boolean {
        super.performClick()
        val holder = hold
        if (holder != null && holder.recording) holder.toggle() else action()
        return true
    }

    // A keyboard put away with a finger still down neither types nor starts to record.
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility == View.VISIBLE) return
        bubble.remove(this)
        if (hold != null) endHold(lifted = false)
    }

    override fun onDetachedFromWindow() {
        if (hold != null) endHold(lifted = false)
        drop()
        bubble.remove(this)
        super.onDetachedFromWindow()
    }

    private fun release() {
        removeCallbacks(again)
        shape.setColor(capColor)
    }

    private companion object {
        // The key that is down and has not typed yet (a letter, or the space bar).
        var pending: KeyView? = null

        const val FIRST_REPEAT_MS = 400L
        const val REPEAT_MS = 80L
    }
}
