package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppDoorsTest {
    @Test
    fun everyAndroidOnlyAppOpensItsScreen() {
        assertEquals(SettingsItem.MUSIC, AppDoors.screenOf("music"))
        assertEquals(SettingsItem.VPN, AppDoors.screenOf("vpn"))
        assertEquals(SettingsItem.SKIP_ADS, AppDoors.screenOf("skip-ads"))
        assertEquals(SettingsItem.FLOAT_BALL, AppDoors.screenOf("floating-ball"))
        assertEquals(SettingsItem.REMOTE_ADB, AppDoors.screenOf("remote-adb"))
        assertEquals(SettingsItem.VPN, AppDoors.screenOf("mesh"))
        assertEquals(ScreenPart.PRIVATE_NETWORK, AppDoors.partOf("mesh"))
        assertEquals(SettingsItem.KEYBOARD, AppDoors.screenOf("input"))
        assertNull(AppDoors.partOf("vpn"))
        assertNull(AppDoors.partOf(null))
        assertEquals(SettingsItem.BROWSER, AppDoors.screenOf("browser"))
        assertEquals(listOf("browser", "mesh", "clipboard", "input", "music", "vpn", "skip-ads", "floating-ball", "remote-adb", "bluetooth-battery"), AppDoors.SCREENS.keys.toList())
    }

    @Test
    fun theScreensAreItemsOfAppSettings() {
        for (item in AppDoors.SCREENS.values) assertTrue("$item is not an item of App settings", item in AppSettings.ITEMS)
        // Notifications, Account, Service settings and About are screens of App settings, not apps: they have no door.
        // No two doors lead to the same place: a screen is shared only by a door to a part of it.
        assertEquals(AppDoors.SCREENS.size, AppDoors.SCREENS.keys.map { AppDoors.screenOf(it) to AppDoors.partOf(it) }.toSet().size)
        assertTrue(AppDoors.SCREENS.keys.containsAll(AppDoors.PARTS.keys))
    }

    @Test
    fun anUnknownIdIsNotAScreen() {
        assertNull(AppDoors.screenOf(null))
        assertNull(AppDoors.screenOf(""))
        assertNull(AppDoors.screenOf("learn"))
        assertNull(AppDoors.screenOf("notifications"))
        assertNull(AppDoors.screenOf("VPN"))
    }

    @Test
    fun theMessageCarriesTheIdAfterThePrefix() {
        assertEquals("vpn", AppDoors.idOf("openApp:vpn"))
        assertEquals("skip-ads", AppDoors.idOf("openApp:skip-ads"))
        // A well-formed id of an app this version does not know is still an id (the caller ignores it).
        assertEquals("future-app", AppDoors.idOf("openApp:future-app"))
        for (body in listOf(null, "", "openApp", "openApp:", "openapp:vpn", "settings", "lang:en", "openApp:VPN", "openApp:vpn ", "openApp: vpn", "openApp:vpn/../x", "openApp:1vpn", "openApp:" + "a".repeat(33))) {
            assertNull("body: $body", AppDoors.idOf(body))
        }
    }
}
