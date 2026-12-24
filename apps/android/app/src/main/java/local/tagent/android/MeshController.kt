package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Process
import android.os.Build
import android.webkit.CookieManager
import local.tagent.android.core.EngineEvent
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MeshPolicy
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshHold
import local.tagent.android.core.MeshRegistration
import local.tagent.android.core.MeshReport
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshStart
import local.tagent.android.core.MeshWay
import local.tagent.android.core.MeshWake
import local.tagent.android.core.MeshWire
import local.tagent.android.core.OtherVpn
import local.tagent.android.core.Json

/**
 * The private network on the phone ("The phone as a member" in docs/design/private-network.md): joining the engine, the engine's wake requests (the event `mesh-wake` of
 * the live connection, [handleEvent]), what is on the phone that a start would replace ([otherVpn]), and the reports to the engine ([report]). The tunnel itself is
 * [MeshVpnService], or beside the app's VPN [MihomoVpnService]; the rules are in core/Mesh.kt and core/MeshBeside.kt.
 */
object MeshController {
    sealed class Join {
        data class Done(val registration: MeshRegistration) : Join()
        object NoEngine : Join()
        object OffOnEngine : Join()
        object NotMain : Join()
        data class Failed(val message: String?) : Join()
    }

    private fun base(context: Context): String? {
        val engines = EngineStore(PrefsStore(context))
        return engines.notifyBase ?: engines.engine?.primaryUrl
    }

    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME

    /**
     * Another VPN that is on now: this app's own VPN (T-Agent VPN, beside which the private network goes) or another app's (Clash and the like). Our own tunnel is not counted: on Android 11 and later a
     * VPN network says when it is this app's (also the one of a process that just ended, still being taken down).
     */
    @Suppress("DEPRECATION")
    fun otherVpn(context: Context): OtherVpn {
        if (VpnRuntime.running) return OtherVpn.TAGENT
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return OtherVpn.NONE
        val others = try {
            val vpns = manager.allNetworks.mapNotNull { manager.getNetworkCapabilities(it) }.filter { it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) }
            if (Build.VERSION.SDK_INT >= 30) vpns.count { it.ownerUid != Process.myUid() } else vpns.size - (if (MeshRuntime.up && MeshRuntime.ownVpn) 1 else 0)
        } catch (e: RuntimeException) {
            0
        }
        return if (others > 0) OtherVpn.OTHER else OtherVpn.NONE
    }

    /** Whether Android's VPN consent is given to this app (the same consent as the app's VPN). */
    fun consentGranted(context: Context): Boolean = VpnRestorer.consentGranted(context)

    /** The person starts the tunnel by hand: the earlier "turn your VPN back on" notice is over. */
    fun clearBackNotice(context: Context) = Notifier(context).clearVpnBack()

    /** Registers this phone's public key with the main engine (blocking: call on a background thread). */
    fun join(context: Context): Join {
        val app = context.applicationContext
        val base = base(app) ?: return Join.NoEngine
        val store = MeshStore(app)
        val (_, publicKey) = store.keys()
        val cookie = try { CookieManager.getInstance().getCookie(base) } catch (e: Throwable) { null }
        val answer = HttpCall(
            "POST", "$base/api/android-app/mesh/join", cookie, userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 40_000, maxBytes = 64 * 1024, jsonBody = MeshWire.joinBody(store.deviceId, Build.MODEL.orEmpty().take(60), publicKey),
        ).execute()
        MainEngineFlag.note(app, answer)
        if (answer == null) return Join.NoEngine
        if (answer.status == 409) {
            val code = (try { Json.parse(answer.body) as? Map<*, *> } catch (e: Exception) { null })?.get("error") as? String
            return if (code == "MESH_OFF") Join.OffOnEngine else Join.NotMain
        }
        if (answer.status != 200) return Join.Failed((try { Json.parse(answer.body) as? Map<*, *> } catch (e: Exception) { null })?.get("message") as? String)
        val registration = MeshRegistration.parse(answer.body) ?: return Join.Failed(null)
        store.registration = registration
        return Join.Done(registration)
    }

    /** The switch off (the person, or the engine removed the phone), in whichever way it is up. */
    fun stop(context: Context, reason: String = MeshReason.PERSON) {
        val own = MeshRuntime.ownVpn
        MeshRestorer.stopped(context, reason)
        if (own) MeshVpnService.stop(context, reason) else if (VpnRuntime.running) MihomoVpnService.meshOff(context, reason)
        else if (MeshRuntime.running) Live.post { MeshRuntime.set(MeshRuntime.Status.OFF) }
    }

    /** Tells the engine the state of the tunnel (a background thread of its own); [request] is the id of the wake request this answers. A 404 means the engine removed this phone. */
    fun report(context: Context, state: MeshReport, reason: String? = null, request: String? = null) {
        val app = context.applicationContext
        val store = MeshStore(app)
        if (store.registration == null && state != MeshReport.NOT_REGISTERED) return
        val base = base(app) ?: return
        val via = if (state == MeshReport.UP) MeshRuntime.way else null
        Live.background {
            val cookie = try { CookieManager.getInstance().getCookie(base) } catch (e: Throwable) { null }
            val answer = HttpCall(
                "POST", "$base/api/android-app/mesh/state", cookie, userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
                readTimeoutMs = 15_000, maxBytes = 16 * 1024, jsonBody = MeshWire.stateBody(store.deviceId, state, reason, request, via),
            ).execute()
            if (answer != null && answer.status == 404) forgetAndStop(app)
        }
    }

    /** The engine no longer knows this phone: the tunnel ends and the registration and key pair are dropped (a new join makes a new pair). */
    fun forgetAndStop(context: Context) {
        MeshStore(context).forget()
        if (MeshRuntime.running) stop(context, MeshReason.REMOVED)
    }

    private fun wakeBeside(context: Context, request: String) {
        if (!MihomoVpnService.meshOn(context, request, wake = true)) report(context, MeshReport.ERROR, MeshReason.START_REFUSED, request)
    }

    /** One event of the live connection: the engine asks this phone to bring the tunnel up, or says it was removed. Never starts anything the rules refuse. */
    fun handleEvent(context: Context, event: EngineEvent) {
        val app = context.applicationContext
        val request = MeshWake.parse(event.data) ?: return
        val store = MeshStore(app)
        if (!MeshWake.isForDevice(request, store.deviceId) || !MeshWake.isFresh(request, System.currentTimeMillis())) return
        if (store.lastRequest == request.id) return
        store.lastRequest = request.id
        if (request.action == MeshWake.Action.REMOVE) {
            forgetAndStop(app)
            return
        }
        // Another VPN is looked for first: asking about the consent takes its slot (VpnSlot).
        val decision = MeshPolicy.decide(MeshSource.REMOTE, store.registration != null, MeshRuntime.up, otherVpn(app), store.allowWakeOverVpn) { consentGranted(app) }
        // A wake that starts it while the switch is off holds it only for the idle time (MeshHold).
        if (decision is MeshStart.Start) store.wokenOnly = MeshHold.wokenOnly(store.wokenOnly, store.wasUp, MeshSource.REMOTE)
        when (decision) {
            is MeshStart.AlreadyUp -> if (MeshRuntime.beside) {
                wakeBeside(app, request.id)
            } else {
                MeshRuntime.touch()
                report(app, MeshReport.UP, null, request.id)
            }
            is MeshStart.Refuse -> report(app, decision.report, decision.reason, request.id)
            is MeshStart.Start -> if (decision.way == MeshWay.VPN) wakeBeside(app, request.id) else if (!MeshVpnService.start(app, MeshSource.REMOTE, request.id, decision.replacing)) report(app, MeshReport.ERROR, MeshReason.START_REFUSED, request.id)
            // Only the person is asked; a remote wake never gets these.
            is MeshStart.AskConsent, is MeshStart.AskReplace -> report(app, MeshReport.NEEDS_CONSENT, null, request.id)
        }
    }
}
