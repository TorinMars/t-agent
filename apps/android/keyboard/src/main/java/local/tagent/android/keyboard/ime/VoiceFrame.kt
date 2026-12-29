package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.widget.FrameLayout

/** The input view: the keyboard, and the voice cover exactly over it. The keyboard alone gives the height, so the window does not grow while recording. */
@SuppressLint("ViewConstructor")
class VoiceFrame(context: Context, private val keyboard: View, private val cover: View) : FrameLayout(context) {
    init {
        addView(keyboard, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(cover, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        measureChild(keyboard, widthMeasureSpec, heightMeasureSpec)
        cover.measure(
            MeasureSpec.makeMeasureSpec(keyboard.measuredWidth, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(keyboard.measuredHeight, MeasureSpec.EXACTLY),
        )
        setMeasuredDimension(keyboard.measuredWidth, keyboard.measuredHeight)
    }
}
