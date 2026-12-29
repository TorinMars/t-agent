package local.tinput.android

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.LinearLayout.LayoutParams.MATCH_PARENT
import android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
import android.widget.ScrollView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import local.tinput.android.ime.color
import local.tinput.android.ime.dp
import local.tinput.android.ime.icon
import local.tinput.android.ime.label
import local.tinput.engine.RimeHost

/** The settings: turning the keyboard on, and what it does with what is typed. */
class SettingsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Preparing here means the dictionary is compiled before the keyboard is first opened.
        RimeHost.prepare(this)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // The system's keyboard picker is a dialog, so this is when its result shows.
        if (hasFocus) show()
    }

    private fun show() {
        val manager = getSystemService(InputMethodManager::class.java)
        val enabled = manager.enabledInputMethodList.any { it.packageName == packageName }
        val current = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.startsWith("$packageName/") == true

        val rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        rows.addView(title())
        rows.addView(section(R.string.section_keyboard))
        rows.addView(
            row(
                R.string.enable_title, if (enabled) R.string.enable_done else R.string.enable_hint, R.string.enable_action,
            ) { startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS)) },
        )
        rows.addView(
            row(
                R.string.choose_title, if (current) R.string.choose_done else R.string.choose_hint, R.string.choose_action, enabled && !current,
            ) { manager.showInputMethodPicker() },
        )
        rows.addView(section(R.string.section_words))
        rows.addView(row(R.string.later_title, R.string.later_hint))
        rows.addView(section(R.string.section_privacy))
        rows.addView(row(R.string.privacy_title, R.string.privacy_hint))

        val scroll = ScrollView(this).apply { addView(rows) }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
        ViewCompat.requestApplyInsets(scroll)
    }

    private fun title() = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(56)
        val back = FrameLayout(context).apply {
            addView(icon(R.drawable.ic_back, R.color.text), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
            contentDescription = getString(R.string.settings_back)
            isClickable = true
            setOnClickListener { finish() }
        }
        addView(back, LinearLayout.LayoutParams(dp(56), dp(56)))
        addView(label(getString(R.string.settings_title), 18f, R.color.text))
    }

    private fun section(text: Int) = label(getString(text), 11f, R.color.primary).apply {
        letterSpacing = 0.1f
        setPadding(dp(16), dp(16), dp(16), dp(4))
    }

    private fun row(title: Int, hint: Int, action: Int? = null, available: Boolean = true, onClick: () -> Unit = {}): View {
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(label(getString(title), 15f, R.color.text))
            addView(label(getString(hint), 12f, R.color.dim).apply { setPadding(0, dp(4), 0, 0) })
        }
        val row = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            setPadding(dp(16), dp(8), dp(16), dp(8))
            addView(texts, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            if (action != null) {
                addView(
                    MaterialButton(context, null, com.google.android.material.R.attr.borderlessButtonStyle).apply {
                        text = getString(action)
                        isEnabled = available
                        setOnClickListener { onClick() }
                    },
                )
            }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(View(context).apply { setBackgroundColor(color(R.color.line)) }, LinearLayout.LayoutParams(MATCH_PARENT, dp(1)))
        }
    }
}
