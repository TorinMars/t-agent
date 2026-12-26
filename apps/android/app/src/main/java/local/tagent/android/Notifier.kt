package local.tagent.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import local.tagent.android.core.Ask
import local.tagent.android.core.AskAction
import local.tagent.android.core.Asks
import local.tagent.android.core.BLUETOOTH_BATTERY_CHANNEL_ID
import local.tagent.android.core.Calls
import local.tagent.android.core.Notice
import local.tagent.android.core.NoticeChannel
import local.tagent.android.core.NoticeTarget
import local.tagent.android.core.Notices
import local.tagent.android.core.QuietUpdates
import local.tagent.android.core.TargetDecision
import local.tagent.android.core.UpdateLine
import java.time.Instant

/**
 * The notifications of the app ("Notifications" in docs/design/android-app.md): the channels, one notification per notice, "Sign in again", and the
 * call-style alert of a notice of the mode `call` ("Calls" in the same section).
 * What a notice means (its channel, its id, its target) is decided in core/Notices.kt and core/Calls.kt; this class only draws it. The title and text are
 * private on the lock screen: the public version says only that something needs you. The ongoing row of the live connection and the VPN is drawn by
 * [OngoingNotice].
 */
class Notifier(context: Context) {
    // The application's context in the app's language (AppLocale.texts): a notice is drawn in the person's language even right after a change.
    private val context: Context = AppLocale.texts(context)
    private val manager = NotificationManagerCompat.from(this.context)

    /**
     * Creates the six channels (creating one again changes nothing; the person's own choices for a channel stay; the ongoing row's channel is made by
     * [OngoingNotice.ensureChannel]) and deletes the retired Calls and VPN channels. [force]: the language changed (AppLocale.refresh), so the ongoing row's
     * channel is made again too, for its new name.
     */
    fun createChannels(force: Boolean = false) {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        fun channel(id: String, name: Int, detail: Int, importance: Int) {
            val made = NotificationChannel(id, context.getString(name), importance)
            made.description = context.getString(detail)
            made.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            system.createNotificationChannel(made)
        }
        channel(NoticeChannel.NEEDS_YOU.id, R.string.notify_channel_needs_you, R.string.notify_channel_needs_you_detail, NotificationManager.IMPORTANCE_HIGH)
        channel(NoticeChannel.UPDATES.id, R.string.notify_channel_updates, R.string.notify_channel_updates_detail, NotificationManager.IMPORTANCE_DEFAULT)
        channel(NoticeChannel.MESSAGES.id, R.string.notify_channel_messages, R.string.notify_channel_messages_detail, NotificationManager.IMPORTANCE_DEFAULT)
        channel(NoticeChannel.AGENT_UPDATES.id, R.string.notify_channel_agent_updates, R.string.notify_channel_agent_updates_detail, NotificationManager.IMPORTANCE_LOW)
        OngoingNotice.ensureChannel(context, force)
        // Calls: high (the heads-up and the full-screen call screen), but silent and without vibration: the app rings the call itself (CallSound,
        // "The app rings the call" in docs/design/android-calls.md), so the channel must not ring a second time on phones where a channel sound works.
        // The person may let the channel through Do Not Disturb in Android's settings for it; the app never asks for Do Not Disturb access.
        val calls = NotificationChannel(NoticeChannel.CALLS.id, context.getString(R.string.notify_channel_calls), NotificationManager.IMPORTANCE_HIGH)
        calls.description = context.getString(R.string.notify_channel_calls_detail)
        calls.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        calls.setSound(null, null)
        calls.enableVibration(false)
        calls.enableLights(true)
        system.createNotificationChannel(calls)
        // The first Calls channel rang by itself; Android keeps a channel's sound once it exists, so it is deleted (the person's choices for it reset once).
        system.deleteNotificationChannel(Calls.RETIRED_CHANNEL_ID)
    }

    /** False on Android 14 and later while the person has not allowed full-screen calls (App settings then offers Android's page for it). */
    fun canUseFullScreen(): Boolean {
        if (Build.VERSION.SDK_INT < 34) return true
        return (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).canUseFullScreenIntent()
    }

    /** True when Android lets the app show notifications (the permission of Android 13, the app's switch in Android). */
    fun allowed(): Boolean = manager.areNotificationsEnabled()

    /**
     * Shows one notice; the same key replaces the notification of the item. [bases] are the engine's addresses (a target of another engine is dropped).
     * [missed]: a call nobody handled, shown as a normal notification "Missed alert: <title>" on "Needs you", under the id of its item.
     */
    @SuppressLint("MissingPermission")
    fun show(notice: Notice, bases: List<String>, missed: Boolean = false) {
        if (!allowed()) return
        val channel = if (missed) Calls.MISSED_CHANNEL else Notices.channelFor(notice)
        val id = Notices.idFor(notice)
        if (channel == NoticeChannel.AGENT_UPDATES) {
            showUpdate(notice, id)
            return
        }
        val target = if (NoticeTarget.decide(notice.target, bases) == TargetDecision.Ignore) null else notice.target
        val ask = notice.ask
        val title = if (ask == null) notice.title else context.getString(R.string.ask_title, context.getString(Words.askKind(ask.kind)), notice.title)
        val body = if (ask == null) notice.text.ifEmpty { notice.from ?: "" } else Asks.expanded(notice.title, ask)
        // Collapsed there is one line: what is asked, not the task's title once more.
        val line = ask?.text ?: body
        val publicVersion = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(Words.publicText(context, Notices.publicText(channel)))
            .build()
        val builder = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(if (missed) context.getString(R.string.notify_missed, title) else title)
            .setContentText(line.lineSequence().firstOrNull() ?: "")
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
        if (ask != null) for (button in Asks.buttons(ask)) builder.addAction(action(notice, ask, button, id, bases))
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

    /**
     * One button of an ask. An action that needs nothing more goes to [AskActionReceiver], after the phone is unlocked (Android 12 and later);
     * every other one opens the page of the task (or the link).
     */
    private fun action(notice: Notice, ask: Ask, button: AskAction, id: Int, bases: List<String>): NotificationCompat.Action {
        val words = context.getString(Words.askAction(Asks.word(ask.kind, button.id)))
        // The data tells the pending intents of different buttons apart; extras alone do not.
        val data = Uri.fromParts("tagent-ask", "${notice.key}/${button.id.wire}", null)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val background = Asks.inBackground(notice, button.id)
        val tap = if (background) {
            val intent = Intent(context, AskActionReceiver::class.java).setAction(AskActionReceiver.ACTION_ACT).setData(data)
                .putExtra(AskActionReceiver.EXTRA_KEY, Asks.actKey(notice))
                .putExtra(AskActionReceiver.EXTRA_ACTION, button.id.wire)
                .putExtra(AskActionReceiver.EXTRA_NOTIFICATION, id)
            PendingIntent.getBroadcast(context, id, intent, flags)
        } else {
            val wanted = Asks.openTarget(notice, button.id)
            val intent = Intent(context, MainActivity::class.java).setAction(MainActivity.ACTION_OPEN_NOTICE).setData(data).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (NoticeTarget.decide(wanted, bases) != TargetDecision.Ignore) intent.putExtra(MainActivity.EXTRA_NOTICE_TARGET, wanted)
            PendingIntent.getActivity(context, id, intent, flags)
        }
        return NotificationCompat.Action.Builder(0, words, tap).setAuthenticationRequired(background).build()
    }

    /** After a button's action was done: the item's notification goes, and the group's summary with the last one. */
    fun cancelItem(id: Int) {
        manager.cancel(id)
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val others = system.activeNotifications.any { it.id != id && it.id != Notices.ID_GROUP && it.notification.group == Notices.GROUP_KEY }
        if (!others) manager.cancel(Notices.ID_GROUP)
    }

    /**
     * A quiet update: a child of the silent group "Updates" with its summary (the count and the newest titles). Nothing in the group alerts: the
     * channel is of low importance, the children leave alerting to the summary and the summary leaves it to the children. A tap opens T-Attention's
     * Updates.
     */
    @SuppressLint("MissingPermission")
    private fun showUpdate(notice: Notice, id: Int) {
        val sender = notice.from ?: context.getString(R.string.notify_channel_agent_updates)
        fun builder(tapCode: Int) = NotificationCompat.Builder(context, NoticeChannel.AGENT_UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentIntent(open(tapCode, MainActivity.ACTION_OPEN_NOTICE, Asks.UPDATES_PATH))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setGroup(QuietUpdates.GROUP_KEY)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, NoticeChannel.AGENT_UPDATES.id)
                    .setSmallIcon(R.drawable.ic_stat_tagent)
                    .setContentTitle(Words.publicText(context, Notices.publicText(NoticeChannel.AGENT_UPDATES)))
                    .build(),
            )
        val child = builder(id)
            .setContentTitle(sender)
            .setContentText(notice.title)
            .setStyle(NotificationCompat.BigTextStyle().bigText(QuietUpdates.body(notice.title, notice.text)))
            .setWhen(whenOf(notice))
            .setShowWhen(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
        try {
            val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val active = system.activeNotifications
                .filter { it.notification.group == QuietUpdates.GROUP_KEY && it.id != Notices.ID_UPDATES_SUMMARY }
                .map {
                    val extras = it.notification.extras
                    UpdateLine(
                        it.id, extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: "",
                        extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: "", it.notification.`when`,
                    )
                }
            val lines = QuietUpdates.lines(active, UpdateLine(id, sender, notice.title, whenOf(notice)))
            manager.notify(id, child.build())
            val count = context.resources.getQuantityString(R.plurals.notify_updates_count, lines.size, lines.size)
            val style = NotificationCompat.InboxStyle()
            for (line in lines.take(QuietUpdates.LINES_MAX)) style.addLine(context.getString(R.string.notify_updates_line, line.sender, line.title))
            val summary = builder(Notices.ID_UPDATES_SUMMARY)
                .setContentTitle(context.getString(R.string.notify_updates_group))
                .setContentText(count)
                .setStyle(style)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            manager.notify(Notices.ID_UPDATES_SUMMARY, summary.build())
        } catch (e: SecurityException) {
            // The permission was taken away while the notice came in: nothing to show.
        }
    }

    /** What "Open" on a call does: the app (after its lock) opens the notice's target, and the ringing stops. Explicit component, like every tap. */
    fun answerIntent(notice: Notice, bases: List<String>): Intent {
        val target = if (NoticeTarget.decide(notice.target, bases) == TargetDecision.Ignore) null else notice.target
        val intent = Intent(context, MainActivity::class.java).setAction(MainActivity.ACTION_ANSWER_CALL).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (target != null) intent.putExtra(MainActivity.EXTRA_NOTICE_TARGET, target)
        return intent
    }

    /**
     * Shows a call: the call-style notification (the caller is the item's title, "Answer" opens it, "Decline" stops the ringing) on the silent Calls
     * channel (CallRinger starts the ringtone and the vibration, CallSound), with a full-screen intent for [IncomingCallActivity] (the call screen over the lock screen where Android allows it,
     * a heads-up notification where it does not). One id: a second call replaces the first. The system ends it a little after [Calls.RING_MS] even if the
     * app is gone; CallRinger makes the "Missed alert" at [Calls.RING_MS].
     */
    @SuppressLint("MissingPermission")
    fun showCall(notice: Notice, bases: List<String>) {
        if (!allowed()) return
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val answer = PendingIntent.getActivity(context, Notices.ID_CALL, answerIntent(notice, bases), flags)
        val decline = PendingIntent.getBroadcast(
            context, Notices.ID_CALL + 1, Intent(context, CallDeclineReceiver::class.java).setAction(CallDeclineReceiver.ACTION_DECLINE), flags,
        )
        val screen = PendingIntent.getActivity(
            context, Notices.ID_CALL + 2, Intent(context, IncomingCallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP), flags,
        )
        val caller = Person.Builder().setName(notice.title.ifEmpty { context.getString(R.string.app_name) }).setImportant(true).build()
        val publicVersion = NotificationCompat.Builder(context, NoticeChannel.CALLS.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setContentTitle(Words.publicText(context, Notices.publicText(NoticeChannel.CALLS)))
            .build()
        val builder = NotificationCompat.Builder(context, NoticeChannel.CALLS.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentText((notice.text.ifEmpty { notice.from ?: "" }).lineSequence().firstOrNull() ?: "")
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
            .setContentIntent(screen)
            .setFullScreenIntent(screen, true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(false)
            .setWhen(whenOf(notice))
            .setShowWhen(true)
            .setTimeoutAfter(Calls.SYSTEM_TIMEOUT_MS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
        try {
            manager.notify(Notices.ID_CALL, builder.build())
        } catch (e: SecurityException) {
            // The permission was taken away while the call came in: nothing to show.
        }
    }

    /** Removes the call notification (CallRinger stops the ringing). */
    fun cancelCall() = manager.cancel(Notices.ID_CALL)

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

    /**
     * "Sign in to the main engine <name>": the engine of the app is not the main one ("Signed in to another engine" in docs/design/android-app.md).
     * A tap opens the app, whose page shows how to connect to the main engine.
     */
    @SuppressLint("MissingPermission")
    fun showMainEngineOnly(mainName: String) {
        if (!allowed()) return
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_main_engine_only, Words.mainEngine(context, mainName)))
            .setContentText(context.getString(R.string.notify_main_engine_only_text, Words.mainEngine(context, mainName)))
            .setContentIntent(open(Notices.ID_MAIN_ENGINE_ONLY, MainActivity.ACTION_OPEN_NOTICE, null))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_MAIN_ENGINE_ONLY, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearMainEngineOnly() = manager.cancel(Notices.ID_MAIN_ENGINE_ONLY)

    /**
     * "The VPN stopped" with the reason: the VPN ended with an error (the core stopped, the start failed). Shown once per stop (`MihomoVpnService.stoppedNotice`);
     * a tap opens the VPN screen. It stands in for the row's state, which the person may have hidden ("Nothing lives only in the row" in
     * docs/design/android-app.md).
     */
    fun showVpnStopped(problem: String) {
        if (!allowed()) return
        val tap = PendingIntent.getActivity(
            context, Notices.ID_VPN_STOPPED, Intent(context, VpnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_vpn_stopped))
            .setContentText(problem.take(Notices.TEXT_MAX))
            .setStyle(NotificationCompat.BigTextStyle().bigText(problem.take(Notices.TEXT_MAX)))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_VPN_STOPPED, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearVpnStopped() = manager.cancel(Notices.ID_VPN_STOPPED)

    /**
     * "Tap to turn the VPN back on" with the reason: the person wants the VPN on, but a restore after a restart or an update could not start it without them
     * (the consent is gone, no profile, Android refused the start; docs/design/android-vpn-coming-back.md). A tap opens the VPN screen, which asks
     * Android's consent when needed and starts it. Cleared when the VPN is on or the person turns it off.
     */
    fun showVpnRestore(reason: String) {
        if (!allowed()) return
        val tap = PendingIntent.getActivity(
            context, Notices.ID_VPN_RESTORE,
            Intent(context, VpnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(VpnActivity.EXTRA_START, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_vpn_restore))
            .setContentText(reason.take(Notices.TEXT_MAX))
            .setStyle(NotificationCompat.BigTextStyle().bigText(reason.take(Notices.TEXT_MAX)))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_VPN_RESTORE, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearVpnRestore() = manager.cancel(Notices.ID_VPN_RESTORE)

    /**
     * "Tap to turn the private network back on" with the reason: it was up when the app's process ended, and a restore could not start it without the person
     * (docs/design/private-network.md). A tap opens the VPN screen at the private network, which starts it. Cleared when it is up or stopped.
     */
    fun showMeshRestore(reason: String) {
        if (!allowed()) return
        val tap = PendingIntent.getActivity(
            context, Notices.ID_MESH_RESTORE,
            // The action keeps this intent apart from the other ones to the VPN screen (extras do not).
            Intent(context, VpnActivity::class.java).setAction(VpnActivity.EXTRA_MESH_START).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(VpnActivity.EXTRA_MESH_START, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_mesh_restore))
            .setContentText(reason.take(Notices.TEXT_MAX))
            .setStyle(NotificationCompat.BigTextStyle().bigText(reason.take(Notices.TEXT_MAX)))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_MESH_RESTORE, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearMeshRestore() = manager.cancel(Notices.ID_MESH_RESTORE)

    /**
     * "Turn your VPN back on": the private network's tunnel replaced another VPN (Clash and the like) and has now ended, so that VPN is off. A tap opens Android's VPN
     * settings, where the person turns the other one on again ("Another VPN on the phone" in docs/design/private-network.md).
     */
    fun showVpnBack() {
        if (!allowed()) return
        val tap = PendingIntent.getActivity(
            context, Notices.ID_MESH_VPN_BACK, Intent(android.provider.Settings.ACTION_VPN_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.mesh_vpn_back_title))
            .setContentText(context.getString(R.string.mesh_vpn_back_text))
            .setStyle(NotificationCompat.BigTextStyle().bigText(context.getString(R.string.mesh_vpn_back_text)))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_MESH_VPN_BACK, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearVpnBack() = manager.cancel(Notices.ID_MESH_VPN_BACK)

    /** "<engine> is too old to send notifications": shown once when the connection finds it (`NotificationService`), cleared when a poll works. */
    fun showEngineTooOld(engineName: String) {
        if (!allowed()) return
        val notification = NotificationCompat.Builder(context, NoticeChannel.UPDATES.id)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentTitle(context.getString(R.string.notify_too_old, engineName))
            .setContentText(context.getString(R.string.notify_too_old_text))
            .setContentIntent(open(Notices.ID_ENGINE_TOO_OLD, MainActivity.ACTION_OPEN_NOTICE, null))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(Notices.ID_ENGINE_TOO_OLD, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun clearEngineTooOld() = manager.cancel(Notices.ID_ENGINE_TOO_OLD)

    /** Removes everything the app showed (at sign out). */
    fun clearAll() = manager.cancelAll()

    private fun whenOf(notice: Notice): Long =
        try {
            Instant.parse(notice.at).toEpochMilli()
        } catch (e: Exception) {
            System.currentTimeMillis()
        }

    // ---- The Bluetooth battery reminder ----

    fun createBatteryChannel() {
        val made = NotificationChannel(BLUETOOTH_BATTERY_CHANNEL_ID, context.getString(R.string.bt_battery_channel), NotificationManager.IMPORTANCE_DEFAULT)
        made.description = context.getString(R.string.bt_battery_channel_detail)
        made.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(made)
    }

    /** "<device>: N% battery left"; [alert] sounds, else the number of the one that is showing changes silently. [tag] tells the devices apart. */
    fun showBattery(tag: String, name: String, level: Int, alert: Boolean) {
        if (!allowed()) return
        createBatteryChannel()
        val device = name.ifBlank { context.getString(R.string.bt_battery_unnamed) }.take(Notices.TITLE_MAX)
        val open = open(Notices.ID_BLUETOOTH_BATTERY, MainActivity.ACTION_OPEN_BLUETOOTH_BATTERY, null)
        fun builder() = NotificationCompat.Builder(context, BLUETOOTH_BATTERY_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tagent)
            .setColor(context.getColor(R.color.primary))
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
        val notification = builder()
            .setContentTitle(context.getString(R.string.bt_battery_notice_title, device, level))
            .setContentText(context.getString(R.string.bt_battery_notice_text))
            .setAutoCancel(true)
            .setOnlyAlertOnce(!alert)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(builder().setContentTitle(context.getString(R.string.bt_battery_notice_public)).build())
            .build()
        try {
            // A new step is a new alert: the earlier one of this device is taken down first, so Android sounds it again.
            if (alert) manager.cancel(tag, Notices.ID_BLUETOOTH_BATTERY)
            manager.notify(tag, Notices.ID_BLUETOOTH_BATTERY, notification)
        } catch (e: SecurityException) {
            // Nothing to show without the permission.
        }
    }

    fun batteryShown(tag: String): Boolean =
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).activeNotifications.any { it.tag == tag && it.id == Notices.ID_BLUETOOTH_BATTERY }

    fun clearBattery(tag: String) = manager.cancel(tag, Notices.ID_BLUETOOTH_BATTERY)

    /** All of them, also those of a run of the app that ended. */
    fun clearAllBattery() {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        system.activeNotifications.filter { it.id == Notices.ID_BLUETOOTH_BATTERY }.forEach { manager.cancel(it.tag, it.id) }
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
