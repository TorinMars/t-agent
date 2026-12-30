package local.tagent.android

import android.content.Context

/**
 * The wake-ups the phone has anyway (a poll of the live connection ending, the screen turning on), for the VPN: the VPN log is kept up and sent
 * ([VpnLog.wake]), and while the VPN is on an old copy of the profile is fetched ([ProfilePickupRunner.onWake]). Nothing here runs on a timer.
 */
object VpnWake {
    @Volatile private var watching = false

    /** The screen turning on is a wake-up too (the broadcast PowerCounters already receives); registered once per process. */
    fun watchScreen(context: Context) {
        if (watching) return
        watching = true
        val app = context.applicationContext
        PowerCounters.init(app)
        PowerCounters.onScreenOn { try { wake(app) } catch (e: RuntimeException) { /* the VPN goes on */ } }
    }

    fun wake(context: Context) {
        VpnLog.wake(context)
        RouteStore.wake(context)
        if (VpnRuntime.status != VpnRuntime.Status.ON) return
        val app = context.applicationContext
        Live.background { try { ProfilePickupRunner.onWake(app) } catch (e: Throwable) { /* the VPN goes on */ } }
    }
}
