package local.tagent.android

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import local.tagent.android.browser.BrowserComponent
import local.tagent.android.keyboard.KeyboardSettingsActivity
import androidx.activity.result.contract.ActivityResultContracts
import local.tagent.android.core.AppSettings
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.MusicRowState
import local.tagent.android.core.MusicSettings
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.NotifyState
import local.tagent.android.core.ScreenPart
import local.tagent.android.core.SettingsItem
import local.tagent.android.core.SettingsState
import local.tagent.android.core.SummaryKey
import local.tagent.android.core.VpnState

/**
 * App settings, the first level ("The settings tree" in docs/design/android-app-settings.md): one row per item, with its icon, its title and one line that says its
 * state now (core/AppSettings.kt), in this order: VPN (which holds the private network too), Skip ads, Floating ball, Browser, Music, Notifications, Account and security, Service settings, About. Each row opens
 * its own screen; "Service settings" closes App settings and opens the page's own Settings in the web view (MainActivity). The page's Settings button and the
 * Not reachable view open this screen. The lines are read again each time the screen comes back ([onResume]).
 */
class SettingsActivity : SettingsScreen() {
    companion object {
        const val EXTRA_ENGINE = SettingsScreen.EXTRA_ENGINE
        const val EXTRA_CONNECTED = SettingsScreen.EXTRA_CONNECTED

        /** A screen to open at once on top of this one (a [SettingsItem] name): the permanent notification's "Turn off" opens Notifications. */
        const val EXTRA_OPEN = "local.tagent.android.SETTINGS_OPEN"

        /** With [EXTRA_OPEN]: the part of that screen to show (a [ScreenPart] name). */
        const val EXTRA_PART = "local.tagent.android.SETTINGS_PART"

        /** With [EXTRA_OPEN]: the screen was asked for by the page (an Android-only app of All apps); App settings closes when that screen does, so Back returns to the page. */
        const val EXTRA_DIRECT = "local.tagent.android.SETTINGS_DIRECT"
        const val RESULT_CONNECT_ANOTHER = RESULT_FIRST_USER + 1
        const val RESULT_SIGNED_OUT = RESULT_FIRST_USER + 2
        // RESULT_FIRST_USER + 3 was "Open" on a linked engine; + 4 was "Manage rules" (the rules are edited in Skip ads now).
        /** "Service settings": MainActivity opens the page's own Settings. */
        const val RESULT_SERVICE_SETTINGS = RESULT_FIRST_USER + 5
    }

    override val screenTitle = R.string.settings_title

    /** The library was asked for once in this screen (for the number of songs on the Music line). */
    private var musicAsked = false

    // Account and security answers with Connect to another T-Agent or Sign out: passed on to MainActivity, which owns the web view.
    private val below = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_CONNECT_ANOTHER || result.resultCode == RESULT_SIGNED_OUT) {
            setResult(result.resultCode)
            finish()
        }
    }

    /** The screen on top was asked for by the page ([EXTRA_DIRECT]), and this screen has been covered by it once. */
    private var direct = false
    private var covered = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            AppSettings.itemNamed(intent.getStringExtra(EXTRA_OPEN))?.let {
                direct = intent.getBooleanExtra(EXTRA_DIRECT, false)
                open(it, ScreenPart.entries.firstOrNull { part -> part.name == intent.getStringExtra(EXTRA_PART) })
            }
        }
    }

    override fun onPause() {
        super.onPause()
        if (direct) covered = true
    }

    override fun onResume() {
        super.onResume()
        if (direct && covered) {
            finish()
            return
        }
        build()
    }

    private fun build() {
        list.removeAllViews()
        val state = readState()
        for (item in AppSettings.ITEMS) {
            // The one switch of this level: what the left screen edge does in the app's main page (docs/design/android-edge-drawer.md).
            if (item == SettingsItem.SERVICE) {
                val edge = switchRow(getString(R.string.settings_edge_drawer), getString(R.string.settings_edge_drawer_detail), store.edgeDrawer) { toggle -> store.edgeDrawer = toggle.isChecked }
                withIcon(edge, R.drawable.ic_settings_edge)
                val agents = switchRow(getString(R.string.settings_agent_changes), getString(R.string.settings_agent_changes_detail), store.agentChanges) { toggle -> store.agentChanges = toggle.isChecked }
                withIcon(agents, R.drawable.ic_settings_service)
            }
            val (title, icon) = when (item) {
                SettingsItem.VPN -> R.string.settings_vpn to R.drawable.ic_vpn_tile
                SettingsItem.SKIP_ADS -> R.string.settings_skip_ads to R.drawable.ic_settings_skip
                SettingsItem.FLOAT_BALL -> R.string.settings_float_ball to R.drawable.ic_ball_normal
                SettingsItem.REMOTE_ADB -> R.string.settings_remote_adb to R.drawable.ic_settings_remote_adb
                SettingsItem.BLUETOOTH_BATTERY -> R.string.bt_battery_title to R.drawable.ic_settings_bluetooth_battery
                SettingsItem.CLIPBOARD -> R.string.settings_clipboard to R.drawable.ic_clipboard
                SettingsItem.KEYBOARD -> R.string.settings_keyboard to R.drawable.ic_settings_keyboard
                SettingsItem.BROWSER -> R.string.settings_browser to R.drawable.ic_settings_browser
                SettingsItem.MUSIC -> R.string.settings_music to R.drawable.ic_music_note
                SettingsItem.NOTIFICATIONS -> R.string.settings_notifications to R.drawable.ic_settings_notifications
                SettingsItem.ACCOUNT -> R.string.settings_account to R.drawable.ic_settings_account
                SettingsItem.SERVICE -> R.string.settings_service to R.drawable.ic_settings_service
                SettingsItem.ABOUT -> R.string.settings_about to R.drawable.ic_settings_about
            }
            val summary = AppSettings.summary(item, state)
            val line = summaryText(summary.key, summary.args)
            val also = summary.also?.let { getString(R.string.settings_line_also, line, summaryText(it, emptyList())) }
            withIcon(row(getString(title), also ?: line) { open(item) }, icon)
        }
    }

    private fun open(item: SettingsItem, part: ScreenPart? = null) {
        when (item) {
            SettingsItem.VPN -> startActivity(
                Intent(this, VpnActivity::class.java).putExtra(VpnActivity.EXTRA_BASE, engineBase()).putExtra(VpnActivity.EXTRA_MESH, part == ScreenPart.PRIVATE_NETWORK),
            )
            SettingsItem.SKIP_ADS -> startActivity(forward(SkipAdsActivity::class.java))
            SettingsItem.FLOAT_BALL -> startActivity(forward(FloatBallActivity::class.java))
            SettingsItem.REMOTE_ADB -> startActivity(forward(AdbActivity::class.java))
            SettingsItem.BLUETOOTH_BATTERY -> startActivity(forward(BluetoothBatteryActivity::class.java))
            SettingsItem.CLIPBOARD -> startActivity(forward(ClipboardActivity::class.java))
            SettingsItem.KEYBOARD -> startActivity(Intent(this, KeyboardSettingsActivity::class.java))
            SettingsItem.BROWSER -> startActivity(forward(BrowserSettingsActivity::class.java))
            SettingsItem.MUSIC -> {
                // The person is past the main screen's lock: T-Music's screens do not ask again ("Entry points" in docs/design/android-music.md).
                MusicLock.markUnlocked()
                startActivity(Intent(this, MusicActivity::class.java))
            }
            SettingsItem.NOTIFICATIONS -> startActivity(forward(NotificationsActivity::class.java))
            SettingsItem.ACCOUNT -> below.launch(forward(AccountActivity::class.java))
            SettingsItem.ABOUT -> startActivity(forward(AboutActivity::class.java))
            SettingsItem.SERVICE -> {
                setResult(RESULT_SERVICE_SETTINGS)
                finish()
            }
        }
    }

    // ---- The state each line tells ----

    private fun readState(): SettingsState {
        val vpn = when {
            !MihomoVpnService.core(this).isFile -> VpnState.NOT_AVAILABLE
            else -> when (VpnRuntime.status) {
                VpnRuntime.Status.ON -> VpnState.ON
                VpnRuntime.Status.STARTING -> VpnState.STARTING
                VpnRuntime.Status.STOPPING -> VpnState.STOPPING
                VpnRuntime.Status.OFF -> VpnState.OFF
            }
        }
        val name = engine?.name ?: getString(R.string.app_name)
        val notify = when {
            !store.notificationsEnabled -> NotifyState.OFF
            store.notifyNeedsSignIn -> NotifyState.SIGN_IN
            store.mainEngineOnly != null -> NotifyState.MAIN_ONLY
            !Notifier(this).allowed() -> NotifyState.BLOCKED
            else -> when (NotificationService.state) {
                NotifyConnection.CONNECTED -> NotifyState.CONNECTED
                NotifyConnection.UNREACHABLE -> NotifyState.UNREACHABLE
                NotifyConnection.ENGINE_TOO_OLD -> NotifyState.TOO_OLD
                NotifyConnection.MAIN_ENGINE_ONLY -> NotifyState.MAIN_ONLY
                NotifyConnection.OFF, NotifyConnection.CONNECTING -> NotifyState.CONNECTING
            }
        }
        val ball = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
        val playing = MusicService.playback?.takeIf { it.isPlaying }?.currentSong
        val songs = MusicLibrarySource.songs
        val music = when {
            playing != null -> MusicRowState.PLAYING
            !MusicPermission.granted(this) -> MusicRowState.NOT_ALLOWED
            else -> MusicRowState.SONGS
        }
        // The number of songs is known once the library was read in this process; else it is read once and the line is drawn again.
        if (music == MusicRowState.SONGS && songs == null && !musicAsked) {
            musicAsked = true
            MusicLibrarySource.refresh(this) { if (!isFinishing && !isDestroyed) build() }
        }
        val showShort = MusicSettings(PrefsStore(this, MusicSettings.PREFS)).showShort
        return SettingsState(
            vpn = vpn,
            vpnHasProfile = VpnStore(this).hasProfile,
            skipServiceOn = accessibilityServiceOn(SkipAdService::class.java.name),
            skipRules = SkipRulesFile(this).read().rules.size,
            ballServiceOn = accessibilityServiceOn(FloatBallService::class.java.name),
            ballShown = ball.show,
            notify = notify,
            notifyName = if (notify == NotifyState.MAIN_ONLY) Words.mainEngine(this, store.mainEngineOnly ?: name) else name,
            engineName = engine?.name,
            lockAvailable = AppLock.isAvailable(this),
            lockOn = store.lockEnabled,
            version = BuildConfig.VERSION_NAME,
            updateReady = Updater.get(this).ready,
            adbOn = AdbRuntime.wanted(this),
            adbDebuggingFound = AdbRuntime.ports.connect != null,
            meshUp = MeshRuntime.up,
            meshRegistered = MeshStore(this).registration != null,
            clipboardOn = ClipboardSync.enabled(this),
            clipboardShare = ClipboardSync.shares(this),
            music = music,
            keyboardOn = getSystemService(InputMethodManager::class.java).enabledInputMethodList.any { it.packageName == packageName },
            keyboardChosen = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.startsWith("$packageName/") == true,
            browserSupported = BrowserComponent.supported,
            browserOn = BrowserComponent.isOn(this),
            browserDefault = BrowserComponent.isDefault(this),
            musicDetail = playing?.title ?: songs?.let { MusicLibrary.filter(it, showShort).size.toString() }.orEmpty(),
        )
    }

    private fun summaryText(key: SummaryKey, args: List<String>): String {
        val arg = { index: Int -> args.getOrElse(index) { "" } }
        return when (key) {
            SummaryKey.VPN_NOT_AVAILABLE -> getString(R.string.vpn_not_available)
            SummaryKey.VPN_OFF -> getString(R.string.vpn_tile_off)
            SummaryKey.VPN_OFF_NO_PROFILE -> getString(R.string.settings_vpn_line_no_profile)
            SummaryKey.VPN_STARTING -> getString(R.string.vpn_state_starting)
            SummaryKey.VPN_ON -> getString(R.string.vpn_tile_on)
            SummaryKey.VPN_STOPPING -> getString(R.string.vpn_state_stopping)
            SummaryKey.SKIP_ON -> getString(R.string.settings_skip_state_on)
            SummaryKey.SKIP_ON_RULES -> getString(R.string.settings_skip_line_rules, arg(0))
            SummaryKey.SKIP_OFF -> getString(R.string.settings_skip_state_off)
            SummaryKey.CLIPBOARD_APP_OFF -> getString(R.string.settings_clipboard_app_off)
            SummaryKey.CLIPBOARD_PAUSED -> getString(R.string.settings_clipboard_paused)
            SummaryKey.CLIPBOARD_ON -> getString(R.string.settings_clipboard_on)
            SummaryKey.KEYBOARD_OFF -> getString(R.string.settings_keyboard_off)
            SummaryKey.KEYBOARD_ON -> getString(R.string.settings_keyboard_on)
            SummaryKey.KEYBOARD_CHOSEN -> getString(R.string.settings_keyboard_chosen)
            SummaryKey.BROWSER_OFF -> getString(R.string.settings_browser_off)
            SummaryKey.BROWSER_ON -> getString(R.string.settings_browser_on)
            SummaryKey.BROWSER_DEFAULT -> getString(R.string.settings_browser_default)
            SummaryKey.BROWSER_UNSUPPORTED -> getString(R.string.settings_browser_unsupported)
            SummaryKey.BALL_SHOWN -> getString(R.string.settings_ball_line_shown)
            SummaryKey.BALL_HIDDEN -> getString(R.string.settings_ball_line_hidden)
            SummaryKey.BALL_OFF -> getString(R.string.settings_skip_state_off)
            SummaryKey.ADB_OFF -> getString(R.string.adb_line_off)
            SummaryKey.ADB_WAITING -> getString(R.string.adb_line_waiting)
            SummaryKey.ADB_ON -> getString(R.string.adb_line_on)
            SummaryKey.BT_BATTERY_OFF -> getString(R.string.bt_battery_line_off)
            SummaryKey.BT_BATTERY_NOT_ALLOWED -> getString(R.string.bt_battery_line_not_allowed)
            SummaryKey.BT_BATTERY_ON -> getString(R.string.bt_battery_line_on, args[0].toInt())
            SummaryKey.MESH_ON -> getString(R.string.settings_vpn_line_mesh_on)
            SummaryKey.MUSIC_NOT_ALLOWED -> getString(R.string.settings_music_not_allowed)
            SummaryKey.MUSIC_SONGS -> arg(0).toIntOrNull()?.let { resources.getQuantityString(R.plurals.music_songs, it, it) } ?: getString(R.string.settings_music_line)
            SummaryKey.MUSIC_PLAYING -> getString(R.string.settings_music_playing, arg(0))
            SummaryKey.NOTIFY_OFF -> getString(R.string.settings_notify_state_off)
            SummaryKey.NOTIFY_BLOCKED -> getString(R.string.settings_notify_blocked)
            SummaryKey.NOTIFY_SIGN_IN -> getString(R.string.settings_notify_state_sign_in)
            SummaryKey.NOTIFY_MAIN_ONLY -> getString(R.string.settings_notify_state_main_only, arg(0))
            SummaryKey.NOTIFY_CONNECTED -> getString(R.string.settings_notify_state_connected)
            SummaryKey.NOTIFY_CONNECTING -> getString(R.string.settings_notify_state_connecting)
            SummaryKey.NOTIFY_UNREACHABLE -> getString(R.string.settings_notify_state_unreachable, arg(0))
            SummaryKey.NOTIFY_TOO_OLD -> getString(R.string.settings_notify_state_too_old, arg(0))
            SummaryKey.ACCOUNT_LOCKED -> getString(R.string.settings_account_line_locked, arg(0))
            SummaryKey.ACCOUNT_UNLOCKED -> getString(R.string.settings_account_line, arg(0))
            SummaryKey.ACCOUNT_NONE -> getString(R.string.settings_no_engine)
            SummaryKey.SERVICE -> getString(R.string.settings_service_line)
            SummaryKey.ABOUT_VERSION -> getString(R.string.settings_about_line, arg(0))
            SummaryKey.ABOUT_READY -> getString(R.string.settings_about_line_ready, arg(0), arg(1))
        }
    }
}
