package local.tinput.engine

import android.content.Context
import android.content.res.AssetManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.File
import java.util.concurrent.Executors

/**
 * librime in this process: copies the shipped data into the app's private storage, sets librime up and compiles the dictionaries, on a background
 * thread. Until it is [State.READY] the keyboard types plain letters.
 */
object RimeHost {
    enum class State { IDLE, PREPARING, READY, FAILED }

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
            val result = runCatching { start(app) }.fold({ State.READY }, { State.FAILED })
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

    private fun start(context: Context) {
        val root = File(context.filesDir, "rime")
        val shared = File(root, "shared")
        val user = File(root, "user")
        val marker = File(root, "data-of")
        val installed = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime.toString()
        val fresh = !marker.isFile || marker.readText() != installed
        if (fresh) {
            marker.delete()
            val incoming = File(root, "shared.new")
            incoming.deleteRecursively()
            copy(context.assets, "rime/shared", incoming)
            shared.deleteRecursively()
            check(incoming.renameTo(shared)) { "cannot move the data into place" }
            // Our patches go over the old ones; everything else in the user folder is the person's.
            copy(context.assets, "rime/user", user)
        }
        RimeNative.setup(shared.absolutePath.toByteArray(), user.absolutePath.toByteArray())
        RimeNative.deploy(fresh)
        check(File(user, "build/$SCHEMA.schema.yaml").isFile) { "the schema was not compiled" }
        if (fresh) marker.writeText(installed)
    }

    private fun copy(assets: AssetManager, path: String, target: File) {
        val children = assets.list(path).orEmpty()
        if (children.isEmpty()) {
            target.parentFile?.mkdirs()
            assets.open(path).use { input -> target.outputStream().use { input.copyTo(it) } }
            return
        }
        target.mkdirs()
        children.forEach { copy(assets, "$path/$it", File(target, it)) }
    }
}
