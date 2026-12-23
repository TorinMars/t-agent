package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.VpnRestore

/**
 * After the phone starts and after the app is updated: starts the live connection of the notifications (when signed in and notifications are on) and brings
 * the private network's tunnel back when it was up (docs/design/private-network.md) and the VPN when the person wants it on
 * (docs/design/android-vpn-coming-back.md). All only ask Android to start their service, so the receiver returns at once and none waits for another;
 * Android allows a service to start from these two broadcasts.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val reason = when (intent?.action) {
            Intent.ACTION_BOOT_COMPLETED -> VpnRestore.Reason.BOOT
            Intent.ACTION_MY_PACKAGE_REPLACED -> VpnRestore.Reason.UPDATE
            else -> return
        }
        NotificationService.sync(context)
        // The private network first: the VPN's restore stays out of the way while the tunnel is coming back.
        MeshRestorer.restore(context, if (reason == VpnRestore.Reason.BOOT) MeshRestore.Reason.BOOT else MeshRestore.Reason.UPDATE)
        VpnRestorer.restore(context, reason)
        AdbForwardService.sync(context)
    }
}
