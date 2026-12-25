package local.tagent.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.webkit.CookieManager
import android.widget.TextView
import android.widget.Toast
import local.tagent.android.core.Calls
import local.tagent.android.core.Json
import local.tagent.android.core.Notice
import local.tagent.android.core.NoticeChannel
import local.tagent.android.core.Notices
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.OemHint
import local.tagent.android.core.QuietKind
import local.tagent.android.core.QuietReason
import local.tagent.android.core.QuietReasons
import local.tagent.android.core.UnreachableLine

/**
 * App settings › Notifications ("Notifications" in docs/design/android-app.md, "Calls (strong alerts)" and "Why the phone stays quiet" in
 * docs/design/android-calls.md): the switch, the connection, the permission and the battery, the maker's hint, "Send a test notification", the reasons the phone
 * may stay quiet, the full-screen permission of calls, "Test call" and the call hint, and whether the ongoing row shows in the status bar. Built again whenever the screen comes back: the person changes the
 * permission, the battery choice and the channels in Android's own settings.
 */
class NotificationsActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_notifications

    private var connectionSubtitle: TextView? = null

    /** True once "Send a test notification" was answered: then the section also says when Android reports nothing. */
    private var testSent = false

    /** Whether the ongoing row was hidden when this screen last looked, to post it again at once when the person shows it again. */
    private var rowWasHidden: Boolean? = null

    override fun onStart() {
        super.onStart()
        NotificationService.listener = { connectionSubtitle?.text = stateText() }
        val hidden = OngoingNotice.hidden(this)
        // Android does not bring back a post it dropped while the channel was off: shown again, the row is posted now.
        if (rowWasHidden == true && !hidden) OngoingNotice.refresh(this, again = true)
        rowWasHidden = hidden
        build()
    }

    override fun onStop() {
        NotificationService.listener = null
        super.onStop()
    }

    private fun stateText(): String {
        val name = engine?.name ?: getString(R.string.app_name)
        if (!store.notificationsEnabled) return getString(R.string.settings_notify_state_off)
        if (store.notifyNeedsSignIn) return getString(R.string.settings_notify_state_sign_in)
        store.mainEngineOnly?.let { return getString(R.string.settings_notify_state_main_only, Words.mainEngine(this, it)) }
        return when (NotificationService.state) {
            NotifyConnection.CONNECTED -> getString(R.string.settings_notify_state_connected)
            NotifyConnection.UNREACHABLE -> {
                val first = getString(R.string.settings_notify_state_unreachable, name)
                // The kind of the last failed poll and how long ago, on a second line ("Why it can't reach" in docs/design/android-app.md).
                val why = UnreachableLine.of(NotificationService.lastFailure, System.currentTimeMillis())
                if (why == null) first else first + "\n" + Words.unreachable(this, why)
            }
            NotifyConnection.ENGINE_TOO_OLD -> getString(R.string.settings_notify_state_too_old, name)
            NotifyConnection.MAIN_ENGINE_ONLY -> getString(R.string.settings_notify_state_main_only, Words.mainEngine(this, store.mainEngineOnly ?: name))
            NotifyConnection.OFF, NotifyConnection.CONNECTING -> getString(R.string.settings_notify_state_connecting)
        }
    }

    private fun build() {
        list.removeAllViews()
        connectionSubtitle = null
        val enabled = store.notificationsEnabled
        switchRow(getString(R.string.settings_notify_switch), getString(R.string.settings_notify_switch_detail), enabled) { toggle ->
            store.notificationsEnabled = toggle.isChecked
            if (toggle.isChecked) store.notifyNeedsSignIn = false
            NotificationService.sync(this)
            build()
        }
        ongoingRow()
        if (!enabled) return
        connectionSubtitle = row(getString(R.string.settings_notify_state), stateText()).subtitle

        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (!power.isIgnoringBatteryOptimizations(packageName)) {
            row(getString(R.string.settings_notify_background), getString(R.string.settings_notify_background_detail)) { askToIgnoreBatteryLimits() }
        }
        if (OemHint.needed(Build.MANUFACTURER)) {
            row(getString(R.string.settings_notify_oem), getString(R.string.settings_notify_oem_detail)) { openAppDetails() }
            // These makers keep sound, vibration, floating and lock-screen notifications as per-app switches the app cannot read or turn on.
            actionRow(getString(R.string.settings_quiet_oem), getString(R.string.settings_quiet_oem_detail), R.string.settings_notify_open) { openNotificationSettings() }
        }
        row(getString(R.string.settings_notify_test), getString(R.string.settings_notify_test_detail)) { sendTest() }
        showQuietReasons()

        section(R.string.settings_calls)
        // Strong alerts ring like an incoming call ("Calls (strong alerts)" in docs/design/android-calls.md).
        if (Calls.needsFullScreenGrant(Build.VERSION.SDK_INT, Notifier(this).canUseFullScreen())) {
            actionRow(getString(R.string.settings_call_fullscreen), getString(R.string.settings_call_fullscreen_detail), R.string.settings_notify_open) { openFullScreenSettings() }
        }
        row(getString(R.string.settings_call_test), getString(R.string.settings_call_test_detail)) { testCall() }
        showCallQuietReasons()
        row(getString(R.string.settings_call_oem), getString(R.string.settings_call_oem_detail)) { openAppDetails() }
    }

    // ---- Why the phone stays quiet ("Why the phone stays quiet" in docs/design/android-calls.md) ----

    /** Under "Send a test notification": one row per reason notices may stay quiet, most important first, each with "Open" to the page that fixes it. */
    private fun showQuietReasons() {
        Notifier(this).createChannels()
        val reasons = QuietReasons.forNotices(QuietCheck.read(this))
        if (reasons.isEmpty()) {
            if (testSent) row(getString(R.string.settings_quiet_none), getString(R.string.settings_quiet_none_detail)) { openNotificationSettings() }
            return
        }
        for (reason in reasons) quietRow(reason, call = false)
    }

    /** Under "Test call": why a call will not ring or vibrate (blocked notifications are already said under the test notification). */
    private fun showCallQuietReasons() {
        for (reason in callQuietReasons().filter { it.kind != QuietKind.APP_BLOCKED }) quietRow(reason, call = true)
    }

    private fun callQuietReasons() = QuietReasons.forCalls(QuietCheck.read(this))

    private fun quietRow(reason: QuietReason, call: Boolean) {
        val (title, detail) = quietText(reason, call)
        val item = actionRow(title, detail, R.string.settings_notify_open) { openFirst(QuietCheck.intentsFor(this, reason)) }
        if (reason.kind != QuietKind.RINGER_VIBRATE) item.title.setTextColor(getColor(R.color.error))
    }

    private fun quietText(reason: QuietReason, call: Boolean): Pair<String, String> {
        val names = channelNames(reason.channels)
        return when (reason.kind) {
            QuietKind.APP_BLOCKED -> getString(R.string.settings_notify_blocked) to getString(R.string.settings_notify_blocked_detail)
            QuietKind.CHANNEL_BLOCKED -> getString(R.string.settings_quiet_channel_blocked, names) to getString(R.string.settings_quiet_channel_blocked_detail)
            QuietKind.CHANNEL_LOW -> getString(R.string.settings_quiet_channel_low, names) to getString(R.string.settings_quiet_channel_low_detail)
            QuietKind.CHANNEL_NO_SOUND -> getString(R.string.settings_quiet_channel_no_sound, names) to getString(R.string.settings_quiet_channel_no_sound_detail)
            QuietKind.DO_NOT_DISTURB ->
                if (call) getString(R.string.settings_quiet_call_dnd) to getString(R.string.settings_quiet_call_dnd_detail)
                else getString(R.string.settings_quiet_dnd) to getString(R.string.settings_quiet_dnd_detail)
            QuietKind.RINGER_SILENT ->
                if (call) getString(R.string.settings_quiet_call_silent) to getString(R.string.settings_quiet_call_silent_detail)
                else getString(R.string.settings_quiet_silent) to getString(R.string.settings_quiet_silent_detail)
            QuietKind.RINGER_VIBRATE ->
                if (call) getString(R.string.settings_quiet_call_vibrate) to getString(R.string.settings_quiet_call_vibrate_detail)
                else getString(R.string.settings_quiet_vibrate) to getString(R.string.settings_quiet_vibrate_detail)
            QuietKind.VOLUME_OFF -> getString(R.string.settings_quiet_volume) to getString(R.string.settings_quiet_volume_detail)
            QuietKind.RING_VOLUME_OFF -> getString(R.string.settings_quiet_call_volume) to getString(R.string.settings_quiet_call_volume_detail)
        }
    }

    /** “Messages”, “Messages” and “Needs you”, “Messages”, “Needs you” and “Updates”. */
    private fun channelNames(channels: List<NoticeChannel>): String {
        val names = channels.map {
            getString(
                R.string.settings_quiet_channel_name,
                getString(
                    when (it) {
                        NoticeChannel.NEEDS_YOU -> R.string.notify_channel_needs_you
                        NoticeChannel.UPDATES -> R.string.notify_channel_updates
                        NoticeChannel.MESSAGES -> R.string.notify_channel_messages
                        NoticeChannel.CALLS -> R.string.notify_channel_calls
                        NoticeChannel.AGENT_UPDATES -> R.string.notify_channel_agent_updates
                    },
                ),
            )
        }
        if (names.size <= 1) return names.firstOrNull() ?: ""
        return getString(R.string.settings_quiet_and, names.dropLast(1).joinToString(", "), names.last())
    }

    /** Opens the first of [intents] that the phone has (a maker may lack a page). */
    private fun openFirst(intents: List<Intent>) {
        for (intent in intents) {
            try {
                startActivity(intent)
                return
            } catch (e: android.content.ActivityNotFoundException) {
                // Try the next page.
            } catch (e: SecurityException) {
                // A page the phone does not let apps open: try the next one.
            }
        }
        Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
    }

    /**
     * "Notification in the status bar" ("Hiding the ongoing notification" in docs/design/android-app.md): shown or hidden, read from the channel's importance,
     * and Change opens Android's page of that channel, where the person turns it off or on. An app cannot hide a foreground service's row itself: Android
     * raises an app's own channel of importance none to low when a foreground service posts to it, unless the person set the importance.
     */
    private fun ongoingRow() {
        Notifier(this).createChannels()
        val hidden = OngoingNotice.hidden(this)
        actionRow(
            getString(R.string.settings_ongoing_row),
            getString(if (hidden) R.string.settings_ongoing_hidden else R.string.settings_ongoing_shown),
            R.string.settings_ongoing_open,
        ) { openOngoingChannel() }
    }

    private fun openOngoingChannel() {
        startSettings(
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                .putExtra(Settings.EXTRA_CHANNEL_ID, Notices.ONGOING_CHANNEL_ID),
        )
    }

    private fun openNotificationSettings() {
        startSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    @android.annotation.SuppressLint("InlinedApi")
    private fun openFullScreenSettings() {
        startSettings(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
    }

    @android.annotation.SuppressLint("BatteryLife")
    private fun askToIgnoreBatteryLimits() {
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: android.content.ActivityNotFoundException) {
            startSettings(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    /** Rings this phone with a local test call: no engine is asked (the engine's own test call is the button of the page). */
    private fun testCall() {
        val notifier = Notifier(this)
        if (!notifier.allowed()) {
            Toast.makeText(this, R.string.settings_notify_blocked, Toast.LENGTH_SHORT).show()
            return
        }
        notifier.createChannels()
        val notice = Notice(
            0, java.time.Instant.now().toString(), "test", getString(R.string.settings_call_test_title), getString(R.string.settings_call_test_text),
            null, null, null, null, false, Notices.MODE_CALL,
        )
        CallRinger.ring(this, notice, store.engine?.urls ?: emptyList())
        // Say at once when the phone will stay quiet (the same rule the ringing follows), most important reason first.
        callQuietReasons().firstOrNull()?.let { Toast.makeText(this, quietText(it, call = true).first, Toast.LENGTH_LONG).show() }
    }

    /** Asks the engine to send the test of its Android notifier (the same as the button of the page); it needs the live connection. */
    private fun sendTest() {
        if (!store.notificationsEnabled) {
            Toast.makeText(this, R.string.settings_notify_test_off, Toast.LENGTH_SHORT).show()
            return
        }
        if (NotificationService.state != NotifyConnection.CONNECTED) {
            Toast.makeText(this, R.string.settings_notify_test_not_connected, Toast.LENGTH_SHORT).show()
            return
        }
        val base = store.notifyBase ?: engine?.primaryUrl ?: return
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = HttpCall(
                "POST", Notices.testUrl(base), cookie, "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
                mapOf("X-Requested-With" to "XMLHttpRequest"), readTimeoutMs = 15_000, maxBytes = 16 * 1024,
            ).execute()
            val body = answer?.let { runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *> }
            val message = (body?.get("message") as? String)?.take(200)
            Live.post {
                if (isFinishing || isDestroyed) return@post
                // Read Android's state again, so the rows under the test say why the phone may stay quiet (or that Android reports nothing).
                testSent = true
                build()
                when {
                    answer != null && answer.status == 200 && body?.get("ok") != false && message != null -> Toast.makeText(this, message, Toast.LENGTH_LONG).show()
                    message != null -> Toast.makeText(this, getString(R.string.settings_notify_test_failed, message), Toast.LENGTH_LONG).show()
                    else -> Toast.makeText(this, R.string.settings_notify_test_failed_plain, Toast.LENGTH_LONG).show()
                }
            }
        }
    }
}
