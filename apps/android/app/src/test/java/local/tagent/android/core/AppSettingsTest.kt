package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The first level of App settings ("The settings tree" in docs/design/android-app-settings.md): the items, their order and the line under each.
class AppSettingsTest {
    private val base = SettingsState(
        vpn = VpnState.OFF, vpnHasProfile = true, skipServiceOn = true, skipRules = 0, ballServiceOn = true, ballShown = true,
        notify = NotifyState.CONNECTED, notifyName = "T01", engineName = "T01", lockAvailable = true, lockOn = false, version = "2.232.0", updateReady = null,
    )

    private fun line(item: SettingsItem, state: SettingsState = base) = AppSettings.summary(item, state)

    @Test
    fun theItemsInTheirOrder() {
        assertEquals(
            listOf(SettingsItem.VPN, SettingsItem.SKIP_ADS, SettingsItem.FLOAT_BALL, SettingsItem.REMOTE_ADB, SettingsItem.BLUETOOTH_BATTERY, SettingsItem.CLIPBOARD, SettingsItem.KEYBOARD, SettingsItem.BROWSER, SettingsItem.MUSIC, SettingsItem.NOTIFICATIONS, SettingsItem.ACCOUNT, SettingsItem.SERVICE, SettingsItem.ABOUT),
            AppSettings.ITEMS,
        )
        assertEquals(SettingsItem.entries.toSet(), AppSettings.ITEMS.toSet())
    }

    @Test
    fun aSubScreenOpensByName() {
        assertEquals(SettingsItem.NOTIFICATIONS, AppSettings.itemNamed("NOTIFICATIONS"))
        assertEquals(SettingsItem.VPN, AppSettings.itemNamed("VPN"))
        assertNull("Service settings is the page, not a screen of the app", AppSettings.itemNamed("SERVICE"))
        assertNull(AppSettings.itemNamed("notifications"))
        assertNull(AppSettings.itemNamed(null))
    }

    @Test
    fun vpnLine() {
        assertEquals(Summary(SummaryKey.VPN_OFF), line(SettingsItem.VPN))
        assertEquals(Summary(SummaryKey.VPN_OFF_NO_PROFILE), line(SettingsItem.VPN, base.copy(vpnHasProfile = false)))
        assertEquals(Summary(SummaryKey.VPN_ON), line(SettingsItem.VPN, base.copy(vpn = VpnState.ON)))
        assertEquals(Summary(SummaryKey.VPN_STARTING), line(SettingsItem.VPN, base.copy(vpn = VpnState.STARTING)))
        assertEquals(Summary(SummaryKey.VPN_STOPPING), line(SettingsItem.VPN, base.copy(vpn = VpnState.STOPPING)))
        assertEquals(Summary(SummaryKey.VPN_NOT_AVAILABLE), line(SettingsItem.VPN, base.copy(vpn = VpnState.NOT_AVAILABLE, vpnHasProfile = false)))
    }

    @Test
    fun theVpnLineSaysWhenThePrivateNetworkIsOn() {
        val on = base.copy(meshRegistered = true, meshUp = true)
        assertEquals(Summary(SummaryKey.VPN_OFF, also = SummaryKey.MESH_ON), line(SettingsItem.VPN, on))
        assertEquals(Summary(SummaryKey.VPN_ON, also = SummaryKey.MESH_ON), line(SettingsItem.VPN, on.copy(vpn = VpnState.ON)))
        // The private network's own way needs no core.
        assertEquals(Summary(SummaryKey.VPN_NOT_AVAILABLE, also = SummaryKey.MESH_ON), line(SettingsItem.VPN, on.copy(vpn = VpnState.NOT_AVAILABLE)))
        assertEquals("joined and off", Summary(SummaryKey.VPN_OFF), line(SettingsItem.VPN, base.copy(meshRegistered = true)))
        assertEquals("not joined", Summary(SummaryKey.VPN_OFF), line(SettingsItem.VPN, base.copy(meshUp = true)))
    }

    @Test
    fun skipAndBallLines() {
        assertEquals(Summary(SummaryKey.SKIP_ON), line(SettingsItem.SKIP_ADS))
        assertEquals(Summary(SummaryKey.SKIP_ON_RULES, listOf("12")), line(SettingsItem.SKIP_ADS, base.copy(skipRules = 12)))
        assertEquals(Summary(SummaryKey.SKIP_OFF), line(SettingsItem.SKIP_ADS, base.copy(skipServiceOn = false, skipRules = 12)))
        assertEquals(Summary(SummaryKey.BALL_SHOWN), line(SettingsItem.FLOAT_BALL))
        assertEquals(Summary(SummaryKey.BALL_HIDDEN), line(SettingsItem.FLOAT_BALL, base.copy(ballShown = false)))
        assertEquals(Summary(SummaryKey.BALL_OFF), line(SettingsItem.FLOAT_BALL, base.copy(ballServiceOn = false)))
        // T-Music: not allowed yet, the number of songs, or the song playing.
        assertEquals(Summary(SummaryKey.ADB_OFF), line(SettingsItem.REMOTE_ADB))
        assertEquals(Summary(SummaryKey.BT_BATTERY_OFF), line(SettingsItem.BLUETOOTH_BATTERY))
        assertEquals(Summary(SummaryKey.BT_BATTERY_NOT_ALLOWED), line(SettingsItem.BLUETOOTH_BATTERY, base.copy(batteryOn = true, batteryAllowed = false)))
        assertEquals(Summary(SummaryKey.BT_BATTERY_ON, listOf("30")), line(SettingsItem.BLUETOOTH_BATTERY, base.copy(batteryOn = true, batteryThreshold = 30)))
        assertEquals(Summary(SummaryKey.ADB_WAITING), line(SettingsItem.REMOTE_ADB, base.copy(adbOn = true)))
        assertEquals(Summary(SummaryKey.ADB_ON), line(SettingsItem.REMOTE_ADB, base.copy(adbOn = true, adbDebuggingFound = true)))
        assertEquals(Summary(SummaryKey.MUSIC_NOT_ALLOWED), line(SettingsItem.MUSIC))
        assertEquals(Summary(SummaryKey.MUSIC_SONGS, listOf("120")), line(SettingsItem.MUSIC, base.copy(music = MusicRowState.SONGS, musicDetail = "120")))
        assertEquals(Summary(SummaryKey.MUSIC_PLAYING, listOf("Song")), line(SettingsItem.MUSIC, base.copy(music = MusicRowState.PLAYING, musicDetail = "Song")))
    }

    @Test
    fun notifyLine() {
        assertEquals(Summary(SummaryKey.NOTIFY_CONNECTED), line(SettingsItem.NOTIFICATIONS))
        assertEquals(Summary(SummaryKey.NOTIFY_OFF), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.OFF)))
        assertEquals(Summary(SummaryKey.NOTIFY_BLOCKED), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.BLOCKED)))
        assertEquals(Summary(SummaryKey.NOTIFY_SIGN_IN), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.SIGN_IN)))
        assertEquals(Summary(SummaryKey.NOTIFY_MAIN_ONLY, listOf("B01")), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.MAIN_ONLY, notifyName = "B01")))
        assertEquals(Summary(SummaryKey.NOTIFY_UNREACHABLE, listOf("T01")), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.UNREACHABLE)))
        assertEquals(Summary(SummaryKey.NOTIFY_TOO_OLD, listOf("T01")), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.TOO_OLD)))
        assertEquals(Summary(SummaryKey.NOTIFY_CONNECTING), line(SettingsItem.NOTIFICATIONS, base.copy(notify = NotifyState.CONNECTING)))
    }

    @Test
    fun accountServiceAndAboutLines() {
        assertEquals(Summary(SummaryKey.ACCOUNT_UNLOCKED, listOf("T01")), line(SettingsItem.ACCOUNT))
        assertEquals(Summary(SummaryKey.ACCOUNT_LOCKED, listOf("T01")), line(SettingsItem.ACCOUNT, base.copy(lockOn = true)))
        assertEquals("no lock on this phone", Summary(SummaryKey.ACCOUNT_UNLOCKED, listOf("T01")), line(SettingsItem.ACCOUNT, base.copy(lockOn = true, lockAvailable = false)))
        assertEquals(Summary(SummaryKey.ACCOUNT_NONE), line(SettingsItem.ACCOUNT, base.copy(engineName = null)))
        assertEquals(Summary(SummaryKey.SERVICE), line(SettingsItem.SERVICE))
        assertEquals(Summary(SummaryKey.ABOUT_VERSION, listOf("2.232.0")), line(SettingsItem.ABOUT))
        assertEquals(Summary(SummaryKey.ABOUT_READY, listOf("2.232.0", "2.233.0")), line(SettingsItem.ABOUT, base.copy(updateReady = "2.233.0")))
        assertEquals("an older file is no update", Summary(SummaryKey.ABOUT_VERSION, listOf("2.232.0")), line(SettingsItem.ABOUT, base.copy(updateReady = "2.231.0")))
    }

    @Test
    fun serviceSettingsOpenThePagesSheet() {
        assertTrue(AppSettings.SERVICE_SETTINGS_SCRIPT.contains("openServiceSettings"))
        assertTrue(AppSettings.SERVICE_SETTINGS_SCRIPT.contains("openSettings()"))
        assertEquals("/?settings=service", AppSettings.SERVICE_SETTINGS_PATH)
        assertTrue(AppSettings.serviceSettingsOpened("\"ok\""))
        assertFalse(AppSettings.serviceSettingsOpened("\"no\""))
        assertFalse(AppSettings.serviceSettingsOpened("null"))
        assertFalse(AppSettings.serviceSettingsOpened(null))
    }

    @Test fun theBrowsersLineSaysWhetherItIsOnAndTheDefault() {
        assertEquals(Summary(SummaryKey.BROWSER_OFF), line(SettingsItem.BROWSER))
        assertEquals(Summary(SummaryKey.BROWSER_ON), line(SettingsItem.BROWSER, base.copy(browserOn = true)))
        assertEquals(Summary(SummaryKey.BROWSER_DEFAULT), line(SettingsItem.BROWSER, base.copy(browserOn = true, browserDefault = true)))
        assertEquals(Summary(SummaryKey.BROWSER_UNSUPPORTED), line(SettingsItem.BROWSER, base.copy(browserSupported = false)))
    }
}
