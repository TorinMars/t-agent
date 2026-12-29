package local.tagent.android.rime

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.File
import java.util.concurrent.Executors

/**
 * librime in this process (:ime): sets librime up on the downloaded dictionary ([Dictionary]) and our patches, and compiles the dictionaries, on a
 * background thread. Until it is [State.READY] the keyboard types plain letters.
 */
object RimeHost {
    /** MISSING: the dictionary is not downloaded yet; the next [prepare] looks again. */
    enum class State { IDLE, PREPARING, MISSING, READY, FAILED }

    const val SCHEMA = "rime_ice"

    @Volatile
    var state = State.IDLE
        private set

    /** How long the last preparation took, for the log of a test run; no text is involved. */
    @Volatile
    var prepareMillis = 0L
        private set

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val listeners = mutableListOf<() -> Unit>()

    /** Starts the preparation once. [onDone] runs on the main thread when it ends, also when it has already ended. */
    fun prepare(context: Context, onDone: () -> Unit = {}) {
        val app = context.applicationContext
        synchronized(listeners) {
            if (state == State.READY || state == State.FAILED) {
                main.post(onDone)
                return
            }
            listeners.add(onDone)
            if (state == State.PREPARING) return
            state = State.PREPARING
        }
        worker.execute {
            val start = SystemClock.elapsedRealtime()
            val result = runCatching { start(app) }.getOrElse { State.FAILED }
            prepareMillis = SystemClock.elapsedRealtime() - start
            val waiting = synchronized(listeners) {
                state = result
                listeners.toList().also { listeners.clear() }
            }
            waiting.forEach { main.post(it) }
        }
    }

    /** A new session, or null while the engine is not ready. */
    fun newSession(): RimeSession? {
        if (state != State.READY) return null
        val id = RimeNative.createSession(SCHEMA.toByteArray())
        return if (id == 0L) null else RimeSession(id)
    }

    /** Where librime's data lives on this phone. */
    fun root(context: Context) = File(context.filesDir, "rime")

    private fun start(context: Context): State {
        val root = root(context)
        if (!Dictionary.installed(root, DictionaryDownload.SHA256)) return State.MISSING
        val shared = File(root, "shared")
        val user = File(root, "user")
        val marker = File(root, "data-of")
        // Compile again only when the dictionary, our patches or librime changed: an app update alone must not cost the person a full compile.
        val patches = context.assets.list(PATCHES).orEmpty().sorted()
        val stamp = DictionaryDownload.SHA256 + " " + BuildConfig.LIBRIME_VERSION + " " +
            patches.joinToString(" ") { name -> context.assets.open("$PATCHES/$name").use(Dictionary::sha256) }
        val fresh = !marker.isFile || marker.readText() != stamp
        if (fresh) {
            marker.delete()
            user.mkdirs()
            // Our patches go over the old ones; everything else in the user folder is the person's.
            for (name in patches) context.assets.open("$PATCHES/$name").use { input -> File(user, name).outputStream().use { input.copyTo(it) } }
        }
        RimeNative.setup(shared.absolutePath.toByteArray(), user.absolutePath.toByteArray())
        RimeNative.deploy(fresh)
        check(File(user, "build/$SCHEMA.schema.yaml").isFile) { "the schema was not compiled" }
        if (fresh) marker.writeText(stamp)
        return State.READY
    }

    private const val PATCHES = "rime/user"
}
