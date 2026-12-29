package local.tagent.android.keyboard.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import local.tagent.android.keyboard.core.SpeechRecognizer
import kotlin.math.sqrt

/** The microphone as 16 kHz mono 16-bit PCM in blocks of 100 ms, on a thread of its own, while the keyboard is on screen. */
class VoiceRecorder(private val onBlock: (ByteArray, Float) -> Unit, private val onFailed: () -> Unit) {
    @Volatile private var running = true

    private val thread = Thread({ record() }, "tinput-mic")

    fun start() = thread.start()

    /** Stops reading; the microphone is released by the reading thread. */
    fun stop() {
        running = false
    }

    @SuppressLint("MissingPermission") // asked by MicPermissionActivity before a recorder is made
    private fun record() {
        val block = SpeechRecognizer.SAMPLE_RATE / 10 * 2
        var recorder: AudioRecord? = null
        try {
            val minimum = AudioRecord.getMinBufferSize(SpeechRecognizer.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            recorder = AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION, SpeechRecognizer.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, block * 4),
            )
            if (recorder.state != AudioRecord.STATE_INITIALIZED) return onFailed()
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) return onFailed()
            val buffer = ByteArray(block)
            var at = 0
            while (running) {
                val read = recorder.read(buffer, at, block - at)
                if (read <= 0) return onFailed()
                at += read
                if (at < block) continue
                at = 0
                onBlock(buffer.copyOf(), loudness(buffer))
            }
            // The last words are in the block that is not full yet.
            if (at > 0) onBlock(buffer.copyOf(at), 0f)
        } catch (e: RuntimeException) {
            onFailed()
        } finally {
            try { recorder?.release() } catch (e: RuntimeException) { /* gone already */ }
        }
    }

    private fun loudness(bytes: ByteArray): Float {
        var sum = 0.0
        var i = 0
        while (i + 1 < bytes.size) {
            val sample = ((bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 0xff)) / 32768.0
            sum += sample * sample
            i += 2
        }
        return minOf(1.0, sqrt(sqrt(sum / (bytes.size / 2))) * 1.6).toFloat()
    }
}
