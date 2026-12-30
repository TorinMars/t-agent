package local.tagent.android.keyboard.voice

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import local.tagent.android.core.ImeBridge
import local.tagent.android.core.WsClient
import local.tagent.android.core.WsListener
import local.tagent.android.keyboard.core.SpeechConfig
import local.tagent.android.keyboard.core.SpeechFailure
import local.tagent.android.keyboard.core.SpeechListener
import local.tagent.android.keyboard.core.SpeechRecognizer
import local.tagent.android.keyboard.core.SpeechScheduler
import local.tagent.android.keyboard.core.SpeechSocket
import local.tagent.android.keyboard.core.TokenAnswer
import local.tagent.android.keyboard.core.VoiceProblem
import local.tagent.android.keyboard.core.VoiceSession
import local.tagent.android.keyboard.core.connectFailure
import java.net.URI
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocketFactory

/** What the keyboard shows while a press runs; every call on the main thread. */
interface VoiceScreen {
    fun listening(session: VoiceSession, level: Float)
    fun finishing(session: VoiceSession)

    /** The recording ended: [text] is what to insert (empty: nothing). */
    fun finished(text: String)
    fun failed(problem: VoiceProblem?, failure: SpeechFailure?, detail: String, text: String)
}

/**
 * One hold of the space bar: records, asks the app for a token (the login stays in the main process), streams the audio straight to the speech provider
 * and hands the words over on release. The socket, the protocol and every write run on one thread of their own; the screen is called on the main thread.
 * Audio goes to the provider only, and nothing of it or of the words is logged.
 */
class VoiceInput(private val context: Context, private val screen: VoiceScreen) {
    private val main = Handler(Looper.getMainLooper())
    private val thread = HandlerThread("tinput-voice").apply { start() }
    private val voice = Handler(thread.looper)

    private var run: Run? = null
    // Music pauses while the microphone records.
    private val sound = SoundHold(SoundFocus(context))

    val active get() = run != null

    /** The finger is down. The caller has checked the permission, the field and the switch. */
    fun press() {
        cancel()
        val next = Run(VoiceSession(SystemClock.elapsedRealtime()))
        run = next
        next.start()
        screen.listening(next.session, 0f)
    }

    /** The finger moved up by [upDp]. */
    fun slide(upDp: Float) {
        val current = run ?: return
        if (current.released) return
        val before = current.session.cancelling
        current.session.slid(upDp)
        if (before != current.session.cancelling) screen.listening(current.session, 0f)
    }

    fun release() {
        val current = run ?: return
        if (current.released) return
        when (current.session.release(SystemClock.elapsedRealtime())) {
            VoiceSession.Release.COMMIT -> current.finish()
            VoiceSession.Release.CANCEL -> cancel()
            VoiceSession.Release.TOO_SHORT -> cancel()
        }
    }

    /** Drops the recording: nothing is inserted. */
    fun cancel() {
        val current = run ?: return
        run = null
        current.stop()
        screen.finished("")
    }

    fun destroy() {
        cancel()
        thread.quitSafely()
    }

    private inner class Run(val session: VoiceSession) : SpeechSocket, SpeechListener {
        var released = false
        @Volatile private var dead = false
        private val recorder = VoiceRecorder(::block) { fail(VoiceProblem.MICROPHONE) }
        private var client: WsClient? = null
        private var recognizer: SpeechRecognizer? = null
        // Kept until the connection is there; only the voice thread touches it.
        private val waiting = ArrayList<ByteArray>()
        private var waitingBytes = 0
        private var finishWanted = false
        private val limit = Runnable { release() }

        fun start() {
            sound.take()
            recorder.start()
            main.postDelayed(limit, VoiceSession.MAX_MS)
            Thread({ connect() }, "tinput-voice-connect").start()
        }

        private fun connect() {
            val answer = BridgeClient.call(context, ImeBridge.METHOD_SPEECH_TOKEN)
            val token = if (answer == null) TokenAnswer(problem = VoiceProblem.UNAVAILABLE)
            else TokenAnswer.of(answer.getInt(ImeBridge.RESULT), answer.getString(ImeBridge.BODY))
            val config = token.config ?: return fail(token.problem ?: VoiceProblem.ENGINE, token.detail)
            if (dead) return
            val socket = try { open(config) } catch (e: Exception) {
                return fail(null, "", connectFailure(e, config.url))
            }
            voice.post {
                if (dead) return@post socket.close()
                client = socket
                val made = SpeechRecognizer(config, this, SpeechScheduler { delay, action ->
                    val task = Runnable(action)
                    voice.postDelayed(task, delay)
                    ({ voice.removeCallbacks(task) })
                }, this)
                recognizer = made
                made.onOpen()
                waiting.forEach { made.sendAudio(it) }
                waiting.clear()
                if (finishWanted) made.finish()
                Thread({ read(socket) }, "tinput-voice-read").start()
            }
        }

        private fun open(config: SpeechConfig): WsClient {
            val address = URI(config.address)
            val path = (address.rawPath.ifEmpty { "/" }) + (address.rawQuery?.let { "?$it" } ?: "")
            // The socket library does not check the certificate's name by itself: the platform's check does, for a public provider.
            val client = WsClient(
                address.scheme, address.host, if (address.port > 0) address.port else 443, path, emptyMap(),
                tls = SSLSocketFactory.getDefault() as SSLSocketFactory, verifier = HttpsURLConnection.getDefaultHostnameVerifier(),
            )
            client.connect()
            return client
        }

        private fun read(socket: WsClient) {
            socket.run(object : WsListener {
                override fun onText(text: String) { voice.post { recognizer?.onMessage(text) } }
                override fun onBinary(bytes: ByteArray) {}
                override fun onClosed(code: Int) { voice.post { recognizer?.onClosed(code) } }
            })
        }

        private fun block(bytes: ByteArray, level: Float) {
            voice.post {
                val made = recognizer
                if (made != null) made.sendAudio(bytes)
                else if (waitingBytes + bytes.size <= SpeechRecognizer.MAX_PENDING_BYTES) {
                    waiting.add(bytes)
                    waitingBytes += bytes.size
                }
            }
            main.post { if (run === this && !released) screen.listening(session, level) }
        }

        fun finish() {
            released = true
            main.removeCallbacks(limit)
            recorder.stop()
            sound.give()
            screen.finishing(session)
            // After the last block of the recorder thread has been posted.
            voice.postDelayed({
                finishWanted = true
                recognizer?.finish()
            }, LAST_BLOCK_MS)
            main.postDelayed({ if (run === this) fail(null, "", SpeechFailure(SpeechFailure.Kind.TIMEOUT)) }, CONNECT_AND_FINISH_MS)
        }

        fun stop() {
            dead = true
            main.removeCallbacks(limit)
            recorder.stop()
            sound.give()
            voice.post {
                recognizer?.close()
                client?.close()
                waiting.clear()
            }
        }

        private fun fail(problem: VoiceProblem?, detail: String = "", failure: SpeechFailure? = null) {
            main.post {
                if (run !== this) return@post
                run = null
                stop()
                screen.failed(problem, failure, detail, if (session.cancelling) "" else session.text)
            }
        }

        override fun sendText(text: String) { client?.sendText(text) }
        override fun sendBinary(bytes: ByteArray) { client?.sendBinary(bytes) }
        override fun close() { client?.close() }

        override fun onReady() {}

        override fun onResult(text: String, sentenceId: Long, final: Boolean) {
            main.post {
                if (run !== this) return@post
                session.result(text, final)
                if (released) screen.finishing(session) else screen.listening(session, 0f)
            }
        }

        override fun onDone() {
            main.post {
                if (run !== this) return@post
                run = null
                stop()
                screen.finished(session.text)
            }
        }

        override fun onError(failure: SpeechFailure) = fail(null, "", failure)
    }

    private companion object {
        const val LAST_BLOCK_MS = 150L
        const val CONNECT_AND_FINISH_MS = 20_000L
    }
}
