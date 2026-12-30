package local.tagent.android.keyboard.voice

import android.content.Context
import android.net.Uri
import android.os.Bundle
import local.tagent.android.core.ImeBridge

/** The calls to the app's main process (ImeBridgeProvider). Each blocks until it answers: never on the main thread. */
object BridgeClient {
    private fun base(context: Context) = Uri.parse("content://" + context.packageName + ImeBridge.AUTHORITY_SUFFIX)

    /** The engine's dictionary as the app's main process reads it; throws when it cannot. Blocks: never on the main thread. */
    fun dictionaryStream(context: Context): java.io.InputStream =
        context.contentResolver.openInputStream(Uri.withAppendedPath(base(context), ImeBridge.DICTIONARY_PATH)) ?: throw java.io.IOException("no stream")

    fun call(context: Context, method: String, extras: Bundle? = null): Bundle? = try {
        context.contentResolver.call(base(context), method, null, extras)
    } catch (e: Exception) {
        null
    }

    /** The switches of the app, with their defaults (both on) when it cannot be asked. */
    fun settings(context: Context): Pair<Boolean, Boolean> {
        val answer = call(context, ImeBridge.METHOD_SETTINGS)
        return (answer?.getBoolean(ImeBridge.SETTING_VOICE, true) ?: true) to (answer?.getBoolean(ImeBridge.SETTING_CLIP_SEND, true) ?: true)
    }

    fun set(context: Context, name: String, on: Boolean): Boolean =
        call(context, ImeBridge.METHOD_SET_SETTING, Bundle().apply { putString(ImeBridge.EXTRA_NAME, name); putBoolean(ImeBridge.EXTRA_ON, on) }) != null
}
