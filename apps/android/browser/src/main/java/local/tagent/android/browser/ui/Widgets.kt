package local.tagent.android.browser.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.widget.AppCompatImageButton
import androidx.appcompat.widget.TooltipCompat
import androidx.core.content.ContextCompat
import local.tagent.android.browser.R

const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

fun Context.dp(value: Int): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
fun Context.color(id: Int): Int = ContextCompat.getColor(this, id)

fun Context.ripple(borderless: Boolean): Int = TypedValue().also {
    theme.resolveAttribute(if (borderless) android.R.attr.selectableItemBackgroundBorderless else android.R.attr.selectableItemBackground, it, true)
}.resourceId

fun rounded(color: Int, radius: Int, stroke: Int = 0, strokeColor: Int = 0) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = radius.toFloat()
    if (stroke > 0) setStroke(stroke, strokeColor)
}

fun Context.text(value: CharSequence, size: Float = 14f, color: Int = R.color.browser_on_surface, lines: Int = 1): TextView = TextView(this).apply {
    text = value
    textSize = size
    setTextColor(color(color))
    if (lines > 0) {
        maxLines = lines
        ellipsize = TextUtils.TruncateAt.END
    }
}

/** A 48dp icon button; the label is its name for screen readers and its tooltip. */
fun Context.iconButton(icon: Int, label: String, action: (View) -> Unit): AppCompatImageButton = AppCompatImageButton(this).apply {
    setImageResource(icon)
    imageTintList = ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()), intArrayOf(color(R.color.browser_on_surface_disabled), color(R.color.browser_on_surface)))
    setBackgroundResource(ripple(true))
    scaleType = ImageView.ScaleType.CENTER
    contentDescription = label
    TooltipCompat.setTooltipText(this, label)
    setOnClickListener(action)
    layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
}

fun Context.row(vararg views: View): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    views.forEach { addView(it) }
}

fun Context.column(vararg views: View): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    views.forEach { addView(it) }
}

fun LinearLayout.LayoutParams.margins(left: Int = 0, top: Int = 0, right: Int = 0, bottom: Int = 0) = apply { setMargins(left, top, right, bottom) }

/** The square with two letters that stands for a page. */
fun Context.tile(letters: String): TextView = text(letters, 12f).apply {
    gravity = Gravity.CENTER
    typeface = android.graphics.Typeface.DEFAULT_BOLD
    background = rounded(color(R.color.browser_surface_raised), dp(4))
    layoutParams = FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER)
}
