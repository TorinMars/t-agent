package local.tagent.android.keyboard.core

import local.tagent.android.core.Json
import local.tagent.android.core.JsonException
import local.tagent.android.core.WsException
import java.util.UUID

// The protocol of the two speech providers, as public/js/voice-input.js speaks it: the recorded exchanges of test-support/speech-protocol.json are
// replayed by both (VoiceProtocolTest, test/speech-protocol.test.js). No android.* import. Not thread safe: every call comes from one thread.

/** What a token answer gives: the address (and token) of one connection to the provider, and the voice settings that travel in the protocol. */
data class SpeechConfig(
    val provider: String,
    val url: String,
    val token: String = "",
    val model: String = "",
    val language: String = "",
    val noiseThreshold: Double? = null,
    val vocabularyId: String = "",
    val hotwords: String = "",
) {
    val tencent get() = provider == "tencent"

    /** The address to open: Tencent's is signed already; Bailian takes the token as a query parameter. */
    val address get() = if (tencent) url else url + "?api_key=" + encodeComponent(token)
}

/** JavaScript's encodeURIComponent. */
private fun encodeComponent(text: String): String {
    val out = StringBuilder()
    for (byte in text.toByteArray(Charsets.UTF_8)) {
        val c = byte.toInt() and 0xff
        val plain = c in 'a'.code..'z'.code || c in 'A'.code..'Z'.code || c in '0'.code..'9'.code || "-_.!~*'()".indexOf(c.toChar()) >= 0
        if (plain) out.append(c.toChar()) else out.append('%').append("%02X".format(c))
    }
    return out.toString()
}

/**
 * Why recognition failed. [detail] is the provider's own code and reason ([serviceNote]), where it gave any; for a connection that did not work, a
 * technical note ([connectFailure], [onClosed][SpeechRecognizer.onClosed]) with the host, and never the address, its query or the token.
 */
data class SpeechFailure(val kind: Kind, val detail: String = "") {
    enum class Kind { SERVICE, CLOSED, CONNECT, REFUSED, TIMEOUT, KEY, PERMISSION, NOT_ENABLED, QUOTA, BUSY }
}

/** The host of a connection's address alone, for a note: an address holds the token or the signature. */
fun speechHost(url: String): String {
    val authority = url.substringAfter("://", "").takeWhile { it != '/' && it != '?' && it != '#' }.substringAfterLast('@')
    return if (authority.startsWith("[")) authority.substringBefore(']') + "]" else authority.substringBefore(':')
}

private fun note(what: String, url: String) = speechHost(url).let { if (it.isEmpty()) what else "$what, $it" }

/**
 * The failure of opening the connection to [url]: the HTTP status of a refused upgrade, else the kind of error. An exception's message is not used
 * (it can hold the address); only the client's own fixed sentences are.
 */
fun connectFailure(error: Throwable, url: String): SpeechFailure {
    val status = (error as? WsException)?.status ?: 0
    if (status != 0) return SpeechFailure(SpeechFailure.Kind.REFUSED, note("HTTP $status", url))
    val what = if (error is WsException) error.message ?: "WsException" else error.javaClass.simpleName
    return SpeechFailure(SpeechFailure.Kind.CONNECT, note(what, url))
}

interface SpeechSocket {
    fun sendText(text: String)
    fun sendBinary(bytes: ByteArray)
    fun close()
}

/** Runs [run] after [delayMs] on the recognizer's thread; returns how to cancel it. */
fun interface SpeechScheduler {
    fun schedule(delayMs: Long, run: () -> Unit): () -> Unit
}

interface SpeechListener {
    fun onReady()
    fun onResult(text: String, sentenceId: Long, final: Boolean)
    fun onDone()
    fun onError(failure: SpeechFailure)
}

class SpeechRecognizer(
    private val config: SpeechConfig,
    private val socket: SpeechSocket,
    private val scheduler: SpeechScheduler,
    private val listener: SpeechListener,
    private val taskId: String = UUID.randomUUID().toString(),
) {
    private enum class State { CONNECTING, STARTING, READY, FINISHING, CLOSED }

    private var state = State.CONNECTING
    private val queue = ArrayDeque<ByteArray>()
    private var queuedBytes = 0
    private var cancelPace: (() -> Unit)? = null
    private var cancelTimeout: (() -> Unit)? = null
    private var finishRequested = false
    private var lastFinal = ""

    fun onOpen() {
        if (state != State.CONNECTING) return
        state = State.STARTING
        if (config.tencent) return
        val parameters = linkedMapOf<String, Any?>("format" to "pcm", "sample_rate" to SAMPLE_RATE)
        if (config.language.isNotEmpty()) parameters["language_hints"] = listOf(config.language)
        config.noiseThreshold?.let { parameters["speech_noise_threshold"] = it }
        if (config.vocabularyId.isNotEmpty()) parameters["vocabulary_id"] = config.vocabularyId
        val input: Map<String, Any?> = if (config.hotwords.isEmpty()) emptyMap() else
            mapOf("context" to listOf(mapOf("role" to "user", "content" to listOf(mapOf("type" to "input_text", "text" to config.hotwords)))))
        socket.sendText(frame("run-task", linkedMapOf("task_group" to "audio", "task" to "asr", "function" to "recognition", "model" to config.model, "parameters" to parameters, "input" to input)))
    }

    private fun frame(action: String, payload: Map<String, Any?>) =
        Json.write(linkedMapOf("header" to linkedMapOf("action" to action, "task_id" to taskId, "streaming" to "duplex"), "payload" to payload))

    fun onMessage(text: String) {
        if (state == State.CLOSED) return
        val message = try { Json.parse(text) as? Map<*, *> } catch (e: JsonException) { null } ?: return
        if (config.tencent) tencent(message) else bailian(message)
    }

    fun onSocketError() = fail(SpeechFailure(SpeechFailure.Kind.CONNECT))

    /** [code] is the close code of the connection, 1006 when it just went away. */
    fun onClosed(code: Int = 1006) = fail(SpeechFailure(SpeechFailure.Kind.CLOSED, note("close $code", config.url)))

    fun sendAudio(chunk: ByteArray) {
        if (state == State.CLOSED) return
        if (config.tencent) {
            if (state == State.FINISHING || finishRequested || queuedBytes + chunk.size > MAX_PENDING_BYTES) return
            if (state == State.READY && cancelPace == null && queue.isEmpty()) return socket.sendBinary(chunk)
            queue.add(chunk)
            queuedBytes += chunk.size
            if (state == State.READY && cancelPace == null) pump()
        } else if (state == State.READY) {
            socket.sendBinary(chunk)
        } else if ((state == State.CONNECTING || state == State.STARTING) && queuedBytes + chunk.size <= MAX_PENDING_BYTES) {
            queue.add(chunk)
            queuedBytes += chunk.size
        }
    }

    fun finish() {
        if (finishRequested || state == State.CLOSED) return
        finishRequested = true
        if (state != State.READY) return
        if (!config.tencent) sendFinish() else if (cancelPace == null) pump()
    }

    fun close() {
        if (state == State.CLOSED) return
        state = State.CLOSED
        cancelPace?.invoke()
        cancelTimeout?.invoke()
        queue.clear()
        socket.close()
    }

    private fun fail(failure: SpeechFailure) {
        if (state == State.CLOSED) return
        close()
        listener.onError(failure)
    }

    private fun finishing() {
        state = State.FINISHING
        cancelTimeout = scheduler.schedule(FINISH_TIMEOUT_MS) { fail(SpeechFailure(SpeechFailure.Kind.TIMEOUT)) }
    }

    private fun sendFinish() {
        finishing()
        socket.sendText(frame("finish-task", mapOf("input" to emptyMap<String, Any?>())))
    }

    /** Tencent refuses audio that comes much faster than it was spoken: what waited for the connection goes out at twice real time. */
    private fun pump() {
        cancelPace = null
        if (state != State.READY) return
        val chunk = queue.removeFirstOrNull()
        if (chunk != null) {
            queuedBytes -= chunk.size
            socket.sendBinary(chunk)
            val delay = if (queue.isNotEmpty() || finishRequested) chunk.size * 500L / (SAMPLE_RATE * 2) else 0L
            cancelPace = scheduler.schedule(delay) { pump() }
        } else if (finishRequested) {
            finishing()
            socket.sendText(Json.write(mapOf("type" to "end")))
        }
    }

    private fun tencent(message: Map<*, *>) {
        val code = (message["code"] as? Number)?.toInt() ?: return
        if (code != 0) return fail(tencentFailure(code, message["message"] as? String ?: ""))
        if (state == State.CONNECTING || state == State.STARTING) {
            state = State.READY
            listener.onReady()
            pump()
        }
        val result = message["result"] as? Map<*, *>
        val words = result?.get("voice_text_str") as? String
        if (result != null && !words.isNullOrEmpty()) {
            val space = if (lastFinal.isNotEmpty() && lastFinal.last().let { it.isAsciiWord() || it == '.' || it == ',' || it == '!' || it == '?' } && words.first().isAsciiWord()) " " else ""
            val final = (result["slice_type"] as? Number)?.toInt() == 2
            listener.onResult(space + words, (result["index"] as? Number)?.toLong() ?: 0L, final)
            if (final) lastFinal = words
        }
        if ((message["final"] as? Number)?.toInt() == 1) {
            close()
            listener.onDone()
        }
    }

    private fun bailian(message: Map<*, *>) {
        val header = message["header"] as? Map<*, *> ?: return
        when (header["event"]) {
            "task-started" -> {
                state = State.READY
                while (queue.isNotEmpty()) socket.sendBinary(queue.removeFirst())
                queuedBytes = 0
                listener.onReady()
                if (finishRequested) sendFinish()
            }
            "result-generated" -> {
                val sentence = ((message["payload"] as? Map<*, *>)?.get("output") as? Map<*, *>)?.get("sentence") as? Map<*, *> ?: return
                val words = sentence["text"] as? String ?: return
                if (sentence["heartbeat"] == true) return
                listener.onResult(words, (sentence["sentence_id"] as? Number)?.toLong() ?: 0L, sentence["sentence_end"] == true)
            }
            "task-finished" -> {
                close()
                listener.onDone()
            }
            "task-failed" -> fail(SpeechFailure(SpeechFailure.Kind.SERVICE, serviceNote(config, (header["error_code"] ?: "").toString(), (header["error_message"] ?: "").toString())))
        }
    }

    private fun Char.isAsciiWord() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'

    private fun tencentFailure(code: Int, reason: String): SpeechFailure {
        val denied = Regex("permission|unauthorized|\\bCAM\\b|\u6743\u9650|\u672a\u6388\u6743", RegexOption.IGNORE_CASE)
        return SpeechFailure(
            when {
                code == 4002 && denied.containsMatchIn(reason.take(200)) -> SpeechFailure.Kind.PERMISSION
                code == 4002 -> SpeechFailure.Kind.KEY
                code == 4003 -> SpeechFailure.Kind.NOT_ENABLED
                code == 4004 || code == 4005 -> SpeechFailure.Kind.QUOTA
                code == 4006 -> SpeechFailure.Kind.BUSY
                else -> SpeechFailure.Kind.SERVICE
            },
            serviceNote(config, code.toString(), reason),
        )
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 60
        const val FINISH_TIMEOUT_MS = 8_000L
    }
}
