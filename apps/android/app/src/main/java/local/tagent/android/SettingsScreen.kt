package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.webkit.CookieManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MainEngineOnly
import local.tagent.android.core.SavedEngine
import local.tagent.android.core.Subscription

/**
 * One screen of App settings ("The settings tree" in docs/design/android-app-settings.md): the first level (SettingsActivity) and each screen under it (VPN, Skip ads,
 * Floating ball, Notifications, Account and security, About). An MD2 list on the dark theme: a top app bar with Up, overline section titles, rows of 64 dp with a
 * title, a second line, and an icon, a text button, a switch or a progress circle. The engine and the address in use come with the intent ([EXTRA_ENGINE],
 * [EXTRA_CONNECTED]) and are passed on to the screens below ([forward]).
 */
abstract class SettingsScreen : AppCompatActivity() {
    companion object {
        const val EXTRA_ENGINE = "local.tagent.android.ENGINE"
        const val EXTRA_CONNECTED = "local.tagent.android.CONNECTED"
    }

    protected lateinit var list: LinearLayout
    protected lateinit var store: EngineStore
    protected var engine: SavedEngine? = null
    protected var connectedUrl: String? = null

    /** Rows go into this box while it is set (a part of the screen that is built again on its own), else into [list]. */
    protected var parent: LinearLayout? = null

    /** The title of the top app bar. */
    protected abstract val screenTitle: Int

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        store = EngineStore(PrefsStore(this))
        engine = intent.getStringExtra(EXTRA_ENGINE)?.let { SavedEngine.decode(it) }?.sanitized() ?: store.engine
        connectedUrl = intent.getStringExtra(EXTRA_CONNECTED)
        list = findViewById(R.id.settings_list)
        val toolbar = findViewById<MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(screenTitle)
        toolbar.setNavigationOnClickListener { finish() }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settings_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    /** The address of the engine for the app's calls: the one the page uses, else the last good one of the notifications, else the first of the pairing. */
    protected fun engineBase(): String? = connectedUrl ?: store.notifyBase ?: engine?.primaryUrl

    /** An intent for a screen below this one, with the engine and the address in use. */
    protected fun forward(target: Class<*>): Intent = Intent(this, target)
        .putExtra(EXTRA_ENGINE, engine?.let { SavedEngine.encode(it) })
        .putExtra(EXTRA_CONNECTED, connectedUrl)

    protected fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    /**
     * One call to the engine with the login cookie of the web view (like VpnSync.kt and SkipRulesSync.kt), on a background thread; [then] runs on the main
     * thread with the answer (null: no answer), unless the screen is gone. A refusal of a non-main engine is noted for the rest of the app (MainEngineFlag).
     */
    protected fun engineCall(method: String, url: String, body: String? = null, readTimeoutMs: Int = 30_000, then: (HttpAnswer?) -> Unit) {
        val base = engineBase()
        val app = applicationContext
        Live.background {
            val cookie = base?.let { CookieManager.getInstance().getCookie(it) }
            val answer = HttpCall(
                method, url, cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = readTimeoutMs, maxBytes = 4 * 1024 * 1024 + 1, jsonBody = body,
            ).execute()
            MainEngineFlag.note(app, answer)
            Live.post { if (!isFinishing && !isDestroyed) then(answer) }
        }
    }

    /**
     * A dialog with one text field (MD2: the title, an outlined field, Cancel and the action at the bottom right). [check] answers the error text for a value
     * that cannot be sent (shown under the field, the dialog stays), or null; [done] gets the value and a function to show an error from the engine and keep
     * the dialog, or close it with null. The field starts with [initial]: the saved value, so the form echoes it.
     */
    protected fun textDialog(
        title: Int,
        label: Int,
        initial: String,
        action: Int,
        inputType: Int = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI,
        helper: String? = null,
        check: (String) -> String? = { null },
        done: (value: String, finish: (error: String?) -> Unit) -> Unit,
    ) = TextDialog.show(this, title, label, initial, action, inputType, helper, check, done)

    /** A dialog with a title and lines of text (a refusal, a summary), and OK. */
    protected fun linesDialog(title: String, lines: List<String>) {
        com.google.android.material.dialog.MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setMessage(lines.joinToString("\n"))
            .setPositiveButton(R.string.ok, null)
            .show()
    }

    /** The sentence for a failed call: the engine's own message, else that it did not answer, else its status. */
    protected fun failureText(answer: HttpAnswer?): String {
        if (answer == null) return getString(R.string.settings_engine_no_answer)
        MainEngineOnly.nameOf(answer.status, answer.body)?.let { return getString(R.string.settings_main_only, Words.mainEngine(this, it)) }
        return Subscription.errorMessage(answer.body) ?: getString(R.string.settings_engine_status, answer.status)
    }

    // ---- Rows ----

    protected fun section(title: Int) = section(getString(title))

    protected fun section(title: String) {
        val text = TextView(this)
        text.text = title
        text.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        val pad = dp(16)
        text.setPadding(pad, pad * 3 / 2, pad, pad / 4)
        ViewCompat.setAccessibilityHeading(text, true)
        (parent ?: list).addView(text)
        (parent ?: list).addView(divider())
    }

    private fun divider(): View {
        val view = View(this)
        view.setBackgroundColor(getColor(R.color.divider))
        view.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
        return view
    }

    protected class Row(val view: View, val icon: ImageView, val title: TextView, val subtitle: TextView, val action: MaterialButton, val toggle: SwitchMaterial, val progress: View)

    protected fun row(title: String, subtitle: String?, onClick: (() -> Unit)? = null): Row {
        val view = LayoutInflater.from(this).inflate(R.layout.item_row, list, false)
        val titleView = view.findViewById<TextView>(R.id.row_title)
        val subtitleView = view.findViewById<TextView>(R.id.row_subtitle)
        titleView.text = title
        if (subtitle.isNullOrEmpty()) subtitleView.visibility = View.GONE else subtitleView.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        (parent ?: list).addView(view)
        return Row(view, view.findViewById(R.id.row_icon), titleView, subtitleView, view.findViewById(R.id.row_action), view.findViewById(R.id.row_switch), view.findViewById(R.id.row_progress))
    }

    /** A row with a switch: the whole row toggles it; [changed] gets the new state. */
    protected fun switchRow(title: String, subtitle: String?, checked: Boolean, changed: (SwitchMaterial) -> Unit): Row {
        val item = row(title, subtitle)
        item.toggle.visibility = View.VISIBLE
        item.toggle.contentDescription = title
        item.toggle.isChecked = checked
        item.view.isClickable = true
        item.view.setOnClickListener { item.toggle.performClick() }
        item.toggle.setOnClickListener { changed(item.toggle) }
        return item
    }

    /** A row with a text button at its end that does the same as a tap on the row. */
    protected fun actionRow(title: String, subtitle: String?, action: Int, onClick: () -> Unit): Row {
        val item = row(title, subtitle, onClick)
        item.action.visibility = View.VISIBLE
        item.action.setText(action)
        item.action.setOnClickListener { onClick() }
        return item
    }

    /** Puts an icon (24 dp, medium emphasis) at the start of a row, as MD2 lists with icons have it. */
    protected fun withIcon(item: Row, icon: Int): Row {
        val drawable = ContextCompat.getDrawable(this, icon)?.mutate() ?: return item
        drawable.setTint(getColor(R.color.on_surface_medium))
        item.icon.setImageDrawable(drawable)
        item.icon.visibility = View.VISIBLE
        return item
    }

    /** A line of text (a hint under a section, a list of reasons), not a row one can tap. */
    protected fun note(text: String, error: Boolean = false): TextView {
        val view = TextView(this)
        view.text = text
        view.setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2)
        view.setTextColor(getColor(if (error) R.color.error else R.color.on_surface_medium))
        view.setPadding(dp(16), dp(8), dp(16), dp(8))
        (parent ?: list).addView(view)
        return view
    }

    // ---- Android's own pages ----

    protected fun startSettings(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        } catch (e: SecurityException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    protected fun openAppDetails() = startSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

    protected fun openAccessibilitySettings() = startSettings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))

    /** Whether an accessibility service of this app is turned on in Android's settings. */
    protected fun accessibilityServiceOn(name: String): Boolean = AccessibilityState.serviceOn(this, name)

    /** Puts a text on the clipboard (Android 13 and later show their own confirmation; older ones get a short message). */
    protected fun copy(label: String, text: String) {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(label, text))
        if (android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(this, R.string.settings_copied, Toast.LENGTH_SHORT).show()
    }

    /** The plain text on the clipboard, or null. */
    protected fun clipboardText(): String? {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = clipboard.primaryClip ?: return null
        if (clip.itemCount == 0) return null
        return clip.getItemAt(0).coerceToText(this)?.toString()
    }
}

/** Whether an accessibility service of this app (skipping ads, the floating ball) is turned on in Android's settings. */
object AccessibilityState {
    fun serviceOn(context: Context, name: String): Boolean {
        val manager = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return false
        return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).any {
            val service = it.resolveInfo.serviceInfo
            service.packageName == context.packageName && service.name == name
        }
    }

    /**
     * The capabilities Android granted to the running service `name` (AccessibilityServiceInfo.CAPABILITY_*), or null when it is off. A service turned on
     * before an update that asks for more (the floating ball's screenshots) may keep its old set until it is turned off and on again: read, not guessed.
     */
    fun capabilities(context: Context, name: String): Int? {
        val manager = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return null
        return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).firstOrNull {
            val service = it.resolveInfo.serviceInfo
            service.packageName == context.packageName && service.name == name
        }?.capabilities
    }
}

/** The one-field dialog of App settings (SettingsScreen.textDialog, the subscription of VpnActivity). */
object TextDialog {
    fun show(
        activity: AppCompatActivity,
        title: Int,
        label: Int,
        initial: String,
        action: Int,
        inputType: Int = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI,
        helper: String? = null,
        check: (String) -> String? = { null },
        done: (value: String, finish: (error: String?) -> Unit) -> Unit,
    ) {
        val box = com.google.android.material.textfield.TextInputLayout(activity, null, com.google.android.material.R.attr.textInputStyle)
        box.setHint(label)
        box.helperText = helper
        val field = com.google.android.material.textfield.TextInputEditText(box.context)
        field.inputType = inputType
        field.setText(initial)
        field.setSelection(initial.length)
        box.addView(field)
        val frame = android.widget.FrameLayout(activity)
        val dp = activity.resources.displayMetrics.density
        frame.setPadding((24 * dp).toInt(), (16 * dp).toInt(), (24 * dp).toInt(), 0)
        frame.addView(box)
        val dialog = com.google.android.material.dialog.MaterialAlertDialogBuilder(activity)
            .setTitle(title)
            .setView(frame)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(action, null)
            .create()
        dialog.setOnShowListener {
            val button = dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            button.setOnClickListener {
                val value = field.text?.toString().orEmpty()
                val problem = check(value)
                if (problem != null) {
                    box.error = problem
                    return@setOnClickListener
                }
                box.error = null
                button.isEnabled = false
                done(value) { error ->
                    button.isEnabled = true
                    if (error == null) dialog.dismiss() else box.error = error
                }
            }
        }
        dialog.show()
    }
}
