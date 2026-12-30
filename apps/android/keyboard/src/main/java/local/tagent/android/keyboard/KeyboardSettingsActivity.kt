package local.tagent.android.keyboard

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
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.ImeBridge
import local.tagent.android.keyboard.core.FetchState
import local.tagent.android.keyboard.words.WordsSection
import local.tagent.android.keyboard.voice.BridgeClient
import local.tagent.android.keyboard.ime.color
import local.tagent.android.keyboard.ime.dp
import local.tagent.android.keyboard.ime.icon
import local.tagent.android.keyboard.ime.label
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.WordFrequency

/** The settings: turning the keyboard on, and what it does with what is typed. */
class KeyboardSettingsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        words = WordsSection(
            this,
            row = { title, hint, action, available, onClick -> row(title, hint, action, available, onClick) },
            switch = { title, hint, on, change -> switchRow(title, hint, on, change) },
            redraw = { show() },
        )
        // Preparing here means the dictionary is compiled before the keyboard is first opened.
        RimeHost.prepare(this) { show() }
    }

    private lateinit var words: WordsSection

    private val dictionaryChanged: () -> Unit = { show() }

    override fun onStart() {
        super.onStart()
        DictionaryFetch.listeners.add(dictionaryChanged)
    }

    override fun onStop() {
        super.onStop()
        DictionaryFetch.listeners.remove(dictionaryChanged)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // The system's keyboard picker is a dialog, so this is when its result shows.
        if (hasFocus) {
            show()
            readSwitches()
        }
    }

    // The switches live in the app's main process (ImeBridgeProvider): tcli phone reads and changes them there.
    private var voiceOn = true
    private var clipOn = true
    private var startIn = STARTS.first().first

    private fun readSwitches() = Thread {
        val settings = BridgeClient.settings(applicationContext)
        runOnUiThread {
            voiceOn = settings.voice
            clipOn = settings.clipSend
            startIn = settings.start ?: startIn
            words.syncOn = settings.wordSync
            show()
        }
    }.start()

    private fun switchRow(title: Int, hint: Int, name: String, on: Boolean): View = switchRow(title, hint, on) { checked ->
        if (name == ImeBridge.SETTING_VOICE) voiceOn = checked else clipOn = checked
        Thread { BridgeClient.set(applicationContext, name, checked) }.start()
    }

    private fun switchRow(title: Int, hint: Int, on: Boolean, change: (Boolean) -> Unit): View {
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(label(getString(title), 15f, R.color.input_text))
            addView(label(getString(hint), 12f, R.color.input_dim).apply { setPadding(0, dp(4), 0, 0) })
        }
        val toggle = SwitchMaterial(this).apply {
            isChecked = on
            contentDescription = getString(title)
            minWidth = dp(48)
            minHeight = dp(48)
        }
        toggle.setOnCheckedChangeListener { _, checked -> change(checked) }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(
                LinearLayout(context).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = dp(56)
                    setPadding(dp(16), dp(8), dp(16), dp(8))
                    addView(texts, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                    addView(toggle)
                },
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT),
            )
            addView(View(context).apply { setBackgroundColor(color(R.color.input_line)) }, LinearLayout.LayoutParams(MATCH_PARENT, dp(1)))
        }
    }

    private fun show() {
        val manager = getSystemService(InputMethodManager::class.java)
        val enabled = manager.enabledInputMethodList.any { it.packageName == packageName }
        val current = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.startsWith("$packageName/") == true

        val rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        rows.addView(title())
        rows.addView(section(R.string.input_section_keyboard))
        rows.addView(
            row(
                R.string.input_enable_title, if (enabled) R.string.input_enable_done else R.string.input_enable_hint, R.string.input_enable_action,
            ) { startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS)) },
        )
        rows.addView(
            row(
                R.string.input_choose_title, if (current) R.string.input_choose_done else R.string.input_choose_hint, R.string.input_choose_action, enabled && !current,
            ) { manager.showInputMethodPicker() },
        )
        rows.addView(
            row(R.string.input_start_title, STARTS.first { it.first == startIn }.second, R.string.input_start_action) { chooseStart() },
        )
        rows.addView(section(R.string.input_section_dictionary))
        rows.addView(dictionaryRow())
        rows.addView(wordsRow())
        rows.addView(
            row(R.string.input_notices_title, R.string.input_notices_hint, R.string.input_notices_action) {
                startActivity(Intent(this, NoticesActivity::class.java))
            },
        )
        rows.addView(section(R.string.input_section_voice))
        rows.addView(switchRow(R.string.input_voice_title, R.string.input_voice_hint, ImeBridge.SETTING_VOICE, voiceOn))
        rows.addView(section(R.string.input_section_clipboard))
        rows.addView(switchRow(R.string.input_clip_title, R.string.input_clip_hint, ImeBridge.SETTING_CLIP_SEND, clipOn))
        rows.addView(section(R.string.input_section_words))
        words.addTo(rows)
        rows.addView(section(R.string.input_section_privacy))
        rows.addView(row(R.string.input_privacy_title, R.string.input_privacy_hint))

        val scroll = ScrollView(this).apply { addView(rows) }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
        ViewCompat.requestApplyInsets(scroll)
    }

    private fun chooseStart() {
        val names = STARTS.map { getString(it.second) }.toTypedArray()
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.input_start_title)
            .setSingleChoiceItems(names, STARTS.indexOfFirst { it.first == startIn }) { dialog, chosen ->
                startIn = STARTS[chosen].first
                Thread { BridgeClient.setStart(applicationContext, startIn) }.start()
                dialog.dismiss()
                show()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /** The English word frequency list (FrequencyWords, CC BY-SA 4.0): what orders the suggestions. */
    private fun wordsRow(): View {
        val root = RimeHost.root(this)
        val installed = WordFrequency.installed(root, DictionaryDownload.WORDS_SHA256)
        val dictionary = Dictionary.installed(root, DictionaryDownload.SHA256)
        val busy = DictionaryFetch.state is FetchState.Downloading || DictionaryFetch.state is FetchState.Installing
        val hint = when {
            installed -> R.string.input_frequency_installed
            busy -> R.string.input_dictionary_downloading
            DictionaryFetch.wordsFailed -> R.string.input_dictionary_failed
            dictionary -> R.string.input_frequency_missing
            else -> R.string.input_frequency_with_dictionary
        }
        // Without the dictionary its button fetches both.
        val action = if (installed || !dictionary) null else R.string.input_dictionary_action
        return row(R.string.input_frequency_title, hint, action, !busy) { DictionaryFetch.start(this) }
    }

    /** The dictionary (rime-ice, GPL-3.0): where it comes from and what it is, before the person downloads it. */
    private fun dictionaryRow(): View {
        val version = DictionaryDownload.VERSION
        val installed = Dictionary.installed(RimeHost.root(this), DictionaryDownload.SHA256)
        val fetch = DictionaryFetch.state
        val hint = when {
            fetch is FetchState.Downloading && fetch.percent != null -> getString(R.string.input_dictionary_downloading_percent, fetch.percent)
            fetch is FetchState.Downloading -> getString(R.string.input_dictionary_downloading)
            fetch is FetchState.Installing -> getString(R.string.input_dictionary_installing)
            installed && RimeHost.state == RimeHost.State.PREPARING -> getString(R.string.input_dictionary_compiling)
            installed && RimeHost.state == RimeHost.State.FAILED -> getString(R.string.input_dictionary_broken)
            installed -> getString(R.string.input_dictionary_installed, version)
            fetch is FetchState.Failed -> getString(R.string.input_dictionary_failed)
            else -> getString(R.string.input_dictionary_missing)
        }
        val busy = fetch is FetchState.Downloading || fetch is FetchState.Installing
        val action = if (installed) null else R.string.input_dictionary_action
        return row(getString(R.string.input_dictionary_title, version), hint, action, !busy) { DictionaryFetch.start(this) }
    }

    private fun title() = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(56)
        val back = FrameLayout(context).apply {
            addView(icon(R.drawable.input_ic_back, R.color.input_text), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
            contentDescription = getString(R.string.input_settings_back)
            isClickable = true
            setOnClickListener { finish() }
        }
        addView(back, LinearLayout.LayoutParams(dp(56), dp(56)))
        addView(label(getString(R.string.input_settings_title), 18f, R.color.input_text))
    }

    private fun section(text: Int) = label(getString(text), 11f, R.color.input_primary).apply {
        letterSpacing = 0.1f
        setPadding(dp(16), dp(16), dp(16), dp(4))
    }

    private fun row(title: Int, hint: Int, action: Int? = null, available: Boolean = true, onClick: () -> Unit = {}): View =
        row(getString(title), getString(hint), action, available, onClick)

    private fun row(title: String, hint: String, action: Int?, available: Boolean, onClick: () -> Unit): View {
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(label(title, 15f, R.color.input_text))
            addView(label(hint, 12f, R.color.input_dim).apply { setPadding(0, dp(4), 0, 0) })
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
            addView(View(context).apply { setBackgroundColor(color(R.color.input_line)) }, LinearLayout.LayoutParams(MATCH_PARENT, dp(1)))
        }
    }

    private companion object {
        // The values of the app's setting (KeyboardSettings.STARTS) with their names.
        val STARTS = listOf("english" to R.string.input_mode_english, "chinese" to R.string.input_start_chinese, "last" to R.string.input_start_last)
    }
}
