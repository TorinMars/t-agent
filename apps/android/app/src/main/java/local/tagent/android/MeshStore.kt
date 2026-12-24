package local.tagent.android

import android.content.Context
import java.security.SecureRandom
import local.tagent.android.core.Curve25519
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MeshRegistration
import local.tagent.android.core.MeshRestore
import local.tagent.android.core.VpnRestore

/**
 * What the phone keeps for the private network ("The phone as a member" in docs/design/private-network.md), in the app's own preferences file `tagent_mesh`
 * (private to the app, and left out of backups and device transfers by data_extraction_rules.xml): the device id, the WireGuard key pair (made here, the private half
 * never sent anywhere), the registration the engine gave, and the person's two choices.
 */
class MeshStore(context: Context) {
    private val prefs = PrefsStore(context, FILE)

    /** An id of this installation, the engine's name for this phone (`phone:<id>`); made once. */
    val deviceId: String
        get() = prefs.getString(KEY_DEVICE) ?: ByteArray(10).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }.also { prefs.putString(KEY_DEVICE, it) }

    /** The key pair (base64 private, base64 public), made on the first call. */
    fun keys(): Pair<String, String> {
        val saved = prefs.getString(KEY_PRIVATE)?.let { Curve25519.fromBase64(it) }
        val private = saved ?: ByteArray(32).also { SecureRandom().nextBytes(it) }
        if (saved == null) prefs.putString(KEY_PRIVATE, Curve25519.toBase64(private))
        return Curve25519.toBase64(private) to Curve25519.toBase64(Curve25519.publicKey(private))
    }

    var registration: MeshRegistration?
        get() = prefs.getString(KEY_REGISTRATION)?.let { MeshRegistration.parse(it) }
        set(value) = if (value == null) prefs.remove(KEY_REGISTRATION) else prefs.putString(KEY_REGISTRATION, value.toJson())

    /**
     * The tunnel was up and no orderly stop ended it: a restore brings it back ([MeshRestore]). Per phone on purpose, not shared: it describes this phone's tunnel.
     */
    var wasUp: Boolean
        get() = MeshRestore.wanted(prefs.getString(KEY_WAS_UP)?.let { it == "on" }, helperPid)
        set(value) = prefs.putString(KEY_WAS_UP, if (value) "on" else "off")

    /** It is up only because another device asked ([local.tagent.android.core.MeshHold]): the idle time ends it. Per phone, like [wasUp]. */
    var wokenOnly: Boolean
        get() = prefs.getBoolean(KEY_WOKEN_ONLY, false)
        set(value) = prefs.putBoolean(KEY_WOKEN_ONLY, value)

    /** The recent restores that count against the limit (wall clock). */
    var restartTimes: List<Long>
        get() = VpnRestore.decodeTimes(prefs.getString(KEY_RESTARTS))
        set(value) = if (value.isEmpty()) prefs.remove(KEY_RESTARTS) else prefs.putString(KEY_RESTARTS, VpnRestore.encodeTimes(value))

    /** "Tap to turn the private network back on" was posted and the tunnel has not been up since. */
    var askedBack: Boolean
        get() = prefs.getBoolean(KEY_ASKED, false)
        set(value) = prefs.putBoolean(KEY_ASKED, value)

    /** Forgets the registration and the key pair (the engine removed this phone): a later join makes a new pair. */
    fun forget() {
        prefs.remove(KEY_WAS_UP)
        prefs.remove(KEY_WOKEN_ONLY)
        prefs.remove(KEY_PID)
        prefs.remove(KEY_RESTARTS)
        prefs.remove(KEY_ASKED)
        prefs.remove(KEY_REGISTRATION)
        prefs.remove(KEY_PRIVATE)
    }

    /** Stop after this many minutes without traffic through the tunnel; 0 is never. */
    var idleMinutes: Int
        get() = MeshIdle.choice(prefs.getString(KEY_IDLE)?.toIntOrNull())
        set(value) = prefs.putString(KEY_IDLE, MeshIdle.choice(value).toString())

    /** "Allow waking over another VPN": a wake from another member may replace the VPN that is on. Off by default. */
    var allowWakeOverVpn: Boolean
        get() = prefs.getBoolean(KEY_ALLOW, false)
        set(value) = prefs.putBoolean(KEY_ALLOW, value)

    /** The tunnel replaced another VPN when it started: a notice asks the person to turn it back on when the tunnel ends. */
    var replacedVpn: Boolean
        get() = prefs.getBoolean(KEY_REPLACED, false)
        set(value) = prefs.putBoolean(KEY_REPLACED, value)

    /** The pid of the helper process, to end one a dead app process left behind. */
    var helperPid: Int
        get() = prefs.getString(KEY_PID)?.toIntOrNull() ?: 0
        set(value) = if (value <= 0) prefs.remove(KEY_PID) else prefs.putString(KEY_PID, value.toString())

    /** The pid of the helper beside the T-Agent VPN ([MeshBeside]), to end one a dead app process left behind. */
    var besidePid: Int
        get() = prefs.getString(KEY_BESIDE)?.toIntOrNull() ?: 0
        set(value) = if (value <= 0) prefs.remove(KEY_BESIDE) else prefs.putString(KEY_BESIDE, value.toString())

    /** The id of the last wake request taken (a request is taken once, also when the engine replays it). */
    var lastRequest: String?
        get() = prefs.getString(KEY_REQUEST)
        set(value) = if (value == null) prefs.remove(KEY_REQUEST) else prefs.putString(KEY_REQUEST, value)

    private companion object {
        const val FILE = "tagent_mesh"
        const val KEY_DEVICE = "device"
        const val KEY_PRIVATE = "private"
        const val KEY_REGISTRATION = "registration"
        const val KEY_IDLE = "idle_minutes"
        const val KEY_ALLOW = "allow_wake_over_vpn"
        const val KEY_REPLACED = "replaced_vpn"
        const val KEY_PID = "helper_pid"
        const val KEY_BESIDE = "beside_pid"
        const val KEY_REQUEST = "last_request"
        const val KEY_WAS_UP = "was_up"
        const val KEY_WOKEN_ONLY = "woken_only"
        const val KEY_RESTARTS = "restart_times"
        const val KEY_ASKED = "asked_back"
    }
}
