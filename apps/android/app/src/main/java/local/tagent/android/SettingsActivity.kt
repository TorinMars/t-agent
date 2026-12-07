package local.tagent.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.OemHint
import local.tagent.android.core.SavedEngine
import local.tagent.android.core.Urls
import local.tagent.android.core.VersionCompare

/**
 * App settings: the engines, this phone's lock, the version and the update, and sign out. It changes only the lock switch itself; the
 * other actions are returned to MainActivity as a result code, because the web view lives there.
 */
class SettingsActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_ENGINE = "local.tagent.android.ENGINE"
        const val EXTRA_CONNECTED = "local.tagent.android.CONNECTED"
        const val EXTRA_INDEX = "local.tagent.android.INDEX"
        const val RESULT_CONNECT_ANOTHER = RESULT_FIRST_USER + 1
        const val RESULT_SIGNED_OUT = RESULT_FIRST_USER + 2
        const val RESULT_OPEN_LINKED = RESULT_FIRST_USER + 3
    }

    private lateinit var list: LinearLayout
    private lateinit var store: EngineStore
    private var engine: SavedEngine? = null
    private var connectedUrl: String? = null
    private var versionSubtitle: TextView? = null
    private var updateRow: View? = null

    /** The rows of the Notifications section: built again when this screen comes back (the permission and battery choice may have changed). */
    private var notifyBox: LinearLayout? = null
    private var connectionSubtitle: TextView? = null
    private var parent: LinearLayout? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        store = EngineStore(PrefsStore(this))
        engine = intent.getStringExtra(EXTRA_ENGINE)?.let { SavedEngine.decode(it) }?.sanitized() ?: store.engine
        connectedUrl = intent.getStringExtra(EXTRA_CONNECTED)
        list = findViewById(R.id.settings_list)
        findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }
        val root = findViewById<View>(R.id.settings_root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        build()
        checkVersions()
    }


    // ---- Rows ----

    private fun section(title: Int) {
        val text = TextView(this)
        text.setText(title)
        text.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        val pad = (16 * resources.displayMetrics.density).toInt()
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

    private class Row(val view: View, val title: TextView, val subtitle: TextView, val action: MaterialButton, val toggle: SwitchMaterial)

    private fun row(title: String, subtitle: String?, onClick: (() -> Unit)? = null): Row {
        val view = LayoutInflater.from(this).inflate(R.layout.item_row, list, false)
        val titleView = view.findViewById<TextView>(R.id.row_title)
        val subtitleView = view.findViewById<TextView>(R.id.row_subtitle)
        titleView.text = title
        if (subtitle.isNullOrEmpty()) subtitleView.visibility = View.GONE else subtitleView.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        (parent ?: list).addView(view)
        return Row(view, titleView, subtitleView, view.findViewById(R.id.row_action), view.findViewById(R.id.row_switch))
    }

    private fun kindOf(url: String): String =
        getString(if (Urls.isLocalNetworkAddress(url)) R.string.settings_kind_local else R.string.settings_kind_remote)

    private fun build() {
        list.removeAllViews()
        versionSubtitle = null
        updateRow = null

        section(R.string.settings_engines)
        val current = engine
        if (current == null) {
            row(getString(R.string.settings_no_engine), null)
        } else {
            val url = connectedUrl ?: current.primaryUrl
            val state = getString(if (connectedUrl != null) R.string.settings_state_connected else R.string.settings_state_not_reachable)
            row(current.name, kindOf(url) + " · " + state + "\n" + url)
            current.linked.forEachIndexed { index, linked ->
                val item = row(linked.name, kindOf(linked.urls.first()) + "\n" + linked.urls.first())
                item.action.visibility = View.VISIBLE
                item.action.setText(R.string.settings_open)
                item.action.setOnClickListener {
                    setResult(RESULT_OPEN_LINKED, Intent().putExtra(EXTRA_INDEX, index))
                    finish()
                }
            }
        }
        row(getString(R.string.settings_connect_another), null) {
            setResult(RESULT_CONNECT_ANOTHER)
            finish()
        }

        val notifications = LinearLayout(this)
        notifications.orientation = LinearLayout.VERTICAL
        list.addView(notifications)
        notifyBox = notifications
        buildNotifications()

        if (AppLock.isAvailable(this)) {
            section(R.string.settings_phone)
            val lock = row(getString(R.string.settings_lock), getString(R.string.settings_lock_detail))
            lock.toggle.visibility = View.VISIBLE
            lock.toggle.contentDescription = getString(R.string.settings_lock)
            lock.toggle.isChecked = store.lockEnabled
            lock.view.setOnClickListener { lock.toggle.performClick() }
            lock.toggle.setOnClickListener { setLock(lock.toggle) }
        }

        section(R.string.settings_app)
        val version = row(getString(R.string.settings_version), getString(R.string.settings_version_value, BuildConfig.VERSION_NAME))
        versionSubtitle = version.subtitle

        val signOut = row(getString(R.string.settings_sign_out), null) { confirmSignOut() }
        signOut.title.setTextColor(getColor(R.color.error))
    }

    // ---- Notifications ("Notifications" in docs/design/android-app.md) ----

    override fun onStart() {
        super.onStart()
        NotificationService.listener = { showConnectionState() }
        if (notifyBox != null) buildNotifications()
    }

    override fun onStop() {
        NotificationService.listener = null
        super.onStop()
    }

    private fun stateText(): String {
        val name = engine?.name ?: getString(R.string.app_name)
        if (!store.notificationsEnabled) return getString(R.string.settings_notify_state_off)
        if (store.notifyNeedsSignIn) return getString(R.string.settings_notify_state_sign_in)
        return when (NotificationService.state) {
            NotifyConnection.CONNECTED -> getString(R.string.settings_notify_state_connected)
            NotifyConnection.UNREACHABLE -> getString(R.string.settings_notify_state_unreachable, name)
            NotifyConnection.ENGINE_TOO_OLD -> getString(R.string.settings_notify_state_too_old, name)
            NotifyConnection.OFF, NotifyConnection.CONNECTING -> getString(R.string.settings_notify_state_connecting)
        }
    }

    private fun showConnectionState() {
        connectionSubtitle?.text = stateText()
    }

    private fun buildNotifications() {
        val box = notifyBox ?: return
        box.removeAllViews()
        parent = box
        try {
            section(R.string.settings_notifications)
            val enabled = store.notificationsEnabled
            val switch = row(getString(R.string.settings_notify_switch), getString(R.string.settings_notify_switch_detail))
            switch.toggle.visibility = View.VISIBLE
            switch.toggle.contentDescription = getString(R.string.settings_notify_switch)
            switch.toggle.isChecked = enabled
            switch.view.setOnClickListener { switch.toggle.performClick() }
            switch.toggle.setOnClickListener {
                store.notificationsEnabled = switch.toggle.isChecked
                if (switch.toggle.isChecked) store.notifyNeedsSignIn = false
                NotificationService.sync(this)
                buildNotifications()
            }
            if (!enabled) return
            connectionSubtitle = row(getString(R.string.settings_notify_state), stateText()).subtitle

            if (!Notifier(this).allowed()) {
                val blocked = row(getString(R.string.settings_notify_blocked), getString(R.string.settings_notify_blocked_detail)) { openNotificationSettings() }
                blocked.action.visibility = View.VISIBLE
                blocked.action.setText(R.string.settings_notify_open)
                blocked.action.setOnClickListener { openNotificationSettings() }
            }
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!power.isIgnoringBatteryOptimizations(packageName)) {
                row(getString(R.string.settings_notify_background), getString(R.string.settings_notify_background_detail)) { askToIgnoreBatteryLimits() }
            }
            if (OemHint.needed(Build.MANUFACTURER)) {
                row(getString(R.string.settings_notify_oem), getString(R.string.settings_notify_oem_detail)) { openAppDetails() }
            }
            row(getString(R.string.settings_notify_test), getString(R.string.settings_notify_test_detail)) { sendTest() }
        } finally {
            parent = null
        }
    }

    private fun startSettings(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: android.content.ActivityNotFoundException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    private fun openNotificationSettings() {
        startSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    private fun openAppDetails() {
        startSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
    }

    @android.annotation.SuppressLint("BatteryLife")
    private fun askToIgnoreBatteryLimits() {
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: android.content.ActivityNotFoundException) {
            startSettings(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    /** Asks the engine to send the test of its Android notifier (the same as the button of the page); it needs the live connection. */
    private fun sendTest() {
        if (!store.notificationsEnabled) {
            Toast.makeText(this, R.string.settings_notify_test_off, Toast.LENGTH_SHORT).show()
            return
        }
        if (NotificationService.state != NotifyConnection.CONNECTED) {
            Toast.makeText(this, R.string.settings_notify_test_not_connected, Toast.LENGTH_SHORT).show()
            return
        }
        val base = store.notifyBase ?: engine?.primaryUrl ?: return
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall(
                "POST", Notices.testUrl(base), cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
                mapOf("X-Requested-With" to "XMLHttpRequest"), readTimeoutMs = 15_000, maxBytes = 16 * 1024,
            ).execute()
            val body = answer?.let { runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *> }
            val message = (body?.get("message") as? String)?.take(200)
            Live.post {
                if (isFinishing || isDestroyed) return@post
                when {
                    answer != null && answer.status == 200 && body?.get("ok") != false && message != null -> Toast.makeText(this, message, Toast.LENGTH_LONG).show()
                    message != null -> Toast.makeText(this, getString(R.string.settings_notify_test_failed, message), Toast.LENGTH_LONG).show()
                    else -> Toast.makeText(this, R.string.settings_notify_test_failed_plain, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun setLock(toggle: SwitchMaterial) {
        if (!toggle.isChecked) {
            store.lockEnabled = false
            return
        }
        // Turning the lock on asks once, so a lock that cannot be opened is never switched on.
        toggle.isChecked = false
        AppLock.authenticate(this, getString(R.string.settings_lock_unlock_to_enable), null) { result ->
            val on = result == AppLock.Result.SUCCESS
            store.lockEnabled = on
            toggle.isChecked = on
        }
    }

    private fun confirmSignOut() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.settings_sign_out_title)
            .setMessage(R.string.settings_sign_out_message)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.settings_sign_out_confirm) { _, _ ->
                setResult(RESULT_SIGNED_OUT)
                finish()
            }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
    }

    // ---- Versions and the update ----

    private fun checkVersions() {
        val base = connectedUrl ?: engine?.primaryUrl ?: return
        val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val engineVersion = Live.get(Urls.healthUrl(base) ?: return@background, cookie, agent)?.takeIf { it.status == 200 }?.let {
                (runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *>)?.get("app_version") as? String
            }
            val update = Live.get(base + "/api/system/android-app", cookie, agent)?.takeIf { it.status == 200 }?.let {
                val info = runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *>
                if (info?.get("available") == true) info["version"] as? String else null
            }
            Live.post {
                if (isFinishing || isDestroyed) return@post
                if (engineVersion != null) {
                    versionSubtitle?.text = getString(R.string.settings_version_value_engine, BuildConfig.VERSION_NAME, engineVersion)
                }
                val ready = Updater.get(this).ready
                if (ready != null) addUpdateRow(base, ready)
                else if (update != null && VersionCompare.isNewer(update, BuildConfig.VERSION_NAME)) addUpdateRow(base, update)
            }
        }
    }

    // The update row: "Install version X" when the update is downloaded (Updater), else "Update to X", which downloads it first. Android's
    // installer asks when it has to.
    private fun addUpdateRow(base: String, version: String) {
        if (updateRow != null) return
        val updater = Updater.get(this)
        val ready = updater.ready
        val title = if (ready != null) getString(R.string.settings_update_ready, ready) else getString(R.string.settings_update, version)
        val detail = updater.lastError?.let { getString(R.string.settings_update_detail_error, it) } ?: getString(R.string.settings_update_detail)
        val item = row(title, detail) { startUpdate(base) }
        item.title.setTextColor(getColor(R.color.primary))
        updateRow = item.view
    }

    private fun startUpdate(base: String) {
        val updater = Updater.get(this)
        if (updater.ready != null) {
            updater.install(byPerson = true)
            Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
            return
        }
        Toast.makeText(this, R.string.settings_update_downloading, Toast.LENGTH_SHORT).show()
        updater.check(base, force = true) { version ->
            if (isFinishing || isDestroyed) return@check
            if (version != null && updater.install(byPerson = true)) {
                Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, R.string.settings_update_failed, Toast.LENGTH_LONG).show()
            }
        }
    }
}
