package local.tagent.android.core

// What the keyboard (process :ime) asks the app's main process through a provider that is not exported (ImeBridgeProvider): the login cookie, the
// engine's address and the person's switches live there ("Processes" in docs/design/app-merge.md). No android.* import.

object ImeBridge {
    /** The provider's authority is the app's package name plus this. */
    const val AUTHORITY_SUFFIX = ".imebridge"

    /** Answers the settings: [SETTING_VOICE], [SETTING_CLIP_SEND] and [SETTING_START]. */
    const val METHOD_SETTINGS = "settings"

    /** Sets one setting: extras [EXTRA_NAME] and [EXTRA_ON], or [EXTRA_VALUE] for [SETTING_START]. */
    const val METHOD_SET_SETTING = "set-setting"

    /** A short-lived speech token: answers [RESULT] (the HTTP status, 0 for none, -1 when the app is not signed in) and [BODY]. */
    const val METHOD_SPEECH_TOKEN = "speech-token"

    /** Sends a copied text ([EXTRA_TEXT]) to the shared clipboard; answers [RESULT] with a ClipSend name. */
    const val METHOD_CLIP = "clip"

    /**
     * The engine's copy of the keyboard's dictionary: answers [DICTIONARY_STATE] ("ready", "fetching" or "failed"), [DICTIONARY_SHA256] and
     * [DICTIONARY_SIZE]; null when the engine cannot be asked. The file itself is read from the provider's path [DICTIONARY_PATH].
     */
    const val METHOD_DICTIONARY = "dictionary"
    const val DICTIONARY_PATH = "dictionary"
    const val DICTIONARY_STATE = "state"
    const val DICTIONARY_SHA256 = "sha256"
    const val DICTIONARY_SIZE = "size"

    /** The same two for the English word frequency list. */
    const val METHOD_WORDS = "words"
    const val WORDS_PATH = "words"

    const val EXTRA_NAME = "name"
    const val EXTRA_VALUE = "value"
    const val EXTRA_ON = "on"
    const val EXTRA_TEXT = "text"
    const val RESULT = "result"
    const val BODY = "body"
    const val SETTING_VOICE = "voice"
    const val SETTING_CLIP_SEND = "clip_send"
    const val SETTING_START = "start_in"

    const val NOT_SIGNED_IN = -1
}

/** How a clip the app put on the clipboard is marked, so that nothing sends it back. */
object ClipMarks {
    const val LABEL = "tagent:shared-clipboard"
    const val RECEIVED_EXTRA = "local.tagent.android.clipboard.RECEIVED"
}
