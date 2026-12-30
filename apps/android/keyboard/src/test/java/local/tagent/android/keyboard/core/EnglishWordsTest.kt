package local.tagent.android.keyboard.core

import android.text.InputType
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Made-up dictionaries and counts, in the form of the real files. */
class EnglishWordsTest {
    private val main = sequenceOf("# a dictionary", "name: en", "...", "held\theld", "hello\thello", "help\thelp", "May\tMay", "may\tmay", "Aaron\tAaron", "# helm\thelm", "helix\thelix")
    private val extra = sequenceOf("---", "...", "what is this\twhatisthis", "don't\tdont\t1", "don\tdon", "iPhone\tiphone\t999", "done\tdone")
    private val words = EnglishWords.load(listOf(extra, main), sequenceOf("don 50", "hello 40", "help 30", "may 20", "done 10"))

    @Test
    fun theFrequencyListOrdersTheWordsAndWhatItLacksComesLastShortestFirst() {
        assertEquals(listOf("hello", "help", "held", "helix"), words.complete("hel", 20))
        assertEquals(listOf("hello", "help"), words.complete("hel", 2))
        assertEquals(emptyList<String>(), words.complete("zz", 20))
        assertEquals(emptyList<String>(), words.complete("", 20))
    }

    @Test
    fun theCaseFollowsTheTyping() {
        assertEquals(listOf("Hello", "Help"), words.complete("Hel", 2))
        assertEquals(listOf("HELLO", "HELP"), words.complete("HEL", 2))
        assertEquals("iPhone", words.complete("ipho", 1).single())
        assertEquals("Aaron", words.complete("aar", 1).single())
        assertEquals("May", words.complete("Ma", 1).single())
        assertEquals("may", words.complete("ma", 1).single())
    }

    @Test
    fun aContractionRanksWithItsFirstPartAndPhrasesAndComments_areLeftOut() {
        assertEquals(listOf("don", "don't", "done"), words.complete("do", 20))
        assertEquals(emptyList<String>(), words.complete("wha", 20))
        assertFalse("helm" in words.complete("hel", 20))
    }

    @Test
    fun aContractionThatSpellsAPlainWordStandsAfterThatWord() {
        val list = EnglishWords.load(listOf(sequenceOf("...", "he'll\thell", "hell\thell", "help\thelp")), sequenceOf("he 90", "help 50", "hell 20"))
        assertEquals(listOf("help", "hell", "he'll"), list.complete("hel", 20))
    }

    @Test
    fun onlyOrdinaryTextFieldsTakeSuggestions() {
        fun suggest(type: Int, options: Int = 0) = Field.of(type, options).suggest
        val text = InputType.TYPE_CLASS_TEXT
        assertTrue(suggest(text))
        assertTrue(suggest(text or InputType.TYPE_TEXT_FLAG_MULTI_LINE))
        assertTrue(suggest(text, EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING))
        for (variation in listOf(
            InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
            InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS, InputType.TYPE_TEXT_VARIATION_URI,
        )) assertFalse("$variation", suggest(text or variation))
        assertFalse(suggest(text or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS))
        assertFalse(suggest(InputType.TYPE_CLASS_NUMBER))
        assertFalse(suggest(InputType.TYPE_NULL))
    }

    @Test
    fun theListIsOfferedOnlyWithTheDictionaryInAFieldThatTakesSuggestions() {
        assertEquals(DictionaryBar.Offer, englishBar(true, EnglishState.NO_LIST, FetchState.Idle, false))
        assertEquals(DictionaryBar.Failed, englishBar(true, EnglishState.NO_LIST, FetchState.Idle, true))
        assertEquals(DictionaryBar.Downloading(5), englishBar(true, EnglishState.NO_LIST, FetchState.Downloading(5), false))
        for (state in EnglishState.values().filter { it != EnglishState.NO_LIST }) assertEquals(null, englishBar(true, state, FetchState.Idle, false))
        assertEquals(null, englishBar(false, EnglishState.NO_LIST, FetchState.Idle, false))
    }
}
