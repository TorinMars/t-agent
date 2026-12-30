package local.tagent.android.keyboard.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager

/**
 * The [FocusPort] of the phone: transient audio focus that pauses players (not "may duck"), used by the keyboard and by the app for the page's microphone.
 * The listener of its own keeps this request apart from the app's other requests (without one, a later request of the same AudioManager would replace it).
 */
class SoundFocus(context: Context) : FocusPort {
    private val audio = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener(AudioManager.OnAudioFocusChangeListener { })
        .build()

    override fun request(): Boolean = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED

    override fun abandon() {
        audio.abandonAudioFocusRequest(request)
    }
}
