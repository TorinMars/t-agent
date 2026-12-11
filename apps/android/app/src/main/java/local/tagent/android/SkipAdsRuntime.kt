package local.tagent.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import java.util.concurrent.CopyOnWriteArrayList
import local.tagent.android.core.AccessibilityList
import local.tagent.android.core.SkipAdsState

/**
 * What the floating ball's status on the edge knows of skipping ads ("Status on the edge" in docs/design/android-floating-ball.md), in this process only.
 * Skipping ads has no switch of its own: the switch is the accessibility service in Android's settings. [switchOn] reads whether it is in the list of the
 * services the person turned on (`enabled_accessibility_services`; BallStatusWatch listens to that setting, no polling), [running] says whether the system has
 * bound the service here (SkipAdService reports it in `onServiceConnected` and `onUnbind`, and the listeners hear it). This object holds a flag and the
 * listeners and nothing else: no screen text, no network, nothing written. Kept apart from SkipAdService so that service has no reach into the rest of the app.
 */
object SkipAdsRuntime {
    private val main = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    /** Whether the system runs the skipping service in this process now. */
    @Volatile
    var running: Boolean = false
        private set

    fun listen(listener: () -> Unit) { listeners.add(listener) }

    fun unlisten(listener: () -> Unit) { listeners.remove(listener) }

    /** Called by SkipAdService: the system bound it ([on]) or unbound it. Listeners are told on the main thread, only when the state changes. */
    fun connected(on: Boolean) {
        if (running == on) return
        running = on
        main.post { listeners.forEach { it() } }
    }

    /** Whether the person turned the service on in Android's accessibility settings. */
    fun switchOn(context: Context): Boolean {
        val list = try {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        } catch (e: SecurityException) {
            null
        }
        return AccessibilityList.contains(list, context.packageName, SkipAdService::class.java.name)
    }

    /** The state for the ball's status. */
    fun state(context: Context): SkipAdsState = SkipAdsState.of(switchOn(context), running)
}
