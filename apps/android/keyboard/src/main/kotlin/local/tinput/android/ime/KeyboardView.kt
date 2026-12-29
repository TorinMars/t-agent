package local.tinput.android.ime

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.LayerDrawable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.LinearLayout.LayoutParams.MATCH_PARENT
import android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import local.tinput.android.R
import local.tinput.android.core.Key
import local.tinput.android.core.KeyboardController
import local.tinput.android.core.Language
import local.tinput.android.core.Page
import local.tinput.android.core.packGrid
import local.tinput.android.core.rows
import local.tinput.engine.RimeHost

/** The keyboard as drawn: the composing pinyin, the candidate bar, and the keys or the candidate grid. */
@SuppressLint("ViewConstructor")
class KeyboardView(context: Context, private val controller: KeyboardController, private val onSettings: () -> Unit, private val onHide: () -> Unit) :
    LinearLayout(context) {

    private val rowHeight = context.dp(if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) 40 else 53)
    private val pre = context.label("", 12f, R.color.primary).apply {
        typeface = Typeface.MONOSPACE
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(12), context.dp(2), context.dp(12), 0)
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.START
    }
    private val bar = FrameLayout(context)
    private val keys = FrameLayout(context)
    private var keysShown: Any? = null
    private var barShown: Any? = null
    private var voiceAsked = false

    init {
        orientation = VERTICAL
        setBackgroundColor(context.color(R.color.keyboard))
        addView(line(), LayoutParams(MATCH_PARENT, context.dp(1)))
        addView(pre, LayoutParams(MATCH_PARENT, context.dp(22)))
        addView(bar, LayoutParams(MATCH_PARENT, context.dp(44)))
        addView(line(), LayoutParams(MATCH_PARENT, context.dp(1)))
        addView(keys, LayoutParams(MATCH_PARENT, rowHeight * 4 + context.dp(4)))
        setPadding(0, 0, 0, context.dp(8))
        // Under the gesture bar or the navigation buttons of an edge-to-edge window.
        ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
            view.setPadding(0, 0, 0, context.dp(8) + insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom)
            insets
        }
        render()
    }

    private fun line() = View(context).apply { setBackgroundColor(context.color(R.color.line)) }

    fun render() {
        pre.text = controller.preedit
        renderBar()
        renderKeys()
    }

    private fun renderBar() {
        val state = listOf(
            controller.secure, controller.composing, controller.candidates, controller.grid, controller.language, RimeHost.state, voiceAsked,
        )
        if (state == barShown) return
        barShown = state
        bar.removeAllViews()
        bar.addView(
            when {
                controller.secure -> notice()
                controller.composing && controller.grid -> gridTitle()
                controller.composing -> candidateRow()
                else -> idle()
            },
        )
    }

    private fun row() = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)
    }

    private fun button(icon: Int, color: Int, label: Int, onClick: () -> Unit) = FrameLayout(context).apply {
        addView(context.icon(icon, color), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        contentDescription = context.getString(label)
        isClickable = true
        setOnClickListener { onClick() }
        layoutParams = LayoutParams(context.dp(48), MATCH_PARENT)
    }

    private fun notice() = row().apply {
        setPadding(context.dp(12), 0, context.dp(12), 0)
        addView(context.icon(R.drawable.ic_lock, R.color.warning))
        addView(
            context.label(context.getString(R.string.password_notice), 12f, R.color.warning).apply { maxLines = 2 },
            LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = context.dp(8) },
        )
    }

    private fun idle() = row().apply {
        addView(button(R.drawable.ic_gear, R.color.dim, R.string.open_settings, onSettings))
        val mode = context.getString(if (controller.language == Language.CHINESE) R.string.mode_pinyin else R.string.mode_english)
        val status = when {
            voiceAsked -> context.getString(R.string.voice_later)
            RimeHost.state == RimeHost.State.FAILED -> context.getString(R.string.status_failed)
            RimeHost.state != RimeHost.State.READY -> context.getString(R.string.status_preparing)
            else -> context.getString(R.string.status_line, mode)
        }
        addView(context.label(status, 12f, R.color.dim), LayoutParams(0, WRAP_CONTENT, 1f))
        addView(button(R.drawable.ic_keyboard, R.color.dim, R.string.hide_keyboard, onHide))
    }

    private fun gridTitle() = row().apply {
        addView(context.label(context.getString(R.string.all_candidates), 12f, R.color.dim).apply { setPadding(context.dp(12), 0, 0, 0) }, LayoutParams(0, WRAP_CONTENT, 1f))
        addView(button(R.drawable.ic_up, R.color.text, R.string.collapse) { controller.toggleGrid() })
    }

    private fun candidate(index: Int, text: String): TextView =
        context.label(text, 18f, if (index == 0) R.color.primary else R.color.text).apply {
            gravity = Gravity.CENTER
            minWidth = context.dp(48)
            maxLines = 1
            setPadding(context.dp(12), 0, context.dp(12), 0)
            isClickable = true
            setOnClickListener { controller.pick(index) }
        }

    private fun candidateRow() = row().apply {
        val list = LinearLayout(context)
        controller.candidates.forEachIndexed { index, text -> list.addView(candidate(index, text), LayoutParams(WRAP_CONTENT, MATCH_PARENT)) }
        val scroll = HorizontalScrollView(context).apply {
            isHorizontalScrollBarEnabled = false
            addView(list, FrameLayout.LayoutParams(WRAP_CONTENT, MATCH_PARENT))
        }
        addView(scroll, LayoutParams(0, MATCH_PARENT, 1f))
        addView(button(R.drawable.ic_down, R.color.text, R.string.show_all) { controller.toggleGrid() })
    }

    private fun renderKeys() {
        val state: Any = if (controller.grid) {
            listOf("grid", controller.candidates)
        } else {
            listOf(controller.page, controller.pinyin, controller.language, controller.secure, controller.shift)
        }
        if (state == keysShown) return
        keysShown = state
        keys.removeAllViews()
        keys.addView(if (controller.grid) grid() else board())
    }

    private fun grid() = ScrollView(context).apply {
        val column = LinearLayout(context).apply { orientation = VERTICAL }
        val cellWidth = resources.displayMetrics.widthPixels / GRID_COLUMNS
        val measure = context.label("", 18f, R.color.text).paint
        // A long phrase takes more than one cell instead of being cut.
        val packed = packGrid(controller.candidates, GRID_COLUMNS) { word -> ((measure.measureText(word) + context.dp(16)) / cellWidth).toInt() + 1 }
        for (words in packed) {
            val row = LinearLayout(context).apply { weightSum = GRID_COLUMNS.toFloat() }
            for ((index, cells) in words) {
                val cell = FrameLayout(context)
                cell.addView(candidate(index, controller.candidates[index]), FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
                cell.foreground = lines()
                row.addView(cell, LayoutParams(0, context.dp(48), cells.toFloat()))
            }
            column.addView(row)
        }
        addView(column)
    }

    /** The right and bottom edge of a grid cell. */
    private fun lines() = LayerDrawable(arrayOf(ColorDrawable(context.color(R.color.line)), ColorDrawable(context.color(R.color.line)))).apply {
        setLayerGravity(0, Gravity.BOTTOM or Gravity.FILL_HORIZONTAL)
        setLayerHeight(0, context.dp(1))
        setLayerGravity(1, Gravity.END or Gravity.FILL_VERTICAL)
        setLayerWidth(1, context.dp(1))
    }

    private fun board() = LinearLayout(context).apply {
        orientation = VERTICAL
        setPadding(context.dp(1), context.dp(4), context.dp(1), 0)
        for (keysOfRow in rows(controller.page, controller.pinyin)) {
            val row = LinearLayout(context)
            for (key in keysOfRow) {
                row.addView(if (key is Key.Gap) View(context) else view(key), LayoutParams(0, MATCH_PARENT, key.weight))
            }
            addView(row, LayoutParams(MATCH_PARENT, rowHeight))
        }
    }

    private fun view(key: Key): KeyView = when (key) {
        is Key.Letter -> {
            val shown = if (controller.shift && !controller.pinyin) key.letter.uppercase() else key.letter.toString()
            textKey(shown, 20f, R.color.text, R.color.key, shown) { controller.letter(key.letter) }
        }
        is Key.Symbol -> textKey(key.text, 20f, R.color.text, if (key.text == "。" || key.text == ".") R.color.key_fn else R.color.key, key.text) {
            controller.symbol(key.text)
        }
        is Key.Space -> textKey(
            context.getString(if (controller.pinyin) R.string.mode_pinyin else R.string.mode_english), 13f, R.color.text_fn, R.color.key_fn,
            context.getString(R.string.key_space),
        ) { controller.space() }
        is Key.Action -> actionKey(key.kind)
        is Key.Gap -> error("a gap is not a key")
    }

    private fun key(background: Int, label: String, repeats: Boolean = false, onPress: () -> Unit) =
        KeyView(context, context.color(background), context.color(R.color.key_pressed), repeats) {
            if (voiceAsked) voiceAsked = false
            onPress()
        }.apply { contentDescription = label }

    private fun textKey(text: CharSequence, size: Float, color: Int, background: Int, label: String, onPress: () -> Unit) =
        key(background, label, onPress = onPress).apply { face(context.label(text, size, color)) }

    private fun iconKey(icon: Int, color: Int, background: Int, label: Int, repeats: Boolean = false, onPress: () -> Unit) =
        key(background, context.getString(label), repeats, onPress).apply { face(context.icon(icon, color)) }

    private fun actionKey(kind: Key.Kind): KeyView = when (kind) {
        Key.Kind.SHIFT -> if (controller.pinyin) {
            textKey("'", 13f, R.color.text_fn, R.color.key_fn, context.getString(R.string.key_break)) { controller.shiftOrBreak() }
        } else {
            iconKey(R.drawable.ic_shift, if (controller.shift) R.color.primary else R.color.text_fn, R.color.key_fn, R.string.key_shift) {
                controller.shiftOrBreak()
            }
        }
        Key.Kind.DELETE -> iconKey(R.drawable.ic_delete, R.color.text_fn, R.color.key_fn, R.string.key_delete, repeats = true) { controller.delete() }
        Key.Kind.ENTER -> iconKey(R.drawable.ic_enter, R.color.on_primary, R.color.primary, R.string.key_enter) { controller.enter() }
        Key.Kind.SYMBOLS -> {
            val letters = controller.page == Page.LETTERS
            textKey(if (letters) "?123" else "ABC", 13f, R.color.text_fn, R.color.key_fn, context.getString(if (letters) R.string.key_symbols else R.string.key_letters)) {
                controller.toggleSymbols()
            }
        }
        Key.Kind.MORE -> {
            val numbers = controller.page == Page.NUMBERS
            textKey(if (numbers) "#+=" else "123", 13f, R.color.text_fn, R.color.key_fn, context.getString(if (numbers) R.string.key_more else R.string.key_digits)) {
                controller.toggleMore()
            }
        }
        Key.Kind.LANGUAGE -> textKey(languageFace(), 13f, R.color.dim, R.color.key_fn, context.getString(R.string.key_language)) {
            controller.toggleLanguage()
        }.apply { if (controller.secure) alpha = DIMMED }
        // Voice input is not built yet: the key says so when pressed.
        Key.Kind.MIC -> iconKey(R.drawable.ic_mic, R.color.text_fn, R.color.key_fn, R.string.key_mic) {
            if (!controller.secure) post {
                voiceAsked = true
                render()
            }
        }.apply { alpha = DIMMED }
    }

    /** "CN/EN" with the current one marked; only "EN" in a password field. */
    private fun languageFace(): CharSequence {
        if (controller.secure) return "EN"
        val text = SpannableStringBuilder("CN/EN")
        val start = if (controller.language == Language.CHINESE) 0 else 3
        text.setSpan(ForegroundColorSpan(context.color(R.color.primary)), start, start + 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.setSpan(StyleSpan(Typeface.BOLD), start, start + 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return text
    }

    private companion object {
        const val GRID_COLUMNS = 4
        const val DIMMED = 0.35f
    }
}
