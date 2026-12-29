package local.tagent.android.rime

import android.os.Debug
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** librime on the device with the shipped data (spikes S2 to S4). Only fixed test input is used. */
@RunWith(AndroidJUnit4::class)
class RimeEngineTest {
    private lateinit var session: RimeSession

    @Before
    fun open() {
        session = RimeHost.newSession()!!
    }

    @After
    fun close() = session.close()

    private fun type(keys: String) = keys.forEach { session.processKey(it.code) }

    @Test
    fun nihaoGivesTheGreeting() {
        type("nihao")
        assertEquals("ni hao", session.preedit())
        assertEquals("\u4f60\u597d", session.candidates(5).first())
        assertTrue(session.select(0))
        assertEquals("\u4f60\u597d", session.takeCommit())
        assertEquals("", session.preedit())
    }

    @Test
    fun aLongerSentenceAndPartialSelection() {
        type("jintiantianqi")
        assertEquals("\u4eca\u5929\u5929\u6c14", session.candidates(10).first())
        val part = session.candidates(30).indexOf("\u4eca\u5929")
        assertTrue(part >= 0)
        assertTrue(session.select(part))
        assertEquals(null, session.takeCommit())
        assertTrue(session.preedit().startsWith("\u4eca\u5929"))
    }

    @Test
    fun englishWordsAreAmongTheCandidates() {
        type("github")
        assertTrue(session.candidates(10).any { it.equals("GitHub", ignoreCase = true) })
    }

    @Test
    fun backspaceAndReturnKeepTheRawLetters() {
        type("nihaox")
        session.processKey(Keys.BACKSPACE)
        assertEquals("ni hao", session.preedit())
        session.processKey(Keys.RETURN)
        assertEquals("nihao", session.takeCommit())
    }

    @Test
    fun theLuaScriptsRun() {
        type("rq") // rime-ice's date translator, written in Lua
        assertTrue(session.candidates(10).any { it.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) })
    }

    @Test
    fun charactersOutsideTheBasicPlaneSurviveJni() {
        type("biang")
        assertNotNull(session.candidates(100).firstOrNull { it.codePointCount(0, it.length) == 1 && it.length == 2 })
    }

    @Test
    fun nothingIsLearnedWhileLearningIsOff() {
        // A rare word far down the list moves to the front once it has been chosen, unless learning is off.
        fun rank(keys: String, word: String): Int {
            type(keys)
            val at = session.candidates(200).indexOf(word)
            session.clear()
            return at
        }
        fun choose(keys: String, word: String) = repeat(3) {
            type(keys)
            assertTrue(session.select(session.candidates(200).indexOf(word)))
            assertEquals(word, session.takeCommit())
            session.processKey(Keys.BACKSPACE + 1) // an unused key closes the pending dictionary write
        }

        type("shi")
        val all = session.candidates(60)
        session.clear()
        val word = all[30]
        session.setLearning(false)
        val before = rank("shi", word)
        choose("shi", word)
        assertEquals(before, rank("shi", word))
        session.setLearning(true)
        choose("shi", word)
        assertNotEquals(before, rank("shi", word))
    }

    companion object {
        @BeforeClass
        @JvmStatic
        fun prepare() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            TestDictionary.install()
            val done = CountDownLatch(1)
            RimeHost.prepare(context) { done.countDown() }
            assertTrue(done.await(10, TimeUnit.MINUTES))
            assertEquals(RimeHost.State.READY, RimeHost.state)
            val memory = Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }
            Log.i("TInputSpike", "prepare ${RimeHost.prepareMillis} ms, pss ${memory.totalPss} kB")
        }
    }
}
