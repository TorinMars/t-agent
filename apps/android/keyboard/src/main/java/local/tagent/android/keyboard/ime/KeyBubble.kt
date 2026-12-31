package local.tagent.android.keyboard.ime

import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewGroup
import local.tagent.android.keyboard.R
import local.tagent.android.keyboard.core.BubbleHold

/**
 * The large character above the pressed key, which the finger covers. One view in the keyboard's overlay, not a window: it moves to the next key at
 * once, stays inside the keyboard at the edge keys and leaves the screen with it. The top row's bubble lies over the candidate bar.
 */
class KeyBubble(private val host: ViewGroup) {
    private val context = host.context
    private val hold = BubbleHold()
    private val text = context.label("", 30f, R.color.input_on_primary).apply {
        gravity = Gravity.CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        visibility = View.GONE
        background = GradientDrawable().apply {
            cornerRadius = context.dp(8).toFloat()
            setColor(context.color(R.color.input_primary))
        }
    }.also { host.overlay.add(it) }
    private val gone = Runnable { text.visibility = View.GONE }

    fun show(key: View, shown: CharSequence) {
        host.removeCallbacks(gone)
        hold.show(key, SystemClock.uptimeMillis())
        text.text = shown
        place(key)
    }

    /** The finger lifted. */
    fun lift(key: View) {
        val wait = hold.lift(key, SystemClock.uptimeMillis()) ?: return
        host.removeCallbacks(gone)
        if (wait == 0L) gone.run() else host.postDelayed(gone, wait)
    }

    /** The touch was taken away, or the key is no longer on screen. */
    fun remove(key: View) {
        if (!hold.remove(key)) return
        host.removeCallbacks(gone)
        gone.run()
    }

    private fun place(key: View) {
        val width = context.dp(48)
        val height = context.dp(56)
        val at = Rect(0, 0, key.width, key.height)
        host.offsetDescendantRectToMyCoords(key, at)
        val x = (at.centerX() - width / 2).coerceIn(0, maxOf(0, host.width - width))
        val y = maxOf(0, at.top - height)
        text.visibility = View.VISIBLE
        text.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
        text.layout(x, y, x + width, y + height)
    }
}
