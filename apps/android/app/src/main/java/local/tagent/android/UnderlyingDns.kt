package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import local.tagent.android.core.SystemDns

/**
 * The DNS servers of the phone's network under the VPN ("The system DNS servers" in docs/design/android-vpn.md), and word of a change of them. The app may be
 * inside its own tunnel, so the "active" network may be the VPN: the networks that are not a VPN are read and [SystemDns.choose] picks one.
 */
class UnderlyingDns(private val context: Context) {
    private var callback: ConnectivityManager.NetworkCallback? = null
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var pending: Runnable? = null

    /** Null when the phone has no network. */
    @Suppress("DEPRECATION")
    fun servers(): List<String>? {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return null
        return try {
            SystemDns.choose(manager.allNetworks.mapNotNull { network ->
                val caps = manager.getNetworkCapabilities(network) ?: return@mapNotNull null
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
                    !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)
                ) return@mapNotNull null
                val rank = when {
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> 0
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> 1
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> 2
                    else -> 3
                }
                SystemDns.Net(
                    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED), rank,
                    manager.getLinkProperties(network)?.dnsServers.orEmpty().mapNotNull { it.hostAddress },
                )
            })
        } catch (e: RuntimeException) {
            null
        }
    }

    /** [onChange] is called (main thread) a moment after the networks changed; the caller compares the servers. No polling. */
    fun watch(onChange: () -> Unit) {
        stop()
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return
        val notify = Runnable { pending = null; onChange() }
        // A switch of networks comes as several events: they are taken together.
        fun changed() {
            if (pending != null) return
            pending = notify
            main.postDelayed(notify, SETTLE_MS)
        }
        val watcher = object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = changed()
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = changed()
            override fun onLost(network: Network) = changed()
        }
        try {
            manager.registerNetworkCallback(NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(), watcher, main)
            callback = watcher
        } catch (e: RuntimeException) {
            // too many registered: the servers of the start stay
        }
    }

    fun stop() {
        pending?.let { main.removeCallbacks(it) }
        pending = null
        val watcher = callback ?: return
        callback = null
        try { context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(watcher) } catch (e: RuntimeException) { /* not registered */ }
    }

    private companion object {
        const val SETTLE_MS = 2_000L
    }
}
