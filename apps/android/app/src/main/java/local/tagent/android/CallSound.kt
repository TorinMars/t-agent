package local.tagent.android

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import local.tagent.android.core.CallAlert
import local.tagent.android.core.CallAlerts
import local.tagent.android.core.Calls
import local.tagent.android.core.NoticeChannel

/**
 * The ringing of a call ("The app rings the call" in docs/design/android-calls.md): the phone's default ringtone, looped, at the ring
 * volume (usage "notification ringtone"), and [Calls.VIBRATION] repeated (vibration usage "ringtone"), as [CallAlerts.decide] says from the ringer and Do
 * Not Disturb. The app plays them itself because a channel's sound and vibration stayed quiet on some phones (Xiaomi's HyperOS). Started and stopped only
 * by [CallRinger], on the main thread; it also stops itself a little after [Calls.RING_MS], so it can never be left running.
 *
 * Allowed from the background: playing audio needs no foreground state; a vibration of the usage "ringtone" is on Android's list of usages that may
 * vibrate from a background process; audio focus needs the top app or a foreground service on Android 15 (the live connection is one), and the ringing
 * goes on without it when Android refuses.
 */
object CallSound {
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var focus: AudioFocusRequest? = null
    private var audio: AudioManager? = null
    private val safety = Runnable { stop() }

    private val ringAttributes: AudioAttributes =
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    /** What a call does now on this phone (the ringer, Do Not Disturb, the Calls channel). */
    fun alertNow(context: Context): CallAlert {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val channel = system.getNotificationChannel(NoticeChannel.CALLS.id)
        return CallAlerts.decide(audio.ringerMode, system.currentInterruptionFilter, channel?.canBypassDnd() ?: false, channel?.importance)
    }

    /** Starts the ringing of a call (any ringing before stops first). */
    fun start(context: Context, alert: CallAlert) {
        stop()
        val app = context.applicationContext
        if (alert.sound) startSound(app)
        if (alert.vibrate) startVibration(app)
        if (player != null || vibrator != null) main.postDelayed(safety, Calls.SYSTEM_TIMEOUT_MS)
    }

    /** Stops the ringtone and the vibration and gives the audio focus back. Safe to call when nothing rings. */
    fun stop() {
        main.removeCallbacks(safety)
        player?.let {
            try {
                it.stop()
            } catch (e: IllegalStateException) {
                // Not started: nothing to stop.
            }
            it.release()
        }
        player = null
        vibrator?.cancel()
        vibrator = null
        focus?.let { request -> audio?.abandonAudioFocusRequest(request) }
        focus = null
        audio = null
    }

    // The default ringtone through the settings provider (it serves the chosen file, also one the app could not read itself), then the default
    // notification and alarm sounds when the ringtone is missing or unreadable (none chosen, a removed file).
    private fun startSound(app: Context) {
        for (uri in listOf(Settings.System.DEFAULT_RINGTONE_URI, Settings.System.DEFAULT_NOTIFICATION_URI, Settings.System.DEFAULT_ALARM_ALERT_URI)) {
            val made = MediaPlayer()
            try {
                made.setAudioAttributes(ringAttributes)
                made.setDataSource(app, uri)
                made.isLooping = true
                made.prepare()
                requestFocus(app)
                made.start()
                player = made
                return
            } catch (e: Exception) {
                // IOException, IllegalStateException, SecurityException: this sound cannot play; try the next.
                made.release()
            }
        }
    }

    // Transient focus: music pauses or ducks while the call rings, and resumes after stop().
    private fun requestFocus(app: Context) {
        val manager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(ringAttributes)
            .setOnAudioFocusChangeListener { }
            .build()
        if (manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            focus = request
            audio = manager
        }
    }

    private fun startVibration(app: Context) {
        val found: Vibrator? = if (Build.VERSION.SDK_INT >= 31) {
            app.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            app.getSystemService(Vibrator::class.java)
        }
        val buzz = found?.takeIf { it.hasVibrator() } ?: return
        val effect = VibrationEffect.createWaveform(Calls.VIBRATION, Calls.VIBRATION_REPEAT)
        if (Build.VERSION.SDK_INT >= 33) {
            buzz.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE))
        } else {
            @Suppress("DEPRECATION")
            buzz.vibrate(effect, ringAttributes)
        }
        vibrator = buzz
    }
}
