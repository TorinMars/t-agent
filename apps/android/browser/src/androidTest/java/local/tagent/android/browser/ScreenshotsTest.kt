package local.tagent.android.browser

import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import local.tagent.android.browser.core.BAR
import local.tagent.android.browser.core.SiteAnswer
import local.tagent.android.browser.core.SiteKind
import local.tagent.android.browser.ui.showBookmarks
import local.tagent.android.browser.ui.showDownloads
import local.tagent.android.browser.ui.showHistory
import local.tagent.android.browser.ui.showSettings
import local.tagent.android.browser.ui.showSitePermissions
import local.tagent.android.browser.ui.showTabs
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Pictures of the screens with invented data, for a review by eye. Only with `-e screenshots true`; the files are in the app's external
 * files folder (adb pull /sdcard/Android/data/local.tagent.android.browser/files/shots).
 */
@RunWith(AndroidJUnit4::class)
class ScreenshotsTest {
    private val folder by lazy { File(context.getExternalFilesDir(null), "shots").apply { mkdirs() } }

    private fun shot(name: String) {
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        SystemClock.sleep(900)
        val picture = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        File(folder, "$name.png").outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun takeThem() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("screenshots") == "true")
        freshApp()
        val server = TestServer { path, _ ->
            val style = "<style>body{background:#fafafa;color:#222}h3{color:#00695c}hr{border:0;border-top:1px solid #ddd}</style>"
            when (path) {
                "/docs" -> html("Release notes", "$style<h3>Example Docs</h3><p>Version 2 of the invented product.</p>")
                "/rail" -> html("Train times", "$style<h3>Example Rail</h3><p>Next train 10:24.</p>")
                else -> html("Your orders", "$style<h3>Example Shop</h3><h2>Your orders</h2><p><b>Order 1042</b><br>Desk lamp, black</p><hr><p><b>Order 1038</b><br>Notebook, 3 pack</p><hr><p><b>Order 1031</b><br>USB cable, 2 m</p>")
            }
        }
        launch().use { app ->
            app.onActivity {
                it.browser.bookmarks.add("Example Docs", "${server.base}/docs", BAR)
                it.browser.bookmarks.add("Example Shop", "${server.base}/orders", BAR)
                it.browser.bookmarks.addFolder("Recipes", BAR)
                it.render()
            }
            app.visit("${server.base}/rail", "Train times")
            app.onActivity { it.newTab() }
            app.visit("${server.base}/docs", "Release notes")
            app.onActivity { it.newTab() }
            app.visit("${server.base}/orders", "Your orders")
            shot("page")

            app.onActivity { it.findViewById<View>(R.id.browser_menu_button).performClick() }
            shot("menu")
            InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            SystemClock.sleep(600)

            app.onActivity { it.startFind(); it.findViewById<android.widget.EditText>(R.id.browser_find_field).setText("Order") }
            shot("find")
            app.onActivity { it.onBackPressedDispatcher.onBackPressed(); it.hideKeyboard() }
            SystemClock.sleep(600)

            app.onActivity { it.address.requestFocus(); it.address.setText("exa") }
            shot("suggestions")
            app.onActivity { it.address.clearFocus() }
            SystemClock.sleep(600)

            app.onActivity { it.showTabs() }
            shot("tabs")
            app.onActivity { it.popScreen(); it.showBookmarks() }
            shot("bookmarks")
            app.onActivity { it.popScreen(); it.showHistory() }
            shot("history")
            app.onActivity {
                it.popScreen()
                it.store.addDownload("timetable.pdf", "rail.example", "application/pdf").let { id -> it.store.updateDownload(id, "done", 1_200_000) }
                it.showDownloads()
            }
            shot("downloads")
            app.onActivity { it.popScreen(); it.showSettings() }
            shot("settings")
            app.onActivity {
                it.store.setSiteAnswer("https://maps.example", SiteKind.LOCATION, SiteAnswer.ALLOW)
                it.store.setSiteAnswer("https://call.example", SiteKind.CAMERA, SiteAnswer.BLOCK)
                it.showSitePermissions()
            }
            shot("site-permissions")
            app.onActivity { it.popScreen(); it.popScreen(); it.browser.list.tabs.toList().first().let { t -> it.browser.close(t.id) }; it.newTab() }
            shot("new-tab")
            app.onActivity { it.newTab(private = true) }
            shot("private")
            app.onActivity { it.browser.close(it.browser.current.id); it.render() }

            app.onActivity { it.showBookmarks(BAR) }
            shot("folder")
            app.onActivity { it.popScreen() }

            // The question of a site: Android's own permission is granted first, so that the app's question shows.
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(context.packageName, android.Manifest.permission.ACCESS_FINE_LOCATION)
            app.visit("${server.base}/orders", "Your orders")
            app.script("navigator.geolocation.getCurrentPosition(function(){}, function(){}); 1")
            shot("permission")
        }
        server.close()
    }
}
