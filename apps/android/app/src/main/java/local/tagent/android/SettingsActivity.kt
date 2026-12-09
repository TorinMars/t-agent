package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateUtils
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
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
import local.tagent.android.core.AppUpdate
import local.tagent.android.core.Calls
import local.tagent.android.core.EngineStore
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.Json
import local.tagent.android.core.Notice
import local.tagent.android.core.NoticeChannel
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.OemHint
import local.tagent.android.core.QuietKind
import local.tagent.android.core.QuietReason
import local.tagent.android.core.QuietReasons
import local.tagent.android.core.SavedEngine
import local.tagent.android.core.SkipAdStats
import local.tagent.android.core.UpdateCheck
import local.tagent.android.core.UpdateCheckState
import local.tagent.android.core.Urls

/**
 * App settings: the engines, notifications, skipping of splash ads and pop-ups, the floating ball, this phone's lock, the version and the update, and sign out. It changes only the lock switch itself; the
 * other actions are returned to MainActivity as a result code, because the web view lives there.
 */
class SettingsActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_ENGINE = "local.tagent.android.ENGINE"
        const val EXTRA_CONNECTED = "local.tagent.android.CONNECTED"
        const val RESULT_CONNECT_ANOTHER = RESULT_FIRST_USER + 1
        const val RESULT_SIGNED_OUT = RESULT_FIRST_USER + 2
        // RESULT_FIRST_USER + 3 was "Open" on a linked engine; the app knows one engine now (the main engine).
        /** "Manage rules": MainActivity opens the page's Settings at the Android app part. */
        const val RESULT_MANAGE_RULES = RESULT_FIRST_USER + 4
    }

    private lateinit var list: LinearLayout
    private lateinit var store: EngineStore
    private var engine: SavedEngine? = null
    private var connectedUrl: String? = null
    private var versionSubtitle: TextView? = null

    // "Check for updates" and what its row does next ("Updates" in docs/design/android-app.md).
    private enum class CheckAction { CHECK, UPDATE, INSTALL }

    private var checkRow: Row? = null
    private var releaseRow: Row? = null
    private var checkAction = CheckAction.CHECK
    private var checkVersion: String? = null
    private var releaseUrl: String? = null
    private var engineVersion: String? = null
    private var working = false

    /** The rows of the Notifications section: built again when this screen comes back (the permission and battery choice may have changed). */
    private var notifyBox: LinearLayout? = null
    private var connectionSubtitle: TextView? = null
    private var parent: LinearLayout? = null

    /** The rows of the "Skip splash ads and pop-ups" section: built again when this screen comes back (the person turns the service on in Android's settings). */
    private var skipBox: LinearLayout? = null

    /** The "VPN" section: built again when this screen comes back (the VPN may have been turned on or off meanwhile). */
    private var vpnBox: LinearLayout? = null

    /** The "Floating ball" section: built again when this screen comes back (the person turns its service on in Android's settings). */
    private var ballBox: LinearLayout? = null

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

    private class Row(val view: View, val title: TextView, val subtitle: TextView, val action: MaterialButton, val toggle: SwitchMaterial, val progress: View)

    private fun row(title: String, subtitle: String?, onClick: (() -> Unit)? = null): Row {
        val view = LayoutInflater.from(this).inflate(R.layout.item_row, list, false)
        val titleView = view.findViewById<TextView>(R.id.row_title)
        val subtitleView = view.findViewById<TextView>(R.id.row_subtitle)
        titleView.text = title
        if (subtitle.isNullOrEmpty()) subtitleView.visibility = View.GONE else subtitleView.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        (parent ?: list).addView(view)
        return Row(view, titleView, subtitleView, view.findViewById(R.id.row_action), view.findViewById(R.id.row_switch), view.findViewById(R.id.row_progress))
    }

    private fun kindOf(url: String): String =
        getString(if (Urls.isLocalNetworkAddress(url)) R.string.settings_kind_local else R.string.settings_kind_remote)

    private fun build() {
        list.removeAllViews()
        versionSubtitle = null
        checkRow = null
        releaseRow = null

        section(R.string.settings_engines)
        val current = engine
        if (current == null) {
            row(getString(R.string.settings_no_engine), null)
        } else {
            val url = connectedUrl ?: current.primaryUrl
            val state = getString(if (connectedUrl != null) R.string.settings_state_connected else R.string.settings_state_not_reachable)
            row(current.name, kindOf(url) + " · " + state + "\n" + url)
            // This engine said it is not the main one: the app works only with the main engine ("Signed in to another engine" in
            // docs/design/android-app.md). A tap connects to another T-Agent (the main engine's pairing code).
            store.mainEngineOnly?.let { main ->
                val refused = row(getString(R.string.settings_main_only, main), getString(R.string.settings_main_only_detail, main)) {
                    setResult(RESULT_CONNECT_ANOTHER)
                    finish()
                }
                refused.title.setTextColor(getColor(R.color.error))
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

        val skip = LinearLayout(this)
        skip.orientation = LinearLayout.VERTICAL
        list.addView(skip)
        skipBox = skip
        buildSkipAds()

        val ball = LinearLayout(this)
        ball.orientation = LinearLayout.VERTICAL
        list.addView(ball)
        ballBox = ball
        buildFloatBall()

        val vpn = LinearLayout(this)
        vpn.orientation = LinearLayout.VERTICAL
        list.addView(vpn)
        vpnBox = vpn
        buildVpn()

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

        val check = row(getString(R.string.settings_check), getString(R.string.settings_checking)) { onCheckRow() }
        checkRow = check
        val auto = row(getString(R.string.settings_auto_install), getString(R.string.settings_auto_install_detail))
        auto.toggle.visibility = View.VISIBLE
        auto.toggle.contentDescription = getString(R.string.settings_auto_install)
        auto.toggle.isChecked = Updater.get(this).autoInstall
        auto.view.setOnClickListener { auto.toggle.performClick() }
        auto.toggle.setOnClickListener { Updater.get(this).autoInstall = auto.toggle.isChecked }
        val release = row(getString(R.string.settings_release_page), getString(R.string.settings_release_page_detail)) { openReleasePage() }
        release.view.visibility = View.GONE
        releaseRow = release

        val signOut = row(getString(R.string.settings_sign_out), null) { confirmSignOut() }
        signOut.title.setTextColor(getColor(R.color.error))
    }

    // ---- Notifications ("Notifications" in docs/design/android-app.md) ----

    override fun onStart() {
        super.onStart()
        NotificationService.listener = { showConnectionState() }
        if (notifyBox != null) buildNotifications()
        if (skipBox != null) buildSkipAds()
        if (ballBox != null) buildFloatBall()
        if (vpnBox != null) buildVpn()
    }

    override fun onStop() {
        NotificationService.listener = null
        super.onStop()
    }

    private fun stateText(): String {
        val name = engine?.name ?: getString(R.string.app_name)
        if (!store.notificationsEnabled) return getString(R.string.settings_notify_state_off)
        if (store.notifyNeedsSignIn) return getString(R.string.settings_notify_state_sign_in)
        store.mainEngineOnly?.let { return getString(R.string.settings_notify_state_main_only, it) }
        return when (NotificationService.state) {
            NotifyConnection.CONNECTED -> getString(R.string.settings_notify_state_connected)
            NotifyConnection.UNREACHABLE -> getString(R.string.settings_notify_state_unreachable, name)
            NotifyConnection.ENGINE_TOO_OLD -> getString(R.string.settings_notify_state_too_old, name)
            NotifyConnection.MAIN_ENGINE_ONLY -> getString(R.string.settings_notify_state_main_only, store.mainEngineOnly ?: name)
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

            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!power.isIgnoringBatteryOptimizations(packageName)) {
                row(getString(R.string.settings_notify_background), getString(R.string.settings_notify_background_detail)) { askToIgnoreBatteryLimits() }
            }
            if (OemHint.needed(Build.MANUFACTURER)) {
                row(getString(R.string.settings_notify_oem), getString(R.string.settings_notify_oem_detail)) { openAppDetails() }
                // These makers keep sound, vibration, floating and lock-screen notifications as per-app switches the app cannot read or turn on.
                val sound = row(getString(R.string.settings_quiet_oem), getString(R.string.settings_quiet_oem_detail)) { openNotificationSettings() }
                sound.action.visibility = View.VISIBLE
                sound.action.setText(R.string.settings_notify_open)
                sound.action.setOnClickListener { openNotificationSettings() }
            }
            row(getString(R.string.settings_notify_test), getString(R.string.settings_notify_test_detail)) { sendTest() }
            showQuietReasons()
            // Strong alerts ring like an incoming call ("Calls (strong alerts)" in docs/design/android-calls.md).
            if (Calls.needsFullScreenGrant(Build.VERSION.SDK_INT, Notifier(this).canUseFullScreen())) {
                val grant = row(getString(R.string.settings_call_fullscreen), getString(R.string.settings_call_fullscreen_detail)) { openFullScreenSettings() }
                grant.action.visibility = View.VISIBLE
                grant.action.setText(R.string.settings_notify_open)
                grant.action.setOnClickListener { openFullScreenSettings() }
            }
            row(getString(R.string.settings_call_test), getString(R.string.settings_call_test_detail)) { testCall() }
            showCallQuietReasons()
            row(getString(R.string.settings_call_oem), getString(R.string.settings_call_oem_detail)) { openAppDetails() }
        } finally {
            parent = null
        }
    }

    // ---- Why the phone stays quiet ("Why the phone stays quiet" in docs/design/android-calls.md) ----

    /** True once "Send a test notification" was answered: then the section also says when Android reports nothing. */
    private var testSent = false

    /** Under "Send a test notification": one row per reason notices may stay quiet, most important first, each with "Open" to the page that fixes it. */
    private fun showQuietReasons() {
        Notifier(this).createChannels()
        val reasons = QuietReasons.forNotices(QuietCheck.read(this))
        if (reasons.isEmpty()) {
            if (testSent) row(getString(R.string.settings_quiet_none), getString(R.string.settings_quiet_none_detail)) { openNotificationSettings() }
            return
        }
        for (reason in reasons) quietRow(reason, call = false)
    }

    /** Under "Test call": why a call will not ring or vibrate (blocked notifications are already said under the test notification). */
    private fun showCallQuietReasons() {
        for (reason in callQuietReasons().filter { it.kind != QuietKind.APP_BLOCKED }) quietRow(reason, call = true)
    }

    private fun callQuietReasons() = QuietReasons.forCalls(QuietCheck.read(this))

    private fun quietRow(reason: QuietReason, call: Boolean) {
        val (title, detail) = quietText(reason, call)
        val open = { openFirst(QuietCheck.intentsFor(this, reason)) }
        val item = row(title, detail, open)
        if (reason.kind != QuietKind.RINGER_VIBRATE) item.title.setTextColor(getColor(R.color.error))
        item.action.visibility = View.VISIBLE
        item.action.setText(R.string.settings_notify_open)
        item.action.setOnClickListener { open() }
    }

    private fun quietText(reason: QuietReason, call: Boolean): Pair<String, String> {
        val names = channelNames(reason.channels)
        return when (reason.kind) {
            QuietKind.APP_BLOCKED -> getString(R.string.settings_notify_blocked) to getString(R.string.settings_notify_blocked_detail)
            QuietKind.CHANNEL_BLOCKED -> getString(R.string.settings_quiet_channel_blocked, names) to getString(R.string.settings_quiet_channel_blocked_detail)
            QuietKind.CHANNEL_LOW -> getString(R.string.settings_quiet_channel_low, names) to getString(R.string.settings_quiet_channel_low_detail)
            QuietKind.CHANNEL_NO_SOUND -> getString(R.string.settings_quiet_channel_no_sound, names) to getString(R.string.settings_quiet_channel_no_sound_detail)
            QuietKind.DO_NOT_DISTURB ->
                if (call) getString(R.string.settings_quiet_call_dnd) to getString(R.string.settings_quiet_call_dnd_detail)
                else getString(R.string.settings_quiet_dnd) to getString(R.string.settings_quiet_dnd_detail)
            QuietKind.RINGER_SILENT ->
                if (call) getString(R.string.settings_quiet_call_silent) to getString(R.string.settings_quiet_call_silent_detail)
                else getString(R.string.settings_quiet_silent) to getString(R.string.settings_quiet_silent_detail)
            QuietKind.RINGER_VIBRATE ->
                if (call) getString(R.string.settings_quiet_call_vibrate) to getString(R.string.settings_quiet_call_vibrate_detail)
                else getString(R.string.settings_quiet_vibrate) to getString(R.string.settings_quiet_vibrate_detail)
            QuietKind.VOLUME_OFF -> getString(R.string.settings_quiet_volume) to getString(R.string.settings_quiet_volume_detail)
            QuietKind.RING_VOLUME_OFF -> getString(R.string.settings_quiet_call_volume) to getString(R.string.settings_quiet_call_volume_detail)
        }
    }

    /** “Messages”, “Messages” and “Needs you”, “Messages”, “Needs you” and “Updates”. */
    private fun channelNames(channels: List<NoticeChannel>): String {
        val names = channels.map {
            getString(
                R.string.settings_quiet_channel_name,
                getString(
                    when (it) {
                        NoticeChannel.NEEDS_YOU -> R.string.notify_channel_needs_you
                        NoticeChannel.UPDATES -> R.string.notify_channel_updates
                        NoticeChannel.MESSAGES -> R.string.notify_channel_messages
                        NoticeChannel.CALLS -> R.string.notify_channel_calls
                    },
                ),
            )
        }
        if (names.size <= 1) return names.firstOrNull() ?: ""
        return getString(R.string.settings_quiet_and, names.dropLast(1).joinToString(", "), names.last())
    }

    /** Opens the first of [intents] that the phone has (a maker may lack a page). */
    private fun openFirst(intents: List<Intent>) {
        for (intent in intents) {
            try {
                startActivity(intent)
                return
            } catch (e: android.content.ActivityNotFoundException) {
                // Try the next page.
            } catch (e: SecurityException) {
                // A page the phone does not let apps open: try the next one.
            }
        }
        Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
    }

    // ---- VPN ("The VPN screen" in docs/design/android-vpn.md) ----

    private fun buildVpn() {
        val box = vpnBox ?: return
        box.removeAllViews()
        parent = box
        try {
            section(R.string.vpn_section)
            val state = if (!MihomoVpnService.core(this).isFile) getString(R.string.vpn_not_available) else getString(
                when (VpnRuntime.status) {
                    VpnRuntime.Status.ON -> R.string.vpn_tile_on
                    VpnRuntime.Status.STARTING -> R.string.vpn_state_starting
                    VpnRuntime.Status.STOPPING -> R.string.vpn_state_stopping
                    VpnRuntime.Status.OFF -> R.string.vpn_tile_off
                },
            )
            val open = { startActivity(Intent(this, VpnActivity::class.java).putExtra(VpnActivity.EXTRA_BASE, connectedUrl ?: engine?.primaryUrl)) }
            val vpn = row(getString(R.string.vpn_title), state, open)
            vpn.action.visibility = View.VISIBLE
            vpn.action.setText(R.string.settings_open)
            vpn.action.setOnClickListener { open() }
            row(getString(R.string.vpn_open_source), getString(R.string.vpn_open_source_detail)) { startActivity(Intent(this, OpenSourceActivity::class.java)) }
        } finally {
            parent = null
        }
    }

    // ---- Skip splash ads and pop-ups ("Skipping splash ads and pop-ups" in docs/design/android-app.md) ----

    private fun skipServiceOn(): Boolean {
        val manager = getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return false
        return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).any {
            val service = it.resolveInfo.serviceInfo
            service.packageName == packageName && service.name == SkipAdService::class.java.name
        }
    }

    private fun appLabel(name: String): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(name, 0)).toString()
    } catch (e: PackageManager.NameNotFoundException) {
        name
    }

    private fun buildSkipAds() {
        val box = skipBox ?: return
        box.removeAllViews()
        parent = box
        try {
            section(R.string.settings_skip_ads)
            row(getString(R.string.settings_skip_intro), null)
            val on = skipServiceOn()
            val state = row(getString(R.string.settings_skip_state), getString(if (on) R.string.settings_skip_state_on else R.string.settings_skip_state_off)) { openAccessibilitySettings() }
            state.action.visibility = View.VISIBLE
            state.action.setText(R.string.settings_skip_open)
            state.action.setOnClickListener { openAccessibilitySettings() }
            if (!on && Build.VERSION.SDK_INT >= 33) {
                val hint = row(getString(R.string.settings_skip_restricted), getString(R.string.settings_skip_restricted_detail)) { openAppDetails() }
                hint.action.visibility = View.VISIBLE
                hint.action.setText(R.string.settings_skip_restricted_open)
                hint.action.setOnClickListener { openAppDetails() }
            }
            val manage = row(getString(R.string.settings_skip_rules), getString(R.string.settings_skip_rules_detail)) { manageRules() }
            manage.action.visibility = View.VISIBLE
            manage.action.setText(R.string.settings_skip_rules_manage)
            manage.action.setOnClickListener { manageRules() }

            val stats = SkipAdStats(PrefsStore(this, SkipAdFiles.PREFS)).snapshot()
            row(getString(R.string.settings_skip_counts), getString(R.string.settings_skip_counts_value, stats.ads, stats.popups))
            if (stats.apps.isEmpty()) {
                row(getString(R.string.settings_skip_none), null)
            } else {
                val rules = SkipRulesFile(this).read()
                for (app in stats.apps) {
                    val label = appLabel(app.packageName)
                    val lastText = DateUtils.formatDateTime(this, app.lastMs, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH)
                    val item = row(label, getString(R.string.settings_skip_app_detail, app.ads, app.popups, lastText))
                    // The switch is the shared list of apps where skipping is off (kept by the engine); it is on while the app is not in that list.
                    item.toggle.visibility = View.VISIBLE
                    item.toggle.contentDescription = getString(R.string.settings_skip_app_switch, label)
                    item.toggle.isChecked = app.packageName !in rules.offApps
                    item.view.setOnClickListener { item.toggle.performClick() }
                    item.toggle.setOnClickListener { setSkipInApp(app.packageName, item.toggle) }
                }
                val reset = row(getString(R.string.settings_skip_reset), getString(R.string.settings_skip_reset_detail)) { confirmResetSkips() }
                reset.title.setTextColor(getColor(R.color.error))
            }
        } finally {
            parent = null
        }
    }

    private fun openAccessibilitySettings() = startSettings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))

    // ---- Floating ball (docs/design/android-floating-ball.md) ----

    /** Whether an accessibility service of this app is turned on in Android's settings. */
    private fun accessibilityServiceOn(name: String): Boolean {
        val manager = getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return false
        return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).any {
            val service = it.resolveInfo.serviceInfo
            service.packageName == packageName && service.name == name
        }
    }

    private fun buildFloatBall() {
        val box = ballBox ?: return
        box.removeAllViews()
        parent = box
        try {
            section(R.string.settings_float_ball)
            row(getString(R.string.settings_float_ball_intro), null)
            val on = accessibilityServiceOn(FloatBallService::class.java.name)
            val state = row(getString(R.string.settings_skip_state), getString(if (on) R.string.settings_skip_state_on else R.string.settings_skip_state_off)) { openAccessibilitySettings() }
            state.action.visibility = View.VISIBLE
            state.action.setText(R.string.settings_skip_open)
            state.action.setOnClickListener { openAccessibilitySettings() }
            // Android 13 and later grey the switch out for an app from outside a store: the same hint as for skipping ads.
            if (!on && Build.VERSION.SDK_INT >= 33) {
                val hint = row(getString(R.string.settings_skip_restricted), getString(R.string.settings_skip_restricted_detail)) { openAppDetails() }
                hint.action.visibility = View.VISIBLE
                hint.action.setText(R.string.settings_skip_restricted_open)
                hint.action.setOnClickListener { openAppDetails() }
            }
            val settings = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
            val show = row(getString(R.string.settings_float_ball_show), getString(R.string.settings_float_ball_show_detail))
            show.toggle.visibility = View.VISIBLE
            show.toggle.contentDescription = getString(R.string.settings_float_ball_show)
            show.toggle.isChecked = settings.show
            show.view.setOnClickListener { show.toggle.performClick() }
            show.toggle.setOnClickListener {
                settings.show = show.toggle.isChecked
                FloatBallHub.settingsChanged()
            }
            // How each form works, with its icon (the ball's own drawables).
            for ((icon, title, detail) in listOf(
                Triple(R.drawable.ic_ball_normal, R.string.settings_float_ball_normal, R.string.settings_float_ball_normal_detail),
                Triple(R.drawable.ic_ball_wheel, R.string.settings_float_ball_wheel, R.string.settings_float_ball_wheel_detail),
                Triple(R.drawable.ic_ball_mouse, R.string.settings_float_ball_mouse, R.string.settings_float_ball_mouse_detail),
            )) {
                val item = row(getString(title), getString(detail))
                val drawable = androidx.core.content.ContextCompat.getDrawable(this, icon)?.mutate()
                drawable?.setTint(getColor(R.color.on_surface_medium))
                item.title.setCompoundDrawablesRelativeWithIntrinsicBounds(drawable, null, null, null)
                item.title.compoundDrawablePadding = (16 * resources.displayMetrics.density).toInt()
            }
        } finally {
            parent = null
        }
    }

    private fun manageRules() {
        setResult(RESULT_MANAGE_RULES)
        finish()
    }

    // The per-app switch changes the shared list on the engine; the copy on the phone follows once the engine took it.
    private fun setSkipInApp(name: String, toggle: SwitchMaterial) {
        val base = connectedUrl ?: store.notifyBase ?: engine?.primaryUrl
        val skipHere = toggle.isChecked
        if (base == null) {
            toggle.isChecked = !skipHere
            Toast.makeText(this, R.string.settings_skip_app_failed, Toast.LENGTH_LONG).show()
            return
        }
        SkipRulesSync.setOffApp(base, name, off = !skipHere) { taken ->
            if (isFinishing || isDestroyed) return@setOffApp
            if (taken) {
                SkipRulesSync.fetch(this, base, force = true)
            } else {
                toggle.isChecked = !skipHere
                Toast.makeText(this, R.string.settings_skip_app_failed, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun confirmResetSkips() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.settings_skip_reset_title)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.settings_skip_reset_confirm) { _, _ ->
                SkipAdStats(PrefsStore(this, SkipAdFiles.PREFS)).reset()
                buildSkipAds()
            }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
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

    @android.annotation.SuppressLint("InlinedApi")
    private fun openFullScreenSettings() {
        startSettings(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
    }

    /** Rings this phone with a local test call: no engine is asked (the engine's own test call is the button of the page). */
    private fun testCall() {
        val notifier = Notifier(this)
        if (!notifier.allowed()) {
            Toast.makeText(this, R.string.settings_notify_blocked, Toast.LENGTH_SHORT).show()
            return
        }
        notifier.createChannels()
        val notice = Notice(
            0, java.time.Instant.now().toString(), "test", getString(R.string.settings_call_test_title), getString(R.string.settings_call_test_text),
            null, null, null, null, false, Notices.MODE_CALL,
        )
        CallRinger.ring(this, notice, store.engine?.urls ?: emptyList())
        // Say at once when the phone will stay quiet (the same rule the ringing follows), most important reason first.
        callQuietReasons().firstOrNull()?.let { Toast.makeText(this, quietText(it, call = true).first, Toast.LENGTH_LONG).show() }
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
                // Read Android's state again, so the rows under the test say why the phone may stay quiet (or that Android reports nothing).
                testSent = true
                buildNotifications()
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

    /** Asks the engine for its version and for the app it offers, and shows the state in the "Check for updates" row. */
    private fun checkVersions() {
        val base = connectedUrl ?: engine?.primaryUrl
        if (base == null) {
            showCheck(UpdateCheck(UpdateCheckState.UNREACHABLE))
            return
        }
        working = true
        showProgress(getString(R.string.settings_checking))
        val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val found = Urls.healthUrl(base)?.let { Live.get(it, cookie, agent) }?.takeIf { it.status == 200 }?.let {
                (runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *>)?.get("app_version") as? String
            }
            Live.post {
                if (isFinishing || isDestroyed) return@post
                if (found != null) {
                    engineVersion = found
                    versionSubtitle?.text = getString(R.string.settings_version_value_engine, BuildConfig.VERSION_NAME, found)
                }
                Updater.get(this).inspect(base, engineVersion) { result -> if (!isFinishing && !isDestroyed) showCheck(result) }
            }
        }
    }

    private fun showProgress(text: String) {
        val row = checkRow ?: return
        row.progress.visibility = View.VISIBLE
        row.subtitle.visibility = View.VISIBLE
        row.subtitle.text = text
        row.title.setTextColor(getColor(R.color.on_surface_medium))
    }

    /** The row after a check: its title and next step by state, the result on its second line, and the release page row when the engine gave one. */
    private fun showCheck(result: UpdateCheck) {
        working = false
        val row = checkRow ?: return
        val version = result.version.orEmpty()
        val (action, title, detail) = when (result.state) {
            UpdateCheckState.AVAILABLE -> Triple(CheckAction.UPDATE, getString(R.string.settings_update, version), getString(R.string.settings_check_available, version))
            UpdateCheckState.DOWNLOADED -> Triple(
                CheckAction.INSTALL, getString(R.string.settings_update_install_now),
                getString(R.string.settings_check_downloaded, version) + (Updater.get(this).lastError?.let { "\n" + getString(R.string.settings_update_detail_error, it) } ?: ""),
            )
            UpdateCheckState.UP_TO_DATE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_up_to_date, version))
            UpdateCheckState.ENGINE_OLDER -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_engine_older, version))
            UpdateCheckState.FETCHING -> Triple(
                CheckAction.CHECK, getString(R.string.settings_check),
                if (result.version != null) getString(R.string.settings_check_fetching, version) else getString(R.string.settings_check_fetching_plain),
            )
            UpdateCheckState.FETCH_ERROR -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_fetch_error, result.code.orEmpty()))
            UpdateCheckState.UNREACHABLE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_unreachable))
            UpdateCheckState.NO_APP -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_no_app))
            UpdateCheckState.NOT_INSTALLABLE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_not_installable, version))
            UpdateCheckState.MAIN_ENGINE_ONLY -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_main_only, version))
        }
        checkAction = action
        checkVersion = result.version
        row.title.text = title
        row.title.setTextColor(getColor(if (action == CheckAction.CHECK) R.color.on_surface else R.color.primary))
        row.progress.visibility = View.GONE
        row.subtitle.visibility = View.VISIBLE
        row.subtitle.text = detail
        releaseUrl = result.releaseUrl
        releaseRow?.view?.visibility = if (result.releaseUrl != null) View.VISIBLE else View.GONE
    }

    // The check row: a tap checks again, downloads the update ("Update to X") or installs the downloaded one ("Install now"). Android's
    // installer asks when it has to.
    private fun onCheckRow() {
        if (working) return
        when (checkAction) {
            CheckAction.CHECK -> checkVersions()
            CheckAction.UPDATE -> startUpdate()
            CheckAction.INSTALL -> installNow()
        }
    }

    private fun installNow() {
        if (Updater.get(this).install(byPerson = true)) {
            Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
        } else {
            checkVersions()
        }
    }

    private fun startUpdate() {
        val base = connectedUrl ?: engine?.primaryUrl ?: return
        val updater = Updater.get(this)
        if (updater.ready != null) {
            installNow()
            return
        }
        working = true
        showProgress(getString(R.string.settings_update_downloading, checkVersion.orEmpty()))
        updater.check(base, force = true) { version ->
            if (isFinishing || isDestroyed) return@check
            if (version != null && updater.install(byPerson = true)) {
                working = false
                checkRow?.progress?.visibility = View.GONE
                checkRow?.title?.text = getString(R.string.settings_update_install_now)
                checkRow?.title?.setTextColor(getColor(R.color.primary))
                checkRow?.subtitle?.text = getString(R.string.settings_update_install)
                checkAction = CheckAction.INSTALL
                Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
            } else {
                showCheck(UpdateCheck(UpdateCheckState.AVAILABLE, checkVersion, releaseUrl = releaseUrl))
                checkRow?.subtitle?.text = getString(R.string.settings_update_failed)
            }
        }
    }

    /** Opens the GitHub Release of the engine's version in the browser (the last resort when the engine cannot offer the app). */
    private fun openReleasePage() {
        val url = AppUpdate.releaseUrl(mapOf("release_url" to releaseUrl)) ?: return
        startSettings(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
    }
}
