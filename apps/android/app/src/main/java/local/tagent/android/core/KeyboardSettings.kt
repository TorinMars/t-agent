package local.tagent.android.core

// The two switches of the keyboard T-Input that send something off the phone ("Voice input" and "Clipboard auto-send" in docs/design/input.md), and
// what sharing is ready for. Kept by the main process: the keyboard's screen reads and writes them through ImeBridgeProvider, and `tcli phone` too.
// Per device on purpose: they guard what this phone sends. No android.* import (KeyboardSettingsTest).

class KeyboardSettings(private val store: KeyValueStore) {
    var voice: Boolean
        get() = store.getBoolean(VOICE_KEY, true)
        set(value) = store.putBoolean(VOICE_KEY, value)

    var clipSend: Boolean
        get() = store.getBoolean(CLIP_SEND_KEY, true)
        set(value) = store.putBoolean(CLIP_SEND_KEY, value)

    /** Sets the switch the keyboard names; false for another name. */
    fun set(name: String?, on: Boolean): Boolean {
        when (name) {
            ImeBridge.SETTING_VOICE -> voice = on
            ImeBridge.SETTING_CLIP_SEND -> clipSend = on
            else -> return false
        }
        return true
    }

    companion object {
        const val PREFS = "tagent_keyboard"
        const val VOICE_KEY = "voice"
        const val CLIP_SEND_KEY = "clip_send"
    }
}
