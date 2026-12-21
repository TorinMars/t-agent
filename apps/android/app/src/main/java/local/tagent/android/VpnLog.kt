package local.tagent.android

import android.content.Context
import android.os.Build
import local.tagent.android.core.DeviceName
import local.tagent.android.core.EngineMode
import local.tagent.android.core.VpnLogEvents
import java.io.File

/**
 * The phone's part of the VPN log ("The VPN log" in docs/design/vpn-log.md): the app's own VPN events are kept (at most 500, in memory and in the file
 * `noBackup/vpn/log-pending.jsonl`, at most 1 MB, the oldest dropped) so nothing is lost while the engine cannot be reached, and are sent to the engine
 * (`POST /api/android-app/vpn-log`, which writes them to its log with `src: "phone"`) at moments the app wakes anyway: the end of a poll, the start and the end of
 * the VPN, the screen turning on. No timer, no wake-up of its own. An engine without the route (404) is not asked again in this process: the file keeps the
 * events until its cap. The events and their limits are in core/VpnLogEvents.kt (no names of servers, no addresses, no secrets).
 */
object VpnLog {
    private val lock = Any()
    private var lines: MutableList<String>? = null
    private var file: File? = null
    @Volatile private var unsupported = false
    @Volatile private var uploading = false
    @Volatile private var lastUploadMs: Long? = null
    private val hint = VpnLogEvents.HintTracker()
    private var summaryAtMs: Long? = null
    private var summaryBase: local.tagent.android.core.PowerCounts? = null
    private val device = DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    private fun init(context: Context) {
        synchronized(lock) {
            if (lines != null) return
            val target = File(File(context.applicationContext.noBackupFilesDir, "vpn").also { it.mkdirs() }, "log-pending.jsonl")
            file = target
            val saved = try { if (target.isFile) VpnLogEvents.readLines(target.readText()) else emptyList() } catch (e: Exception) { emptyList() }
            val kept = VpnLogEvents.trimmed(saved)
            lines = kept.toMutableList()
            if (kept.size != saved.size) rewrite()
        }
    }

    /** Writes the whole file from the list (only after a trim or an upload; an added event is appended). */
    private fun rewrite() {
        val target = file ?: return
        try { target.writeText(lines.orEmpty().joinToString("") { it + "\n" }) } catch (e: Exception) { /* the log is optional */ }
    }

    /** Keeps one event; never throws (the VPN does not depend on the log). */
    fun record(context: Context, event: VpnLogEvents.Event) {
        try {
            init(context)
            val line = VpnLogEvents.line(event)
            synchronized(lock) {
                val before = lines ?: return
                val next = VpnLogEvents.appended(before, line)
                if (next === before) return
                val appendOnly = next.size == before.size + 1 && next.first() == before.firstOrNull()
                lines = next.toMutableList()
                if (appendOnly) { try { file?.appendText(line + "\n") } catch (e: Exception) { /* the log is optional */ } } else rewrite()
            }
        } catch (e: RuntimeException) { /* the log is optional */ }
    }

    fun record(context: Context, events: List<VpnLogEvents.Event>) { events.forEach { record(context, it) } }

    /**
     * A wake-up the app has anyway (a poll ended, the screen turned on): the hint is looked at, the hourly summary is made when it is due, and the events are
     * sent when some wait. Cheap when nothing changed.
     */
    fun wake(context: Context, force: Boolean = false) {
        try {
            val app = context.applicationContext
            val now = System.currentTimeMillis()
            val hintNow = EngineMode.hint(VpnRuntime.engineTests && VpnRuntime.status == VpnRuntime.Status.ON, now, VpnRuntime.engineReport, VpnRuntime.startedMs, VpnRuntime.engineCantReachSinceMs, VpnRuntime.pollWaitMs, VpnRuntime.awakeSinceMs)
            record(app, hint.update(hintNow, now))
            summary(app, now)
            upload(app, force)
        } catch (e: RuntimeException) { /* the log is optional */ }
    }

    /** Once per hour, while the VPN runs: the wake-ups of that hour from the counters of the Battery section. */
    private fun summary(app: Context, now: Long) {
        val current = PowerCounters.snapshot()
        val last = summaryAtMs
        if (last == null || summaryBase == null) { summaryAtMs = now; summaryBase = current; return }
        if (!VpnLogEvents.pollSummaryDue(last, now)) return
        val base = summaryBase ?: return
        summaryAtMs = now
        summaryBase = current
        if (VpnRuntime.running) record(app, VpnLogEvents.pollSummary(now, base, current))
    }

    /**
     * Sends [batch] (lines of [VpnLogEvents.line]) at once, blocking, without touching the pending list: the crash recorder's own send. True when the engine
     * took at least one event of it ("accepted" in its answer) or will never take it (400, 413); a 200 that accepted nothing keeps the file, so that the next
     * start sends the record through the normal path; never throws.
     */
    fun sendNow(context: Context, batch: List<String>): Boolean {
        try {
            val app = context.applicationContext
            val base = EngineNodesRunner.engineBase(app) ?: return false
            val answer = HttpCall(
                "POST", base.trimEnd('/') + "/api/android-app/vpn-log", EngineNodesRunner.cookieOf(base), "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
                mapOf("X-Requested-With" to "XMLHttpRequest", "X-T-Agent-Device" to device), readTimeoutMs = 2_000, maxBytes = 4 * 1024, jsonBody = VpnLogEvents.body(batch),
            ).execute() ?: return false
            if (answer.status == 400 || answer.status == 413) return true
            if (answer.status != 200) return false
            val accepted = ((runCatching { local.tagent.android.core.Json.parse(answer.body) }.getOrNull() as? Map<*, *>)?.get("accepted") as? Number)?.toInt()
            return accepted == null || accepted > 0
        } catch (e: Throwable) {
            return false
        }
    }

    /** Sends what waits, in uploads of at most 500 events and 200 KB; [force] ignores the 20 s gap (the start and the end of the VPN). */
    fun upload(context: Context, force: Boolean = false) {
        val app = context.applicationContext
        if (unsupported || uploading) return
        init(app)
        val now = System.currentTimeMillis()
        val waiting = synchronized(lock) { lines.orEmpty().toList() }
        if (!VpnLogEvents.uploadDue(waiting.size, lastUploadMs, now, force)) return
        val base = EngineNodesRunner.engineBase(app) ?: return
        uploading = true
        lastUploadMs = now
        Live.background {
            try {
                for (batch in VpnLogEvents.batches(waiting)) {
                    val answer = HttpCall(
                        "POST", base.trimEnd('/') + "/api/android-app/vpn-log", EngineNodesRunner.cookieOf(base), "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
                        mapOf("X-Requested-With" to "XMLHttpRequest", "X-T-Agent-Device" to device), readTimeoutMs = 10_000, maxBytes = 4 * 1024, jsonBody = VpnLogEvents.body(batch),
                    ).execute() ?: break
                    MainEngineFlag.note(app, answer)
                    if (answer.status == 404) { unsupported = true; break }
                    // 200: taken. 400 and 413: the engine will never take this batch, so it is dropped. Anything else (429, 5xx, the main-engine refusal) is tried again later.
                    if (answer.status == 200 || answer.status == 400 || answer.status == 413) {
                        val sent = batch.toSet()
                        synchronized(lock) { lines = lines.orEmpty().filterNot { it in sent }.toMutableList(); rewrite() }
                    } else break
                }
            } catch (e: RuntimeException) { /* the events stay for the next time */ } finally { uploading = false }
        }
    }
}
