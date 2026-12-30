package local.tagent.android.keyboard.core

import local.tagent.android.rime.InputEngine
import local.tagent.android.rime.Keys

enum class Language { CHINESE, ENGLISH }

enum class Page { LETTERS, NUMBERS, SYMBOLS }

/** The shift key: [ONCE] ends after one letter, [LOCKED] is caps lock. */
enum class Shift { OFF, ONCE, LOCKED }

/** What the keyboard does to the text field. */
interface Host {
    fun commit(text: String)
    fun deleteBackward()
    fun enter(action: Int?)

    /** Writes the English word being typed as composing text, in place of what was written before. */
    fun compose(word: String)

    /** The composing text stays as it is, as ordinary text. */
    fun finishWord()
}

/** The language the keyboard starts in each time it opens on a field; null keeps the last one used. */
fun startLanguage(setting: String?): Language? = when (setting) {
    "chinese" -> Language.CHINESE
    "last" -> null
    else -> Language.ENGLISH
}

/**
 * Whether the keyboard is being opened on a field, not restarted on the one it already stands on (after sending a message, say). [shownOn] is the field
 * it has been up on since it was last hidden, null when it was not. The system's own "restarting" does not tell: a browser says it for another input too.
 */
fun opensAnew(shownOn: String?, field: String): Boolean = shownOn != field

/**
 * The keyboard's behaviour, without any view: which page and language, the composing text and its candidates, and what each key does.
 * In a password field the engine is never touched. [engine] returns null while the dictionary is being prepared; letters then go straight through.
 */
class KeyboardController(
    private val host: Host,
    private val words: () -> EnglishWords? = { null },
    /** Milliseconds that only go forward, for the double tap on shift. */
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    private val engine: () -> InputEngine?,
) {
    var language = Language.CHINESE
        private set
    var page = Page.LETTERS
        private set
    var shift = Shift.OFF
        private set
    private var shiftTapped = 0L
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

    /** The English word being typed, when suggestions are offered for it; only ever in memory. */
    var word = ""
        private set

    // Whether the editor has reported the composing region of this word, and whether the language key was used since the keyboard opened.
    private var regionSeen = false
    var touched = false
        private set

    // Whether the next swiped Chinese quote of each kind closes.
    private var closeDouble = false
    private var closeSingle = false

    /** What a swipe up on [letter] would type now. */
    fun swipeText(letter: Char) = swipeSymbol(letter, pinyin, closeDouble, closeSingle)

    /** A swipe up on a letter: its symbol, after what is composed, as from the symbols page. */
    fun swipe(letter: Char) {
        val text = swipeText(letter)
        when (text) {
            "\u201c", "\u201d" -> closeDouble = !closeDouble
            "\u2018", "\u2019" -> closeSingle = !closeSingle
        }
        symbol(text)
    }

    /** English is being typed in a field that takes suggestions. */
    val suggests get() = language == Language.ENGLISH && !secure && field.suggest

    var onChange: () -> Unit = {}

    /** The person's last choice of language, kept by the caller. */
    fun restore(language: Language) {
        this.language = language
        onChange()
    }

    /** The keyboard was opened: it starts in [start], or stays as it is for null. */
    fun open(start: Language?) {
        touched = false
        if (start == null || start == language) return
        endWord()
        if (composing) commitRaw()
        language = start
        shift = Shift.OFF
        onChange()
    }

    /** A field got the focus. Anything still being composed for the last one is dropped. */
    fun start(next: Field) {
        endWord()
        closeDouble = false
        closeSingle = false
        if (!field.secure) engine()?.clear()
        field = next
        page = if (next.numeric) Page.NUMBERS else Page.LETTERS
        shift = Shift.OFF
        grid = false
        preedit = ""
        candidates = emptyList()
        if (!next.secure) engine()?.setLearning(!next.noLearning)
        onChange()
    }

    fun letter(letter: Char) {
        touched = true
        // A capital in Chinese mode goes straight into the field, after what is composed.
        val capital = shift != Shift.OFF
        if (capital && composing) flush()
        val engine = if (pinyin && !capital) engine() else null
        if (engine == null) {
            val typed = if (capital) letter.uppercase() else letter.toString()
            val words = if (suggests && page == Page.LETTERS) words() else null
            if (words == null) host.commit(typed) else {
                if (word.isEmpty()) regionSeen = false
                word += typed
                host.compose(word)
                candidates = listOf(word) + words.complete(word, ENGLISH_CANDIDATES)
            }
            if (shift == Shift.ONCE) shift = Shift.OFF
        } else {
            engine.processKey(letter.code)
            read(engine)
        }
        onChange()
    }

    /** The key left of z is a syllable break, not shift: pinyin is being composed. */
    val breaks get() = pinyin && composing

    /** The key left of z: shift, or a syllable break while pinyin is composed. */
    fun shiftOrBreak() {
        if (!breaks) tapShift()
        else engine()?.let {
            it.processKey('\''.code)
            read(it)
        }
        onChange()
    }

    // A second tap soon after the first locks; any other tap on a shift that is on turns it off.
    private fun tapShift() {
        val now = clock()
        shift = when {
            shift == Shift.OFF -> Shift.ONCE
            shift == Shift.ONCE && now - shiftTapped <= DOUBLE_TAP_MS -> Shift.LOCKED
            else -> Shift.OFF
        }
        shiftTapped = now
    }

    fun delete() {
        val engine = engine()
        if (word.isNotEmpty()) {
            word = word.dropLast(1)
            host.compose(word)
            if (word.isEmpty()) {
                host.finishWord()
                candidates = emptyList()
            } else {
                candidates = listOf(word) + words()?.complete(word, ENGLISH_CANDIDATES).orEmpty()
            }
        } else if (composing && engine != null) {
            engine.processKey(Keys.BACKSPACE)
            read(engine)
        } else {
            host.deleteBackward()
        }
        onChange()
    }

    fun space() {
        if (composing) pick(0) else {
            endWord()
            host.commit(" ")
            onChange()
        }
    }

    fun enter() {
        if (composing) commitRaw() else {
            endWord()
            host.enter(field.action)
        }
        onChange()
    }

    fun toggleLanguage() {
        if (secure) return
        touched = true
        endWord()
        if (composing) commitRaw()
        language = if (language == Language.CHINESE) Language.ENGLISH else Language.CHINESE
        shift = Shift.OFF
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
        touched = true
        flush()
        host.commit(text)
        onChange()
    }

    fun pick(index: Int) {
        if (word.isNotEmpty()) {
            val chosen = candidates.getOrNull(index) ?: return
            word = ""
            candidates = emptyList()
            // Takes the place of the composing text.
            host.commit("$chosen ")
            onChange()
            return
        }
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

    /** The editor's selection and composing region (-1 for none): a cursor that leaves the word ends it, its text unchanged. */
    fun selectionChanged(start: Int, end: Int, regionStart: Int, regionEnd: Int) {
        if (word.isEmpty()) return
        if (regionStart >= 0) regionSeen = true
        // Without a region, only one that was there before means the editor dropped it: an older report may still be on its way.
        val left = if (regionStart < 0) regionSeen else start != regionEnd || end != regionEnd
        if (!left) return
        endWord()
        onChange()
    }

    private fun endWord() {
        if (word.isEmpty()) return
        word = ""
        candidates = emptyList()
        host.finishWord()
    }

    fun toggleGrid() {
        grid = !grid && composing
        engine()?.let { if (composing) candidates = it.candidates(if (grid) GRID_CANDIDATES else BAR_CANDIDATES) }
        onChange()
    }

    /** Commits what is composed with the first candidates. */
    private fun flush() {
        endWord()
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
        const val ENGLISH_CANDIDATES = 20
        const val DOUBLE_TAP_MS = 300L
        private const val MAX_PARTS = 50
    }
}
