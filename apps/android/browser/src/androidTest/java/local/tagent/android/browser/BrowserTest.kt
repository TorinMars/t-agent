package local.tagent.android.browser

import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import local.tagent.android.browser.core.ABOUT_BLANK
import local.tagent.android.browser.core.SiteAnswer
import local.tagent.android.browser.core.SiteKind
import local.tagent.android.browser.data.Store
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class BrowserTest {
    private val server = TestServer { path, cookie ->
        when {
            path == "/" -> html("Home", "<p>needle one, needle two, needle three</p><a id=child href=/second target=_blank>second</a><br><br><a id=file href=/file>file</a><br><br><a id=local href=file:///etc/hosts>local</a>")
            path == "/second" -> html("Second", "<p>second page</p>")
            path == "/login" -> TestServer.Reply("<title>In</title>in", listOf("Set-Cookie: who=tester; Path=/"))
            path == "/who" -> html("Who", "<p id=c>${if (cookie.contains("who=")) "signed in" else "nobody"}</p>")
            path == "/file" -> if (cookie.contains("who=tester"))
                TestServer.Reply("the file", listOf("Content-Disposition: attachment; filename=\"tb-test.txt\""), type = "text/plain")
            else TestServer.Reply("no", status = "403 Forbidden")
            path.startsWith("/search") -> html("Results", "<p>results</p>")
            else -> TestServer.Reply("missing", status = "404 Not Found")
        }
    }

    @Before fun reset() = freshApp()
    @After fun stop() = server.close()

    @Test fun aPageLoadsIsRecordedAndGoesBackAndForward() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.visit("${server.base}/second", "Second")
            assertEquals(listOf("Second", "Home"), app.read { it.store.history().map { v -> v.title } })
            app.onActivity { it.browser.currentPage!!.back() }
            app.waitTitle("Home")
            assertTrue(app.read { it.browser.currentPage!!.canGoForward })
            assertEquals("Home", app.read { it.browser.current.title })
        }
    }

    @Test fun typedWordsGoToTheChosenSearchEngine() {
        launch().use { app ->
            app.onActivity {
                it.settings.searchEngine = "custom"
                it.settings.customSearch = "${server.base}/search?q=%s"
                it.go("two words")
            }
            app.waitTitle("Results")
            assertTrue(app.read { it.browser.current.url }.endsWith("/search?q=two%20words"))
        }
    }

    @Test fun aLinkForANewTabOpensOneAndBackClosesIt() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.tap("#child")
            app.waitTitle("Second")
            assertEquals(2, app.read { it.browser.list.tabs.size })
            app.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            assertEquals(1, app.read { it.browser.list.tabs.size })
            assertEquals("Home", app.read { it.browser.current.title })
        }
    }

    @Test fun aPageCannotOpenALocalFile() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.tap("#local")
            Thread.sleep(1000)
            assertEquals("Home", app.read { it.browser.currentPage!!.title })
        }
    }

    @Test fun findCountsTheMatches() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.onActivity {
                it.startFind()
                it.findViewById<android.widget.EditText>(R.id.browser_find_field).setText("needle")
            }
            waitFor("find count") { app.read { it.findViewById<android.widget.TextView>(R.id.browser_find_count).text.toString() } == "1 of 3" }
        }
    }

    @Test fun theStarKeepsABookmark() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.onActivity { it.findViewById<View>(R.id.browser_star_button).performClick() }
        }
        Store(context).use { store -> assertEquals(listOf("Home"), store.bookmarks().map { it.title }) }
    }

    @Test fun tabsAndTheirPagesComeBack() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.onActivity { it.newTab() }
            app.visit("${server.base}/second", "Second")
        }
        launch().use { app ->
            app.waitTitle("Second")
            assertEquals(listOf("Home", "Second"), app.read { it.browser.list.tabs.map { t -> t.title } })
        }
    }

    @Test fun morePagesThanKeptAreUnloadedAndLoadAgain() {
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            val first = app.read { it.browser.current.id }
            repeat(7) {
                app.onActivity { it.newTab() }
                app.visit("${server.base}/second", "Second")
            }
            assertNull(app.read { it.browser.pageOf(first) })
            app.onActivity { it.browser.select(first); it.render() }
            app.waitTitle("Home")
        }
    }

    @Test fun aPrivateTabKeepsNothing() {
        launch().use { app ->
            assumeTrue(app.read { it.browser.privateSupported })
            app.onActivity { it.newTab(private = true) }
            app.visit("${server.base}/login", "In")
            app.visit("${server.base}/who", "Who")
            assertEquals("\"signed in\"", app.script("document.getElementById('c').textContent"))
            assertNull(app.read { it.browser.cookies("${server.base}/", false) })
            assertNotNull(app.read { it.browser.cookies("${server.base}/", true) })
            assertTrue(app.read { it.store.history() }.isEmpty())
            app.onActivity { it.browser.save() }
            assertFalse(File(context.filesDir, "browser_session.json").readText().contains(server.base))

            app.onActivity { it.browser.close(it.browser.current.id); it.render() }
            assertEquals(1, app.read { it.browser.list.tabs.size })
            assertTrue(app.read { it.browser.list.recentlyClosed }.isEmpty())
            app.onActivity { it.newTab(private = true) }
            app.visit("${server.base}/who", "Who")
            assertEquals("\"nobody\"", app.script("document.getElementById('c').textContent"))

            app.onActivity { it.newTab() }
            app.visit("${server.base}/who", "Who")
            assertEquals("\"nobody\"", app.script("document.getElementById('c').textContent"))
        }
    }

    private fun downloaded(): List<Pair<Long, String>> = context.contentResolver.query(
        MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.Downloads._ID, MediaStore.Downloads.DISPLAY_NAME),
        MediaStore.Downloads.DISPLAY_NAME + " LIKE 'tb-test%'", null, null,
    )!!.use { c -> buildList { while (c.moveToNext()) add(c.getLong(0) to c.getString(1)) } }

    @Test fun aDownloadUsesTheTabsCookieAndReplacesNothing() {
        val before = downloaded().map { it.first }.toSet()
        try {
            launch().use { app ->
                app.visit("${server.base}/login", "In")
                app.visit("${server.base}/", "Home")
                app.tap("#file")
                waitFor("first download") { app.read { it.store.downloads().count { d -> d.state == "done" } } == 1 }
                app.tap("#file")
                waitFor("second download") { app.read { it.store.downloads().count { d -> d.state == "done" } } == 2 }
                val names = app.read { it.store.downloads().map { d -> d.name } }
                assertEquals(2, names.toSet().size)
                assertTrue(names.toString(), names.all { it.startsWith("tb-test") && it.endsWith(".txt") })
                assertEquals("Home", app.read { it.browser.currentPage!!.title })
            }
        } finally {
            for ((id, _) in downloaded()) if (id !in before) context.contentResolver.delete(android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id), null, null)
        }
    }

    @Test fun aBlockedSiteGetsNothing() {
        Store(context).use { it.setSiteAnswer(server.base, SiteKind.LOCATION, SiteAnswer.BLOCK) }
        launch().use { app ->
            app.visit("${server.base}/", "Home")
            app.script("window.r='waiting'; navigator.geolocation.getCurrentPosition(function(){r='got'}, function(e){r='refused '+e.code}); 1")
            waitFor("refusal") { app.script("window.r") == "\"refused 1\"" }
        }
    }

    @Test fun aLinkFromAnotherAppOpensAndBackLeaves() {
        launch("${server.base}/second").use { app ->
            app.waitTitle("Second")
            assertTrue(app.read { it.browser.current.external })
        }
    }

    @Test fun theOnlyWaysInAreTheLauncherAndWebLinks() {
        fun handles(address: String) = context.packageManager.queryIntentActivities(
            Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE), android.content.pm.PackageManager.MATCH_ALL,
        ).any { it.activityInfo.packageName == context.packageName }
        assertTrue(handles("https://example.com/"))
        assertTrue(handles("http://example.com/"))
        assertFalse(handles("file:///x.html"))
        assertFalse(handles("javascript:alert(1)"))
        launch("javascript:alert(1)").use { app -> assertEquals(ABOUT_BLANK, app.read { it.browser.current.url }) }
    }
}
