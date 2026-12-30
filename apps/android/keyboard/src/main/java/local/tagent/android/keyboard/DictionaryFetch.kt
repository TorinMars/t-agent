package local.tagent.android.keyboard

import android.content.Context
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.ImeBridge
import local.tagent.android.keyboard.core.EngineStep
import local.tagent.android.keyboard.core.FetchState
import local.tagent.android.keyboard.core.engineStep
import local.tagent.android.keyboard.voice.BridgeClient
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.WordFrequency
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * The download of the dictionary and the English word frequency list, asked for on the candidate bar or the settings screen: from the person's T-Agent through the app's main process, else
 * from GitHub ("The dictionary" in docs/design/input.md). It outlives both (it goes on while the process lives); one that is cut off is asked for again.
 */
object DictionaryFetch {
    var state: FetchState = FetchState.Idle
        private set

    /** Called on the main thread at every change, also when the engine has been prepared after an install. */
    val listeners = CopyOnWriteArrayList<() -> Unit>()

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()

    // How long the engine gets to fetch its own copy before GitHub is tried instead.
    private const val ENGINE_WAIT_MS = 90_000L
    private const val ENGINE_POLL_MS = 2_000L

    private fun changed() = listeners.forEach { it() }

    private fun set(next: FetchState) = main.post {
        state = next
        changed()
    }

    /** The word list did not arrive; the dictionary may have. */
    var wordsFailed = false
        private set

    /** Downloads what is missing: the word frequency list and the dictionary. */
    fun start(context: Context) {
        if (state is FetchState.Downloading || state is FetchState.Installing) return
        state = FetchState.Downloading(null)
        wordsFailed = false
        changed()
        val app = context.applicationContext
        worker.execute {
            val root = RimeHost.root(app)
            // The list first: it is small, and a failure of it must not hold the dictionary up.
            val words = runCatching {
                if (!WordFrequency.installed(root, DictionaryDownload.WORDS_SHA256)) fetch(app, WORDS)
            }.isSuccess
            val dictionary = runCatching {
                if (!Dictionary.installed(root, DictionaryDownload.SHA256)) fetch(app, DICTIONARY)
            }.isSuccess
            // In one step, so that the offer to download does not show again in between.
            main.post {
                wordsFailed = !words
                state = if (dictionary) FetchState.Idle else FetchState.Failed
                if (dictionary) RimeHost.prepare(app) { changed() }
                changed()
            }
        }
    }

    private class Item(
        val file: String, val sha256: String, val method: String, val path: String,
        val github: (File, (Long, Long) -> Unit) -> Unit, val install: (File, File, String) -> Unit,
    )

    private val DICTIONARY = Item(
        "rime-ice.zip", DictionaryDownload.SHA256, ImeBridge.METHOD_DICTIONARY, ImeBridge.DICTIONARY_PATH,
        DictionaryDownload::fetch, Dictionary::install,
    )
    private val WORDS = Item(
        "en_50k.txt", DictionaryDownload.WORDS_SHA256, ImeBridge.METHOD_WORDS, ImeBridge.WORDS_PATH,
        DictionaryDownload::fetchWords, WordFrequency::install,
    )

    private fun fetch(app: Context, item: Item) {
        val download = File(app.cacheDir, item.file)
        try {
            set(FetchState.Downloading(null))
            if (runCatching { fromEngine(app, item, download) }.isFailure) {
                set(FetchState.Downloading(null))
                item.github(download, progress())
                install(app, item, download)
            }
        } finally {
            download.delete()
        }
    }

    private fun progress(): (Long, Long) -> Unit {
        var shown = -1
        return { read, total ->
            val percent = if (total > 0) (read * 100 / total).toInt().coerceAtMost(100) else -1
            if (percent != shown) {
                shown = percent
                set(FetchState.Downloading(percent.takeIf { it >= 0 }))
            }
        }
    }

    private fun install(app: Context, item: Item, download: File) {
        set(FetchState.Installing)
        item.install(RimeHost.root(app), download, item.sha256)
    }

    /** Installs the engine's copy; throws when the engine cannot deliver it. */
    private fun fromEngine(app: Context, item: Item, download: File) {
        val deadline = System.currentTimeMillis() + ENGINE_WAIT_MS
        while (true) {
            val answer = BridgeClient.call(app, item.method)
            when (engineStep(answer?.getString(ImeBridge.DICTIONARY_STATE), answer?.getString(ImeBridge.DICTIONARY_SHA256), item.sha256)) {
                EngineStep.DOWNLOAD -> {
                    val size = answer?.getLong(ImeBridge.DICTIONARY_SIZE) ?: -1L
                    BridgeClient.fileStream(app, item.path).use { DictionaryDownload.copy(it, download, size, progress()) }
                    install(app, item, download)
                    return
                }
                EngineStep.WAIT -> {
                    check(System.currentTimeMillis() < deadline) { "the engine takes too long" }
                    Thread.sleep(ENGINE_POLL_MS)
                }
                EngineStep.GITHUB -> error("the engine cannot deliver")
            }
        }
    }
}
