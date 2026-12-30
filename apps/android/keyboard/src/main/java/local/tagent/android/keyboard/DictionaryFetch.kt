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
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * The download of the dictionary, asked for on the candidate bar or the settings screen: from the person's T-Agent through the app's main process, else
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

    fun start(context: Context) {
        if (state is FetchState.Downloading || state is FetchState.Installing) return
        state = FetchState.Downloading(null)
        changed()
        val app = context.applicationContext
        worker.execute {
            val zip = File(app.cacheDir, "rime-ice.zip")
            try {
                if (runCatching { fromEngine(app, zip) }.isFailure) {
                    set(FetchState.Downloading(null))
                    DictionaryDownload.fetch(zip, progress())
                    install(app, zip)
                }
                // In one step, so that the offer to download does not show again in between.
                main.post {
                    state = FetchState.Idle
                    RimeHost.prepare(app) { changed() }
                    changed()
                }
            } catch (e: Exception) {
                set(FetchState.Failed)
            } finally {
                zip.delete()
            }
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

    private fun install(app: Context, zip: File) {
        set(FetchState.Installing)
        Dictionary.install(RimeHost.root(app), zip, DictionaryDownload.SHA256)
    }

    /** Installs the engine's copy; throws when the engine cannot deliver it. */
    private fun fromEngine(app: Context, zip: File) {
        val deadline = System.currentTimeMillis() + ENGINE_WAIT_MS
        while (true) {
            val answer = BridgeClient.call(app, ImeBridge.METHOD_DICTIONARY)
            when (engineStep(answer?.getString(ImeBridge.DICTIONARY_STATE), answer?.getString(ImeBridge.DICTIONARY_SHA256), DictionaryDownload.SHA256)) {
                EngineStep.DOWNLOAD -> {
                    val size = answer?.getLong(ImeBridge.DICTIONARY_SIZE) ?: -1L
                    BridgeClient.dictionaryStream(app).use { DictionaryDownload.copy(it, zip, size, progress()) }
                    install(app, zip)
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
