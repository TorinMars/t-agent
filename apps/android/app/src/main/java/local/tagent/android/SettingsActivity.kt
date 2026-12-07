package local.tagent.android

import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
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
    private var updateId: Long = -1
    private var receiver: BroadcastReceiver? = null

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

    override fun onDestroy() {
        receiver?.let { unregisterReceiver(it) }
        receiver = null
        super.onDestroy()
    }

    // ---- Rows ----

    private fun section(title: Int) {
        val text = TextView(this)
        text.setText(title)
        text.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        val pad = (16 * resources.displayMetrics.density).toInt()
        text.setPadding(pad, pad * 3 / 2, pad, pad / 4)
        ViewCompat.setAccessibilityHeading(text, true)
        list.addView(text)
        list.addView(divider())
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
        list.addView(view)
        return Row(view, titleView, subtitleView, view.findViewById(R.id.row_action), view.findViewById(R.id.row_switch))
    }

    private fun kindOf(url: String): String =
        getString(if (Urls.isLocalNetworkAddress(url)) R.string.settings_kind_local else R.string.settings_kind_remote)

    private fun build() {
        list.removeAllViews()
        versionSubtitle = null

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
                if (update != null && VersionCompare.isNewer(update, BuildConfig.VERSION_NAME)) addUpdateRow(base, update)
            }
        }
    }

    private fun addUpdateRow(base: String, version: String) {
        val item = row(getString(R.string.settings_update, version), getString(R.string.settings_update_detail)) { startUpdate(base, version) }
        item.title.setTextColor(getColor(R.color.primary))
    }

    private fun startUpdate(base: String, version: String) {
        if (!packageManager.canRequestPackageInstalls()) {
            Toast.makeText(this, R.string.settings_update_allow_install, Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        try {
            updateId = Downloads.enqueueApk(this, base + "/api/system/android-app/apk", version, "T-AgentAndroid/" + BuildConfig.VERSION_NAME)
        } catch (e: Exception) {
            Toast.makeText(this, R.string.settings_update_failed, Toast.LENGTH_LONG).show()
            return
        }
        Toast.makeText(this, R.string.settings_update_downloading, Toast.LENGTH_SHORT).show()
        if (receiver == null) {
            val done = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1)
                    if (id == updateId) openInstaller(id)
                }
            }
            ContextCompat.registerReceiver(this, done, IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED)
            receiver = done
        }
    }

    private fun openInstaller(id: Long) {
        val manager = Downloads.manager(this)
        val ok = manager.query(DownloadManager.Query().setFilterById(id)).use { cursor ->
            cursor.moveToFirst() && cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL
        }
        val uri = if (ok) manager.getUriForDownloadedFile(id) else null
        if (uri == null) {
            Toast.makeText(this, R.string.settings_update_failed, Toast.LENGTH_LONG).show()
            return
        }
        Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
        startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, Downloads.APK_MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }
}
