package local.tagent.android

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import local.tagent.android.core.ChannelState
import local.tagent.android.core.NoticeChannel
import local.tagent.android.core.PhoneSound
import local.tagent.android.core.QuietFix
import local.tagent.android.core.QuietReason

/**
 * Reads what Android reports about the app's notifications and the phone's sound, for "Why the phone stays quiet" in
 * docs/design/android-calls.md. The decision is core/Alerts.kt (QuietReasons); this only reads the values and names the system pages.
 * The makers' own per-app switches (sound, vibration, floating notifications, lock screen on Xiaomi, Huawei, OPPO, vivo ...) are not reported to apps.
 */
object QuietCheck {
    fun read(context: Context): PhoneSound {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val channels = NoticeChannel.values().map { channel ->
            val found = system.getNotificationChannel(channel.id)
            if (found == null) {
                ChannelState(channel, null, hasSound = true)
            } else {
                val sound = found.sound
                ChannelState(channel, found.importance, hasSound = sound != null && sound != Uri.EMPTY, bypassesDnd = found.canBypassDnd())
            }
        }
        return PhoneSound(
            appEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled(),
            channels = channels,
            interruptionFilter = system.currentInterruptionFilter,
            ringerMode = audio.ringerMode,
            notificationVolume = audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION),
            ringVolume = audio.getStreamVolume(AudioManager.STREAM_RING),
        )
    }

    /** The system pages that fix [reason], the best first (a maker may lack one: the caller opens the first that exists). */
    fun intentsFor(context: Context, reason: QuietReason): List<Intent> {
        val app = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))
        return when (reason.fix) {
            QuietFix.APP_NOTIFICATIONS -> listOf(app, details)
            QuietFix.CHANNEL -> listOf(
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, reason.channels.first().id),
                app, details,
            )
            // Android's Do Not Disturb page has no public action ("android.settings.ZEN_MODE_SETTINGS" is hidden but exported); the sound page links to it.
            QuietFix.DO_NOT_DISTURB -> listOf(Intent("android.settings.ZEN_MODE_SETTINGS"), Intent(Settings.ACTION_SOUND_SETTINGS))
            QuietFix.SOUND -> listOf(Intent(Settings.ACTION_SOUND_SETTINGS), Intent(Settings.ACTION_SETTINGS))
        }
    }
}
