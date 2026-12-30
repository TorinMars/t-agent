package local.tagent.android.keyboard.words

import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.ImeBridge
import local.tagent.android.core.Json
import local.tagent.android.keyboard.core.SyncOff
import local.tagent.android.keyboard.core.SyncOutcome
import local.tagent.android.keyboard.core.SyncState
import local.tagent.android.keyboard.core.WordBook
import local.tagent.android.keyboard.core.WordDevice
import local.tagent.android.keyboard.core.WordFault
import local.tagent.android.keyboard.core.WordListing
import local.tagent.android.keyboard.core.WordRemote
import local.tagent.android.keyboard.core.WordSync
import local.tagent.android.keyboard.voice.BridgeClient
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors

/**
 * Word sync of this phone ("Learned words" in docs/design/input.md): the switch is the app's (BridgeClient), the state of the rounds is in files/words/,
 * the requests are made by the app's main process. One thing at a time, off the main thread; nothing is logged.
 */
object WordSyncRunner {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    var running = false
        private set

    private fun preferences(context: Context) = context.getSharedPreferences("word_sync", Context.MODE_PRIVATE)

    fun state(context: Context): SyncState {
        val saved = preferences(context)
        val device = saved.getString("device", null) ?: ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            .also { saved.edit().putString("device", it).apply() }
        val seen = saved.getStringSet("seen", emptySet()).orEmpty().associate { it.substringBefore(' ') to it.substringAfter(' ') }
        return SyncState(device, if (saved.contains("epoch")) saved.getInt("epoch", 0) else null, seen, saved.getLong("last", 0))
    }

    private fun save(context: Context, state: SyncState) = preferences(context).edit().apply {
        if (state.epoch == null) remove("epoch") else putInt("epoch", state.epoch)
        putStringSet("seen", state.seen.map { "${it.key} ${it.value}" }.toSet())
        putLong("last", state.last)
    }.apply()

    /** Why sync turned itself off, or why the last round failed; null when the last round was fine. */
    fun problem(context: Context): String? = preferences(context).getString("problem", null)

    private fun note(context: Context, problem: String?) = preferences(context).edit().putString("problem", problem).apply()

    /** Sync was turned on: the next round joins anew. */
    fun reset(context: Context) {
        val state = state(context)
        save(context, SyncState(state.device, last = state.last))
        note(context, null)
    }

    fun typed(context: Context) {
        val saved = preferences(context)
        saved.edit().putInt("typed", saved.getInt("typed", 0) + 1).apply()
    }

    /** A round when one is due: after some typing or a long time. The keyboard asks when it is put away. */
    fun maybeRun(context: Context) {
        val app = context.applicationContext
        val saved = preferences(app)
        if (!WordSync.due(System.currentTimeMillis(), saved.getLong("last", 0), saved.getInt("typed", 0))) return
        run(app)
    }

    /** One round now; [done] runs on the main thread with what happened, null when sync is off. */
    fun run(context: Context, done: (SyncOutcome?) -> Unit = {}) {
        val app = context.applicationContext
        worker.execute {
            running = true
            val outcome = runCatching { round(app) }.getOrElse { SyncOutcome.Failed(if (it is WordsBusy) "BUSY" else "FAILED") }
            running = false
            main.post { done(outcome) }
        }
    }

    private fun round(app: Context): SyncOutcome? {
        if (!BridgeClient.settings(app).wordSync) return null
        val (state, outcome) = WordSync.round(
            state(app), Build.MODEL.orEmpty(), Remote(app), System.currentTimeMillis(), ::sha256,
        ) { incoming -> WordBook.format(LearnedWords.merge(app, incoming)) }
        when (outcome) {
            SyncOutcome.Done -> {
                save(app, state)
                preferences(app).edit().putInt("typed", 0).apply()
                note(app, null)
            }
            is SyncOutcome.Off -> {
                BridgeClient.set(app, ImeBridge.SETTING_WORD_SYNC, false)
                reset(app)
                note(app, if (outcome.why == SyncOff.DELETED) "INPUT_WORDS_DELETED" else "INPUT_WORDS_DEVICE_REMOVED")
            }
            is SyncOutcome.Failed -> note(app, outcome.code)
        }
        return outcome
    }

    /** Something for T-Agent on the same thread as the rounds; [done] gets the answer or the fault's code on the main thread. */
    fun <T> ask(context: Context, request: (WordRemote) -> T, done: (T?, String?) -> Unit) {
        val app = context.applicationContext
        worker.execute {
            val result = runCatching { request(Remote(app)) }
            main.post { done(result.getOrNull(), result.exceptionOrNull()?.let { (it as? WordFault)?.code ?: "FAILED" }) }
        }
    }

    private fun sha256(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    private class Remote(private val app: Context) : WordRemote {
        private fun call(op: String, device: String = "", name: String = "", epoch: Int = 0): String {
            val answer = BridgeClient.call(app, ImeBridge.METHOD_USER_WORDS, Bundle().apply {
                putString(ImeBridge.EXTRA_OP, op)
                putString(ImeBridge.EXTRA_DEVICE, device)
                putString(ImeBridge.EXTRA_DEVICE_NAME, name)
                putInt(ImeBridge.EXTRA_EPOCH, epoch)
            }) ?: throw WordFault("FAILED")
            val status = answer.getInt(ImeBridge.RESULT)
            val body = answer.getString(ImeBridge.BODY).orEmpty()
            if (status == 200) return body
            val code = runCatching { (Json.parse(body) as Map<*, *>)["error"] as String }.getOrNull()
            throw WordFault(
                when {
                    status == ImeBridge.NOT_SIGNED_IN -> "SIGNED_OUT"
                    status == ImeBridge.INSECURE -> "INPUT_WORDS_INSECURE"
                    status == 0 -> "OFFLINE"
                    code != null -> code
                    status == 404 -> "UNAVAILABLE"
                    else -> "FAILED"
                },
            )
        }

        private fun map(body: String) = Json.parse(body) as Map<*, *>

        override fun list(): WordListing {
            val answer = map(call("list"))
            val devices = (answer["devices"] as List<*>).map { raw ->
                val device = raw as Map<*, *>
                WordDevice(device["id"] as String, device["name"] as? String ?: "", device["platform"] as? String ?: "", device["updated_at"] as? String,
                    device["hash"] as? String, (device["words"] as? Double)?.toInt() ?: 0)
            }
            return WordListing((answer["epoch"] as Double).toInt(), devices, (answer["removed"] as List<*>).map { it as String })
        }

        override fun register(device: String, name: String) = (map(call("register", device, name))["epoch"] as Double).toInt()

        override fun get(device: String): String {
            call("get", device)
            val file = File(LearnedWords.folder(app), ImeBridge.WORDS_RECEIVED)
            try {
                return file.readText()
            } finally {
                file.delete()
            }
        }

        override fun put(device: String, epoch: Int, words: String) {
            val file = File(LearnedWords.folder(app).apply { mkdirs() }, ImeBridge.WORDS_SEND)
            try {
                file.writeText(words)
                call("put", device, epoch = epoch)
            } finally {
                file.delete()
            }
        }

        override fun remove(device: String) {
            call("remove", device)
        }

        override fun removeAll() {
            call("remove-all")
        }
    }
}
