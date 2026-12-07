package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the live connection of the notifications after the phone starts and after the app is updated (when signed in and notifications are on). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        NotificationService.sync(context)
    }
}
