package local.tagent.android

import android.content.Context
import android.os.Build
import local.tagent.android.core.DeviceName
import local.tagent.android.core.RouteLog
import java.io.File

/**
 * The phone's copy of "Recent connections" (docs/design/vpn-log.md): the core holds the newest entries in memory, [pull] takes them into
 * `noBackup/vpn/routes.jsonl` (kept 3 days) and into the list that waits for the engine (`routes-pending.jsonl`). Pulls happen at wake-ups the phone has
 * anyway, when the screen is shown and before the core stops: no timer. Blocking: call [pull] and [upload] off the main thread.
 */
object RouteStore {
    private val lock = Any()
    @Volatile private var unsupported = false
    private val device = DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    private fun dir(context: Context) = File(context.applicationContext.noBackupFilesDir, "vpn").also { it.mkdirs() }
    private fun kept(context: Context) = File(dir(context), "routes.jsonl")
    private fun waiting(context: Context) = File(dir(context), "routes-pending.jsonl")

    private fun readFile(file: File): List<RouteLog.Entry> = try { if (file.isFile) RouteLog.read(file.readText()) else emptyList() } catch (e: Exception) { emptyList() }

    private fun writeFile(file: File, entries: List<RouteLog.Entry>) {
        try {
            if (entries.isEmpty()) file.delete() else file.writeText(entries.joinToString("") { RouteLog.line(it) + "\n" })
        } catch (e: Exception) { /* the log is optional */ }
    }

    fun list(context: Context): List<RouteLog.Entry> = synchronized(lock) { RouteLog.trimmed(readFile(kept(context)), System.currentTimeMillis()) }

    /** Takes what the running core holds. `all`: also the failures that still wait for a retry (before the core ends). */
    fun pull(context: Context, all: Boolean = false, timeoutMs: Int = 4_000) {
        val answer = CaptureClient.call(context, "routes", if (all) "{\"all\":true}" else "", timeoutMs) ?: return
        val packages = context.packageManager
        val names = HashMap<Int, String>()
        val entries = RouteLog.fromCore(answer) { uid -> names.getOrPut(uid) { packages.getPackagesForUid(uid)?.minOrNull().orEmpty() } }
        if (entries.isEmpty() || !VpnStore(context).recordRoutes) return
        val now = System.currentTimeMillis()
        synchronized(lock) {
            writeFile(kept(context), RouteLog.trimmed(RouteLog.merged(readFile(kept(context)), entries), now))
            writeFile(waiting(context), RouteLog.trimmed(RouteLog.merged(readFile(waiting(context)), entries), now))
        }
    }

    /** "Record routes": kept on the phone and sent to a running core, which forgets what it holds when off. */
    fun setRecording(context: Context, on: Boolean) {
        VpnStore(context).recordRoutes = on
        val app = context.applicationContext
        Live.background {
            if (VpnRuntime.running) CaptureClient.call(app, "routes", "{\"record\":$on}", 4_000)
            if (!on) synchronized(lock) { writeFile(waiting(app), emptyList()) }
        }
    }

    private fun call(context: Context, method: String, body: String?): HttpAnswer? {
        val base = VpnSync.engineBase(context) ?: return null
        return HttpCall(
            method, base.trimEnd('/') + "/api/android-app/vpn-log/routes", VpnSync.cookieOf(base), "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
            mapOf("X-Requested-With" to "XMLHttpRequest", "X-T-Agent-Device" to device), readTimeoutMs = 10_000, maxBytes = 4 * 1024, jsonBody = body,
        ).execute()
    }

    /** Sends what waits. An engine without the route (404) is not asked again in this process. */
    fun upload(context: Context) {
        if (unsupported) return
        val app = context.applicationContext
        val entries = synchronized(lock) { RouteLog.trimmed(readFile(waiting(app)), System.currentTimeMillis()) }
        for (batch in entries.chunked(RouteLog.UPLOAD_ENTRIES)) {
            val answer = call(app, "POST", RouteLog.uploadBody(batch)) ?: return
            MainEngineFlag.note(app, answer)
            if (answer.status == 404) { unsupported = true; return }
            if (answer.status != 200 && answer.status != 400 && answer.status != 413) return
            val sent = batch.toSet()
            synchronized(lock) { writeFile(waiting(app), readFile(waiting(app)).filterNot { it in sent }) }
        }
    }

    /** Clear: forgets the phone's copy and what waits, and asks the engine to delete its copy. `then(false)` when the engine could not be told. */
    fun clear(context: Context, then: (Boolean) -> Unit) {
        val app = context.applicationContext
        Live.background {
            if (VpnRuntime.running) CaptureClient.call(app, "routes", "{\"all\":true}", 4_000)
            synchronized(lock) { writeFile(kept(app), emptyList()); writeFile(waiting(app), emptyList()) }
            val answer = call(app, "DELETE", null)
            val told = answer != null && answer.status == 200
            Live.post { then(told) }
        }
    }

    /** A wake-up the phone has anyway. */
    fun wake(context: Context) {
        val app = context.applicationContext
        Live.background {
            try {
                pull(app)
                upload(app)
            } catch (e: Throwable) { /* the VPN goes on */ }
        }
    }
}
