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
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.OngoingRow
import local.tagent.android.core.OngoingRows
import local.tagent.android.core.RowAction
import local.tagent.android.core.RowLine
import local.tagent.android.core.RowPost
import local.tagent.android.core.RowTap
import local.tagent.android.core.VpnPhase

/**
 * The app's one ongoing notification ("The ongoing notification" in docs/design/android-app.md). The live connection of the notifications
 * ([NotificationService], type remoteMessaging) and the VPN ([MihomoVpnService], type systemExempted) are two foreground services that call `startForeground`
 * with the same id, [Notices.ID_ONGOING], so Android shows one row for both: it does not remove a notification while another foreground service of the app
 * still uses its id, and a post of the app to that id updates the shared row ("cancelForegroundNotificationLocked", "dropFgsNotificationStateLocked" and
 * "applyForegroundServiceNotificationLocked" in ActiveServices of Android 14).
 * Both services build the row here from both states (the connection's last published state and [VpnRuntime]), so whichever one posts, the row is complete;
 * what it shows is decided by [OngoingRows]. One lock, and a row equal to the one shown is not posted again. It shows no speed, so it changes only with a
 * state. The person may hide it by turning its channel off in Android's settings ("Hiding the ongoing notification" in docs/design/android-app.md): then
 * only the services' own `startForeground` posts it (Android requires that, and drops it), and nothing else is posted.
 */
object OngoingNotice {
    private val lock = Any()
    private var shown: OngoingRow? = null
    @Volatile private var channelMade = false

    private const val CODE_SETTINGS = Notices.ID_ONGOING
    private const val CODE_OPEN_APP = Notices.ID_ONGOING + 1000
    private const val CODE_OPEN_VPN = Notices.ID_ONGOING + 1001
    private const val CODE_STOP_VPN = Notices.ID_ONGOING + 1002
    private const val CODE_OPEN_ADB = Notices.ID_ONGOING + 1003
    private const val CODE_STOP_ADB = Notices.ID_ONGOING + 1004
    private const val CODE_SEND_CLIPBOARD = Notices.ID_ONGOING + 1005

    /** The VPN's phase now, for the row. */
    fun vpnPhase(): VpnPhase = when (VpnRuntime.status) {
        VpnRuntime.Status.STARTING -> VpnPhase.STARTING
        VpnRuntime.Status.ON -> VpnPhase.ON
        else -> VpnPhase.OFF
    }

    /**
     * The notification for `startForeground` of the service that starts now: that service is shown at least as starting ([OngoingRows.startingConnection],
     * [OngoingRows.startingVpn]), the other as it is. Never null: the starting service is in it.
     */
    fun forStart(context: Context, connection: Boolean = false, vpn: Boolean = false, adb: Boolean = false): Notification {
        val app = AppLocale.texts(context)
        ensureChannel(app)
        synchronized(lock) {
            val state = if (connection) OngoingRows.startingConnection(NotificationService.state) else NotificationService.state
            val phase = if (vpn) OngoingRows.startingVpn(vpnPhase()) else vpnPhase()
            val row = rowOf(app, state, phase, adb) ?: OngoingRows.of(NotifyConnection.CONNECTING, engineName(app), VpnPhase.STARTING)!!
            shown = row
            PowerCounters.rowPosted()
            return build(app, row)
        }
    }

    /**
     * Posts the row again for the states now, when it differs from the one shown (it changes only when a state changes: no speed, no timer) and the person
     * has not hidden it. With neither service running it removes a row left behind (Android refuses to cancel a row a foreground service still uses, so this
     * never takes it from a running service). Called by either service when its state changes and when it stops, so the row shows the other one at once.
     * [again] posts it even when it equals the one shown: the person turned the channel on again, and Android does not bring back a post it dropped.
     */
    @SuppressLint("MissingPermission")
    fun refresh(context: Context, again: Boolean = false) {
        val app = AppLocale.texts(context)
        synchronized(lock) {
            val row = rowOf(app, NotificationService.state, vpnPhase())
            try {
                val manager = NotificationManagerCompat.from(app)
                when (OngoingRows.post(row, if (again) null else shown, hidden(app))) {
                    RowPost.CANCEL -> {
                        shown = null
                        manager.cancel(Notices.ID_ONGOING)
                    }
                    RowPost.NONE -> Unit
                    RowPost.LEAVE_OUT -> {
                        // Hidden: nothing is posted; shown is forgotten, so the row is posted at once when it is shown again.
                        shown = null
                        PowerCounters.rowLeftOut()
                    }
                    RowPost.NOTIFY -> {
                        // Without the permission the row is not shown, but the services still run (Android lists them in its task manager).
                        if (!manager.areNotificationsEnabled()) return
                        manager.notify(Notices.ID_ONGOING, build(app, row!!))
                        shown = row
                        PowerCounters.rowPosted()
                    }
                }
            } catch (e: RuntimeException) {
                // No permission to show (taken away meanwhile): the services still run, and the next change tries again.
                shown = null
            }
        }
    }

    /**
     * True when the person hid the row: its channel is off in Android's settings (importance none). An app cannot do this itself: Android raises an app's own
     * channel of importance none or min to low when a foreground service posts to it, unless the person set the importance (`enqueueNotificationInternal`
     * of NotificationManagerService, Android 14), so the screen sends the person to the channel's settings instead.
     */
    fun hidden(context: Context): Boolean = try {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        system.getNotificationChannel(Notices.ONGOING_CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE
    } catch (e: RuntimeException) {
        false
    }

    /**
     * Makes the row's channel (also from [Notifier.createChannels]) and deletes the VPN's own channel of earlier versions. Importance low: silent, no
     * heads-up (Android raises a foreground service's channel of importance min to low anyway). Creating it again changes only its name and description
     * ([force]: after a change of the language).
     */
    fun ensureChannel(context: Context, force: Boolean = false) {
        if (channelMade && !force) return
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val made = NotificationChannel(Notices.ONGOING_CHANNEL_ID, context.getString(R.string.notify_channel_ongoing), NotificationManager.IMPORTANCE_LOW)
        made.description = context.getString(R.string.notify_channel_ongoing_detail)
        made.lockscreenVisibility = Notification.VISIBILITY_SECRET
        made.setShowBadge(false)
        system.createNotificationChannel(made)
        system.deleteNotificationChannel(Notices.RETIRED_VPN_CHANNEL_ID)
        channelMade = true
    }

    private fun rowOf(context: Context, connection: NotifyConnection, vpn: VpnPhase, adb: Boolean = false): OngoingRow? {
        val name = if (connection == NotifyConnection.OFF) "" else engineName(context)
        return OngoingRows.of(connection, name, vpn, adb || AdbRuntime.on, ClipboardSync.active(context))
    }

    private fun engineName(context: Context): String = EngineStore(PrefsStore(context)).engine?.name ?: context.getString(R.string.app_name)

    private fun text(context: Context, line: RowLine): String {
        val id = when (line.kind) {
            RowLine.Kind.CONNECTING -> R.string.notify_connecting
            RowLine.Kind.CONNECTED -> R.string.notify_connected
            RowLine.Kind.UNREACHABLE -> R.string.notify_unreachable
            RowLine.Kind.TOO_OLD -> R.string.notify_too_old
            RowLine.Kind.MAIN_ENGINE_ONLY -> R.string.notify_main_engine_only_state
            RowLine.Kind.VPN_TITLE -> R.string.vpn_title
            RowLine.Kind.VPN_STARTING -> R.string.vpn_notification_starting
            RowLine.Kind.VPN_ON -> R.string.vpn_notification_on
            RowLine.Kind.WITH_VPN_STARTING -> R.string.notify_with_vpn_starting
            RowLine.Kind.WITH_VPN_ON -> R.string.notify_with_vpn_on
            RowLine.Kind.ADB_TITLE -> R.string.adb_notification_title
            RowLine.Kind.ADB_ON -> R.string.adb_notification_on
            RowLine.Kind.WITH_ADB_ON -> R.string.notify_with_adb_on
        }
        return context.getString(id, *line.args.toTypedArray())
    }

    private fun build(context: Context, row: OngoingRow): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val tap = when (row.tap) {
            RowTap.APP -> openApp(context, CODE_OPEN_APP, MainActivity.ACTION_OPEN_NOTICE)
            RowTap.VPN_SCREEN -> PendingIntent.getActivity(context, CODE_OPEN_VPN, Intent(context, VpnActivity::class.java), flags)
            RowTap.ADB_SCREEN -> PendingIntent.getActivity(context, CODE_OPEN_ADB, Intent(context, AdbActivity::class.java), flags)
        }
        val builder = NotificationCompat.Builder(context, Notices.ONGOING_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(text(context, row.title))
            .setContentIntent(tap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        row.text?.let { builder.setContentText(text(context, it)) }
        for (action in row.actions) {
            when (action) {
                RowAction.TURN_OFF -> builder.addAction(0, context.getString(R.string.notify_turn_off), openApp(context, CODE_SETTINGS, MainActivity.ACTION_OPEN_SETTINGS))
                RowAction.NOTIFICATION_SETTINGS ->
                    builder.addAction(0, context.getString(R.string.notify_notification_settings), openApp(context, CODE_SETTINGS, MainActivity.ACTION_OPEN_SETTINGS))
                RowAction.SEND_CLIPBOARD -> builder.addAction(
                    0, context.getString(R.string.clipboard_send), PendingIntent.getActivity(context, CODE_SEND_CLIPBOARD, ClipboardSendActivity.intent(context), flags),
                )
                RowAction.TURN_OFF_ADB -> builder.addAction(
                    0, context.getString(R.string.notify_turn_off_adb),
                    PendingIntent.getService(context, CODE_STOP_ADB, Intent(context, AdbForwardService::class.java).setAction(AdbForwardService.ACTION_STOP), flags),
                )
                RowAction.TURN_OFF_VPN -> builder.addAction(
                    0, context.getString(R.string.notify_turn_off_vpn),
                    PendingIntent.getService(context, CODE_STOP_VPN, Intent(context, MihomoVpnService::class.java).setAction(MihomoVpnService.ACTION_STOP), flags),
                )
            }
        }
        return builder.build()
    }

    /** Opens the app (explicit component, immutable): App settings for [MainActivity.ACTION_OPEN_SETTINGS], the app's front for a notice without a target. */
    private fun openApp(context: Context, requestCode: Int, action: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
}
