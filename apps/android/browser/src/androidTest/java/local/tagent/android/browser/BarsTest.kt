package local.tagent.android.browser

import android.graphics.Bitmap
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import local.tagent.android.browser.ui.BrowserActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** The bars that hide while a page is scrolled, with real touches. With `-e screenshots true` it also writes two pictures. */
@RunWith(AndroidJUnit4::class)
class BarsTest {
    private val lines = (1..120).joinToString("") { "<p>Line $it of an invented garden notebook.</p>" }
    private val server = TestServer { path, _ ->
        val style = "<style>body{background:#fafafa;color:#222}h3{color:#00695c}</style>"
        when (path) {
            "/short" -> html("Short", "$style<p>Saturday 9 to 16.</p>")
            "/inner" -> html("Inner", "$style<div id=box style='height:300px;overflow-y:auto;border:1px solid #999'>$lines</div>$lines")
            "/fixed" -> html("Fixed", "$style$lines<div id=cta style='position:fixed;left:0;right:0;bottom:0;height:56px;background:#00695c'></div>")
            else -> html("Long", "$style<h3>Example Garden Notes</h3>$lines")
        }
    }

    @Before fun reset() = freshApp()
    @After fun stop() = server.close()

    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private fun ActivityScenario<BrowserActivity>.hidden() = read { it.bars.hidden }
    private fun ActivityScenario<BrowserActivity>.scrollY() = read { it.browser.currentPage!!.view.scrollY }
    private fun ActivityScenario<BrowserActivity>.topHeight() = read { (it.bars.getChildAt(1) as ViewGroup).height.toFloat() }
    /** Where the page area is on the screen: x of the middle, top and height. */
    private fun ActivityScenario<BrowserActivity>.area() = read {
        val at = IntArray(2)
        it.bars.getLocationOnScreen(at)
        Triple(at[0] + it.bars.width / 2f, at[1].toFloat(), it.bars.height.toFloat())
    }

    /** Where the document's first pixel is on the screen. */
    private fun ActivityScenario<BrowserActivity>.documentTop() = read {
        val page = it.browser.currentPage!!.view
        val at = IntArray(2)
        page.getLocationOnScreen(at)
        at[1] - page.scrollY
    }

    private fun send(down: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
        event.source = InputDevice.SOURCE_TOUCHSCREEN
        instrumentation.sendPointerSync(event)
        event.recycle()
    }

    /** A slow drag from [from] to [to], both as parts of the page area's height; positive distance scrolls up the page. */
    private fun ActivityScenario<BrowserActivity>.drag(from: Float, to: Float) {
        val (x, top, height) = area()
        val down = SystemClock.uptimeMillis()
        send(down, MotionEvent.ACTION_DOWN, x, top + height * from)
        SystemClock.sleep(80)
        for (step in 1..30) {
            send(down, MotionEvent.ACTION_MOVE, x, top + height * (from + (to - from) * step / 30))
            SystemClock.sleep(16)
        }
        SystemClock.sleep(250) // no fling
        send(down, MotionEvent.ACTION_MOVE, x, top + height * to)
        send(down, MotionEvent.ACTION_UP, x, top + height * to)
        SystemClock.sleep(600)
    }

    private fun shot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("screenshots") != "true") return
        SystemClock.sleep(900)
        val folder = File(context.getExternalFilesDir(null), "shots").apply { mkdirs() }
        File(folder, "$name.png").outputStream().use { instrumentation.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun ActivityScenario<BrowserActivity>.open(path: String, title: String) {
        visit("${server.base}$path", title)
        SystemClock.sleep(800)
    }

    @Test fun scrollingDownHidesTheBarsAndScrollingUpBringsThemBack() {
        launch().use { app ->
            app.open("/", "Long")
            assertEquals(0f, app.hidden())
            val shown = app.read { it.browser.currentPage!!.view.height }
            shot("bars-shown")
            val before = app.documentTop()
            app.drag(0.8f, 0.3f)
            // The page moved as far as the finger did (less the touch slop), not twice as far while the bars left.
            val finger = app.area().third * 0.5f
            val moved = (before - app.documentTop()).toFloat()
            assertTrue("moved $moved for $finger", moved > finger * 0.85f && moved < finger * 1.05f)
            assertEquals(app.topHeight(), app.hidden())
            assertEquals(app.read { it.bars.height }, app.read { it.browser.currentPage!!.view.height })
            assertTrue(app.scrollY() > 0)
            shot("bars-collapsed")
            app.drag(0.4f, 0.55f)
            assertEquals(0f, app.hidden())
            assertEquals(shown, app.read { it.browser.currentPage!!.view.height })
            assertTrue("still down the page", app.scrollY() > 0)
        }
    }

    @Test fun aTapAtTheEdgeANewPageAndFindBringThemBack() {
        launch().use { app ->
            app.open("/", "Long")
            app.drag(0.8f, 0.3f)
            val (x, top, height) = app.area()
            val down = SystemClock.uptimeMillis()
            send(down, MotionEvent.ACTION_DOWN, x, top + height - 4)
            send(down, MotionEvent.ACTION_UP, x, top + height - 4)
            waitFor("edge tap") { app.hidden() == 0f }

            app.drag(0.8f, 0.3f)
            app.onActivity { it.startFind() }
            waitFor("find") { app.hidden() == 0f }
            app.drag(0.6f, 0.3f)
            assertEquals(0f, app.hidden())
            app.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            SystemClock.sleep(800)

            app.drag(0.8f, 0.3f)
            assertTrue(app.hidden() > 0)
            app.open("/?again", "Long")
            assertEquals(0f, app.hidden())
        }
    }

    @Test fun aShortPageAndAScrollingBoxKeepTheBars() {
        launch().use { app ->
            app.open("/short", "Short")
            app.drag(0.8f, 0.3f)
            assertEquals(0f, app.hidden())
            app.open("/inner", "Inner")
            app.drag(0.3f, 0.15f) // inside the box
            assertEquals(0f, app.hidden())
            app.drag(0.9f, 0.6f) // below it
            assertTrue(app.hidden() > 0)
        }
    }

    @Test fun aFixedBottomElementStaysAboveTheBottomBar() {
        launch().use { app ->
            app.open("/fixed", "Fixed")
            fun gap() = app.read {
                val page = it.browser.currentPage!!.view
                val bar = it.bars.getChildAt(2) as View
                val at = IntArray(2)
                val under = IntArray(2)
                page.getLocationOnScreen(at)
                bar.getLocationOnScreen(under)
                under[1] - (at[1] + page.height)
            }
            assertEquals(0, gap())
            app.drag(0.8f, 0.3f)
            app.drag(0.4f, 0.6f)
            assertEquals(0, gap())
        }
    }
}
