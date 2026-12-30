package local.tagent.android.keyboard.words

import android.content.Context
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.ImeBridge
import local.tagent.android.keyboard.core.Word
import local.tagent.android.keyboard.core.WordBook
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.UserWords
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Why the learned words cannot be read or written now: the engine is not ready, or something is being composed. */
class WordsBusy : Exception()

/**
 * The learned words of this phone: librime's dictionary with this app's own record of when each word was used or deleted (files/words/ledger.tsv,
 * [WordBook]). [merge] is the one place that writes them. Call it from a background thread: the engine step runs on the main thread, where the keyboard's
 * sessions live, and never while something is composed.
 */
object LearnedWords {
    /** Set by the keyboard service: whether something is being composed now. */
    @Volatile
    var composing: () -> Boolean = { false }

    private val main = Handler(Looper.getMainLooper())

    fun folder(context: Context) = File(context.filesDir, ImeBridge.WORDS_FOLDER)

    private fun ledgerFile(context: Context) = File(folder(context), "ledger.tsv")

    private fun <T> onMain(block: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) return block()
        val done = CountDownLatch(1)
        val gaveUp = AtomicBoolean(false)
        var result: Result<T>? = null
        main.post {
            if (!gaveUp.get()) result = runCatching(block)
            done.countDown()
        }
        if (!done.await(20, TimeUnit.SECONDS)) {
            gaveUp.set(true)
            throw WordsBusy()
        }
        return (result ?: throw WordsBusy()).getOrThrow()
    }

    /**
     * Takes [incoming] into the dictionary, after noting what librime holds now, and answers the whole record. The record is saved only when the
     * dictionary was written, so a failure is done again the next time.
     */
    fun merge(context: Context, incoming: Collection<Word>): Collection<Word> = onMain {
        if (RimeHost.state != RimeHost.State.READY || composing()) throw WordsBusy()
        val file = ledgerFile(context)
        val baseline = !file.isFile
        val ledger = if (baseline) LinkedHashMap() else WordBook.index(WordBook.parse(file.readText()))
        val held = WordBook.parseRime(UserWords.snapshot(context))
        WordBook.observe(ledger, held, System.currentTimeMillis() / 1000, baseline)
        WordBook.merge(ledger, incoming)
        UserWords.write(context, WordBook.plan(ledger, held))
        folder(context).mkdirs()
        val next = File(folder(context), "ledger.new")
        next.writeText(WordBook.format(ledger.values))
        check(next.renameTo(file)) { "cannot save the record" }
        ledger.values.toList()
    }

    /** Removes everything learned on this phone, the record with it. */
    fun clear(context: Context) = onMain {
        if (RimeHost.state == RimeHost.State.PREPARING || composing()) throw WordsBusy()
        UserWords.clear(context)
        folder(context).deleteRecursively()
        Unit
    }
}
