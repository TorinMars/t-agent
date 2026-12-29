package local.tagent.android.keyboard.ime

import android.content.Context
import android.util.TypedValue
import android.widget.ImageView
import android.widget.TextView
import androidx.core.content.ContextCompat

fun Context.dp(value: Int): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

fun Context.color(id: Int): Int = ContextCompat.getColor(this, id)

fun Context.label(text: CharSequence, size: Float, color: Int): TextView = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(color(color))
    includeFontPadding = false
}

fun Context.icon(id: Int, color: Int): ImageView = ImageView(this).apply {
    setImageResource(id)
    setColorFilter(context.color(color))
}
