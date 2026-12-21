package local.tagent.android

import android.app.Application
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import local.tagent.android.core.CrashReport
import local.tagent.android.core.VpnLogEvents
import java.io.File

/**
 * The crash recorder ("The crash recorder" in docs/design/android-crash-reports.md): an uncaught exception is written at once, and synchronously, to a file of its
 * own in `noBackup/vpn/crash-pending/` (one VPN log line of the kind `crash`: the whole cause chain, see core/CrashReport.kt) and sent to the engine if that takes at
 * most 3 seconds; at the next start each file that is left goes into the VPN log's normal path, and the system's record of how the process ended
 * (ApplicationExitInfo, Android 11 and later: a crash, a native crash, a "not responding") is added for what was not sent yet. A file of its own per crash,
 * because a crash loop must not make one start delete or overwrite the record of the other. Nothing here may throw: a failing recorder must never hide the
 * crash it records.
 */
object CrashRecord {
    private const val PREFS = "crash_record"
    private const val LAST_EXIT = "exit_ms"
    private const val LAST_MS = "last_ms"
    private const val LAST_APP = "last_app"
    private const val LAST_ROOT = "last_root"
    private const val HANDLER_TIMES = "handler_ms"
    private const val SEND_WAIT_MS = 3000L
    private const val KEEP_FILES = 20
    @Volatile private var installed = false

    private fun dir(app: Context) = File(File(app.noBackupFilesDir, "vpn").also { it.mkdirs() }, "crash-pending").also { it.mkdirs() }

    private fun versionCode(): Int = BuildConfig.VERSION_CODE

    private fun os(): String = CrashReport.osText(Build.VERSION.RELEASE, Build.VERSION.SDK_INT)

    /** Before anything else in the app ([Application.attachBaseContext], so that a crash of a content provider is seen too); a second call does nothing. */
    fun install(app: Application) {
        if (installed) return
        try {
            installed = true
            val previous = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, error ->
                try { handle(app, thread, error) } catch (e: Throwable) { /* the recorder never throws */ }
                if (previous != null) previous.uncaughtException(thread, error)
            }
        } catch (e: Throwable) { /* no recorder */ }
    }

    /** Writes [line] to a new file and forces it to the disk before returning; null when it could not be written. */
    private fun write(app: Context, line: String, atMs: Long): File? {
        return try {
            val target = File(dir(app), "crash-$atMs-${System.nanoTime() % 100000}.jsonl")
            java.io.FileOutputStream(target).use { stream ->
                stream.write((line + "\n").toByteArray(Charsets.UTF_8))
                stream.flush()
                stream.fd.sync()
            }
            target
        } catch (e: Throwable) { null }
    }

    private fun handle(app: Application, thread: Thread, error: Throwable) {
        val now = System.currentTimeMillis()
        // The full record first; when building it fails (an exhausted stack or memory) the small one, so that the class of the crash is never lost.
        val event = try { CrashReport.crash(now, thread.name, BuildConfig.VERSION_NAME, error, versionCode(), os()) } catch (e: Throwable) { CrashReport.minimal(now, thread.name, BuildConfig.VERSION_NAME, error) }
        val line = VpnLogEvents.line(event)
        val target = write(app, line, now)
        remember(app, now, event)
        var taken = false
        val sender = Thread { try { taken = VpnLog.sendNow(app, listOf(line)) } catch (e: Throwable) { /* the file stays */ } }
        sender.isDaemon = true
        sender.start()
        sender.join(SEND_WAIT_MS)
        if (taken) target?.delete()
    }

    /** The last crash for About, and the times of the handler's records (to tell an exit that the handler never saw); written with commit() because the process is dying. */
    private fun remember(app: Context, atMs: Long, event: VpnLogEvents.Event) {
        try {
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val times = (prefs.getString(HANDLER_TIMES, "") ?: "").split(',').mapNotNull { it.toLongOrNull() }.takeLast(9) + atMs
            prefs.edit()
                .putLong(LAST_MS, atMs).putString(LAST_APP, BuildConfig.VERSION_NAME)
                .putString(LAST_ROOT, (event.fields["root"] ?: event.fields["exc"]) as? String ?: "")
                .putString(HANDLER_TIMES, times.joinToString(",")).commit()
        } catch (e: Throwable) { /* the recorder never throws */ }
    }

    /** The last crash this app recorded, for App settings › About; null when there was none. */
    fun last(app: Context): CrashReport.Last? {
        return try {
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val at = prefs.getLong(LAST_MS, 0L)
            if (at <= 0L) null else CrashReport.Last(at, prefs.getString(LAST_APP, "").orEmpty(), prefs.getString(LAST_ROOT, "").orEmpty())
        } catch (e: Throwable) { null }
    }

    /** At the start, on a thread of its own: what the last runs left goes into the VPN log. */
    fun onStart(app: Application) {
        val thread = Thread {
            try {
                val folder = dir(app)
                // The one file of the older recorder is read like the others.
                val old = File(folder.parentFile, "crash-pending.jsonl")
                val files = ((folder.listFiles()?.toList() ?: emptyList()) + (if (old.isFile) listOf(old) else emptyList())).sortedBy { it.name }
                for ((index, target) in files.withIndex()) {
                    // Only the files seen here are deleted: a crash of this run writes its own file.
                    if (index < files.size - KEEP_FILES) { target.delete(); continue }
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
        val handlerTimes = (prefs.getString(HANDLER_TIMES, "") ?: "").split(',').mapNotNull { it.toLongOrNull() }
        // The version is the one running now: the system's record does not say which version crashed.
        for (exit in fresh) {
            val bare = if (exit.reason == "crash") !CrashReport.handled(exit.atMs, handlerTimes) else null
            VpnLog.record(app, CrashReport.exitEvent(exit, BuildConfig.VERSION_NAME, versionCode(), os(), bare))
        }
        val newest = exits.maxOfOrNull { it.atMs } ?: return
        if (newest > last) prefs.edit().putLong(LAST_EXIT, newest).apply()
    }
}
