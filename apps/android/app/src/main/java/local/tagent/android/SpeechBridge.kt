package local.tagent.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import androidx.webkit.JavaScriptReplyProxy
import local.tagent.android.core.SpeechCommand
import local.tagent.android.core.SpeechController
import local.tagent.android.core.SpeechDriver
import local.tagent.android.core.SpeechMessages
import java.util.Locale

/**
 * The page's reading aloud with the phone's own text-to-speech engine ("The phone's own voice" in docs/design/android-app.md). Android System WebView has no
 * `speechSynthesis`, so the page asks through the `tagentSpeech` listener (UrlPolicy, WebPage) and this class reads with [TextToSpeech]. The rules (the ids, the
 * language, the status, the events) are the pure core/SpeechController.kt; this is the thin Android part: the engine, the audio focus, the settings screen, the log.
 * The engine is made at the first question (a bound engine costs memory), lives for the WebView and is let go in [destroy]. One reading at a time, on the media
 * stream, with transient audio focus that lets other sound duck (the person may be playing T-Music). All on the main thread.
 */
class SpeechBridge(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var reply: JavaScriptReplyProxy? = null
    private var tts: TextToSpeech? = null
    private var focus: AudioFocusRequest? = null
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    private val controller = SpeechController(Driver()) { text ->
        try {
            reply?.postMessage(text)
        } catch (e: Exception) {
            Log.w(TAG, "the page did not take a message: ${e.javaClass.simpleName}")
        }
    }

    /** A command of the page; [answer] is the listener's reply proxy of that page (the events go back on it). */
    fun onCommand(command: SpeechCommand, answer: JavaScriptReplyProxy) {
        reply = answer
        controller.onCommand(command)
    }

    /** The page was loaded again or the web view was replaced: what is being read stops and the old page gets nothing. */
    fun pageChanged() {
        controller.pageChanged()
        reply = null
    }

    /** The app went to the background: what is being read stops (the engine stays). */
    fun stop() = controller.pageChanged()

    /** The WebView is destroyed: the engine is let go. */
    fun destroy() {
        controller.shutdown()
        reply = null
    }

    private inner class Driver : SpeechDriver {
        override fun hasEngine(): Boolean = try {
            @Suppress("DEPRECATION")
            context.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()
        } catch (e: Exception) {
            false
        }

        override fun create(done: (Boolean) -> Unit) {
            var made: TextToSpeech? = null
            made = TextToSpeech(context) { status ->
                main.post {
                    val engine = made
                    // Let go while it started (shut down, or a newer attempt): nothing to tell.
                    if (engine == null || tts !== engine) return@post
                    if (status == TextToSpeech.SUCCESS) {
                        engine.setAudioAttributes(attributes)
                        engine.setOnUtteranceProgressListener(Listener())
                    }
                    done(status == TextToSpeech.SUCCESS)
                }
            }
            tts = made
        }

        override fun availability(tag: String): Int = try {
            tts?.isLanguageAvailable(Locale.forLanguageTag(tag)) ?: TextToSpeech.LANG_NOT_SUPPORTED
        } catch (e: Exception) {
            TextToSpeech.LANG_NOT_SUPPORTED
        }

        override fun voiceName(): String = try {
            tts?.voice?.name ?: ""
        } catch (e: Exception) {
            ""
        }

        override fun voiceFor(tag: String): String? = try {
            val engine = tts
            if (engine == null || engine.setLanguage(Locale.forLanguageTag(tag)) < TextToSpeech.LANG_AVAILABLE) null else engine.voice?.name ?: ""
        } catch (e: Exception) {
            null
        }

        override fun speak(id: String, text: String, tag: String, rate: Double): Boolean {
            val engine = tts ?: return false
            return try {
                val set = engine.setLanguage(Locale.forLanguageTag(tag))
                // A refused language leaves the voice of the reading before: Chinese is never read by an English one.
                if (set < TextToSpeech.LANG_AVAILABLE && SpeechMessages.isChinese(tag)) return false
                engine.setSpeechRate(rate.toFloat())
                engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
            } catch (e: Exception) {
                false
            }
        }

        override fun stopSpeaking() {
            try {
                tts?.stop()
            } catch (e: Exception) {
                // Already gone.
            }
        }

        override fun shutdown() {
            val engine = tts
            tts = null
            try {
                engine?.stop()
                engine?.shutdown()
            } catch (e: Exception) {
                // Already gone.
            }
            abandonFocus()
        }

        override fun requestFocus() {
            val manager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val request = focus ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build().also { focus = it }
            manager.requestAudioFocus(request)
        }

        override fun abandonFocus() {
            val request = focus ?: return
            focus = null
            (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.abandonAudioFocusRequest(request)
        }

        override fun openSettings() {
            val first = Intent("com.android.settings.TTS_SETTINGS").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                context.startActivity(first)
            } catch (e: ActivityNotFoundException) {
                try {
                    context.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (again: ActivityNotFoundException) {
                    Log.w(TAG, "no settings screen to open")
                }
            }
        }

        override fun schedule(delayMs: Long, run: () -> Unit) {
            main.postDelayed(run, delayMs)
        }

        override fun log(line: String) {
            Log.i(TAG, line)
        }
    }

    /** The engine's callbacks come on its own thread: they go to the main thread, where the controller runs. */
    private inner class Listener : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {
            utteranceId?.let { id -> main.post { controller.onStarted(id) } }
        }

        override fun onDone(utteranceId: String?) {
            utteranceId?.let { id -> main.post { controller.onDone(id) } }
        }

        @Deprecated("Replaced by onError(String, Int)")
        override fun onError(utteranceId: String?) {
            utteranceId?.let { id -> main.post { controller.onFailed(id, "error") } }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            utteranceId?.let { id -> main.post { controller.onFailed(id, "error") } }
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) {
            utteranceId?.let { id -> main.post { controller.onFailed(id, "interrupted") } }
        }
    }

    private companion object {
        /** The log tag of the reading aloud: one line for each status, speak and event (never the spoken words, only their length). */
        const val TAG = "TAgentSpeech"
    }
}
