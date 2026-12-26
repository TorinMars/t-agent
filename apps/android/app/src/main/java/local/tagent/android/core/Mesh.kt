package local.tagent.android.core

import java.math.BigInteger
import java.util.Base64

// The phone as a member of the private network ("The phone as a member" in docs/design/private-network.md): the rules that need no Android class. The Android side is
// MeshVpnService.kt (the VPN and the helper process), MeshBeside.kt (the helper beside the T-Agent VPN), MeshController.kt (starting and the engine's wake requests), MeshStore.kt (what is kept) and VpnMeshPart.kt (the
// part of the VPN screen). Covered by MeshTest.

/** X25519 (RFC 7748), for the phone's WireGuard key pair: Android's own provider has it only from API 33, the app supports 26. The private half never leaves the phone. */
object Curve25519 {
    private val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val A24: BigInteger = BigInteger.valueOf(121665)

    private fun decode(bytes: ByteArray): BigInteger {
        val reversed = ByteArray(bytes.size) { bytes[bytes.size - 1 - it] }
        return BigInteger(1, reversed)
    }

    private fun encode(value: BigInteger): ByteArray {
        val big = value.toByteArray() // big endian, maybe with a leading zero
        val out = ByteArray(32)
        for (i in 0 until 32) {
            val index = big.size - 1 - i
            out[i] = if (index >= 0) big[index] else 0
        }
        return out
    }

    /** The scalar with the three bits fixed that WireGuard (and X25519) require. */
    fun clamp(scalar: ByteArray): ByteArray {
        require(scalar.size == 32) { "A key has 32 bytes" }
        val out = scalar.copyOf()
        out[0] = (out[0].toInt() and 248).toByte()
        out[31] = (out[31].toInt() and 127 or 64).toByte()
        return out
    }

    fun scalarMult(scalar: ByteArray, point: ByteArray): ByteArray {
        require(scalar.size == 32 && point.size == 32) { "A key has 32 bytes" }
        val k = decode(clamp(scalar))
        val u = point.copyOf().also { it[31] = (it[31].toInt() and 127).toByte() }
        val x1 = decode(u).mod(P)
        var x2 = BigInteger.ONE
        var z2 = BigInteger.ZERO
        var x3 = x1
        var z3 = BigInteger.ONE
        var swap = false
        for (t in 254 downTo 0) {
            val bit = k.testBit(t)
            if (swap != bit) {
                val tx = x2; x2 = x3; x3 = tx
                val tz = z2; z2 = z3; z3 = tz
            }
            swap = bit
            val a = x2.add(z2).mod(P)
            val aa = a.multiply(a).mod(P)
            val b = x2.subtract(z2).mod(P)
            val bb = b.multiply(b).mod(P)
            val e = aa.subtract(bb).mod(P)
            val c = x3.add(z3).mod(P)
            val d = x3.subtract(z3).mod(P)
            val da = d.multiply(a).mod(P)
            val cb = c.multiply(b).mod(P)
            val s = da.add(cb).mod(P)
            val m = da.subtract(cb).mod(P)
            x3 = s.multiply(s).mod(P)
            z3 = x1.multiply(m.multiply(m).mod(P)).mod(P)
            x2 = aa.multiply(bb).mod(P)
            z2 = e.multiply(aa.add(A24.multiply(e)).mod(P)).mod(P)
        }
        if (swap) {
            val tx = x2; x2 = x3; x3 = tx
            val tz = z2; z2 = z3; z3 = tz
        }
        return encode(x2.multiply(z2.modPow(P.subtract(BigInteger.valueOf(2)), P)).mod(P))
    }

    private val BASE: ByteArray = ByteArray(32).also { it[0] = 9 }

    /** The public key of a private key (a clamped scalar times the base point). */
    fun publicKey(privateKey: ByteArray): ByteArray = scalarMult(privateKey, BASE)

    fun toBase64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)
    fun fromBase64(text: String): ByteArray? = try { Base64.getDecoder().decode(text).takeIf { it.size == 32 } } catch (e: IllegalArgumentException) { null }
}

/** What the engine's `POST /api/android-app/mesh/join` answers: the hub, the address and the networks to route. Kept on the phone as JSON ([toJson], [parse]). */
data class MeshRegistration(
    val address: String,
    val subnet: String,
    val mtu: Int,
    val keepalive: Int,
    val hubEndpoint: String,
    val hubPublicKey: String,
    val routes: List<String>,
    val name: String,
) {
    /** The networks the VPN carries: the mesh subnet and the gateway networks, never the default route. */
    fun vpnRoutes(): List<String> = (listOf(subnet) + routes).distinct()

    fun toJson(): String = Json.write(
        linkedMapOf(
            "address" to address, "subnet" to subnet, "mtu" to mtu, "keepalive" to keepalive, "hub_endpoint" to hubEndpoint, "hub_public_key" to hubPublicKey,
            "routes" to routes, "name" to name,
        ),
    )

    companion object {
        private val CIDR = Regex("(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})/(\\d{1,2})")
        private val ENDPOINT = Regex("\\d{1,3}(\\.\\d{1,3}){3}:\\d{1,5}")

        /** A network like `10.8.8.0/24` as address and prefix, or null. */
        fun cidr(text: String): Pair<String, Int>? {
            val match = CIDR.matchEntire(text) ?: return null
            val parts = match.groupValues.subList(1, 5).map { it.toInt() }
            val bits = match.groupValues[5].toInt()
            if (parts.any { it > 255 } || bits > 32) return null
            return parts.joinToString(".") to bits
        }

        private fun whole(value: Any?): Int? = (value as? Double)?.takeIf { it == Math.floor(it) && it >= 0 && it < 1_000_000 }?.toInt()

        /** The registration from the engine's answer (`member`, `subnet`, `mtu`, `keepalive`, `hub`, `routes`) or from the phone's own saved form; null when anything is wrong. */
        fun parse(text: String): MeshRegistration? {
            val map = try { Json.parse(text) as? Map<*, *> } catch (e: JsonException) { null } ?: return null
            val stored = map.containsKey("hub_endpoint")
            val member = map["member"] as? Map<*, *>
            val hub = map["hub"] as? Map<*, *>
            val address = (if (stored) map["address"] else member?.get("address")) as? String ?: return null
            val name = ((if (stored) map["name"] else member?.get("name")) as? String).orEmpty()
            val endpoint = (if (stored) map["hub_endpoint"] else hub?.get("endpoint")) as? String ?: return null
            val hubKey = (if (stored) map["hub_public_key"] else hub?.get("public_key")) as? String ?: return null
            val subnet = map["subnet"] as? String ?: return null
            val mtu = whole(map["mtu"]) ?: return null
            val keepalive = whole(map["keepalive"]) ?: return null
            val routes = (map["routes"] as? List<*>)?.map { it as? String ?: return null } ?: return null
            if (!ENDPOINT.matches(endpoint) || Curve25519.fromBase64(hubKey) == null || cidr(subnet) == null || routes.any { cidr(it) == null } || routes.size > 8) return null
            if (mtu !in 576..1420 || keepalive !in 0..600) return null
            if (!Regex("\\d{1,3}(\\.\\d{1,3}){3}").matches(address)) return null
            return MeshRegistration(address, subnet, mtu, keepalive, endpoint, hubKey, routes, name.take(60))
        }
    }
}

/** The body of `POST /api/android-app/mesh/join` and of `/state`. */
object MeshWire {
    fun joinBody(deviceId: String, name: String, publicKey: String): String = Json.write(linkedMapOf("device_id" to deviceId, "name" to name, "public_key" to publicKey))

    fun stateBody(deviceId: String, state: MeshReport, reason: String?, request: String?, via: MeshWay? = null): String {
        val map = linkedMapOf<String, Any?>("device_id" to deviceId, "state" to state.wire)
        if (!reason.isNullOrEmpty()) map["reason"] = reason
        if (!request.isNullOrEmpty()) map["request"] = request
        if (via != null) map["via"] = via.wire
        return Json.write(map)
    }

    /** The helper program's configuration (apps/mesh `mesh.Config`): the private key and the hub; the helper's control socket is where the app asks it for its status. */
    fun helperConfig(reg: MeshRegistration, privateKey: String, controlSocket: String): String = Json.write(
        linkedMapOf(
            "privateKey" to privateKey, "address" to reg.address, "mtu" to reg.mtu,
            "hub" to linkedMapOf("endpoint" to reg.hubEndpoint, "publicKey" to reg.hubPublicKey),
            "allowedIPs" to reg.vpnRoutes(), "keepalive" to reg.keepalive, "controlSocket" to controlSocket,
        ),
    )

    /**
     * The same program's configuration beside the T-Agent VPN (no tun device): a proxy on loopback with a name and password of this start, the app's [protect]
     * socket for the hub socket, no inbound connections, and no keepalive until a wake asks for it (the command `keepalive` on the control socket).
     */
    fun besideConfig(reg: MeshRegistration, privateKey: String, controlSocket: String, protect: String, carry: MeshCarry): String = Json.write(
        linkedMapOf(
            "privateKey" to privateKey, "address" to reg.address, "mtu" to reg.mtu,
            "hub" to linkedMapOf("endpoint" to reg.hubEndpoint, "publicKey" to reg.hubPublicKey),
            "allowedIPs" to reg.vpnRoutes(), "keepalive" to 0, "controlSocket" to controlSocket,
            "noInbound" to true, "protect" to protect, "proxyPort" to carry.port, "proxyUser" to carry.user, "proxyPassword" to carry.password,
        ),
    )
}

/**
 * The two ways the private network is up ("Together with the T-Agent VPN" in docs/design/private-network.md): [SYSTEM], its own VPN, while the T-Agent VPN is
 * off; [VPN], the helper beside the T-Agent VPN. The person never chooses: it follows whether that VPN is on.
 */
enum class MeshWay(val wire: String) { SYSTEM("system"), VPN("vpn") }

/** The state words the phone tells the engine (the same list as STATES of services/mesh-phone.js; test/android-app.test.js checks both). */
enum class MeshReport(val wire: String) {
    UP("up"), STOPPED("stopped"), NEEDS_CONSENT("needs-consent"), BUSY_VPN("busy-vpn"), NOT_REGISTERED("not-registered"), ERROR("error"),
}

/** Why the tunnel ended or did not start, as short codes for the engine (SERVICE_REASONS of services/mesh-phone.js turns them into sentences). */
object MeshReason {
    const val IDLE = "idle"
    const val PERSON = "person"
    const val REVOKED = "revoked"
    const val REMOVED = "removed"
    const val ESTABLISH_FAILED = "establish-failed"
    const val START_REFUSED = "start-refused"
    const val HELPER_FAILED = "helper-failed"
    const val NO_HELPER = "no-helper"
    /** Not why a tunnel ended: it is up again after an update, a restart or the end of the app's process (the report `up`). */
    const val RESTORED = "restored"
    const val RESTORE_TOO_OFTEN = "restore-too-often"
    val ALL = listOf(IDLE, PERSON, REVOKED, REMOVED, ESTABLISH_FAILED, START_REFUSED, HELPER_FAILED, NO_HELPER, RESTORED, RESTORE_TOO_OFTEN)
}

/** Another VPN that is on now: none, this app's own VPN (T-Agent VPN) or another app's (Clash and the like). Our tunnel's network is never counted. */
enum class OtherVpn { NONE, TAGENT, OTHER }

enum class MeshSource { PERSON, REMOTE }

/** What to do with a request to bring the tunnel up. */
sealed class MeshStart {
    /** Start now; [replacing] is true when another VPN is on and goes away with it (a turn-back-on notice is posted when our tunnel ends). */
    data class Start(val replacing: Boolean, val way: MeshWay = MeshWay.SYSTEM) : MeshStart()
    object AlreadyUp : MeshStart()

    /** Only for the person: Android's consent dialog first. */
    object AskConsent : MeshStart()

    /** Only for the person: tell them which VPN goes away, and start when they agree. */
    data class AskReplace(val other: OtherVpn) : MeshStart()
    data class Refuse(val report: MeshReport, val reason: String?) : MeshStart()
}

object MeshPolicy {
    /**
     * The start rules ("Another VPN on the phone" in docs/design/private-network.md): a phone with no registration says so; a tunnel that is up stays up; with the
     * T-Agent VPN on, the private network goes beside it ([MeshWay.VPN]: nothing is replaced and nothing is asked); with another app's VPN
     * on, the person is asked and a remote wake is refused ("busy with another VPN") unless the setting "Allow waking over another VPN" is on ([VpnSlot]); without
     * Android's consent only the person can go on (a remote wake says "needs consent"). [consent] calls VpnService.prepare, which takes the VPN slot, so it is asked
     * only after the other VPN's rule allowed the start. [agreed]: the person said "Replace".
     */
    fun decide(source: MeshSource, registered: Boolean, up: Boolean, other: OtherVpn, allowWakeOverVpn: Boolean, agreed: Boolean = false, consent: () -> Boolean): MeshStart {
        if (!registered && source == MeshSource.REMOTE) return MeshStart.Refuse(MeshReport.NOT_REGISTERED, null)
        if (up) return MeshStart.AlreadyUp
        val path = if (source == MeshSource.PERSON) VpnPath.MESH_SWITCH else VpnPath.MESH_WAKE
        return when (VpnSlot.step(path, other, if (source == MeshSource.PERSON) agreed else allowWakeOverVpn)) {
            // The T-Agent VPN has the slot, and the consent: the helper goes beside it.
            SlotStep.BESIDE -> MeshStart.Start(replacing = false, way = MeshWay.VPN)
            SlotStep.ASK_PERSON -> MeshStart.AskReplace(other)
            SlotStep.LEAVE -> MeshStart.Refuse(MeshReport.BUSY_VPN, null)
            SlotStep.PREPARE -> when {
                consent() -> MeshStart.Start(replacing = other != OtherVpn.NONE)
                source == MeshSource.PERSON -> MeshStart.AskConsent
                else -> MeshStart.Refuse(MeshReport.NEEDS_CONSENT, null)
            }
        }
    }
}

/** The idle stop: no persistent keepalive keeps the phone awake, and a tunnel nobody uses is ended. */
object MeshIdle {
    /** The choices of "Stop when idle" in minutes; 0 is "never". */
    val CHOICES = listOf(5, 10, 30, 60, 0)
    const val DEFAULT_MINUTES = 10
    const val CHECK_MS = 30_000L

    fun choice(minutes: Int?): Int = if (minutes != null && minutes in CHOICES) minutes else DEFAULT_MINUTES

    /** [lastActivitySec]: the later of the helper's last tun packet, the start and the last wake request (seconds since 1970). */
    fun shouldStop(nowSec: Long, lastActivitySec: Long, minutes: Int): Boolean = minutes > 0 && nowSec - lastActivitySec >= minutes * 60L
}

/** The engine's wake and remove requests (the event `mesh-wake`, `data { action, id, member, at }`). */
object MeshWake {
    enum class Action { WAKE, REMOVE }
    data class Request(val action: Action, val id: String, val member: String, val atMs: Long)

    const val TOPIC = "mesh-wake"
    /** A request older than this (by the phone's clock) is ignored: the engine replays its latest event to a phone that comes back after a restart. */
    const val FRESH_MS = 120_000L
    private val ID = Regex("[A-Za-z0-9_-]{1,40}")
    private val MEMBER = Regex("[A-Za-z0-9:_-]{1,80}")

    fun parse(data: Map<String, Any?>): Request? {
        val action = when (data["action"]) { "wake" -> Action.WAKE; "remove" -> Action.REMOVE; else -> return null }
        val id = data["id"] as? String ?: return null
        val member = data["member"] as? String ?: return null
        val at = (data["at"] as? Double)?.takeIf { it > 0 && it == Math.floor(it) }?.toLong() ?: return null
        if (!ID.matches(id) || !MEMBER.matches(member)) return null
        return Request(action, id, member, at)
    }

    fun isFresh(request: Request, nowMs: Long): Boolean = Math.abs(nowMs - request.atMs) <= FRESH_MS

    /** Whether this phone is the member the request names (the id is `phone:<device id>`). */
    fun isForDevice(request: Request, deviceId: String): Boolean = request.member == "phone:$deviceId"
}

/** What the closed row "Details and settings" of a joined phone says: its address and the idle choice. */
data class MeshBrief(val address: String, val idleMinutes: Int) {
    companion object {
        /** Null while the phone has not joined: the row then has no second line. */
        fun of(registration: MeshRegistration?, idleMinutes: Int): MeshBrief? = registration?.let { MeshBrief(it.address, idleMinutes) }
    }
}

/** What the screen's state line says. */
enum class MeshLine { NOT_ON_ENGINE, NOT_REGISTERED, OFF, STARTING, UP, STOPPING, ERROR }

/** The helper's answer to `{"cmd":"status"}` on its control socket: the last handshake, the bytes through the hub and the time of the last packet through the tun device. */
data class MeshStatus(val lastHandshakeSec: Long, val rxBytes: Long, val txBytes: Long, val lastTrafficSec: Long) {
    companion object {
        fun parse(text: String?): MeshStatus? {
            val map = try { Json.parse(text ?: return null) as? Map<*, *> } catch (e: JsonException) { null } ?: return null
            if (map["up"] != true) return null
            fun long(key: String): Long = (map[key] as? Double)?.takeIf { it >= 0 }?.toLong() ?: 0L
            return MeshStatus(long("lastHandshake"), long("rxBytes"), long("txBytes"), long("lastTraffic"))
        }
    }
}
