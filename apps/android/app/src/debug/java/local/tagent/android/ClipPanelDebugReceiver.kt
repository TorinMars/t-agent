package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import local.tagent.android.core.ClipEntry
import local.tagent.android.core.ClipList
import java.io.File

/**
 * Debug builds only: stand-in entries for the panel "Recent clipboard" on the emulator, which has no second device ("The recent list at the floating line"
 * in docs/design/shared-clipboard.md). `--es list some|empty|fail|slow|off` chooses what the next requests answer and counts the shared clipboard as on
 * (`off`: as off, and the stand-in goes); `--ez open true` opens the panel at the floating line. A tap on an entry copies it the real way.
 * `adb -s emulator-5554 shell am broadcast -n local.tagent.android/.ClipPanelDebugReceiver --es list some --ez open true`
 */
class ClipPanelDebugReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        val list = intent.getStringExtra("list")
        if (list != null) {
            val on = list != "off"
            PrefsStore(app, "tagent_clipboard").apply {
                putBoolean("enabled", on)
                putBoolean("share", on)
            }
            ClipboardSync.recentStandIn = if (!on) null else {
                val entries = if (list == "empty") emptyList() else entries(app)
                val answer: () -> ClipList? = {
                    if (list == "slow") Thread.sleep(8000)
                    if (list == "fail") null else ClipList(entries, enabled = true, share = true)
                }
                answer
            }
        }
        if (intent.getBooleanExtra("open", false)) FloatBallHub.listener?.openRecentClipboard()
    }

    private fun entries(context: Context): List<ClipEntry> {
        val now = System.currentTimeMillis()
        fun entry(id: String, ago: Long, text: String, kind: String = "text", truncated: Boolean = false) = ClipEntry(
            id = id, kind = kind, text = text, truncated = truncated, mime = if (kind == "image") "image/png" else "text/plain",
            createdAt = now - ago, sourceKind = "engine", sourceId = "debug", sourceName = "Debug computer",
        )
        picture(context, "debug-picture")
        val minute = 60_000L
        return listOf(
            entry("debug-short", 20_000, "npm run test:quick"),
            entry("debug-long", 5 * minute, "A long line of copied text that does not fit on one line of the panel and goes on well past the second line, so it ends with an ellipsis there."),
            entry("debug-lines", 42 * minute, "first line\n\n\tsecond line\nthird line"),
            // Chinese user content, written with escapes.
            entry("debug-chinese", 70 * minute, "\u5171\u4eab\u526a\u8d34\u677f\u91cc\u7684\u4e2d\u6587\u5185\u5bb9\uff0c\u7528\u6765\u68c0\u67e5\u6362\u884c\u548c\u7701\u7565\u53f7\u662f\u5426\u6b63\u5e38"),
            entry("debug-picture", 2 * 60 * minute, "", kind = "image"),
            // Cut in the list: the whole text cannot be fetched without an engine, so a tap shows the failure.
            entry("debug-cut", 26 * 60 * minute, "A cut entry that cannot be fetched", truncated = true),
            entry("debug-old", 5 * 24 * 60 * minute, "Old entry"),
            entry("debug-old2", 6 * 24 * 60 * minute, "Older entry"),
            entry("debug-old3", 7 * 24 * 60 * minute, "The oldest entry"),
        )
    }

    private fun picture(context: Context, id: String) {
        val bitmap = Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.rgb(0x1e, 0x88, 0xe5))
        canvas.drawCircle(160f, 120f, 80f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(0xff, 0xc1, 0x07) })
        val folder = File(context.cacheDir, "clipboard").apply { mkdirs() }
        File(folder, "$id.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
