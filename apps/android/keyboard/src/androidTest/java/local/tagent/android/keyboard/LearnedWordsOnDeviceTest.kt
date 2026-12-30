package local.tagent.android.keyboard

import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import local.tagent.android.keyboard.core.Word
import local.tagent.android.keyboard.core.WordBook
import local.tagent.android.keyboard.words.LearnedWords
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.RimeSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The learned words on the device, through librime, with made-up words only ("Learned words" in docs/design/input.md). A word file at
 * /data/local/tmp/t-input-words-mac.tsv (one `rime-check` wrote on the Mac) is imported too; files/export.tsv is left for the Mac to import.
 */
@RunWith(AndroidJUnit4::class)
class LearnedWordsOnDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }

    private fun engine(): RimeSession {
        val root = RimeHost.root(context)
        if (!Dictionary.installed(root, DictionaryDownload.SHA256)) {
            val zip = File(context.cacheDir, "rime-ice.zip")
            zip.writeBytes(shell("cat /data/local/tmp/rime-ice.zip"))
            Dictionary.install(root, zip, DictionaryDownload.SHA256)
            zip.delete()
        }
        val ready = CountDownLatch(1)
        RimeHost.prepare(context) { ready.countDown() }
        assertTrue(ready.await(10, TimeUnit.MINUTES))
        assertEquals(RimeHost.State.READY, RimeHost.state)
        return onMain { RimeHost.newSession()!! }
    }

    private fun <T> onMain(block: () -> T): T {
        var result: T? = null
        instrumentation.runOnMainSync { result = block() }
        return result!!
    }

    private fun offers(session: RimeSession, word: Word) = onMain {
        session.clear()
        word.code.filter { it != ' ' }.forEach { session.processKey(it.code) }
        val found = word.text in session.candidates(10)
        session.clear()
        found
    }

    @Test
    fun learnedWordsAreReadWrittenDeletedAndCleared() {
        val session = engine()
        LearnedWords.clear(context)
        onMain {
            "nihao".forEach { session.processKey(it.code) }
            session.select(0)
            session.takeCommit()
        }
        assertTrue(LearnedWords.merge(context, emptyList()).any { it.text == "\u4f60\u597d" && it.code == "ni hao" })

        val made = Word("ce shi ci bing ding", "\u6d4b\u8bd5\u8bcd\u4e19\u4e01", 6, 1000, 0)
        assertFalse(offers(session, made))
        LearnedWords.merge(context, listOf(made))
        assertTrue("an imported word is offered", offers(session, made))

        val fromMac = String(shell("cat /data/local/tmp/t-input-words-mac.tsv"), Charsets.UTF_8)
        if (fromMac.isNotEmpty()) {
            val words = WordBook.parse(fromMac)
            assertTrue(words.isNotEmpty())
            LearnedWords.merge(context, words)
            words.forEach { assertTrue("a word of the Mac's file is offered", offers(session, it)) }
        }

        val once = WordBook.format(LearnedWords.merge(context, listOf(made)))
        assertEquals("twice changes nothing", once, WordBook.format(LearnedWords.merge(context, listOf(made))))
        val export = WordBook.format(LearnedWords.merge(context, emptyList()).filter { it.alive && it.text == made.text })
        File(context.filesDir, "export.tsv").writeText(export)

        LearnedWords.merge(context, listOf(made.copy(used = 0, removed = 5_000_000_000)))
        assertFalse("a deletion from another device removes the word", offers(session, made))

        LearnedWords.clear(context)
        assertTrue(LearnedWords.merge(context, emptyList()).isEmpty())
        onMain { session.close() }
    }
}
