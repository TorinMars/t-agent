package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import local.tagent.android.core.VpnRestore

/**
 * After the phone starts and after the app is updated: starts the live connection of the notifications (when signed in and notifications are on) and brings
 * the VPN back when the person wants it on (docs/design/android-vpn-coming-back.md). Both only ask Android to start their service, so the receiver
 * returns at once and neither waits for the other; Android allows a foreground service to start from these two broadcasts.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val reason = when (intent?.action) {
            Intent.ACTION_BOOT_COMPLETED -> VpnRestore.Reason.BOOT
            Intent.ACTION_MY_PACKAGE_REPLACED -> VpnRestore.Reason.UPDATE
            else -> return
        }
        NotificationService.sync(context)
        VpnRestorer.restore(context, reason)
        AdbForwardService.sync(context)
    }
}
