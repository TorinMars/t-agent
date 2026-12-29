package local.tagent.android

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import local.tagent.android.core.ProcessRole
import java.io.File

/**
 * The app's Application, created in every process. In the keyboard's (:ime, [ProcessRole]) only the language is set: the crash recorder sends through the
 * login cookie and the other parts belong to the main process. In the main process: the language of the native screens ("The Android app" in docs/design/interface-language.md, [AppLocale]). Before Android 13 its
 * base context is in the chosen language and AppCompat learns the choice before the first activity; from 13 on it follows the system's per-app setting.
 */
class TAgentApp : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
        if (mainProcess(base)) CrashRecord.install(this)
    }

    private fun mainProcess(context: Context) = ProcessRole.isMain(processName(), context.packageName)

    private fun processName(): String? =
        if (Build.VERSION.SDK_INT >= 28) getProcessName()
        else runCatching { File("/proc/self/cmdline").readText().trim { it.code <= 0x20 }.substringBefore('\u0000') }.getOrNull()

    override fun onCreate() {
        super.onCreate()
        if (!mainProcess(this)) {
            // From Android 13 the system applies the per-app language to every process itself.
            if (Build.VERSION.SDK_INT < 33) AppLocale.start(this)
            return
        }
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
        if (mainProcess(this)) AppLocale.followSystem(this)
    }
}
