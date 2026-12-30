package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.LinearLayout.LayoutParams.MATCH_PARENT
import android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
import local.tagent.android.keyboard.R

/** The eighteen bars of the prototype; they move with how loud the last blocks of audio were, and lie flat while a release would cancel. */
private class Wave(context: Context) : View(context) {
    private val levels = FloatArray(BARS)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var flat = false

    fun show(level: Float, cancel: Boolean, color: Int) {
        if (level > 0f) {
            System.arraycopy(levels, 1, levels, 0, BARS - 1)
            levels[BARS - 1] = level
        }
        flat = cancel
        paint.color = color
        invalidate()
    }

    fun clear() = levels.fill(0f)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) =
        setMeasuredDimension(context.dp(3) * BARS + context.dp(4) * (BARS - 1), context.dp(28))

    override fun onDraw(canvas: Canvas) {
        val bar = context.dp(3).toFloat()
        val step = bar + context.dp(4)
        for (i in 0 until BARS) {
            val part = if (flat) 0.2f else maxOf(0.2f, levels[i])
            val half = height * part / 2f
            canvas.drawRoundRect(i * step, height / 2f - half, i * step + bar, height / 2f + half, bar / 2, bar / 2, paint)
        }
    }

    private companion object {
        const val BARS = 18
    }
}

/** What covers the keyboard while the space bar is held (the approved screen of pr-7amz3d06ok). It takes no touch: the space bar keeps the finger. */
@SuppressLint("ViewConstructor")
class VoiceOverlay(context: Context) : LinearLayout(context) {
    private val state = context.label("", 12f, R.color.input_primary).apply { letterSpacing = 0.08f }
    private val wave = Wave(context)
    private val live = context.label("", 20f, R.color.input_text).apply {
        gravity = Gravity.CENTER
        minHeight = context.dp(60)
        maxLines = 4
        ellipsize = android.text.TextUtils.TruncateAt.START
    }
    private val how = context.label("", 12f, R.color.input_dim).apply { gravity = Gravity.CENTER }

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(context.dp(16), context.dp(16), context.dp(16), context.dp(24))
        setBackgroundColor(context.color(R.color.input_keyboard))
        visibility = GONE
        addView(state, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(wave, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = context.dp(12) })
        addView(live, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = context.dp(12) })
        addView(View(context), LayoutParams(MATCH_PARENT, 0, 1f))
        addView(how, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    fun listening(words: String, level: Float, cancel: Boolean) {
        show(if (cancel) R.string.input_voice_cancel else R.string.input_voice_listening, words, level, cancel,
            if (cancel) R.string.input_voice_release_cancel else R.string.input_voice_release)
    }

    fun finishing(words: String) = show(R.string.input_voice_finishing, words, 0f, false, R.string.input_voice_wait)

    fun hide() {
        visibility = GONE
        wave.clear()
    }

    private fun show(title: Int, words: String, level: Float, cancel: Boolean, hint: Int) {
        visibility = VISIBLE
        val accent = context.color(if (cancel) R.color.input_error else R.color.input_primary)
        state.text = context.getString(title).uppercase()
        state.setTextColor(accent)
        live.text = words
        live.setTextColor(context.color(if (cancel) R.color.input_error else R.color.input_text))
        how.text = context.getString(hint)
        how.setTextColor(context.color(if (cancel) R.color.input_error else R.color.input_dim))
        wave.show(level, cancel, accent)
        announceForAccessibility(state.text)
    }
}
