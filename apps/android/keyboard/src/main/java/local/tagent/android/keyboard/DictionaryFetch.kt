package local.tagent.android.keyboard

import android.content.Context
import android.os.Handler
import android.os.Looper
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import java.io.File
import java.util.concurrent.Executors

/**
 * The download of the dictionary, asked for on the settings screen. It outlives the screen (a rotation or a trip away keeps it going while the process lives);
 * one that is cut off is simply asked for again.
 */
object DictionaryFetch {
    sealed class State {
        data object Idle : State()
        /** [percent] is null when the size is not known. */
        data class Downloading(val percent: Int?) : State()
        data object Installing : State()
        data object Failed : State()
    }

    var state: State = State.Idle
        private set

    var onChange: (() -> Unit)? = null

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()

    private fun set(next: State) = main.post {
        state = next
        onChange?.invoke()
    }

    fun start(context: Context) {
        if (state is State.Downloading || state is State.Installing) return
        state = State.Downloading(null)
        onChange?.invoke()
        val app = context.applicationContext
        worker.execute {
            val zip = File(app.cacheDir, "rime-ice.zip")
            try {
                var shown = -1
                DictionaryDownload.fetch(zip) { read, total ->
                    val percent = if (total > 0) (read * 100 / total).toInt() else -1
                    if (percent != shown) {
                        shown = percent
                        set(State.Downloading(percent.takeIf { it >= 0 }))
                    }
                }
                set(State.Installing)
                Dictionary.install(RimeHost.root(app), zip, DictionaryDownload.SHA256)
                set(State.Idle)
                main.post { RimeHost.prepare(app) { onChange?.invoke() } }
            } catch (e: Exception) {
                set(State.Failed)
            } finally {
                zip.delete()
            }
        }
    }
}
