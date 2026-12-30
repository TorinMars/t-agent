package local.tagent.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import androidx.core.content.ContextCompat
import local.tagent.android.core.MusicResumeRule
import local.tagent.android.core.MusicSavedState
import local.tagent.android.core.MusicStateFile
import java.io.File

/**
 * Music that was on when the app's process ended starts again ("Coming back after a restart" in docs/design/android-music.md): after an update
 * (BootReceiver, MY_PACKAGE_REPLACED) and when the app or a music screen is next opened. What the process before this one saved is read once, before this
 * process writes the file, and is used at most once; the rule is core's [MusicResumeRule].
 */
object MusicResume {
    private var read = false
    private var previous: MusicSavedState? = null
    private var starting = false

    fun stateFile(context: Context): File = File(File(context.filesDir, "music"), "queue.json")

    /** The state the process before left with playback on, while it may still resume; null otherwise (blocking the first time: it reads the file). */
    @Synchronized
    fun pending(context: Context): MusicSavedState? {
        if (!read) {
            read = true
            val text = try {
                val file = stateFile(context)
                if (file.isFile) AtomicFile(file).readFully().toString(Charsets.UTF_8) else null
            } catch (e: Exception) {
                null
            }
            previous = MusicStateFile.decode(text)
        }
        return previous?.takeIf { MusicResumeRule.shouldResume(it, System.currentTimeMillis(), SystemClock.elapsedRealtime(), privateOutput(context)) }
    }

    /** Headphones or a headset are connected now (wired, USB, Bluetooth, a hearing aid). Needs no permission. */
    fun privateOutput(context: Context): Boolean =
        context.getSystemService(AudioManager::class.java)?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.any { it.type in PRIVATE_OUTPUTS } == true

    // The newer types are plain numbers that an older Android never reports.
    @SuppressLint("InlinedApi")
    private val PRIVATE_OUTPUTS = setOf(
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL,
        AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
        AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_HEARING_AID,
    )

    /** Playback started, the person acted, or the resume was tried: nothing is left to resume. */
    @Synchronized
    fun drop() {
        read = true
        previous = null
    }

    /**
     * Starts the playback service to resume, when there is something to resume. [foreground]: the app has no screen (after an update), so the service
     * starts as a foreground service. A start that Android refuses leaves the music paused; the next opening of the app tries again. [done] runs on the
     * main thread.
     */
    fun check(context: Context, foreground: Boolean = false, done: () -> Unit = {}) {
        val app = context.applicationContext
        Live.background {
            // Another app playing now keeps the sound.
            val wanted = MusicPermission.granted(app) && pending(app) != null &&
                app.getSystemService(AudioManager::class.java)?.isMusicActive != true
            Handler(Looper.getMainLooper()).post {
                if (wanted && !starting && pending(app) != null) start(app, foreground)
                done()
            }
        }
    }

    private fun start(context: Context, foreground: Boolean) {
        val intent = Intent(context, MusicService::class.java)
            .setAction(MusicService.ACTION_RESUME)
            .putExtra(MusicService.EXTRA_FOREGROUND, foreground)
        starting = try {
            if (foreground) ContextCompat.startForegroundService(context, intent) else context.startService(intent)
            true
        } catch (e: Exception) {
            false
        }
    }

    /** The service took the start: a later opening may start it again while something is still pending. */
    fun started() {
        starting = false
    }
}
