package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppLanguageTest {
    private val en = AppLanguage.ENGLISH
    private val zh = AppLanguage.CHINESE

    @Test
    fun thePersonsChoiceIsApplied() {
        // The person chose Chinese on the page; the phone still had nothing (the system's language).
        assertEquals(zh, AppLanguages.decide(stored = null, applied = null, learned = zh))
        // The same choice again changes nothing.
        assertNull(AppLanguages.decide(stored = zh, applied = zh, learned = zh))
        // A change on the page (on any device) is applied.
        assertEquals(en, AppLanguages.decide(stored = zh, applied = zh, learned = en))
        // Chosen English while the phone speaks English by its system: recorded and applied, so a later system change does not move the app.
        assertEquals(en, AppLanguages.decide(stored = null, applied = null, learned = en))
    }

    @Test
    fun noChoiceKeepsThePhonesLanguage() {
        // The person never chose, the engine is not reachable or older, an answer without the word: nothing changes.
        assertNull(AppLanguages.decide(stored = null, applied = null, learned = null))
        assertNull("a remembered choice stays while the engine cannot be asked", AppLanguages.decide(stored = zh, applied = zh, learned = null))
        assertNull(AppLanguages.decide(stored = null, applied = zh, learned = null))
    }

    @Test
    fun theSystemsScreenIsOverruledByThePagesChoice() {
        // The person picked English in Android's per-app screen; the page still says Chinese: the page's choice is the one choice of every device.
        assertEquals(zh, AppLanguages.decide(stored = zh, applied = en, learned = zh))
        assertEquals(zh, AppLanguages.decide(stored = en, applied = zh, learned = zh))
    }

    @Test
    fun wordsAndTags() {
        assertEquals(zh, AppLanguage.parse("zh"))
        assertEquals(en, AppLanguage.parse("en"))
        for (word in listOf(null, "", "ZH", "zh-CN", "fr", " en")) assertNull("refused: $word", AppLanguage.parse(word))
        assertEquals("zh-CN", zh.tag)
        assertEquals(zh, AppLanguage.ofTags("zh-CN"))
        assertEquals(zh, AppLanguage.ofTags("zh-Hans-CN,en-US"))
        assertEquals(zh, AppLanguage.ofTags("zh_TW"))
        assertEquals(en, AppLanguage.ofTags("en-GB,zh-CN"))
        assertNull(AppLanguage.ofTags(""))
        assertNull(AppLanguage.ofTags(null))
        assertNull(AppLanguage.ofTags("fr-FR"))
    }

    @Test
    fun thePagesMessageHoldsFixedWordsOnly() {
        assertEquals("lang:zh", AppLanguages.pageBody(zh))
        assertEquals("lang:en", AppLanguages.pageBody(en))
        for (language in AppLanguage.entries) assertEquals(language, AppLanguages.parsePageBody(AppLanguages.pageBody(language)))
        for (body in listOf("lang:", "lang:fr", "lang:zh ", "zh", "settings", "LANG:zh")) assertNull("refused: \"$body\"", AppLanguages.parsePageBody(body))
    }
}
