package local.tagent.android.keyboard.core

import local.tagent.android.rime.InputEngine
import local.tagent.android.rime.Keys

enum class Language { CHINESE, ENGLISH }

enum class Page { LETTERS, NUMBERS, SYMBOLS }

/** What the keyboard does to the text field. */
interface Host {
    fun commit(text: String)
    fun deleteBackward()
    fun enter(action: Int?)
}

/**
 * The keyboard's behaviour, without any view: which page and language, the composing text and its candidates, and what each key does.
 * In a password field the engine is never touched. [engine] returns null while the dictionary is being prepared; letters then go straight through.
 */
class KeyboardController(private val host: Host, private val engine: () -> InputEngine?) {
    var language = Language.CHINESE
        private set
    var page = Page.LETTERS
        private set
    var shift = false
        private set
    var grid = false
        private set
    var field = Field()
        private set
    var preedit = ""
        private set
    var candidates: List<String> = emptyList()
        private set

    val secure get() = field.secure

    /** Chinese is being typed: letters go to the engine. */
    val pinyin get() = language == Language.CHINESE && !secure

    val composing get() = preedit.isNotEmpty()

    var onChange: () -> Unit = {}

    /** The person's last choice of language, kept by the caller. */
    fun restore(language: Language) {
        this.language = language
        onChange()
    }

    /** A field got the focus. Anything still being composed for the last one is dropped. */
    fun start(next: Field) {
        if (!field.secure) engine()?.clear()
        field = next
        page = if (next.numeric) Page.NUMBERS else Page.LETTERS
        shift = false
        grid = false
        preedit = ""
        candidates = emptyList()
        if (!next.secure) engine()?.setLearning(!next.noLearning)
        onChange()
    }

    fun letter(letter: Char) {
        val engine = if (pinyin) engine() else null
        if (engine == null) {
            host.commit(if (shift) letter.uppercase() else letter.toString())
            shift = false
        } else {
            engine.processKey(letter.code)
            read(engine)
        }
        onChange()
    }

    /** The key left of z: a capital in English, a syllable break while pinyin is composed. */
    fun shiftOrBreak() {
        if (!pinyin) shift = !shift
        else if (composing) engine()?.let {
            it.processKey('\''.code)
            read(it)
        }
        onChange()
    }

    fun delete() {
        val engine = engine()
        if (composing && engine != null) {
            engine.processKey(Keys.BACKSPACE)
            read(engine)
        } else {
            host.deleteBackward()
        }
        onChange()
    }

    fun space() {
        if (composing) pick(0) else {
            host.commit(" ")
            onChange()
        }
    }

    fun enter() {
        if (composing) commitRaw() else host.enter(field.action)
        onChange()
    }

    fun toggleLanguage() {
        if (secure) return
        if (composing) commitRaw()
        language = if (language == Language.CHINESE) Language.ENGLISH else Language.CHINESE
        shift = false
        onChange()
    }

    /** ?123 and ABC. */
    fun toggleSymbols() {
        flush()
        page = if (page == Page.LETTERS) Page.NUMBERS else Page.LETTERS
        onChange()
    }

    /** #+= and 123. */
    fun toggleMore() {
        page = if (page == Page.NUMBERS) Page.SYMBOLS else Page.NUMBERS
        onChange()
    }

    /** A key that types itself: digits and punctuation. The first candidate of what is composed goes in first. */
    fun symbol(text: String) {
        flush()
        host.commit(text)
        onChange()
    }

    fun pick(index: Int) {
        val engine = engine() ?: return
        engine.select(index)
        read(engine)
        onChange()
    }

    /** What is being composed goes in with the first candidates: before voice input writes after it. */
    fun finishComposing() {
        flush()
        onChange()
    }

    fun toggleGrid() {
        grid = !grid && composing
        engine()?.let { if (composing) candidates = it.candidates(if (grid) GRID_CANDIDATES else BAR_CANDIDATES) }
        onChange()
    }

    /** Commits what is composed with the first candidates. */
    private fun flush() {
        val engine = engine() ?: return
        var rounds = 0
        while (composing && rounds++ < MAX_PARTS && candidates.isNotEmpty() && engine.select(0)) read(engine)
        if (composing) commitRaw()
        grid = false
    }

    /** The letters as typed (what Enter does in librime). */
    private fun commitRaw() {
        val engine = engine() ?: return
        engine.processKey(Keys.RETURN)
        read(engine)
        if (composing) {
            engine.clear()
            read(engine)
        }
    }

    private fun read(engine: InputEngine) {
        engine.takeCommit()?.let(host::commit)
        preedit = engine.preedit()
        if (preedit.isEmpty()) grid = false
        candidates = if (preedit.isEmpty()) emptyList() else engine.candidates(if (grid) GRID_CANDIDATES else BAR_CANDIDATES)
    }

    companion object {
        const val BAR_CANDIDATES = 40
        const val GRID_CANDIDATES = 200
        private const val MAX_PARTS = 50
    }
}
