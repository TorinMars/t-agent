package local.tagent.android.core

// The settings of the keyboard T-Input: the two switches that send something off the phone ("Voice input" and "Clipboard auto-send" in
// docs/design/input.md) and the language it starts in. Kept by the main process: the keyboard's screen reads and writes them through ImeBridgeProvider, and `tcli phone` too.
// Per device on purpose: they guard what this phone sends and follow how it is typed on. No android.* import (KeyboardSettingsTest).

class KeyboardSettings(private val store: KeyValueStore) {
    var voice: Boolean
        get() = store.getBoolean(VOICE_KEY, true)
        set(value) = store.putBoolean(VOICE_KEY, value)

    var clipSend: Boolean
        get() = store.getBoolean(CLIP_SEND_KEY, true)
        set(value) = store.putBoolean(CLIP_SEND_KEY, value)

    /** Word sync of the learned words: off until the person turns it on here ("Learned words" in docs/design/input.md). */
    var wordSync: Boolean
        get() = store.getBoolean(WORD_SYNC_KEY, false)
        set(value) = store.putBoolean(WORD_SYNC_KEY, value)

    /** The language the keyboard starts in: one of [STARTS]. */
    var start: String
        get() = store.getString(START_KEY)?.takeIf { it in STARTS } ?: STARTS.first()
        set(value) {
            if (value in STARTS) store.putString(START_KEY, value)
        }

    /** Sets the switch the keyboard names; false for another name. */
    fun set(name: String?, on: Boolean): Boolean {
        when (name) {
            ImeBridge.SETTING_VOICE -> voice = on
            ImeBridge.SETTING_CLIP_SEND -> clipSend = on
            ImeBridge.SETTING_WORD_SYNC -> wordSync = on
            else -> return false
        }
        return true
    }

    companion object {
        const val PREFS = "tagent_keyboard"
        const val VOICE_KEY = "voice"
        const val CLIP_SEND_KEY = "clip_send"
        const val START_KEY = "start_in"
        const val WORD_SYNC_KEY = "word_sync"

        /** The first is the default. */
        val STARTS = listOf("english", "chinese", "last")
    }
}
