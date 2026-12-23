package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.Cancellable
import local.tagent.android.core.OnceWait
import local.tagent.android.core.VpnRestore

/**
 * Brings the VPN back (docs/design/android-vpn-coming-back.md) when the person wants it on ([VpnStore.wantedOn]): from [BootReceiver] after the phone
 * starts and after the app is updated, from [MihomoVpnService] when Android restarts the service after it ended the process, and once more when a network
 * appears after a restore failed without one. The rules are [VpnRestore]; this class reads the phone's state and does what they say.
 */
object VpnRestorer {
    @Volatile private var networkWait: OnceWait? = null
    /** A restore already waited for a network in this process: it waits once ([VpnRestore.retryOnNetwork]). */
    @Volatile var retriedOnNetwork = false
        private set

    /** What a restore would do now, from the phone's state. */
    fun decide(context: Context, store: VpnStore = VpnStore(context)): VpnRestore.Decision {
        // The private network decides first: while it is coming back, this VPN's consent is not even asked about (prepare() takes the VPN slot).
        val mesh = MeshRestorer.comingBack(context)
        return VpnRestore.decide(
            wantedOn = store.wantedOn,
            hasProfile = store.hasProfile,
            coreInstalled = MihomoVpnService.core(context).isFile,
            alreadyRunning = VpnRuntime.running,
            meshComingBack = mesh,
            other = MeshController.otherVpn(context),
        ) { consentGranted(context) }
    }

    /**
     * Starts the VPN without the person when the rules allow it, or asks with the notification "Tap to turn the VPN back on". Returns at once: the start
     * itself runs in the service. Android allows a foreground service to start from `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`; a refusal falls back to the
     * notification instead of crashing.
     */
    fun restore(context: Context, reason: VpnRestore.Reason) {
        val app = context.applicationContext
        val store = VpnStore(app)
        // The wish read from an older version's state (a core still marked as running) is kept from now on.
        store.wantedOn = store.wantedOn
        val decision = decide(app, store)
        when (decision.action) {
            VpnRestore.Action.NOTHING -> Unit
            VpnRestore.Action.START -> if (!MihomoVpnService.start(app, reason)) ask(app, VpnRestore.Missing.REFUSED)
            VpnRestore.Action.ASK -> ask(app, decision.missing ?: VpnRestore.Missing.CONSENT)
        }
    }

    /**
     * "Tap to turn the VPN back on": no start without the person is possible. The VPN screen and the floating ball's dot show the same reason (the VPN is
     * off with it as its problem). Cleared when the VPN is on again or the person turns it off.
     */
    fun ask(context: Context, missing: VpnRestore.Missing) {
        val text = context.getString(missingText(missing))
        if (!VpnRuntime.running) VpnRuntime.set(VpnRuntime.Status.OFF, text)
        Notifier(context).showVpnRestore(text)
    }

    fun clearAsk(context: Context) = Notifier(context).clearVpnRestore()

    private fun missingText(missing: VpnRestore.Missing): Int = when (missing) {
        VpnRestore.Missing.CORE -> R.string.vpn_error_no_core
        VpnRestore.Missing.PROFILE -> R.string.vpn_error_no_profile
        VpnRestore.Missing.OTHER_VPN -> R.string.vpn_restore_other_vpn
        VpnRestore.Missing.CONSENT -> R.string.vpn_restore_consent
        VpnRestore.Missing.REFUSED -> R.string.vpn_restore_refused
        VpnRestore.Missing.TOO_OFTEN -> R.string.vpn_restore_too_often
    }

    /**
     * Whether Android's consent for this app's VPN is given (VpnService.prepare answers null then). Not only a question: prepare() takes the VPN slot from the
     * VPN that is on, so a caller first looks for another VPN ([local.tagent.android.core.VpnSlot]).
     */
    fun consentGranted(context: Context): Boolean = try {
        VpnService.prepare(context) == null
    } catch (e: RuntimeException) {
        false
    }

    /** Whether the phone has a network other than a VPN that reaches the internet. */
    @Suppress("DEPRECATION")
    fun networkUp(context: Context): Boolean {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return true
        return try {
            manager.allNetworks.any { network ->
                manager.getNetworkCapabilities(network)?.let {
                    it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                } == true
            }
        } catch (e: RuntimeException) {
            true
        }
    }

    /**
     * A restore's start failed while the phone had no network: tries once more when one appears, at most [VpnRestore.NETWORK_WAIT_MS] later. A callback
     * registered only for this wait (no timer that polls); it ends with the first network or the time limit. Called on the service's thread.
     */
    fun failed(context: Context, reason: VpnRestore.Reason?) {
        val app = context.applicationContext
        if (!VpnRestore.retryOnNetwork(reason, retriedOnNetwork, networkUp(app))) return
        retriedOnNetwork = true
        val manager = app.getSystemService(ConnectivityManager::class.java) ?: return
        val main = Handler(Looper.getMainLooper())
        val wait = OnceWait(
            listen = { onCome ->
                val callback = object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) = onCome()
                }
                val request = NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build()
                try {
                    manager.registerNetworkCallback(request, callback)
                } catch (e: RuntimeException) {
                    // No callback (too many registered): the time limit ends the wait.
                }
                object : Cancellable {
                    override fun cancel() {
                        try { manager.unregisterNetworkCallback(callback) } catch (e: RuntimeException) { /* not registered */ }
                    }
                }
            },
            after = { ms, block ->
                val run = Runnable { block() }
                main.postDelayed(run, ms)
                object : Cancellable {
                    override fun cancel() = main.removeCallbacks(run)
                }
            },
        )
        networkWait?.cancel()
        networkWait = wait
        wait.start(VpnRestore.NETWORK_WAIT_MS, onCome = {
            main.post {
                networkWait = null
                // The person may have turned it on or off meanwhile: the same rules decide again.
                restore(app, reason ?: VpnRestore.Reason.RESTART)
            }
        }, onTimeout = { networkWait = null })
    }

    /** The person started or stopped the VPN: a wait of an earlier restore is over. */
    fun cancelNetworkWait() {
        networkWait?.cancel()
        networkWait = null
    }
}
