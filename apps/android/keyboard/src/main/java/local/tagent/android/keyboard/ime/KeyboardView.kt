package local.tagent.android.keyboard.ime

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.LayerDrawable
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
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
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.core.widget.TextViewCompat
import local.tagent.android.keyboard.DictionaryFetch
import local.tagent.android.keyboard.EnglishHost
import local.tagent.android.keyboard.R
import local.tagent.android.keyboard.core.DictionaryBar
import local.tagent.android.keyboard.core.dictionaryBar
import local.tagent.android.keyboard.core.englishBar
import local.tagent.android.keyboard.core.Key
import local.tagent.android.keyboard.core.KeyboardController
import local.tagent.android.keyboard.core.Language
import local.tagent.android.keyboard.core.Page
import local.tagent.android.keyboard.core.PinyinEdit
import local.tagent.android.keyboard.core.Shift
import local.tagent.android.keyboard.core.bubbleAllowed
import local.tagent.android.keyboard.core.packGrid
import local.tagent.android.keyboard.core.pinyinKey
import local.tagent.android.keyboard.core.rows
import local.tagent.android.rime.RimeHost

/** The keyboard as drawn: the composing pinyin, the candidate bar, and the keys or the candidate grid. */
@SuppressLint("ViewConstructor")
class KeyboardView(
    context: Context,
    private val controller: KeyboardController,
    private val voice: KeyView.HoldKey,
    private val onSettings: () -> Unit,
    private val onHide: () -> Unit,
    private val onDownload: () -> Unit,
) : LinearLayout(context) {

    private val rowHeight = context.dp(if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) 40 else 53)
    private val pre = context.label("", 12f, R.color.input_primary).apply {
        typeface = Typeface.MONOSPACE
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(12), context.dp(2), context.dp(12), 0)
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.START
    }
    private val bar = FrameLayout(context)
    private val keys = FrameLayout(context)
    private val bubble = KeyBubble(this)
    private var keysShown: Any? = null
    private var barShown: Any? = null
    // The letter keys as drawn: a change of shift or of the next quote relabels them without rebuilding the keys under a finger.
    private val letters = mutableListOf<LetterFace>()
    // The key left of z has two faces, the arrow and the syllable break: composing swaps them without a new key.
    private var shiftKey: ShiftFace? = null
    // The space bar and its mic mark.
    private var space: Pair<KeyView, View>? = null

    private class LetterFace(val letter: Char, val key: KeyView, val face: TextView, val hint: TextView)
    private class ShiftFace(val key: KeyView, val arrow: android.widget.ImageView, val mark: TextView)
    private var notice: String? = null

    init {
        tapToEdit()
        orientation = VERTICAL
        setBackgroundColor(context.color(R.color.input_keyboard))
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

    private fun line() = View(context).apply { setBackgroundColor(context.color(R.color.input_line)) }

    fun render() {
        pre.text = controller.preedit
        pre.isClickable = controller.composing
        renderBar()
        renderKeys()
    }

    /** Why voice input cannot work, on the bar until the next key. */
    fun say(text: String) {
        notice = text
        barShown = null
        render()
    }

    private fun renderBar() {
        val state = listOf(
            controller.secure, controller.composing, controller.candidates, controller.grid, controller.language, RimeHost.state, notice,
            DictionaryFetch.state, DictionaryFetch.wordsFailed, EnglishHost.state, controller.word, controller.suggests, controller.edit,
        )
        if (state == barShown) return
        barShown = state
        bar.removeAllViews()
        val edit = controller.edit
        bar.addView(
            when {
                edit != null -> editor(edit)
                controller.secure -> notice()
                notice != null && !controller.composing && controller.word.isEmpty() -> said()
                controller.composing && controller.grid -> gridTitle()
                controller.composing -> candidateRow(grid = true)
                controller.word.isNotEmpty() -> candidateRow(grid = false)
                else -> (dictionaryBar(controller.pinyin, RimeHost.state, DictionaryFetch.state)
                    ?: englishBar(controller.suggests, EnglishHost.state, DictionaryFetch.state, DictionaryFetch.wordsFailed))?.let(::dictionary) ?: idle()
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
        addView(context.icon(R.drawable.input_ic_lock, R.color.input_warning))
        addView(
            context.label(context.getString(R.string.input_password_notice), 12f, R.color.input_warning).apply { maxLines = 2 },
            LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = context.dp(8) },
        )
    }

    // The gear stays: several of these notices end with "turn it on in settings".
    private fun said() = row().apply {
        setPadding(0, 0, context.dp(12), 0)
        addView(button(R.drawable.input_ic_gear, R.color.input_dim, R.string.input_open_settings, onSettings))
        addView(
            context.label(notice.orEmpty(), 12f, R.color.input_warning).apply {
                maxLines = 3
                gravity = Gravity.CENTER_VERTICAL
                // A refusal that quotes the service is long: it gets smaller instead of being cut on a narrow phone.
                TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(this, 9, 12, 1, TypedValue.COMPLEX_UNIT_SP)
            },
            LayoutParams(0, MATCH_PARENT, 1f),
        )
    }

    private fun idle() = row().apply {
        addView(button(R.drawable.input_ic_gear, R.color.input_dim, R.string.input_open_settings, onSettings))
        val mode = context.getString(if (controller.language == Language.CHINESE) R.string.input_mode_pinyin else R.string.input_mode_english)
        val status = when {
            RimeHost.state == RimeHost.State.FAILED -> context.getString(R.string.input_status_failed)
            RimeHost.state == RimeHost.State.MISSING -> context.getString(R.string.input_status_line, mode)
            RimeHost.state != RimeHost.State.READY -> context.getString(R.string.input_status_preparing)
            else -> context.getString(R.string.input_status_line, mode)
        }
        addView(context.label(status, 12f, R.color.input_dim), LayoutParams(0, WRAP_CONTENT, 1f))
        addView(button(R.drawable.input_ic_keyboard, R.color.input_dim, R.string.input_hide_keyboard, onHide))
    }

    // Chinese without a dictionary, or English without the word list: the bar says so and offers the download until it is there.
    private fun dictionary(state: DictionaryBar) = FrameLayout(context).apply {
        layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)
        val tappable = state == DictionaryBar.Offer || state == DictionaryBar.Failed
        val words = when (state) {
            DictionaryBar.Offer -> context.getString(if (controller.pinyin) R.string.input_bar_dictionary_offer else R.string.input_bar_words_offer)
            DictionaryBar.Failed -> context.getString(R.string.input_bar_dictionary_failed)
            DictionaryBar.Preparing -> context.getString(if (controller.pinyin) R.string.input_dictionary_compiling else R.string.input_dictionary_installing)
            is DictionaryBar.Downloading -> state.percent?.let { context.getString(R.string.input_dictionary_downloading_percent, it) }
                ?: context.getString(R.string.input_dictionary_downloading)
        }
        val middle = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(
                context.label(words, 12f, if (state == DictionaryBar.Failed) R.color.input_warning else R.color.input_primary).apply { maxLines = 2 },
                LayoutParams(0, WRAP_CONTENT, 1f),
            )
            if (tappable) {
                val action = context.getString(if (state == DictionaryBar.Failed) R.string.input_bar_dictionary_retry else R.string.input_dictionary_action)
                addView(context.label(action, 13f, R.color.input_primary).apply {
                    typeface = Typeface.DEFAULT_BOLD
                    setPadding(context.dp(8), 0, context.dp(4), 0)
                })
                isClickable = true
                setOnClickListener { onDownload() }
            }
        }
        val row = row().apply {
            addView(button(R.drawable.input_ic_gear, R.color.input_dim, R.string.input_open_settings, onSettings))
            addView(middle, LayoutParams(0, MATCH_PARENT, 1f))
            addView(button(R.drawable.input_ic_keyboard, R.color.input_dim, R.string.input_hide_keyboard, onHide))
        }
        addView(row)
        val percent = (state as? DictionaryBar.Downloading)?.percent
        if (percent != null) {
            val width = resources.displayMetrics.widthPixels * percent / 100
            addView(View(context).apply { setBackgroundColor(context.color(R.color.input_primary)) }, FrameLayout.LayoutParams(width, context.dp(2), Gravity.BOTTOM))
        }
    }

    // A tap on the pinyin line starts editing at the letter nearest the finger; a screen reader's activation at the last one.
    @SuppressLint("ClickableViewAccessibility")
    private fun tapToEdit() {
        var x: Float? = null
        pre.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_UP) x = event.x
            false
        }
        pre.setOnClickListener {
            val at = x
            x = null
            controller.editPinyin(if (at == null) 0 else lettersAfter(at))
        }
        ViewCompat.replaceAccessibilityAction(pre, AccessibilityActionCompat.ACTION_CLICK, context.getString(R.string.input_edit_pinyin)) { view, _ -> view.performClick() }
    }

    // How many letters follow the one nearest [x]. Measured from the line's end, which stays in view when the start is cut off.
    private fun lettersAfter(x: Float): Int {
        val line = controller.preedit
        val end = minOf(pre.paddingLeft + pre.paint.measureText(line), (pre.width - pre.paddingRight).toFloat())
        var best = 0
        var nearest = Float.MAX_VALUE
        var after = 0
        for (i in line.indices.reversed()) {
            if (line[i] == ' ') continue
            if (!pinyinKey(line[i])) break
            val middle = end - pre.paint.measureText(line, i, line.length) + pre.paint.measureText(line, i, i + 1) / 2
            val distance = kotlin.math.abs(middle - x)
            if (distance < nearest) {
                nearest = distance
                best = after
            }
            after++
        }
        return best
    }

    // The typed letters, large, in place of the candidates.
    private fun editor(edit: PinyinEdit) = row().apply {
        val list = LinearLayout(context)
        var shown: View? = null
        fun caret() {
            val mark = View(context).apply { setBackgroundColor(context.color(R.color.input_primary)) }
            list.addView(mark, LayoutParams(context.dp(2), context.dp(28)).apply { gravity = Gravity.CENTER_VERTICAL })
            shown = mark
        }
        for (index in edit.start until edit.input.length) {
            if (edit.caret && edit.at == index) caret()
            val selected = !edit.caret && edit.at == index
            val letter = edit.input[index].toString()
            val cell = context.label(letter, 20f, if (selected) R.color.input_on_primary else R.color.input_text).apply {
                gravity = Gravity.CENTER
                if (selected) setBackgroundColor(context.color(R.color.input_primary))
                contentDescription = context.getString(R.string.input_edit_letter, letter)
                isSelected = selected
                isClickable = true
                setOnClickListener { controller.selectLetter(index) }
            }
            list.addView(cell, LayoutParams(context.dp(36), MATCH_PARENT))
            if (selected) shown = cell
        }
        if (edit.caret && edit.at == edit.input.length) caret()
        val scroll = HorizontalScrollView(context).apply {
            isHorizontalScrollBarEnabled = false
            addView(list, FrameLayout.LayoutParams(WRAP_CONTENT, MATCH_PARENT))
        }
        addView(scroll, LayoutParams(0, MATCH_PARENT, 1f))
        scroll.post { shown?.let { scroll.scrollTo(it.left - (scroll.width - it.width) / 2, 0) } }
        val done = context.label(context.getString(R.string.input_edit_done), 13f, R.color.input_primary).apply {
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            minWidth = context.dp(56)
            setPadding(context.dp(12), 0, context.dp(12), 0)
            isClickable = true
            setOnClickListener { controller.finishEdit() }
        }
        addView(done, LayoutParams(WRAP_CONTENT, MATCH_PARENT))
    }

    private fun gridTitle() = row().apply {
        addView(context.label(context.getString(R.string.input_all_candidates), 12f, R.color.input_dim).apply { setPadding(context.dp(12), 0, 0, 0) }, LayoutParams(0, WRAP_CONTENT, 1f))
        addView(button(R.drawable.input_ic_up, R.color.input_text, R.string.input_collapse) { controller.toggleGrid() })
    }

    private fun candidate(index: Int, text: String): TextView =
        context.label(text, 18f, if (index == 0) R.color.input_primary else R.color.input_text).apply {
            gravity = Gravity.CENTER
            minWidth = context.dp(48)
            maxLines = 1
            setPadding(context.dp(12), 0, context.dp(12), 0)
            isClickable = true
            setOnClickListener { controller.pick(index) }
        }

    private fun candidateRow(grid: Boolean) = row().apply {
        val list = LinearLayout(context)
        controller.candidates.forEachIndexed { index, text -> list.addView(candidate(index, text), LayoutParams(WRAP_CONTENT, MATCH_PARENT)) }
        val scroll = HorizontalScrollView(context).apply {
            isHorizontalScrollBarEnabled = false
            addView(list, FrameLayout.LayoutParams(WRAP_CONTENT, MATCH_PARENT))
        }
        addView(scroll, LayoutParams(0, MATCH_PARENT, 1f))
        if (grid) addView(button(R.drawable.input_ic_down, R.color.input_text, R.string.input_show_all) { controller.toggleGrid() })
    }

    private fun renderKeys() {
        val state: Any = if (controller.grid) {
            listOf("grid", controller.candidates)
        } else {
            listOf(controller.page, controller.pinyin, controller.language, controller.secure)
        }
        if (state == keysShown) {
            relabel()
            return
        }
        keysShown = state
        keys.removeAllViews()
        letters.clear()
        shiftKey = null
        space = null
        keys.addView(if (controller.grid) grid() else board())
        relabel()
    }

    private fun relabel() {
        for (it in letters) {
            val shown = if (controller.shift != Shift.OFF) it.letter.uppercase() else it.letter.toString()
            it.face.text = shown
            it.key.contentDescription = shown
            it.hint.text = controller.swipeText(it.letter)
        }
        shiftKey?.let(::showShift)
        space?.let { (key, mark) -> offerVoice(key, mark) }
    }

    private fun showShift(face: ShiftFace) {
        val breaks = controller.breaks
        val locked = controller.shift == Shift.LOCKED
        face.mark.visibility = if (breaks) View.VISIBLE else View.GONE
        face.arrow.visibility = if (breaks) View.GONE else View.VISIBLE
        face.arrow.setImageResource(if (locked) R.drawable.input_ic_shift_lock else R.drawable.input_ic_shift)
        face.arrow.setColorFilter(context.color(if (controller.shift != Shift.OFF) R.color.input_primary else R.color.input_text_fn))
        face.key.contentDescription = context.getString(
            if (breaks) R.string.input_key_break else if (locked) R.string.input_key_shift_locked else R.string.input_key_shift,
        )
    }

    private fun shiftKey(): KeyView {
        val key = key(R.color.input_key_fn, context.getString(R.string.input_key_shift)) { controller.shiftOrBreak() }
        val arrow = context.icon(R.drawable.input_ic_shift, R.color.input_text_fn)
        val mark = context.label("'", 13f, R.color.input_text_fn)
        key.face(arrow)
        key.face(mark)
        shiftKey = ShiftFace(key, arrow, mark)
        return key
    }

    private fun letterKey(letter: Char): KeyView {
        val key = key(R.color.input_key, letter.toString()) { controller.letter(letter) }
        val face = context.label(letter.toString(), 20f, R.color.input_text)
        val hint = context.label("", 10f, R.color.input_dim).apply { setPadding(0, context.dp(2), context.dp(4), 0) }
        key.face(face)
        key.corner(hint)
        key.bubbleText = { bubbled(face.text) }
        key.cursor = ::dragCursor
        key.swipe = KeyView.Swipe({ controller.swipeText(letter) }) {
            clearNotice()
            controller.swipe(letter)
        }
        letters.add(LetterFace(letter, key, face, hint))
        return key
    }

    private fun grid() = ScrollView(context).apply {
        val column = LinearLayout(context).apply { orientation = VERTICAL }
        val cellWidth = resources.displayMetrics.widthPixels / GRID_COLUMNS
        val measure = context.label("", 18f, R.color.input_text).paint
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
    private fun lines() = LayerDrawable(arrayOf(ColorDrawable(context.color(R.color.input_line)), ColorDrawable(context.color(R.color.input_line)))).apply {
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
        is Key.Letter -> letterKey(key.letter)
        is Key.Symbol -> textKey(key.text, 20f, R.color.input_text, if (key.fn || key.text == "\u3002" || key.text == ".") R.color.input_key_fn else R.color.input_key, key.text) {
            controller.symbol(key.text)
        }.apply { bubbleText = { bubbled(key.text) } }
        is Key.Space -> spaceKey()
        is Key.Action -> actionKey(key.kind)
        is Key.Gap -> error("a gap is not a key")
    }

    private fun spaceKey(): KeyView {
        val key = textKey(
            context.getString(if (controller.pinyin) R.string.input_mode_pinyin else R.string.input_mode_english), 13f, R.color.input_text_fn, R.color.input_key_fn,
            context.getString(R.string.input_key_space),
        ) { controller.space() }
        // Says that the key can be held.
        val mark = context.icon(R.drawable.input_ic_mic, R.color.input_dim).apply {
            adjustViewBounds = true
            maxWidth = context.dp(16)
            maxHeight = context.dp(16)
            setPadding(0, context.dp(3), context.dp(4), 0)
        }
        key.corner(mark)
        key.hold = voice
        key.cursor = ::dragCursor
        space = key to mark
        return key
    }

    // The mark and the screen reader's action are there only where holding speaks.
    private fun offerVoice(key: KeyView, mark: View) {
        val offered = voice.offered
        mark.visibility = if (offered) View.VISIBLE else View.GONE
        if (offered) {
            ViewCompat.replaceAccessibilityAction(key, AccessibilityActionCompat.ACTION_LONG_CLICK, context.getString(R.string.input_voice_title)) { _, _ ->
                clearNotice()
                voice.toggle()
                true
            }
        } else {
            ViewCompat.removeAccessibilityAction(key, AccessibilityActionCompat.ACTION_LONG_CLICK.id)
        }
    }

    private fun key(background: Int, label: String, repeats: Boolean = false, onPress: () -> Unit) =
        KeyView(context, context.color(background), context.color(R.color.input_key_pressed), repeats, bubble) {
            clearNotice()
            onPress()
        }.apply { contentDescription = label }

    // Read at each press: the person can change the setting while the keyboard is up.
    private fun bubbled(text: CharSequence): CharSequence? = text.takeIf {
        bubbleAllowed(controller.secure) { Settings.System.getInt(context.contentResolver, Settings.System.TEXT_SHOW_PASSWORD, 1) != 0 }
    }

    private fun dragCursor(steps: Int) {
        clearNotice()
        controller.dragCursor(steps)
    }

    private fun clearNotice() {
        if (notice == null) return
        notice = null
        barShown = null
        render()
    }

    private fun textKey(text: CharSequence, size: Float, color: Int, background: Int, label: String, onPress: () -> Unit) =
        key(background, label, onPress = onPress).apply { face(context.label(text, size, color)) }

    private fun iconKey(icon: Int, color: Int, background: Int, label: Int, repeats: Boolean = false, onPress: () -> Unit) =
        key(background, context.getString(label), repeats, onPress).apply { face(context.icon(icon, color)) }

    private fun actionKey(kind: Key.Kind): KeyView = when (kind) {
        Key.Kind.SHIFT -> shiftKey()
        Key.Kind.DELETE -> iconKey(R.drawable.input_ic_delete, R.color.input_text_fn, R.color.input_key_fn, R.string.input_key_delete, repeats = true) { controller.delete() }
        Key.Kind.ENTER -> iconKey(R.drawable.input_ic_enter, R.color.input_on_primary, R.color.input_primary, R.string.input_key_enter) { controller.enter() }
        Key.Kind.SYMBOLS -> {
            val letters = controller.page == Page.LETTERS
            textKey(if (letters) "?123" else "ABC", 13f, R.color.input_text_fn, R.color.input_key_fn, context.getString(if (letters) R.string.input_key_symbols else R.string.input_key_letters)) {
                controller.toggleSymbols()
            }
        }
        Key.Kind.MORE -> {
            val numbers = controller.page == Page.NUMBERS
            textKey(if (numbers) "#+=" else "123", 13f, R.color.input_text_fn, R.color.input_key_fn, context.getString(if (numbers) R.string.input_key_more else R.string.input_key_digits)) {
                controller.toggleMore()
            }
        }
        Key.Kind.LANGUAGE -> languageKey()
    }

    private fun languageKey(): KeyView {
        val key = key(R.color.input_key_fn, context.getString(R.string.input_key_language)) { controller.toggleLanguage() }
        val face = context.label(languageFace(), 12f, R.color.input_dim).apply {
            gravity = Gravity.CENTER
            maxLines = 1
        }
        key.face(face)
        // One line on the narrowest phones too: it takes the whole cap and gets smaller instead of breaking.
        face.layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)
        TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(face, 9, 12, 1, TypedValue.COMPLEX_UNIT_SP)
        if (controller.secure) key.alpha = DIMMED
        return key
    }

    /** "CN/EN" with the current one marked; only "EN" in a password field. */
    private fun languageFace(): CharSequence {
        if (controller.secure) return "EN"
        val text = SpannableStringBuilder("CN/EN")
        val start = if (controller.language == Language.CHINESE) 0 else 3
        text.setSpan(ForegroundColorSpan(context.color(R.color.input_primary)), start, start + 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.setSpan(StyleSpan(Typeface.BOLD), start, start + 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return text
    }

    private companion object {
        const val GRID_COLUMNS = 4
        const val DIMMED = 0.35f
    }
}
