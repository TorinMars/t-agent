package local.tagent.android

import android.app.Application
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import local.tagent.android.core.CrashReport
import local.tagent.android.core.VpnLogEvents
import java.io.File

/**
 * The crash recorder ("The crash recorder" in docs/design/android-app.md): an uncaught exception is written to `noBackup/vpn/crash-pending.jsonl` at once (one VPN
 * log line of the kind `crash`) and sent to the engine if that takes at most 3 seconds; at the next start the file goes into the VPN log's normal path, and the
 * system's record of how the process ended (ApplicationExitInfo, Android 11 and later: a crash, a native crash, a "not responding") is added for what was not
 * sent yet. Nothing here may throw: a failing recorder must never hide the crash it records.
 */
object CrashRecord {
    private const val PREFS = "crash_record"
    private const val LAST_EXIT = "exit_ms"
    private const val SEND_WAIT_MS = 3000L

    private fun file(app: Context) = File(File(app.noBackupFilesDir, "vpn").also { it.mkdirs() }, "crash-pending.jsonl")

    /** First thing in [Application.onCreate]. */
    fun install(app: Application) {
        try {
            val previous = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, error ->
                try { handle(app, thread, error) } catch (e: Throwable) { /* the recorder never throws */ }
                if (previous != null) previous.uncaughtException(thread, error)
            }
        } catch (e: Throwable) { /* no recorder */ }
    }

    private fun handle(app: Application, thread: Thread, error: Throwable) {
        val line = VpnLogEvents.line(CrashReport.crash(System.currentTimeMillis(), thread.name, BuildConfig.VERSION_NAME, error))
        val target = file(app)
        target.writeText(line + "\n")
        var taken = false
        val sender = Thread { try { taken = VpnLog.sendNow(app, listOf(line)) } catch (e: Throwable) { /* the file stays */ } }
        sender.isDaemon = true
        sender.start()
        sender.join(SEND_WAIT_MS)
        if (taken) target.delete()
    }

    /** At the start, on a thread of its own: what the last run left goes into the VPN log. */
    fun onStart(app: Application) {
        val thread = Thread {
            try {
                val target = file(app)
                if (target.isFile) {
                    val event = target.readLines().firstNotNullOfOrNull { VpnLogEvents.parse(it) }
                    if (event != null) VpnLog.record(app, event)
                    target.delete()
                }
                recordExits(app)
                VpnLog.upload(app, force = true)
            } catch (e: Throwable) { /* the recorder never throws */ }
        }
        thread.isDaemon = true
        thread.start()
    }

    private fun recordExits(app: Application) {
        if (Build.VERSION.SDK_INT < 30) return
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val last = prefs.getLong(LAST_EXIT, 0L)
        val manager = app.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return
        val exits = manager.getHistoricalProcessExitReasons(app.packageName, 0, 5).map { info ->
            val reason = when (info.reason) {
                android.app.ApplicationExitInfo.REASON_CRASH -> "crash"
                android.app.ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash-native"
                android.app.ApplicationExitInfo.REASON_ANR -> "anr"
                else -> "other"
            }
            val trace = if (reason == "crash" || reason == "other") null else try {
                info.traceInputStream?.use { stream ->
                    val buffer = ByteArray(CrashReport.TRACE_CHARS)
                    var size = 0
                    while (size < buffer.size) { val n = stream.read(buffer, size, buffer.size - size); if (n <= 0) break; size += n }
                    String(buffer, 0, size, Charsets.UTF_8)
                }
            } catch (e: Throwable) { null }
            CrashReport.Exit(info.timestamp, reason, info.description, trace)
        }
        val fresh = CrashReport.newExits(exits, last)
        for (exit in fresh) VpnLog.record(app, CrashReport.exitEvent(exit, BuildConfig.VERSION_NAME))
        val newest = exits.maxOfOrNull { it.atMs } ?: return
        if (newest > last) prefs.edit().putLong(LAST_EXIT, newest).apply()
    }
}
