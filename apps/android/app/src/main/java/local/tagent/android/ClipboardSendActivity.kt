package local.tagent.android

import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.widget.Toast
import local.tagent.android.core.ClipSend
import local.tagent.android.core.SharedClipboard
import java.io.ByteArrayOutputStream

/** What is to be sent, or why nothing is. */
private class Payload(val text: String? = null, val image: ByteArray? = null, val refused: ClipSend? = null)

/**
 * The one-tap sends ("Phase 2: the Android app" in docs/design/shared-clipboard.md): an activity with no window of its own reads what is to be sent
 * while it is in front (Android 10 and later let only the app with the focus read the clipboard), closes, sends it and says how that went.
 */
abstract class ClipSendBase : Activity() {
    private var started = false

    /** Reads [read] off the main thread while the activity (and its right to the content) still lives, then closes and sends. */
    protected fun send(read: (Context) -> Any) {
        if (started) return
        started = true
        val app = applicationContext
        Live.background {
            val payload = try { read(this) as Payload } catch (e: Exception) { Payload(refused = ClipSend.UNSUPPORTED) } catch (e: OutOfMemoryError) { Payload(refused = ClipSend.TOO_LARGE) }
            Live.post { finish() }
            val result = payload.refused ?: try {
                val image = payload.image
                if (image != null) {
                    ClipboardSync.send(app) { SharedClipboard.imageBody(Base64.encodeToString(image, Base64.NO_WRAP), it) }
                } else {
                    ClipboardSync.send(app) { SharedClipboard.textBody(payload.text.orEmpty(), it) }
                }
            } catch (e: OutOfMemoryError) {
                ClipSend.TOO_LARGE
            }
            Live.post {
                val texts = AppLocale.texts(app)
                Toast.makeText(app, Words.clipSend(texts, result), Toast.LENGTH_SHORT).show()
            }
        }
    }
}

/** "Send clipboard": the Quick Settings tile, the ongoing notification's button, the floating ball's gesture and App settings. Not exported. */
class ClipboardSendActivity : ClipSendBase() {
    companion object {
        fun intent(context: Context): Intent = Intent(context, ClipboardSendActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        val clip = try { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip } catch (e: RuntimeException) { null }
        send { context ->
            val item = if (clip != null && clip.itemCount > 0) clip.getItemAt(0) else null
            val description = clip?.description
            val received = description?.label == SharedClipboard.CLIP_LABEL || (Build.VERSION.SDK_INT >= 24 && description?.extras?.getBoolean(SharedClipboard.RECEIVED_EXTRA) == true)
            val uri = item?.uri
            when {
                item == null -> Payload(refused = ClipSend.EMPTY)
                received -> Payload(refused = ClipSend.ALREADY)
                uri != null && context.contentResolver.getType(uri)?.startsWith("image/") == true -> picture(context, uri)
                else -> words(item.text?.toString() ?: if (uri == null) item.coerceToText(context)?.toString() else uri.toString())
            }
        }
    }
}

/** "Shared clipboard" in other apps' share sheets: a text or a picture. Exported, so it takes only what the sharing app itself can give. */
class ClipboardShareActivity : ClipSendBase() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent?.action != Intent.ACTION_SEND) {
            finish()
            return
        }
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        @Suppress("DEPRECATION")
        val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        val image = intent.type?.startsWith("image/") == true
        send { context -> if (image && uri != null) picture(context, uri) else words(text) }
    }
}

private fun words(text: String?): Payload = when {
    text.isNullOrEmpty() -> Payload(refused = ClipSend.EMPTY)
    SharedClipboard.textTooLarge(text) -> Payload(refused = ClipSend.TOO_LARGE)
    else -> Payload(text = text)
}

/** The bytes of a picture another app gives: PNG and JPEG as they are, any other type as PNG (JPEG when the PNG is too large). */
private fun picture(context: Context, uri: Uri): Payload {
    // Only another app's content: never a file path or one of this app's own providers, which would name this app's private files.
    if (uri.scheme != "content" || uri.authority.orEmpty().startsWith(context.packageName)) return Payload(refused = ClipSend.UNSUPPORTED)
    val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (out.size() <= SharedClipboard.MAX_IMAGE_BYTES) {
            val read = input.read(buffer)
            if (read < 0) break
            out.write(buffer, 0, read)
        }
        out.toByteArray()
    } ?: return Payload(refused = ClipSend.UNSUPPORTED)
    if (bytes.isEmpty()) return Payload(refused = ClipSend.EMPTY)
    if (SharedClipboard.imageTooLarge(bytes.size)) return Payload(refused = ClipSend.TOO_LARGE)
    if (SharedClipboard.imageType(bytes) != null) return Payload(image = bytes)
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return Payload(refused = ClipSend.UNSUPPORTED)
    for (format in listOf(Bitmap.CompressFormat.PNG, Bitmap.CompressFormat.JPEG)) {
        val out = ByteArrayOutputStream()
        bitmap.compress(format, 90, out)
        if (!SharedClipboard.imageTooLarge(out.size())) return Payload(image = out.toByteArray())
    }
    return Payload(refused = ClipSend.TOO_LARGE)
}
