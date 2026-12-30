package local.tagent.android.keyboard.clip

import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import android.provider.Settings
import local.tagent.android.core.ClipMarks
import local.tagent.android.core.ImeBridge
import local.tagent.android.keyboard.core.ClipAutoSend
import local.tagent.android.keyboard.core.CopiedClip
import local.tagent.android.keyboard.voice.BridgeClient
import java.util.concurrent.Executors

/**
 * While T-Input is the selected keyboard, hands a new copy to the app, which sends it to the shared clipboard ("Clipboard auto-send" in
 * docs/design/input.md). The rules are [ClipAutoSend]; nothing is logged and nothing of the text is kept.
 */
class ClipSender(private val context: Context, private val preferences: SharedPreferences, private val passwordField: () -> Boolean) {
    private val manager = context.getSystemService(ClipboardManager::class.java)
    private val rules = ClipAutoSend(preferences.getLong(KEY_HANDLED, 0L))
    private val worker = Executors.newSingleThreadExecutor()
    private val listener = ClipboardManager.OnPrimaryClipChangedListener { look(late = false) }

    fun start() = manager.addPrimaryClipChangedListener(listener)

    fun stop() {
        manager.removePrimaryClipChangedListener(listener)
        worker.shutdown()
    }

    /** Looks at the clip: as it changes, and ([late]) when the keyboard is shown. */
    fun look(late: Boolean) {
        if (!selected()) return
        val clip = try { read() } catch (e: RuntimeException) { null } ?: return
        val password = passwordField()
        val now = System.currentTimeMillis()
        if (worker.isShutdown) return
        worker.execute {
            val enabled = BridgeClient.settings(context).clipSend
            val decision = rules.decide(clip, now, enabled, password, late)
            preferences.edit().putLong(KEY_HANDLED, rules.handled).apply()
            if (decision == ClipAutoSend.Decision.SEND) {
                BridgeClient.call(context, ImeBridge.METHOD_CLIP, Bundle().apply { putString(ImeBridge.EXTRA_TEXT, clip.text) })
            }
        }
    }

    private fun selected() =
        Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.startsWith(context.packageName + "/") == true

    private fun read(): CopiedClip? {
        val clip = manager.primaryClip ?: return null
        val description: ClipDescription = clip.description
        val item = if (clip.itemCount > 0) clip.getItemAt(0) else null
        val extras = description.extras
        return CopiedClip(
            // Text only: a picture or a file has an address, not text (coerceToText would fetch it).
            text = item?.text?.toString(),
            label = description.label?.toString(),
            sensitive = extras != null && ClipAutoSend.SENSITIVE_EXTRAS.any { extras.getBoolean(it, false) },
            received = extras?.getBoolean(ClipMarks.RECEIVED_EXTRA, false) == true,
            copiedAt = description.timestamp,
        )
    }

    private companion object {
        const val KEY_HANDLED = "clip_handled"
    }
}
