package local.tagent.android.keyboard.voice

import android.content.Context
import android.net.Uri
import android.os.Bundle
import local.tagent.android.core.ImeBridge

/** The calls to the app's main process (ImeBridgeProvider). Each blocks until it answers: never on the main thread. */
object BridgeClient {
    private fun base(context: Context) = Uri.parse("content://" + context.packageName + ImeBridge.AUTHORITY_SUFFIX)

    /** The engine's dictionary or word list ([path]) as the app's main process reads it; throws when it cannot. Blocks: never on the main thread. */
    fun fileStream(context: Context, path: String): java.io.InputStream =
        context.contentResolver.openInputStream(Uri.withAppendedPath(base(context), path)) ?: throw java.io.IOException("no stream")

    fun call(context: Context, method: String, extras: Bundle? = null): Bundle? = try {
        context.contentResolver.call(base(context), method, null, extras)
    } catch (e: Exception) {
        null
    }

    /** The settings of the app; [start] is null when it cannot be asked. */
    data class Settings(val voice: Boolean = true, val clipSend: Boolean = true, val start: String? = null, val wordSync: Boolean = false)

    fun settings(context: Context): Settings {
        val answer = call(context, ImeBridge.METHOD_SETTINGS) ?: return Settings()
        return Settings(answer.getBoolean(ImeBridge.SETTING_VOICE, true), answer.getBoolean(ImeBridge.SETTING_CLIP_SEND, true), answer.getString(ImeBridge.SETTING_START), answer.getBoolean(ImeBridge.SETTING_WORD_SYNC, false))
    }

    fun setStart(context: Context, start: String): Boolean =
        call(context, ImeBridge.METHOD_SET_SETTING, Bundle().apply { putString(ImeBridge.EXTRA_NAME, ImeBridge.SETTING_START); putString(ImeBridge.EXTRA_VALUE, start) }) != null

    fun set(context: Context, name: String, on: Boolean): Boolean =
        call(context, ImeBridge.METHOD_SET_SETTING, Bundle().apply { putString(ImeBridge.EXTRA_NAME, name); putBoolean(ImeBridge.EXTRA_ON, on) }) != null
}
