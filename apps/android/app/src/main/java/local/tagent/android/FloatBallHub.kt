package local.tagent.android

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.SystemClock
import local.tagent.android.core.ShotHandoff
import java.lang.ref.WeakReference

/**
 * What the floating ball (FloatBallService, an accessibility service) shares with the rest of the app, in one process. Main thread only. The ball and
 * the page do not talk to each other (the bridge of v2.231 to v2.238 was removed on 2026-12-10: "The page's own mouse ball" in
 * docs/design/android-floating-ball.md).
 *
 * - App settings tells the running ball that its settings changed ([settingsChanged]): the switch, the status, the gestures.
 * - Which of the app's activities is in front ([inFront]), for the ball's "Open T-Agent" ([back] goes to the app before it).
 * - "Send to T-Agent" of the ball's screenshot: the picture waits behind a single-use id until the page asks for it (`tagentShot`), only while the
 *   engine's page is in front ([pageInFront]).
 */
object FloatBallHub {
    interface Listener {
        /** App settings changed the ball's settings ("Show the ball", the status on the edge, the gestures). */
        fun settingsChanged()

        /** App settings is choosing the size of the line's touch box: show its outline on the line at rest ([on]), or hide it. */
        fun showBox(on: Boolean)
    }

    /** The ball, while the service runs and draws it. */
    var listener: Listener? = null

    /** App settings changed the ball's settings: the running ball reads them again. */
    fun settingsChanged() {
        listener?.settingsChanged()
    }

    /** The dialog of the line's touch box width or height is open ([on]) or closed: the running ball outlines the box while it rests as a line. */
    fun showBox(on: Boolean) {
        listener?.showBox(on)
    }

    // ---- T-Agent in front ("Open T-Agent" in "Gestures", docs/design/android-floating-ball.md) ----

    private var resumed: WeakReference<Activity>? = null
    private var watching = false

    /** Follows the app's activities from now on (called by the service and the main activity; once per process). */
    fun watch(app: Application) {
        if (watching) return
        watching = true
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) {
                resumed = WeakReference(activity)
            }

            override fun onActivityPaused(activity: Activity) {
                if (resumed?.get() === activity) resumed = null
            }

            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }

    /** One of the app's own screens is in front (the page, App settings, the VPN screen, ...). */
    val inFront: Boolean get() = resumed?.get()?.let { !it.isFinishing } == true

    /**
     * Back to the app that was in front before T-Agent: T-Agent's task goes behind the others (`moveTaskToBack`), so the task below it shows: the
     * app the person came from, or the home screen when T-Agent was opened from there. False when no screen of the app is in front.
     */
    fun back(): Boolean {
        val activity = resumed?.get()?.takeIf { !it.isFinishing } ?: return false
        return activity.moveTaskToBack(true)
    }

    // ---- "Send to T-Agent" of the ball's screenshot ("Send to T-Agent" in docs/design/android-floating-ball.md) ----

    /** MainActivity is resumed and shows the engine's page (no lock cover, no other screen of the app). */
    var pageActive = false
        private set

    fun pageInFront(active: Boolean) {
        pageActive = active
    }

    private val shots = ShotHandoff()
    private val random = java.security.SecureRandom()

    /** The service saved a picture the person wants in T-Agent: it waits behind a fresh single-use id. */
    fun offerShot(uri: String) {
        val bytes = ByteArray(16).also(random::nextBytes)
        shots.offer(uri, bytes.joinToString("") { "%02x".format(it) }, SystemClock.uptimeMillis())
    }

    /** The id of the picture that waits for the page, if any. */
    fun waitingShot(): String? = shots.waiting(SystemClock.uptimeMillis())

    /** The page asked for the picture by its id (`tagentShot`): its address, once, while the page is in front. */
    fun takeShot(id: String): String? = if (pageActive) shots.take(id, SystemClock.uptimeMillis()) else null

    /** Nobody took it in time: it stays only in the gallery. */
    fun dropShot() = shots.clear()
}
