package local.tagent.android.browser.ui

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.button.MaterialButton
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.browser.R

sealed class Item {
    data class Header(val text: String) : Item()
    data class Note(val text: String) : Item()
    data class Entry(
        val title: String,
        val subtitle: String = "",
        val tile: String = "",
        val icon: Int = 0,
        val trailing: String = "",
        val buttonIcon: Int = 0,
        val buttonLabel: String = "",
        val onButton: ((View) -> Unit)? = null,
        val selected: Boolean = false,
        val highlight: Boolean = false,
        val onLong: (() -> Unit)? = null,
        val onClick: (() -> Unit)? = null,
    ) : Item()

    data class Action(val text: String, val run: () -> Unit) : Item()

    /** A setting that is on or off, at once; the whole row toggles it. */
    data class Toggle(val title: String, val subtitle: String, val icon: Int, val checked: Boolean, val onChange: (Boolean) -> Unit) : Item()
}

/**
 * A full screen list with a title bar, over the browser: tabs, bookmarks, history, downloads, settings. [items] is asked again on every
 * [refresh], with the search words when the screen has a search button.
 */
class Screen(
    private val activity: BrowserActivity,
    private val title: String,
    private val items: (Screen, String) -> List<Item>,
    private val actions: List<Triple<Int, String, () -> Unit>> = emptyList(),
    private val searchable: Boolean = false,
    private val form: (() -> View)? = null,
) {
    private val adapter = Adapter()
    private var query = ""
    private val bar = LinearLayout(activity).apply {
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(activity.color(R.color.browser_surface))
        setPadding(activity.dp(4), 0, activity.dp(4), 0)
        minimumHeight = activity.dp(56)
    }
    val view: View = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(activity.color(R.color.browser_background))
        isClickable = true
        addView(bar, MATCH, activity.dp(56))
        val body = form?.invoke() ?: RecyclerView(activity).also {
            it.layoutManager = LinearLayoutManager(activity)
            it.adapter = adapter
            it.itemAnimator = null
        }
        addView(body, LinearLayout.LayoutParams(MATCH, 0, 1f))
    }

    init {
        titleBar()
        refresh()
    }

    private fun titleBar() {
        bar.removeAllViews()
        bar.addView(activity.iconButton(R.drawable.browser_ic_back, activity.getString(R.string.browser_back)) { activity.popScreen() })
        bar.addView(activity.text(title, 20f), LinearLayout.LayoutParams(0, WRAP, 1f).margins(left = activity.dp(16)))
        if (searchable) bar.addView(activity.iconButton(R.drawable.browser_ic_search, activity.getString(R.string.browser_search)) { searchBar() })
        actions.forEach { (icon, label, run) -> bar.addView(activity.iconButton(icon, label) { run() }) }
    }

    private fun searchBar() {
        bar.removeAllViews()
        val field = EditText(activity).apply {
            hint = activity.getString(R.string.browser_search)
            inputType = InputType.TYPE_CLASS_TEXT
            background = null
            textSize = 16f
        }
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable) { query = s.toString(); refresh() }
        })
        bar.addView(activity.iconButton(R.drawable.browser_ic_back, activity.getString(R.string.browser_back)) { closeSearch() })
        bar.addView(field, LinearLayout.LayoutParams(0, WRAP, 1f).margins(left = activity.dp(16)))
        field.requestFocus()
        activity.getSystemService(InputMethodManager::class.java).showSoftInput(field, 0)
    }

    private fun closeSearch() {
        activity.hideKeyboard()
        query = ""
        titleBar()
        refresh()
    }

    @SuppressLint("NotifyDataSetChanged")
    fun refresh() {
        if (form != null) return
        adapter.list = items(this, query)
        adapter.notifyDataSetChanged()
    }

    private inner class Holder(val box: FrameLayout) : RecyclerView.ViewHolder(box)

    private inner class Adapter : RecyclerView.Adapter<Holder>() {
        var list: List<Item> = emptyList()
        override fun getItemCount() = list.size
        override fun onCreateViewHolder(parent: ViewGroup, type: Int) = Holder(FrameLayout(activity).apply { layoutParams = RecyclerView.LayoutParams(MATCH, WRAP) })
        override fun onBindViewHolder(holder: Holder, position: Int) {
            holder.box.removeAllViews()
            holder.box.addView(viewOf(list[position]))
        }
    }

    private fun viewOf(item: Item): View = when (item) {
        is Item.Header -> activity.text(item.text.uppercase(), 11f, R.color.browser_on_surface_medium).apply {
            letterSpacing = 0.1f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(activity.dp(16), activity.dp(16), activity.dp(16), activity.dp(4))
        }

        is Item.Note -> activity.text(item.text, 12f, R.color.browser_on_surface_medium, 0).apply { setPadding(activity.dp(16), activity.dp(8), activity.dp(16), activity.dp(8)) }

        is Item.Action -> MaterialButton(activity, null, com.google.android.material.R.attr.borderlessButtonStyle).apply {
            text = item.text
            isAllCaps = false
            setOnClickListener { item.run() }
            layoutParams = FrameLayout.LayoutParams(WRAP, activity.dp(48), Gravity.CENTER_HORIZONTAL)
        }

        is Item.Entry -> entry(item)

        is Item.Toggle -> (entry(Item.Entry(item.title, item.subtitle, icon = item.icon, onClick = { item.onChange(!item.checked) })) as LinearLayout).apply {
            val switch = SwitchMaterial(activity).apply { isChecked = item.checked; isClickable = false; isFocusable = false }
            addView(switch, LinearLayout.LayoutParams(WRAP, WRAP).margins(right = activity.dp(12)))
        }
    }

    private fun entry(item: Item.Entry): View {
        val row = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = activity.dp(48)
            setPadding(activity.dp(16), activity.dp(4), activity.dp(4), activity.dp(4))
        }
        if (item.tile.isNotEmpty() || item.icon != 0) {
            val box = FrameLayout(activity)
            if (item.icon != 0) box.addView(ImageView(activity).apply {
                setImageResource(item.icon)
                imageTintList = ColorStateList.valueOf(activity.color(R.color.browser_on_surface_medium))
            }, FrameLayout.LayoutParams(activity.dp(24), activity.dp(24), Gravity.CENTER))
            else box.addView(activity.tile(item.tile))
            row.addView(box, LinearLayout.LayoutParams(activity.dp(28), activity.dp(28)).margins(right = activity.dp(12)))
        }
        val words = activity.column(activity.text(item.title))
        if (item.subtitle.isNotEmpty()) words.addView(activity.text(item.subtitle, 12f, if (item.highlight) R.color.browser_error else R.color.browser_on_surface_medium, if (item.highlight) 3 else 1))
        row.addView(words, LinearLayout.LayoutParams(0, WRAP, 1f))
        if (item.trailing.isNotEmpty()) row.addView(activity.text(item.trailing, 12f, R.color.browser_on_surface_medium), LinearLayout.LayoutParams(WRAP, WRAP).margins(left = activity.dp(8), right = activity.dp(12)))
        if (item.onButton != null) row.addView(activity.iconButton(item.buttonIcon, item.buttonLabel) { item.onButton.invoke(it) })
        if (item.selected) row.setBackgroundColor(activity.color(R.color.browser_surface))
        item.onClick?.let { click ->
            if (!item.selected) row.setBackgroundResource(activity.ripple(false))
            row.setOnClickListener { click() }
        }
        item.onLong?.let { long -> row.setOnLongClickListener { long(); true } }
        row.layoutParams = FrameLayout.LayoutParams(MATCH, WRAP)
        return row
    }
}
