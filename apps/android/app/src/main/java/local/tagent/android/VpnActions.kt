package local.tagent.android

import android.content.Context
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.VpnConfig

/** The changes of the VPN's own settings that act on a running core, used by the VPN screen and by a change of an agent session ([PhoneConfigSync]). */
object VpnActions {
    /** Rule, global or direct, kept and given to the running core; [failed] is called (on any thread) when the core refused it. */
    fun setMode(context: Context, mode: String, failed: () -> Unit = {}, done: () -> Unit = {}) {
        val store = VpnStore(context)
        store.mode = mode
        // While the core carries the private network, its mode is part of the rules it was given (MeshConfig): the config is built again.
        if (VpnRuntime.status == VpnRuntime.Status.ON && MeshRuntime.beside) {
            MihomoVpnService.reload(context, restartIfFails = true)
        } else if (VpnRuntime.status == VpnRuntime.Status.ON) {
            Live.background {
                val answer = VpnController.call("PATCH", MihomoApi.configsPath(), MihomoApi.modeBody(mode))
                if (answer == null || answer.status !in 200..299) failed() else done()
            }
        }
    }

    /** Saves "Test nodes less often"; a running core takes it in place like a new profile (nothing while the VPN is off: the next start reads it). */
    fun setTestLessOften(context: Context, on: Boolean) {
        VpnStore(context).testLessOften = on
        MihomoVpnService.reload(context, restartIfFails = true)
    }

    /** Saves "Detailed log" and, while the VPN runs, gives the running core the level at once (`PATCH /configs`). */
    fun setDetailedLog(context: Context, on: Boolean, failed: () -> Unit = {}) {
        val store = VpnStore(context)
        store.detailedLog = on
        if (VpnRuntime.status != VpnRuntime.Status.ON) return
        Live.background {
            val level = VpnConfig.logLevel(if (on) store.profile?.let { VpnConfig.profileLogLevel(it) } else null, on)
            val answer = VpnController.call("PATCH", MihomoApi.configsPath(), MihomoApi.logLevelBody(level))
            if (answer == null || answer.status !in 200..299) failed()
        }
    }
}
