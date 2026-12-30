package local.tagent.android.core

/**
 * The first level of App settings ("The settings tree" in docs/design/android-app-settings.md): the items in their order and the one line under each, which says the
 * item's current state. Pure: the screen gathers [SettingsState] and turns each [Summary] into its string (SettingsActivity.kt).
 */
enum class SettingsItem { BROWSER, VPN, SKIP_ADS, FLOAT_BALL, REMOTE_ADB, BLUETOOTH_BATTERY, CLIPBOARD, KEYBOARD, MUSIC, NOTIFICATIONS, ACCOUNT, SERVICE, ABOUT }

/** What T-Music's row says: playing a song, the number of songs, or that the music permission is not given yet. */
enum class MusicRowState { NOT_ALLOWED, SONGS, PLAYING }

enum class VpnState { NOT_AVAILABLE, OFF, STARTING, ON, STOPPING }

/** The state of the notifications as the Notifications screen tells it (its "Connection" row). */
enum class NotifyState { OFF, BLOCKED, SIGN_IN, MAIN_ONLY, CONNECTED, CONNECTING, UNREACHABLE, TOO_OLD }

data class SettingsState(
    val vpn: VpnState,
    val vpnHasProfile: Boolean,
    val skipServiceOn: Boolean,
    /** The rules of the phone's copy (built-in rules not counted). */
    val skipRules: Int,
    val ballServiceOn: Boolean,
    val ballShown: Boolean,
    val notify: NotifyState,
    /** The engine named in the notify line (main engine, unreachable engine). */
    val notifyName: String,
    /** The saved engine, or null while the app has none. */
    val engineName: String?,
    /** Whether the phone can lock the app at all, and whether it does. */
    val lockAvailable: Boolean,
    val lockOn: Boolean,
    val version: String,
    /** The version of a downloaded update that waits to be installed, or null. */
    val updateReady: String?,
    /** Remote ADB: the switch is on, and whether Wireless debugging was found (the line says it waits for it when not). */
    val adbOn: Boolean = false,
    val adbDebuggingFound: Boolean = false,
    /** The private network: the tunnel is up, and this phone is registered (the VPN line says it too). */
    val meshUp: Boolean = false,
    val meshRegistered: Boolean = false,
    /** The shared clipboard as last heard from the engine: the app is on, and this phone's switch. */
    val clipboardOn: Boolean = false,
    val clipboardShare: Boolean = true,
    /** The keyboard (T-Input): turned on in Android's list, and the one in use. */
    val keyboardOn: Boolean = false,
    val keyboardChosen: Boolean = false,
    /** T-Agent Browser: possible on this Android version, turned on, and the default browser. */
    val browserSupported: Boolean = true,
    val browserOn: Boolean = false,
    val browserDefault: Boolean = false,
    val music: MusicRowState = MusicRowState.NOT_ALLOWED,
    /** The Bluetooth battery reminder: the switch, the permission, and the threshold in percent. */
    val batteryOn: Boolean = false,
    val batteryAllowed: Boolean = true,
    val batteryThreshold: Int = BluetoothBattery.DEFAULT_THRESHOLD,
    /** The title of the song playing ([MusicRowState.PLAYING]) or the number of songs ([MusicRowState.SONGS]). */
    val musicDetail: String = "",
)

enum class SummaryKey {
    VPN_NOT_AVAILABLE, VPN_OFF, VPN_OFF_NO_PROFILE, VPN_STARTING, VPN_ON, VPN_STOPPING,
    SKIP_ON, SKIP_ON_RULES, SKIP_OFF,
    BALL_SHOWN, BALL_HIDDEN, BALL_OFF,
    ADB_OFF, ADB_WAITING, ADB_ON,
    BT_BATTERY_OFF, BT_BATTERY_ON, BT_BATTERY_NOT_ALLOWED,
    MESH_ON,
    CLIPBOARD_APP_OFF, CLIPBOARD_PAUSED, CLIPBOARD_ON,
    KEYBOARD_OFF, KEYBOARD_ON, KEYBOARD_CHOSEN,
    BROWSER_OFF, BROWSER_ON, BROWSER_DEFAULT, BROWSER_UNSUPPORTED,
    MUSIC_NOT_ALLOWED, MUSIC_SONGS, MUSIC_PLAYING,
    NOTIFY_OFF, NOTIFY_BLOCKED, NOTIFY_SIGN_IN, NOTIFY_MAIN_ONLY, NOTIFY_CONNECTED, NOTIFY_CONNECTING, NOTIFY_UNREACHABLE, NOTIFY_TOO_OLD,
    ACCOUNT_LOCKED, ACCOUNT_UNLOCKED, ACCOUNT_NONE,
    SERVICE,
    ABOUT_VERSION, ABOUT_READY,
}

/** One line under an item: a string of the app ([key]) with its arguments, and what the line says after it ([also]), if anything. */
data class Summary(val key: SummaryKey, val args: List<String> = emptyList(), val also: SummaryKey? = null)

object AppSettings {
    /** The items of the first level, in the order of the screen. */
    val ITEMS: List<SettingsItem> = listOf(
        SettingsItem.VPN, SettingsItem.SKIP_ADS, SettingsItem.FLOAT_BALL, SettingsItem.REMOTE_ADB, SettingsItem.BLUETOOTH_BATTERY, SettingsItem.CLIPBOARD, SettingsItem.KEYBOARD, SettingsItem.BROWSER, SettingsItem.MUSIC, SettingsItem.NOTIFICATIONS, SettingsItem.ACCOUNT,
        SettingsItem.SERVICE, SettingsItem.ABOUT,
    )

    /** A sub-screen the app may open at once on top of the first level (the permanent notification's "Turn off" opens Notifications). */
    fun itemNamed(name: String?): SettingsItem? = SettingsItem.entries.firstOrNull { it.name == name && it != SettingsItem.SERVICE }

    fun summary(item: SettingsItem, state: SettingsState): Summary = when (item) {
        SettingsItem.VPN -> vpnSummary(state)
        SettingsItem.SKIP_ADS -> when {
            !state.skipServiceOn -> Summary(SummaryKey.SKIP_OFF)
            state.skipRules > 0 -> Summary(SummaryKey.SKIP_ON_RULES, listOf(state.skipRules.toString()))
            else -> Summary(SummaryKey.SKIP_ON)
        }
        SettingsItem.FLOAT_BALL -> when {
            !state.ballServiceOn -> Summary(SummaryKey.BALL_OFF)
            state.ballShown -> Summary(SummaryKey.BALL_SHOWN)
            else -> Summary(SummaryKey.BALL_HIDDEN)
        }
        SettingsItem.REMOTE_ADB -> when {
            !state.adbOn -> Summary(SummaryKey.ADB_OFF)
            state.adbDebuggingFound -> Summary(SummaryKey.ADB_ON)
            else -> Summary(SummaryKey.ADB_WAITING)
        }
        SettingsItem.BLUETOOTH_BATTERY -> when {
            !state.batteryOn -> Summary(SummaryKey.BT_BATTERY_OFF)
            !state.batteryAllowed -> Summary(SummaryKey.BT_BATTERY_NOT_ALLOWED)
            else -> Summary(SummaryKey.BT_BATTERY_ON, listOf(state.batteryThreshold.toString()))
        }
        SettingsItem.CLIPBOARD -> when {
            !state.clipboardOn -> Summary(SummaryKey.CLIPBOARD_APP_OFF)
            !state.clipboardShare -> Summary(SummaryKey.CLIPBOARD_PAUSED)
            else -> Summary(SummaryKey.CLIPBOARD_ON)
        }
        SettingsItem.KEYBOARD -> when {
            !state.keyboardOn -> Summary(SummaryKey.KEYBOARD_OFF)
            state.keyboardChosen -> Summary(SummaryKey.KEYBOARD_CHOSEN)
            else -> Summary(SummaryKey.KEYBOARD_ON)
        }
        SettingsItem.BROWSER -> when {
            !state.browserSupported -> Summary(SummaryKey.BROWSER_UNSUPPORTED)
            !state.browserOn -> Summary(SummaryKey.BROWSER_OFF)
            state.browserDefault -> Summary(SummaryKey.BROWSER_DEFAULT)
            else -> Summary(SummaryKey.BROWSER_ON)
        }
        SettingsItem.MUSIC -> when (state.music) {
            MusicRowState.NOT_ALLOWED -> Summary(SummaryKey.MUSIC_NOT_ALLOWED)
            MusicRowState.SONGS -> Summary(SummaryKey.MUSIC_SONGS, listOf(state.musicDetail))
            MusicRowState.PLAYING -> Summary(SummaryKey.MUSIC_PLAYING, listOf(state.musicDetail))
        }
        SettingsItem.NOTIFICATIONS -> when (state.notify) {
            NotifyState.OFF -> Summary(SummaryKey.NOTIFY_OFF)
            NotifyState.BLOCKED -> Summary(SummaryKey.NOTIFY_BLOCKED)
            NotifyState.SIGN_IN -> Summary(SummaryKey.NOTIFY_SIGN_IN)
            NotifyState.MAIN_ONLY -> Summary(SummaryKey.NOTIFY_MAIN_ONLY, listOf(state.notifyName))
            NotifyState.CONNECTED -> Summary(SummaryKey.NOTIFY_CONNECTED)
            NotifyState.CONNECTING -> Summary(SummaryKey.NOTIFY_CONNECTING)
            NotifyState.UNREACHABLE -> Summary(SummaryKey.NOTIFY_UNREACHABLE, listOf(state.notifyName))
            NotifyState.TOO_OLD -> Summary(SummaryKey.NOTIFY_TOO_OLD, listOf(state.notifyName))
        }
        SettingsItem.ACCOUNT -> {
            val name = state.engineName
            when {
                name == null -> Summary(SummaryKey.ACCOUNT_NONE)
                state.lockAvailable && state.lockOn -> Summary(SummaryKey.ACCOUNT_LOCKED, listOf(name))
                else -> Summary(SummaryKey.ACCOUNT_UNLOCKED, listOf(name))
            }
        }
        SettingsItem.SERVICE -> Summary(SummaryKey.SERVICE)
        SettingsItem.ABOUT -> {
            val ready = state.updateReady
            if (ready != null && VersionCompare.isNewer(ready, state.version)) Summary(SummaryKey.ABOUT_READY, listOf(state.version, ready))
            else Summary(SummaryKey.ABOUT_VERSION, listOf(state.version))
        }
    }

    /** The VPN's own line; while the private network of a joined phone is on, it says that too. */
    private fun vpnSummary(state: SettingsState): Summary {
        val key = when (state.vpn) {
            VpnState.NOT_AVAILABLE -> SummaryKey.VPN_NOT_AVAILABLE
            VpnState.OFF -> if (state.vpnHasProfile) SummaryKey.VPN_OFF else SummaryKey.VPN_OFF_NO_PROFILE
            VpnState.STARTING -> SummaryKey.VPN_STARTING
            VpnState.ON -> SummaryKey.VPN_ON
            VpnState.STOPPING -> SummaryKey.VPN_STOPPING
        }
        return Summary(key, also = if (state.meshUp && state.meshRegistered) SummaryKey.MESH_ON else null)
    }

    // ---- Service settings: the page's own Settings sheet in the web view ----

    /**
     * Run in the page to open its own Settings sheet as it is (h5.js `openServiceSettings`; an older page without it has `openSettings`, which opens the sheet
     * there). It answers "ok", or "no" when the page is not loaded yet: the app then loads [SERVICE_SETTINGS_PATH].
     */
    const val SERVICE_SETTINGS_SCRIPT =
        "(function(){var u=window.H5UI,a=u&&u.actions;if(a&&a.openServiceSettings){a.openServiceSettings();return 'ok';}" +
            "if(a&&a.openSettings){a.openSettings();return 'ok';}return 'no';})()"

    /** The page path that opens the Settings sheet as it is when the page loads (h5.js: ?settings=service). */
    const val SERVICE_SETTINGS_PATH = "/?settings=service"

    /** Whether the answer of [SERVICE_SETTINGS_SCRIPT] (a JSON string from evaluateJavascript) says the sheet was opened. */
    fun serviceSettingsOpened(answer: String?): Boolean = answer == "\"ok\""
}
