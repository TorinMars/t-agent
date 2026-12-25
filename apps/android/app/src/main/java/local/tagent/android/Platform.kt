package local.tagent.android

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import androidx.core.view.WindowCompat
import local.tagent.android.core.Cancellable
import local.tagent.android.core.HealthCheck
import local.tagent.android.core.KeyValueStore
import local.tagent.android.core.PollFailure
import local.tagent.android.core.ProbeResult
import local.tagent.android.core.Scheduler
import local.tagent.android.core.UnreachableReason
import local.tagent.android.core.Urls
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The app's small settings in SharedPreferences, as the core's [KeyValueStore]. `file` is the preferences file: the engine, the lock and the notification
 * settings are in "tagent"; the counts of the skipping of ads have a file of their own (SkipAdService reads no other).
 */
class PrefsStore(context: Context, file: String = "tagent") : KeyValueStore {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(file, Context.MODE_PRIVATE)
    override fun getString(key: String): String? = prefs.getString(key, null)
    override fun putString(key: String, value: String) = prefs.edit().putString(key, value).apply()
    override fun getBoolean(key: String, default: Boolean): Boolean = prefs.getBoolean(key, default)
    override fun putBoolean(key: String, value: Boolean) = prefs.edit().putBoolean(key, value).apply()
    override fun remove(key: String) = prefs.edit().remove(key).apply()
    /** The keys now in the file (PollWait.upgradeStored walks the learnt waits). */
    fun keys(): Set<String> = prefs.all.keys.toSet()
}

/** The text and status of one HTTP answer. */
data class HttpAnswer(val status: Int, val body: String, /** The ETag header, as sent (with its quotes). */ val etag: String? = null, val bytes: ByteArray? = null, /** The `X-Vpn-Subscription` header of the VPN profile route. */ val subscription: String? = null)

/** The real health check, timer and a small GET, for the core's state machine and the settings screen. */
object Live {
    private val pool = Executors.newCachedThreadPool()
    private val main = Handler(Looper.getMainLooper())
    private const val HEALTH_TIMEOUT_MS = 4000L

    fun post(block: () -> Unit) {
        main.post(block)
    }

    /** `GET <base>/api/system/version` with a timeout of about 4 seconds and no cookies; any HTTP answer counts as an answer. */
    val healthCheck: HealthCheck = { base, done ->
        val url = Urls.healthUrl(base)
        if (url == null) {
            main.post { done(ProbeResult.NoAnswer) }
        } else {
            val finished = AtomicBoolean(false)
            val finish = { result: ProbeResult -> if (finished.compareAndSet(false, true)) main.post { done(result) } }
            main.postDelayed({ finish(ProbeResult.TimedOut) }, HEALTH_TIMEOUT_MS)
            pool.execute { finish(probe(url)) }
        }
    }

    val scheduler: Scheduler = { seconds, block ->
        val runnable = Runnable { block() }
        main.postDelayed(runnable, (seconds * 1000).toLong())
        object : Cancellable {
            override fun cancel() = main.removeCallbacks(runnable)
        }
    }

    private fun probe(url: String): ProbeResult {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 3000
                readTimeout = 3000
                useCaches = false
                instanceFollowRedirects = false
                requestMethod = "GET"
            }
            ProbeResult.Answered(connection.responseCode)
        } catch (e: SocketTimeoutException) {
            ProbeResult.TimedOut
        } catch (e: Exception) {
            ProbeResult.NoAnswer
        } finally {
            connection?.disconnect()
        }
    }

    /** A blocking GET for a background thread; null when the server did not answer. The body is cut at 64 KB. */
    fun get(url: String, cookie: String? = null, userAgent: String? = null): HttpAnswer? {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000
                readTimeout = 6000
                useCaches = false
                instanceFollowRedirects = false
                requestMethod = "GET"
                setRequestProperty("Accept", "application/json")
                if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                if (!userAgent.isNullOrEmpty()) setRequestProperty("User-Agent", userAgent)
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.use { it.readBytes().take(64 * 1024).toByteArray().toString(Charsets.UTF_8) } ?: ""
            HttpAnswer(status, body)
        } catch (e: Exception) {
            null
        } finally {
            connection?.disconnect()
        }
    }

    fun background(block: () -> Unit) {
        pool.execute(block)
    }
}

object Edge {
    /** Draws behind the system bars (Android 15 does it for every app); the screen applies the insets itself. Light icons on the dark bars. */
    fun enable(activity: Activity) {
        val window = activity.window
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }
}

/**
 * One HTTP call for a background thread that another thread can cancel (the long poll of the notifications, the Settings test button). Redirects are
 * not followed, a body is cut at [maxBytes], and null means the server did not answer (or the call was cancelled).
 */
class HttpCall(
    private val method: String,
    private val url: String,
    private val cookie: String?,
    private val userAgent: String,
    private val headers: Map<String, String> = emptyMap(),
    private val readTimeoutMs: Int = 6000,
    private val maxBytes: Int = 1024 * 1024,
    /** A JSON body (for PATCH and PUT); without one a POST sends an empty body. */
    private val jsonBody: String? = null,
    /** The answer's bytes as they are ([HttpAnswer.bytes]), not as text: a picture. */
    private val keepBytes: Boolean = false,
) {
    @Volatile private var connection: HttpURLConnection? = null
    @Volatile private var cancelled = false

    /** How the last [execute] failed when it returned null without being cancelled (the long poll tells a reset from a read time-out); null otherwise. */
    @Volatile var failure: PollFailure? = null
        private set

    /** The finer kind of the same failure (a refused connection, an address not found, a certificate problem); only for App settings, never in the Battery section. */
    @Volatile var reason: UnreachableReason? = null
        private set

    /** Safe on any thread: the call counts as cancelled at once; on the main thread its socket is closed on a background thread, not there. */
    fun cancel() {
        cancelled = true
        val open = connection ?: return
        val close = {
            try { open.disconnect() } catch (e: Exception) { /* closed already, or refused: the read time-out ends the call */ }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) Live.background(close) else close()
    }

    fun execute(): HttpAnswer? {
        if (cancelled) return null
        return try {
            val opened = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 6000
                readTimeout = readTimeoutMs
                useCaches = false
                instanceFollowRedirects = false
                requestMethod = method
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", userAgent)
                if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                for ((name, value) in headers) setRequestProperty(name, value)
                if (jsonBody != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setFixedLengthStreamingMode(jsonBody.toByteArray(Charsets.UTF_8).size)
                } else if (method == "POST") {
                    doOutput = true
                    setFixedLengthStreamingMode(0)
                }
            }
            connection = opened
            if (cancelled) {
                opened.disconnect()
                return null
            }
            if (jsonBody != null) opened.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) } else if (method == "POST") opened.outputStream.close()
            val status = opened.responseCode
            val stream = if (status in 200..299) opened.inputStream else opened.errorStream
            val bytes = stream?.use { it.readBytes().take(maxBytes).toByteArray() }
            val body = if (keepBytes && status in 200..299) "" else bytes?.toString(Charsets.UTF_8) ?: ""
            HttpAnswer(status, body, opened.getHeaderField("ETag"), if (keepBytes) bytes else null, opened.getHeaderField("X-Vpn-Subscription"))
        } catch (e: Exception) {
            failure = PollFailure.of(e)
            reason = UnreachableReason.of(e)
            null
        } finally {
            connection?.disconnect()
        }
    }
}
