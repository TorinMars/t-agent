package local.tagent.android.keyboard.core

import android.text.InputType
import android.view.inputmethod.EditorInfo
import local.tagent.android.rime.InputEngine
import local.tagent.android.rime.Keys
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A small stand-in for librime: "ni" and "hao" are words, "nihao" is both together. */
private class FakeEngine : InputEngine {
    var buffer = ""
    // A part already chosen: it stands on the line for the first [covered] keys.
    var chosen = ""
    var covered = 0
    var learningOn = true
    var touched = 0
    private var pending: String? = null
    private val words = mapOf("nihao" to listOf("\u4f60\u597d", "\u62df\u597d"), "ni" to listOf("\u4f60"), "hao" to listOf("\u597d"))

    override fun processKey(key: Int): Boolean {
        touched++
        when (key) {
            Keys.BACKSPACE -> buffer = buffer.dropLast(1)
            Keys.RETURN -> {
                pending = buffer
                buffer = ""
            }
            else -> buffer += key.toChar()
        }
        return true
    }

    override fun takeCommit() = pending.also { pending = null }
    override fun preedit() = chosen + buffer.drop(covered)
    override fun input() = buffer
    override fun replaceInput(text: String) {
        buffer = text
    }
    override fun candidates(limit: Int): List<String> =
        (words[buffer].orEmpty() + words.filterKeys { buffer != it && buffer.startsWith(it) }.values.flatten()).take(limit)

    override fun select(index: Int): Boolean {
        val chosen = candidates(100).getOrNull(index) ?: return false
        val used = words.entries.first { chosen in it.value }.key.length
        buffer = buffer.drop(used)
        pending = chosen
        return true
    }

    override fun clear() {
        touched++
        buffer = ""
        chosen = ""
        covered = 0
    }

    override fun setLearning(enabled: Boolean) {
        touched++
        learningOn = enabled
    }
}

private class FakeHost : Host {
    var text = ""
    var deleted = 0
    var moved = 0
    var actions = mutableListOf<Int?>()
    var composing = ""
    override fun compose(word: String) {
        composing = word
    }
    override fun finishWord() {
        text += composing
        composing = ""
    }
    // As an editor does: a commit takes the place of the composing text.
    override fun commit(text: String) {
        composing = ""
        this.text += text
    }
    override fun deleteBackward() {
        deleted++
    }
    override fun enter(action: Int?) {
        actions.add(action)
    }
    override fun moveCursor(steps: Int) {
        moved += steps
    }
}

class KeyboardControllerTest {
    private val engine = FakeEngine()
    private val host = FakeHost()
    private val controller = KeyboardController(host) { engine }

    private fun type(letters: String) = letters.forEach(controller::letter)

    @Test
    fun lettersComposeAndSpaceTakesTheFirstCandidate() {
        type("nihao")
        assertEquals("nihao", controller.preedit)
        assertEquals("\u4f60\u597d", controller.candidates.first())
        assertEquals("", host.text)
        controller.space()
        assertEquals("\u4f60\u597d", host.text)
        assertFalse(controller.composing)
    }

    @Test
    fun aPartialChoiceKeepsTheRest() {
        type("nihao")
        controller.pick(controller.candidates.indexOf("\u4f60"))
        assertEquals("\u4f60", host.text)
        assertEquals("hao", controller.preedit)
    }

    @Test
    fun aSymbolFirstCommitsWhatIsComposed() {
        type("nihao")
        controller.symbol("\u3002")
        assertEquals("\u4f60\u597d\u3002", host.text)
    }

    @Test
    fun enterKeepsTheLettersAndOtherwiseActsOnTheField() {
        type("ni")
        controller.enter()
        assertEquals("ni", host.text)
        assertTrue(host.actions.isEmpty())
        controller.enter()
        assertEquals(listOf<Int?>(null), host.actions)
    }

    @Test
    fun deleteGoesToTheCompositionThenToTheField() {
        type("ni")
        controller.delete()
        assertEquals("n", controller.preedit)
        controller.delete()
        assertEquals(0, host.deleted)
        controller.delete()
        assertEquals(1, host.deleted)
    }

    @Test
    fun englishGoesStraightThroughWithOneShotShift() {
        controller.toggleLanguage()
        controller.shiftOrBreak()
        type("hi")
        controller.space()
        assertEquals("Hi ", host.text)
        assertFalse(controller.composing)
    }

    @Test
    fun switchingLanguageCommitsTheLetters() {
        type("ni")
        controller.toggleLanguage()
        assertEquals("ni", host.text)
        assertEquals(Language.ENGLISH, controller.language)
    }

    @Test
    fun inPinyinTheShiftKeyIsASyllableBreak() {
        type("xi")
        controller.shiftOrBreak()
        type("an")
        assertEquals("xi'an", controller.preedit)
        assertEquals(Shift.OFF, controller.shift)
    }

    @Test
    fun aPasswordFieldNeverReachesTheEngine() {
        controller.start(Field(secure = true))
        engine.touched = 0
        type("secret")
        controller.toggleLanguage()
        controller.delete()
        controller.space()
        controller.symbol("!")
        controller.enter()
        assertEquals("secret !", host.text)
        assertEquals(0, engine.touched)
        assertEquals("", controller.preedit)
        assertEquals(Language.CHINESE, controller.language)
    }

    @Test
    fun aFieldThatAsksForNoLearningTurnsLearningOff() {
        controller.start(Field(noLearning = true))
        assertFalse(engine.learningOn)
        controller.start(Field())
        assertTrue(engine.learningOn)
    }

    @Test
    fun withoutAnEngineLettersAreTypedAsTheyAre() {
        val early = KeyboardController(host) { null }
        early.letter('a')
        early.space()
        assertEquals("a ", host.text)
    }

    @Test
    fun theGridOpensOnlyWhileComposingAndClosesWhenItEnds() {
        controller.toggleGrid()
        assertFalse(controller.grid)
        type("ni")
        controller.toggleGrid()
        assertTrue(controller.grid)
        controller.pick(0)
        assertFalse(controller.grid)
    }

    @Test
    fun theSymbolPages() {
        controller.toggleSymbols()
        assertEquals(Page.NUMBERS, controller.page)
        controller.toggleMore()
        assertEquals(Page.SYMBOLS, controller.page)
        controller.toggleSymbols()
        assertEquals(Page.LETTERS, controller.page)
        controller.start(Field(numeric = true))
        assertEquals(Page.NUMBERS, controller.page)
    }

    @Test
    fun rowsMatchTheScreens() {
        assertEquals(listOf(10, 11, 9, 6), rows(Page.LETTERS, true).map { it.size })
        assertEquals(listOf(10, 10, 9, 6), rows(Page.NUMBERS, true).map { it.size })
    }

    @Test
    fun theBottomRowHasACommaAndAFullStopOnEveryPage() {
        for (page in Page.entries) for ((pinyin, comma, stop) in listOf(Triple(true, "\uff0c", "\u3002"), Triple(false, ",", "."))) {
            val bottom = rows(page, pinyin).last()
            assertEquals(listOf(1.3f, 1.2f, 1f, 4f, 1f, 1.5f), bottom.map { it.weight })
            assertEquals(10f, bottom.map { it.weight }.sum(), 0.001f)
            assertEquals(comma, (bottom[2] as Key.Symbol).text)
            assertTrue(bottom[3] is Key.Space)
            assertEquals(stop, (bottom[4] as Key.Symbol).text)
            assertTrue((bottom[2] as Key.Symbol).fn && (bottom[4] as Key.Symbol).fn)
        }
    }

    // ---- Shift and caps lock ----

    private var now = 1000L
    private val timed = KeyboardController(host, clock = { now }) { engine }

    private fun tapShift(after: Long = 0) {
        now += after
        timed.shiftOrBreak()
    }

    @Test
    fun aSecondTapWithinTheDoubleTapTimeLocksAndATapThenTurnsItOff() {
        tapShift()
        assertEquals(Shift.ONCE, timed.shift)
        tapShift(after = 300)
        assertEquals(Shift.LOCKED, timed.shift)
        tapShift(after = 50)
        assertEquals(Shift.OFF, timed.shift)
        tapShift(after = 50)
        assertEquals(Shift.ONCE, timed.shift)
        tapShift(after = 301)
        assertEquals(Shift.OFF, timed.shift)
    }

    @Test
    fun onceEndsAfterALetterSoTheNextTapIsNotADoubleTap() {
        timed.toggleLanguage()
        tapShift()
        timed.letter('a')
        assertEquals(Shift.OFF, timed.shift)
        tapShift(after = 100)
        assertEquals(Shift.ONCE, timed.shift)
    }

    @Test
    fun lockedStaysForEveryLetterAndAcrossTheSymbolPages() {
        timed.toggleLanguage()
        tapShift()
        tapShift(after = 100)
        "ab".forEach(timed::letter)
        timed.toggleSymbols()
        timed.symbol("1")
        timed.toggleSymbols()
        timed.letter('c')
        assertEquals("AB1C", host.text)
        assertEquals(Shift.LOCKED, timed.shift)
    }

    @Test
    fun aNewFieldOrAnotherLanguageTurnsShiftOff() {
        fun lock() {
            tapShift(after = 1000)
            tapShift(after = 100)
            assertEquals(Shift.LOCKED, timed.shift)
        }
        lock()
        timed.start(Field())
        assertEquals(Shift.OFF, timed.shift)
        lock()
        timed.toggleLanguage()
        assertEquals(Shift.OFF, timed.shift)
        lock()
        timed.open(Language.ENGLISH)
        assertEquals(Shift.LOCKED, timed.shift)
        timed.open(Language.CHINESE)
        assertEquals(Shift.OFF, timed.shift)
    }

    @Test
    fun capitalsInChineseModeGoStraightInWithoutTheEngine() {
        tapShift()
        engine.touched = 0
        timed.letter('a')
        assertEquals("A", host.text)
        assertEquals(0, engine.touched)
        assertEquals(Shift.OFF, timed.shift)
        tapShift(after = 1000)
        tapShift(after = 100)
        "bc".forEach(timed::letter)
        assertEquals("ABC", host.text)
        assertEquals(0, engine.touched)
        assertFalse(timed.composing)
        assertTrue(timed.candidates.isEmpty())
        tapShift(after = 1000)
        "ni".forEach(timed::letter)
        assertEquals("ni", timed.preedit)
    }

    @Test
    fun theKeyIsABreakOnlyWhilePinyinIsComposed() {
        assertFalse(timed.breaks)
        "xi".forEach(timed::letter)
        assertTrue(timed.breaks)
        tapShift()
        assertEquals("xi'", timed.preedit)
        assertEquals(Shift.OFF, timed.shift)
        timed.enter()
        assertFalse(timed.breaks)
    }

    @Test
    fun aPasswordFieldTakesCapitalsAndNeverTheEngine() {
        timed.start(Field(secure = true))
        engine.touched = 0
        tapShift()
        tapShift(after = 100)
        "pw".forEach(timed::letter)
        assertEquals("PW", host.text)
        assertEquals(0, engine.touched)
    }

    @Test
    fun longPhrasesTakeMoreCellsOfTheGrid() {
        val words = listOf("a", "b", "long", "c", "d", "e", "f")
        val rows = packGrid(words, 4) { if (it == "long") 3 else 1 }
        assertEquals(listOf(listOf(0 to 1, 1 to 1), listOf(2 to 3, 3 to 1), listOf(4 to 1, 5 to 1, 6 to 1)), rows)
    }

    @Test
    fun fieldsAreRecognised() {
        val text = InputType.TYPE_CLASS_TEXT
        assertTrue(Field.of(text or InputType.TYPE_TEXT_VARIATION_PASSWORD, 0).secure)
        assertTrue(Field.of(text or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD, 0).secure)
        assertTrue(Field.of(text or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD, 0).secure)
        assertTrue(Field.of(InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD, 0).secure)
        assertFalse(Field.of(text or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, 0).secure)
        assertTrue(Field.of(text, EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING).noLearning)
        assertEquals(EditorInfo.IME_ACTION_SEND, Field.of(text, EditorInfo.IME_ACTION_SEND).action)
        assertNull(Field.of(text or InputType.TYPE_TEXT_FLAG_MULTI_LINE, EditorInfo.IME_ACTION_SEND).action)
        assertNull(Field.of(text, EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_ENTER_ACTION).action)
        assertTrue(Field.of(InputType.TYPE_CLASS_PHONE, 0).numeric)
    }

    // ---- English suggestions, the start language and swiping up ----

    private val english = EnglishWords.load(listOf(sequenceOf("...", "hello\thello", "help\thelp")), sequenceOf("hello 2", "help 1"))
    private val suggesting = KeyboardController(host, { english }) { engine }.apply {
        start(Field(suggest = true))
        toggleLanguage()
    }

    private fun typeEnglish(letters: String) = letters.forEach(suggesting::letter)

    @Test
    fun anEnglishWordIsComposedWithItselfAsTheFirstChoiceAndATapReplacesIt() {
        typeEnglish("hel")
        assertEquals("hel", host.composing)
        assertEquals("", host.text)
        assertEquals(listOf("hel", "hello", "help"), suggesting.candidates)
        suggesting.pick(1)
        assertEquals("hello ", host.text)
        assertEquals("", suggesting.word)
        assertTrue(suggesting.candidates.isEmpty())
        assertEquals(0, engine.buffer.length)
    }

    @Test
    fun spaceEnterAndPunctuationKeepWhatWasTyped() {
        typeEnglish("hel")
        suggesting.space()
        typeEnglish("he")
        suggesting.symbol(",")
        typeEnglish("h")
        suggesting.enter()
        assertEquals("hel he,h", host.text)
        assertEquals(1, host.actions.size)
    }

    @Test
    fun backspaceEditsTheWordAndEmptiesIt() {
        typeEnglish("he")
        suggesting.delete()
        assertEquals("h", host.composing)
        suggesting.delete()
        assertEquals("", host.composing)
        assertEquals("", suggesting.word)
        assertEquals(0, host.deleted)
        suggesting.delete()
        assertEquals(1, host.deleted)
    }

    @Test
    fun aCursorThatLeavesTheWordOrAnotherFieldEndsItWithoutChangingIt() {
        typeEnglish("he")
        // A late report of what was there before the word is not taken for a move.
        suggesting.selectionChanged(5, 5, -1, -1)
        assertEquals("he", suggesting.word)
        suggesting.selectionChanged(7, 7, 5, 7)
        assertEquals("he", suggesting.word)
        suggesting.selectionChanged(1, 1, 5, 7)
        assertEquals("", suggesting.word)
        assertEquals("he", host.text)
        typeEnglish("h")
        suggesting.start(Field())
        assertEquals("", suggesting.word)
        assertEquals("heh", host.text)
    }

    @Test
    fun withoutSuggestionsLettersGoStraightIn() {
        suggesting.start(Field(secure = true))
        typeEnglish("he")
        suggesting.start(Field(suggest = false))
        typeEnglish("llo")
        assertEquals("hello", host.text)
        assertTrue(suggesting.candidates.isEmpty())
        type("ni")
        assertEquals("nihao".take(2), engine.buffer)
    }

    @Test
    fun theKeyboardOpensInTheChosenLanguageAndTheLanguageKeyHolds() {
        assertEquals(Language.ENGLISH, startLanguage(null))
        assertEquals(Language.CHINESE, startLanguage("chinese"))
        assertNull(startLanguage("last"))
        controller.open(startLanguage(null))
        assertEquals(Language.ENGLISH, controller.language)
        assertFalse(controller.touched)
        controller.toggleLanguage()
        assertTrue(controller.touched)
        assertFalse(opensAnew(shownOn = "app/1", field = "app/1"))
        assertTrue(opensAnew(shownOn = null, field = "app/1"))
        assertTrue(opensAnew(shownOn = "app/1", field = "app/2"))
        controller.open(null)
        assertEquals(Language.CHINESE, controller.language)
    }

    @Test
    fun aSwipeTypesTheSymbolOfTheLetterAfterWhatIsComposed() {
        val forms = "qwertyuiopasdfghjklzxcvbnm".map { swipeSymbol(it, false) }.joinToString("")
        assertEquals("1234567890@#\$_&-+()*\"':;!?", forms)
        typeEnglish("hel")
        suggesting.swipe('q')
        assertEquals("hel1", host.text)
        type("")
        controller.start(Field())
        host.text = ""
        type("ni")
        controller.swipe('n')
        assertEquals("\u4f60\uff01", host.text)
    }

    @Test
    fun chineseQuotesOpenAndCloseInTurnAndStartOverInANewField() {
        controller.swipe('x')
        controller.swipe('x')
        controller.swipe('c')
        controller.swipe('k')
        assertEquals("\u201c\u201d\u2018\uff08", host.text)
        controller.start(Field())
        assertEquals("\u201c", controller.swipeText('x'))
        assertEquals("\u2018", controller.swipeText('c'))
        controller.start(Field(secure = true))
        assertEquals("\"", controller.swipeText('x'))
    }

    @Test
    fun aTapWithALittleMovementIsNotASwipe() {
        assertFalse(swipedUp(0f, 10f))
        assertFalse(swipedUp(30f, 20f))
        assertFalse(swipedUp(0f, -40f))
        assertTrue(swipedUp(5f, 20f))
    }

    @Test
    fun aSelectedLetterIsReplacedByTheNextKey() {
        type("nigao")
        controller.editPinyin(2)
        assertEquals(PinyinEdit("nigao", 0, 2), controller.edit)
        controller.letter('h')
        assertNull(controller.edit)
        assertEquals("nihao", controller.preedit)
        assertEquals("\u4f60\u597d", controller.candidates.first())
        assertEquals("", host.text)
    }

    @Test
    fun deleteLeavesACaretAndTheNextLetterGoesInThere() {
        type("nixao")
        controller.editPinyin(2)
        controller.delete()
        assertEquals(PinyinEdit("niao", 0, 2, caret = true), controller.edit)
        controller.delete()
        assertEquals(PinyinEdit("nao", 0, 1, caret = true), controller.edit)
        controller.letter('i')
        assertNull(controller.edit)
        assertEquals("niao", controller.preedit)
    }

    @Test
    fun aTapSelectsAnotherLetterAndTheSelectedOneLeaves() {
        type("ni")
        controller.editPinyin(0)
        controller.selectLetter(0)
        assertEquals(0, controller.edit?.at)
        controller.selectLetter(0)
        assertNull(controller.edit)
        assertEquals("ni", controller.preedit)
    }

    @Test
    fun removingTheLastLetterEndsTheComposition() {
        type("n")
        controller.editPinyin(0)
        controller.delete()
        assertNull(controller.edit)
        assertFalse(controller.composing)
        assertEquals("", host.text)
        assertEquals(0, host.deleted)
    }

    @Test
    fun theChosenPartIsNotEditable() {
        type("nih")
        engine.chosen = "\u4f60 "
        engine.covered = 2
        controller.letter('a')
        controller.editPinyin(99)
        assertEquals(PinyinEdit("niha", 2, 2), controller.edit)
        controller.selectLetter(1)
        assertEquals(2, controller.edit?.at)
        controller.delete()
        controller.delete()
        assertEquals(PinyinEdit("nia", 2, 2, caret = true), controller.edit)
        controller.selectLetter(2)
        controller.delete()
        assertEquals("\u4f60", host.text)
        assertNull(controller.edit)
        assertFalse(controller.composing)
    }

    @Test
    fun spaceAndSymbolsLeaveEditingAndDoTheirWork() {
        type("nihao")
        controller.editPinyin(0)
        controller.space()
        assertNull(controller.edit)
        assertEquals("\u4f60\u597d", host.text)
        type("ni")
        controller.editPinyin(0)
        controller.symbol(",")
        assertNull(controller.edit)
        assertEquals("\u4f60\u597d\u4f60,", host.text)
        type("ni")
        controller.editPinyin(0)
        controller.start(Field())
        assertNull(controller.edit)
    }

    @Test
    fun aDragMovesTheCursorWhenNothingIsComposed() {
        controller.dragCursor(0)
        controller.dragCursor(-3)
        controller.dragCursor(1)
        assertEquals(-2, host.moved)
        assertEquals("", host.text)
    }

    @Test
    fun aDragOverComposedPinyinMovesTheSelectedLetterNotTheCursor() {
        type("nihao")
        controller.dragCursor(0)
        assertEquals(PinyinEdit("nihao", 0, 4), controller.edit)
        controller.dragCursor(-2)
        assertEquals(2, controller.edit?.at)
        controller.dragCursor(-9)
        assertEquals(0, controller.edit?.at)
        controller.dragCursor(99)
        assertEquals(4, controller.edit?.at)
        assertEquals(0, host.moved)
        assertEquals("nihao", controller.preedit)
    }
}
