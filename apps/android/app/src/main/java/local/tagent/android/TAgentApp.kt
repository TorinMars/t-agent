package local.tagent.android

import android.app.Application
import android.content.Context
import android.content.res.Configuration

/**
 * The app's Application: only the language of the native screens ("The Android app" in docs/design/interface-language.md, [AppLocale]). Before Android 13 its
 * base context is in the chosen language and AppCompat learns the choice before the first activity; from 13 on it follows the system's per-app setting.
 */
class TAgentApp : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
        CrashRecord.install(this)
    }

    override fun onCreate() {
        super.onCreate()
        CrashRecord.install(this) // already done in attachBaseContext: a second call does nothing
        AppLocale.start(this)
        CrashRecord.onStart(this)
        // The Bluetooth battery reminder listens for as long as the process lives, whatever started it.
        BluetoothBatteryMonitor.sync(this)
        // Reports the settings to the engine after they change ("Phone settings" in docs/design/phone-settings.md).
        PhoneConfigSync.watch(this)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        AppLocale.followSystem(this)
    }
}
