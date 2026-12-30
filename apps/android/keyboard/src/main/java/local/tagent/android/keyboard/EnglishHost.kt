package local.tagent.android.keyboard

import android.content.Context
import android.os.Handler
import android.os.Looper
import local.tagent.android.keyboard.core.EnglishState
import local.tagent.android.keyboard.core.EnglishWords
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.WordFrequency
import java.io.File
import java.util.concurrent.Executors

/** The English words of this phone, read on a background thread from the downloaded dictionary and frequency list. */
object EnglishHost {
    var state = EnglishState.IDLE
        private set
    var words: EnglishWords? = null
        private set

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val waiting = mutableListOf<() -> Unit>()

    /** Loads once; a missing dictionary or list is looked for again at the next call. [onDone] runs on the main thread. */
    fun prepare(context: Context, onDone: () -> Unit = {}) {
        if (state == EnglishState.READY) {
            onDone()
            return
        }
        waiting.add(onDone)
        if (state == EnglishState.LOADING) return
        state = EnglishState.LOADING
        val app = context.applicationContext
        worker.execute {
            val root = RimeHost.root(app)
            var loaded: EnglishWords? = null
            val next = runCatching {
                when {
                    !Dictionary.installed(root, DictionaryDownload.SHA256) -> EnglishState.NO_DICTIONARY
                    !WordFrequency.installed(root, DictionaryDownload.WORDS_SHA256) -> EnglishState.NO_LIST
                    else -> {
                        loaded = load(root)
                        EnglishState.READY
                    }
                }
            }.getOrDefault(EnglishState.FAILED)
            main.post {
                words = loaded
                state = next
                val done = waiting.toList()
                waiting.clear()
                done.forEach { it() }
            }
        }
    }

    private fun load(root: File): EnglishWords {
        val dictionaries = listOf("en_ext", "en").map { File(root, "shared/en_dicts/$it.dict.yaml").bufferedReader() }
        val frequency = WordFrequency.file(root).bufferedReader()
        try {
            return EnglishWords.load(dictionaries.map { it.lineSequence() }, frequency.lineSequence())
        } finally {
            dictionaries.forEach { it.close() }
            frequency.close()
        }
    }
}
