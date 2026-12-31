package local.tagent.android.rime

/** What the keyboard needs from the typing engine. One session; called on one thread. */
interface InputEngine {
    /** Sends a key (an X11 key value; printable ASCII is its own value). True when the engine used it. */
    fun processKey(key: Int): Boolean

    /** The text the engine wants inserted, once; null when there is none. */
    fun takeCommit(): String?

    /** The composing text as shown ("jin tian"); empty when nothing is being composed. */
    fun preedit(): String

    /** The raw keys of what is being composed ("jintian"), the parts already chosen included. */
    fun input(): String

    /** Puts [text] in place of the raw keys; parts chosen before the first changed key stay chosen. */
    fun replaceInput(text: String)

    fun candidates(limit: Int): List<String>

    /** Chooses the candidate at [index] of [candidates]; it may cover only the start of the composing text. */
    fun select(index: Int): Boolean

    fun clear()

    /** Off: words typed now are not added to the person's dictionary. */
    fun setLearning(enabled: Boolean)
}

object Keys {
    const val BACKSPACE = 0xff08
    const val RETURN = 0xff0d
}
