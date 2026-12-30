package local.tagent.android.browser

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.webkit.CookieManager
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import local.tagent.android.browser.ui.BrowserActivity
import java.io.File
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

/** A web server inside the test process: the pages of the tests, all with invented content. */
class TestServer(private val pages: (path: String, cookie: String) -> Reply) : AutoCloseable {
    class Reply(val body: String, val headers: List<String> = emptyList(), val status: String = "200 OK", val type: String = "text/html; charset=utf-8")

    private val server = ServerSocket(0)
    val base = "http://127.0.0.1:${server.localPort}"

    init {
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) { runCatching { answer(socket) } }
            }
        }
    }

    private fun answer(socket: Socket) = socket.use {
        val reader = it.getInputStream().bufferedReader()
        val path = reader.readLine()?.split(' ')?.getOrNull(1) ?: return
        var cookie = ""
        while (true) {
            val line = reader.readLine()
            if (line.isNullOrEmpty()) break
            if (line.startsWith("Cookie:", true)) cookie = line.substringAfter(':').trim()
        }
        val reply = pages(path, cookie)
        val bytes = reply.body.toByteArray()
        val head = "HTTP/1.1 ${reply.status}\r\nContent-Type: ${reply.type}\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\nCache-Control: no-store\r\n" +
            reply.headers.joinToString("") { h -> "$h\r\n" } + "\r\n"
        it.getOutputStream().write(head.toByteArray() + bytes)
        it.getOutputStream().flush()
    }

    override fun close() = server.close()
}

fun html(title: String, body: String) = TestServer.Reply(
    "<!doctype html><html><head><meta name=viewport content='width=device-width,initial-scale=1'><title>$title</title>" +
        "<style>body{font:16px sans-serif;margin:16px}</style></head><body>$body</body></html>",
)

/** Forgets what an earlier test kept. */
fun freshApp() {
    context.deleteDatabase("browser.db")
    context.getSharedPreferences("tagent_browser", Context.MODE_PRIVATE).edit().clear().commit()
    File(context.filesDir, "browser_session.json").delete()
    val done = CountDownLatch(1)
    InstrumentationRegistry.getInstrumentation().runOnMainSync { CookieManager.getInstance().removeAllCookies { done.countDown() } }
    done.await(5, TimeUnit.SECONDS)
}

fun launch(link: String? = null): ActivityScenario<BrowserActivity> {
    val intent = Intent(context, BrowserActivity::class.java)
    if (link != null) intent.setAction(Intent.ACTION_VIEW).setData(Uri.parse(link))
    return ActivityScenario.launch(intent)
}

fun <T> ActivityScenario<BrowserActivity>.read(block: (BrowserActivity) -> T): T {
    var out: T? = null
    onActivity { out = block(it) }
    @Suppress("UNCHECKED_CAST")
    return out as T
}

fun waitFor(what: String, millis: Long = 10_000, check: () -> Boolean) {
    val end = SystemClock.uptimeMillis() + millis
    while (SystemClock.uptimeMillis() < end) {
        if (check()) return
        SystemClock.sleep(100)
    }
    throw AssertionError("timed out: $what")
}

/** Loads an address and waits until the page is there. */
fun ActivityScenario<BrowserActivity>.visit(url: String, title: String) {
    onActivity { it.load(url) }
    waitTitle(title)
}

fun ActivityScenario<BrowserActivity>.waitTitle(title: String) =
    waitFor("page '$title'") { read { a -> a.browser.currentPage?.let { it.title == title && !it.loading } == true } }

/** Runs a script in the current page and returns its JSON result. */
fun ActivityScenario<BrowserActivity>.script(code: String): String {
    val latch = CountDownLatch(1)
    var out = ""
    onActivity { a -> a.browser.currentPage!!.evaluate(code) { out = it; latch.countDown() } }
    check(latch.await(5, TimeUnit.SECONDS)) { "script did not answer: $code" }
    return out
}

/** A real touch on the element, so that the page sees the person's gesture. */
fun ActivityScenario<BrowserActivity>.tap(selector: String) {
    val at = script("(function(){var r=document.querySelector('$selector').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,innerWidth].join(',')})()").trim('"').split(',').map { it.toFloat() }
    onActivity { a ->
        val view: View = a.browser.currentPage!!.view
        val scale = view.width / at[2]
        val time = SystemClock.uptimeMillis()
        for ((n, action) in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).withIndex()) {
            val event = MotionEvent.obtain(time, time + n * 50L, action, at[0] * scale, at[1] * scale, 0)
            view.dispatchTouchEvent(event)
            event.recycle()
        }
    }
}
