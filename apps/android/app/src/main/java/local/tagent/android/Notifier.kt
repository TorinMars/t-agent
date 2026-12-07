package local.tagent.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import local.tagent.android.core.Notice
import local.tagent.android.core.NoticeChannel
import local.tagent.android.core.NoticeTarget
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.TargetDecision
import java.time.Instant

/**
 * The notifications of the app ("Notifications" in docs/design/android-app.md): the channels, one notification per notice, the quiet
 * "connected" notification of the live connection, and "Sign in again". What a notice means (its channel, its id, its target) is decided in
 * core/Notices.kt; this class only draws it. The title and text are private on the lock screen: the public version says only that something needs you.
 */
class Notifier(context: Context) {
    private val context: Context = context.applicationContext
    private val manager = NotificationManagerCompat.from(this.context)

    /** Creates the four channels (creating one again changes nothing; the person's own choices for a channel stay). */
    fun createChannels() {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        fun channel(id: String, name: Int, detail: Int, importance: Int) {
            val made = NotificationChannel(id, context.getString(name), importance)
            made.description = context.getString(detail)
            made.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            if (importance == NotificationManager.IMPORTANCE_MIN) made.setShowBadge(false)
            system.createNotificationChannel(made)
        }
        channel(NoticeChannel.NEEDS_YOU.id, R.string.notify_channel_needs_you, R.string.notify_channel_needs_you_detail, NotificationManager.IMPORTANCE_HIGH)
        channel(NoticeChannel.UPDATES.id, R.string.notify_channel_updates, R.string.notify_channel_updates_detail, NotificationManager.IMPORTANCE_DEFAULT)
        channel(NoticeChannel.MESSAGES.id, R.string.notify_channel_messages, R.string.notify_channel_messages_detail, NotificationManager.IMPORTANCE_DEFAULT)
        channel(Notices.CONNECTION_CHANNEL_ID, R.string.notify_channel_connection, R.string.notify_channel_connection_detail, NotificationManager.IMPORTANCE_MIN)
    }

    /** True when Android lets the app show notifications (the permission of Android 13, the app's switch in Android). */
    fun allowed(): Boolean = manager.areNotificationsEnabled()

    /** The permanent notification of the live connection, with "Turn off", which opens App settings. */
    fun connection(state: NotifyConnection, engineName: String): Notification {
        val text = when (state) {
            NotifyConnection.CONNECTED -> context.getString(R.string.notify_connected, engineName)
            NotifyConnection.UNREACHABLE -> context.getString(R.string.notify_unreachable, engineName)
            NotifyConnection.ENGINE_TOO_OLD -> context.getString(R.string.notify_too_old, engineName)
            else -> context.getString(R.string.notify_connecting, engineName)
        }
        val settings = open(Notices.ID_CONNECTION, MainActivity.ACTION_OPEN_SETTINGS, null)
        return NotificationCompat.Builder(context, Notices.CONNECTION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(text)
            .setContentIntent(open(Notices.ID_CONNECTION + 1000, MainActivity.ACTION_OPEN_NOTICE, null))
            .addAction(0, context.getString(R.string.notify_turn_off), settings)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    /** Shows one notice; the same key replaces the notification of the item. [bases] are the engine's addresses (a target of another engine is dropped). */
    @SuppressLint("MissingPermission")
    fun show(notice: Notice, bases: List<String>) {
        if (!allowed()) return
        val channel = Notices.channelFor(notice)
        val id = Notices.idFor(notice)
        val target = if (NoticeTarget.decide(notice.target, bases) == TargetDecision.Ignore) null else notice.target
        val body = notice.text.ifEmpty { notice.from ?: "" }
        val publicVersion = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(Notices.publicText(channel))
            .build()
        val builder = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(notice.title)
            .setContentText(body.lineSequence().firstOrNull() ?: "")
            .setStyle(NotificationCompat.BigTextStyle().bigText(body).setSummaryText(notice.from))
            .setContentIntent(open(id, MainActivity.ACTION_OPEN_NOTICE, target))
            .setAutoCancel(true)
            .setWhen(whenOf(notice))
            .setShowWhen(true)
            .setGroup(Notices.GROUP_KEY)
            .setCategory(
                when {
                    notice.scheduled -> NotificationCompat.CATEGORY_REMINDER
                    notice.kind == "item" -> NotificationCompat.CATEGORY_STATUS
                    else -> NotificationCompat.CATEGORY_MESSAGE
                },
            )
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
        try {
            manager.notify(id, builder.build())
            val summary = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
                .setSmallIcon(R.drawable.ic_stat_tagent)
                .setColor(context.getColor(R.color.primary))
                .setContentTitle(context.getString(R.string.notify_group))
                .setContentText(context.getString(R.string.notify_group_text))
                .setContentIntent(open(Notices.ID_GROUP, MainActivity.ACTION_OPEN_NOTICE, null))
                .setAutoCancel(true)
                .setGroup(Notices.GROUP_KEY)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(publicVersion)
            manager.notify(Notices.ID_GROUP, summary.build())
        } catch (e: SecurityException) {
            // The permission was taken away while the notice came in: nothing to show.
        }
    }

    /** "Sign in again in T-Agent": the engine said the login is gone, so the connection stopped. */
    @SuppressLint("MissingPermission")
    fun showSignInAgain() {
        if (!allowed()) return
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_sign_in_again))
            .setContentText(context.getString(R.string.notify_sign_in_again_text))
            .setContentIntent(open(Notices.ID_SIGNED_OUT, MainActivity.ACTION_OPEN_NOTICE, null))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_SIGNED_OUT, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearSignInAgain() = manager.cancel(Notices.ID_SIGNED_OUT)

    /** Removes everything the app showed (at sign out). */
    fun clearAll() = manager.cancelAll()

    private fun whenOf(notice: Notice): Long =
        try {
            Instant.parse(notice.at).toEpochMilli()
        } catch (e: Exception) {
            System.currentTimeMillis()
        }

    /** A tap opens the app (explicit component, immutable): the page of [target] for a notice, App settings for [MainActivity.ACTION_OPEN_SETTINGS]. */
    private fun open(requestCode: Int, action: String, target: String?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .setAction(action)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (target != null) intent.putExtra(MainActivity.EXTRA_NOTICE_TARGET, target)
        return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
}
