package local.tagent.android.browser

import android.app.role.RoleManager
import androidx.annotation.ChecksSdkIntAtLeast
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import local.tagent.android.browser.ui.BrowserActivity

/**
 * Whether the browser is on, for the app's other screens (main process). The switch is Android's own enabled state of [BrowserActivity]: the manifest has it
 * disabled, so nothing is kept in preferences, and it survives updates. Nothing here touches a WebView, so it may run in any process.
 */
object BrowserComponent {
    /** Android 10: the browser role. */
    @get:ChecksSdkIntAtLeast(api = 29)
    val supported: Boolean get() = Build.VERSION.SDK_INT >= 29

    private fun activity(context: Context) = ComponentName(context, BrowserActivity::class.java)

    fun isOn(context: Context): Boolean =
        supported && context.packageManager.getComponentEnabledSetting(activity(context)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

    /** False below Android 10: nothing is changed. */
    fun setOn(context: Context, on: Boolean): Boolean {
        if (!supported) return false
        val state = if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        context.packageManager.setComponentEnabledSetting(activity(context), state, PackageManager.DONT_KILL_APP)
        return true
    }

    /** Opens the browser in its own task; only while it is on. */
    fun open(context: Context) {
        if (!isOn(context)) return
        context.startActivity(Intent(context, BrowserActivity::class.java).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    fun isDefault(context: Context): Boolean =
        supported && context.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_BROWSER)

    /** Android's own question about the default browser, or null when it cannot ask (not available, or held already). */
    fun defaultRequest(context: Context): Intent? {
        if (!supported) return null
        val roles = context.getSystemService(RoleManager::class.java)
        if (!roles.isRoleAvailable(RoleManager.ROLE_BROWSER) || roles.isRoleHeld(RoleManager.ROLE_BROWSER)) return null
        return roles.createRequestRoleIntent(RoleManager.ROLE_BROWSER)
    }
}
