package local.tagent.android

import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.Base64
import androidx.core.content.FileProvider
import local.tagent.android.core.ClipEntry
import local.tagent.android.core.SharedClipboard
import java.io.File

/**
 * Debug builds only: hands the app an entry as if another device had copied it, for a check on the emulator, which has no second device ("The bubble at
 * the floating line" in docs/design/shared-clipboard.md). The entry goes the way a received one goes: onto the clipboard, then to the bubble; the engine's
 * two switches count as on. `--es text64 <base64 of the UTF-8 text>`, or `--ez picture true` for a made-up picture:
 * `adb -s emulator-5554 shell am broadcast -n local.tagent.android/.ClipBubbleDebugReceiver --es text64 aGVsbG8=`
 */
class ClipBubbleDebugReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        val picture = intent.getBooleanExtra("picture", false)
        val text = intent.getStringExtra("text64")?.let { String(Base64.decode(it, Base64.DEFAULT), Charsets.UTF_8) } ?: "Hello"
        val id = "debug-" + System.currentTimeMillis()
        val entry = ClipEntry(
            id = id, kind = if (picture) "image" else "text", text = if (picture) "" else text, truncated = false,
            mime = if (picture) "image/png" else "text/plain", createdAt = System.currentTimeMillis(), sourceKind = "engine", sourceId = "debug",
            sourceName = "Debug computer",
        )
        val clip = if (picture) pictureClip(app, id) else ClipData.newPlainText(SharedClipboard.CLIP_LABEL, text)
        ClipboardSync.put(app, clip)
        ClipboardSync.announce(app, clip, entry, appOn = true, phoneShares = true)
    }

    private fun pictureClip(context: Context, id: String): ClipData {
        val bitmap = Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.rgb(0x1e, 0x88, 0xe5))
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(0xff, 0xc1, 0x07) }
        canvas.drawCircle(160f, 120f, 80f, paint)
        val folder = File(context.cacheDir, "clipboard").apply { mkdirs() }
        val file = File(folder, "$id.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        return ClipData.newUri(context.contentResolver, SharedClipboard.CLIP_LABEL, uri)
    }
}
