package local.tagent.android

import android.content.Context
import android.content.SharedPreferences
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import local.tagent.android.core.BallStatus
import local.tagent.android.core.BallVpn
import local.tagent.android.core.EngineStore
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.StatusPart

/**
 * The states behind the floating ball's status on the edge ("Status on the edge" in docs/design/android-floating-ball.md), read in this process only: the live connection
 * of the notifications (NotificationService's published state), the VPN (VpnRuntime), the app's own switches (the engine's preferences: signed in,
 * Notifications on, the login gone, the main engine asked for) and skipping ads (the service's own state in this process, [SkipAdsRuntime], and Android's list of
 * the accessibility services that are switched on). FloatBallService starts it while the ball's window exists and its switch is on, and stops
 * it when the window goes. App settings › Floating ball starts one while it is shown (its Status rows).
 * No timer and no polling: it is told of each change ([NotificationService.listen], [VpnRuntime.listen], [SkipAdsRuntime.listen], a preferences listener, a content observer on
 * `enabled_accessibility_services`: the person switching the service in Android's settings is heard, not looked for) and posts one [changed] per
 * burst of changes on the main thread. No network, no engine call, nothing written.
 */
class BallStatusWatch(private val context: Context, private val changed: (BallStatus?) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private var watching = false
    private val report = Runnable { if (watching) changed(current(context)) }
    private val vpnChanged: () -> Unit = { schedule() }
    private val connectionChanged: (NotifyConnection) -> Unit = { schedule() }
    private val skipChanged: () -> Unit = { schedule() }

    // Android's list of the accessibility services that are switched on: told when the person turns a service on or off in Android's settings.
    private val servicesObserver = object : ContentObserver(main) {
        override fun onChange(selfChange: Boolean) = schedule()
    }

    // Held here: SharedPreferences keeps its listeners only weakly.
    private val prefsChanged = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == null || key in KEYS) schedule() }

    fun start() {
        if (watching) return
        watching = true
        VpnRuntime.listen(vpnChanged)
        NotificationService.listen(connectionChanged)
        SkipAdsRuntime.listen(skipChanged)
        context.contentResolver.registerContentObserver(Settings.Secure.getUriFor(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), false, servicesObserver)
        prefs.registerOnSharedPreferenceChangeListener(prefsChanged)
        changed(current(context))
    }

    fun stop() {
        if (!watching) return
        watching = false
        VpnRuntime.unlisten(vpnChanged)
        NotificationService.unlisten(connectionChanged)
        SkipAdsRuntime.unlisten(skipChanged)
        context.contentResolver.unregisterContentObserver(servicesObserver)
        prefs.unregisterOnSharedPreferenceChangeListener(prefsChanged)
        main.removeCallbacks(report)
    }

    /** Several changes at once (the VPN and the row, a sign-out) make one report. */
    private fun schedule() {
        main.removeCallbacks(report)
        main.post(report)
    }

    companion object {
        /** The engine's preferences file (PrefsStore's default) and the keys that change the status. */
        private const val PREFS = "tagent"
        private val KEYS = setOf(EngineStore.ENGINE_KEY, EngineStore.NOTIFY_ENABLED_KEY, EngineStore.NOTIFY_SIGN_IN_KEY, EngineStore.MAIN_ONLY_KEY)

        /** The status now; null when nothing is on. */
        fun current(context: Context): BallStatus? {
            val store = EngineStore(PrefsStore(context))
            val vpn = when (VpnRuntime.status) {
                VpnRuntime.Status.OFF -> BallVpn.OFF
                VpnRuntime.Status.STARTING -> BallVpn.STARTING
                VpnRuntime.Status.ON -> BallVpn.ON
                VpnRuntime.Status.STOPPING -> BallVpn.STOPPING
            }
            return BallStatus.of(
                store.engine != null && store.notificationsEnabled, store.notifyNeedsSignIn, store.mainEngineOnly != null, NotificationService.state, vpn,
                VpnRuntime.problem, SkipAdsRuntime.state(context),
            )
        }

        /** A part of the status in words ("Can't reach T01, retrying", "The VPN stopped: …"). */
        fun words(context: Context, part: StatusPart): String {
            val store = EngineStore(PrefsStore(context))
            val engine = store.engine?.name ?: context.getString(R.string.app_name)
            return when (part.kind) {
                StatusPart.Kind.CONNECTED -> context.getString(R.string.ball_status_connected, engine)
                StatusPart.Kind.CONNECTING -> context.getString(R.string.ball_status_connecting, engine)
                StatusPart.Kind.UNREACHABLE -> context.getString(R.string.ball_status_unreachable, engine)
                StatusPart.Kind.SIGNED_OUT -> context.getString(R.string.ball_status_signed_out)
                StatusPart.Kind.MAIN_ENGINE_ONLY -> context.getString(R.string.ball_status_main_engine_only, Words.mainEngine(context, store.mainEngineOnly ?: engine))
                StatusPart.Kind.ENGINE_TOO_OLD -> context.getString(R.string.ball_status_too_old, engine)
                StatusPart.Kind.VPN_ON -> context.getString(R.string.ball_status_vpn_on)
                StatusPart.Kind.VPN_STARTING -> context.getString(R.string.ball_status_vpn_starting)
                StatusPart.Kind.VPN_STOPPING -> context.getString(R.string.ball_status_vpn_stopping)
                StatusPart.Kind.VPN_STOPPED -> context.getString(R.string.ball_status_vpn_stopped, VpnRuntime.problem ?: "")
                StatusPart.Kind.SKIP_ON -> context.getString(R.string.ball_status_skip_on)
                StatusPart.Kind.SKIP_NEEDS_SERVICE -> context.getString(R.string.ball_status_skip_needs_service)
            }
        }
    }
}
