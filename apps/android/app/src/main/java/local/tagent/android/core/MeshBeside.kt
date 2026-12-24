package local.tagent.android.core

// The private network beside the T-Agent VPN ("Together with the T-Agent VPN" in docs/design/private-network.md): the rules that need no Android class. The
// Android side is MeshBeside.kt, which MihomoVpnService owns. Covered by MeshBesideTest.

/**
 * What the VPN core is given while it carries the private network: the helper's proxy on loopback ([port], [user], [password], made new at each start of the
 * helper), the networks sent to it ([nets]) and the gateway networks that are the phone's own network now and so are reached directly ([direct]).
 */
data class MeshCarry(val port: Int, val user: String, val password: String, val nets: List<String>, val direct: List<String> = emptyList()) {
    /** Without the password, so that nothing writes it into a log by accident. */
    override fun toString(): String = "MeshCarry(port=$port, nets=$nets, direct=$direct)"
}

/** The configuration the VPN core gets for the private network: one proxy, and rules before every rule of the profile. */
object MeshConfig {
    const val NAME = "tagent-mesh"

    /** Our proxy's name: [NAME], or with a number when the profile has a proxy or a group of that name. */
    fun freeName(taken: Set<String>): String {
        if (NAME !in taken) return NAME
        var n = 2
        while ("$NAME-$n" in taken) n++
        return "$NAME-$n"
    }

    private fun names(list: Any?): List<String> = (list as? List<*>)?.mapNotNull { (it as? Map<*, *>)?.get("name") as? String }.orEmpty()

    /**
     * Adds [carry] to the profile's map [root] and returns our proxy's name. The rules of the private network come first: the phone's own network directly,
     * then the mesh subnet and the gateway networks to our proxy. The core's `global` and `direct` modes look at no rule at all, so with the private network
     * carried they are written as `rule` mode with the same outcome for everything else: `MATCH,GLOBAL` (and then what UDP would do there: refused when the
     * chosen node has none, not sent directly) and `MATCH,DIRECT`. A group that takes every proxy of the profile (`include-all`, `include-all-proxies`)
     * leaves ours out.
     */
    @Suppress("UNCHECKED_CAST")
    fun add(root: MutableMap<Any?, Any?>, carry: MeshCarry): String {
        val proxies = ArrayList((root["proxies"] as? List<Any?>).orEmpty())
        val name = freeName((names(proxies) + names(root["proxy-groups"])).toSet())
        proxies.add(
            linkedMapOf(
                "name" to name, "type" to "socks5", "server" to "127.0.0.1", "port" to carry.port,
                "username" to carry.user, "password" to carry.password, "udp" to true,
            ),
        )
        root["proxies"] = proxies
        for (group in (root["proxy-groups"] as? List<*>).orEmpty()) {
            val map = group as? MutableMap<Any?, Any?> ?: continue
            if (map["include-all"] != true && map["include-all-proxies"] != true) continue
            val own = (map["exclude-filter"] as? String)?.takeIf { it.isNotEmpty() }
            val ours = "^$name$" // the name has no character a pattern reads
            map["exclude-filter"] = if (own == null) ours else "$own`$ours"
        }
        val rules = ArrayList<Any?>()
        for (net in carry.direct) rules.add("IP-CIDR,$net,DIRECT,no-resolve")
        for (net in carry.nets) rules.add("IP-CIDR,$net,$name,no-resolve")
        when ((root["mode"] as? String)?.lowercase()) {
            "global" -> {
                root["mode"] = "rule"
                rules.add("MATCH,GLOBAL")
                rules.add("NETWORK,UDP,REJECT")
            }
            "direct" -> {
                root["mode"] = "rule"
                rules.add("MATCH,DIRECT")
            }
            else -> rules.addAll((root["rules"] as? List<Any?>).orEmpty())
        }
        root["rules"] = rules
        return name
    }
}

/** The networks of the private network and of the phone: which gateway networks are the one the phone is on right now. */
object MeshNets {
    private fun range(text: String): LongRange? {
        val (address, bits) = MeshRegistration.cidr(text) ?: return null
        val value = address.split('.').fold(0L) { all, part -> all * 256 + part.toLong() }
        val size = 1L shl (32 - bits)
        val first = value - value % size
        return first..(first + size - 1)
    }

    /**
     * The gateway networks ([routes]) that overlap a network the phone is on now ([local], the address and prefix of each of its Wi-Fi and wired interfaces):
     * at home, on the home network's own numbers, the phone reaches it directly.
     */
    fun overlapping(routes: List<String>, local: List<String>): List<String> {
        val here = local.mapNotNull { range(it) }
        return routes.filter { route -> range(route)?.let { r -> here.any { it.first <= r.last && r.first <= it.last } } == true }
    }

    /** What the core is given for [reg]: everything of the private network but the gateway networks in [direct]. */
    fun carry(reg: MeshRegistration, port: Int, user: String, password: String, local: List<String>): MeshCarry {
        val direct = overlapping(reg.routes, local)
        return MeshCarry(port, user, password, reg.vpnRoutes().filterNot { it in direct }, direct)
    }
}

/**
 * The keepalive beside the VPN: none while nobody asks (nothing is sent but what a packet needs), 25 s after a wake, for the idle time counted from the wake
 * or the last packet ("never" keeps it). Whether the private network itself stops for being idle is [MeshHold].
 */
object MeshKeepalive {
    const val SECONDS = 25

    /** [wokenSec] is 0 when no wake asked for it. */
    fun seconds(nowSec: Long, wokenSec: Long, lastTrafficSec: Long, idleMinutes: Int): Int = when {
        wokenSec <= 0 -> 0
        MeshIdle.shouldStop(nowSec, maxOf(wokenSec, lastTrafficSec), idleMinutes) -> 0
        else -> SECONDS
    }
}

/**
 * Who holds the private network on: the person's switch, or only a wake of another device. A network that is up only because of a wake ("woken only") ends
 * after the idle time, in either way, and the switch is off again as before the wake; one the person turned on stays on beside the VPN.
 */
object MeshHold {
    /**
     * Whether it is woken only, after a start that [source] asks for. [on]: the switch was on already (up, or waiting to come back), and then a wake changes
     * nothing: [current] stays.
     */
    fun wokenOnly(current: Boolean, on: Boolean, source: MeshSource): Boolean = when {
        source != MeshSource.REMOTE -> false
        on -> current
        else -> true
    }

    /** Whether the idle time takes it down now. [lastActivitySec]: the later of the start, the last wake and the last packet through the mesh. */
    fun ends(wokenOnly: Boolean, nowSec: Long, lastActivitySec: Long, idleMinutes: Int): Boolean = wokenOnly && MeshIdle.shouldStop(nowSec, lastActivitySec, idleMinutes)
}

/** The changes between the two ways ("Together with the T-Agent VPN"). "On" is the private network's switch: it was up and no orderly stop ended it. */
object MeshHandover {
    /** Whether a start of the VPN core brings the helper with it. */
    fun carriesAtStart(on: Boolean, registered: Boolean, helperInstalled: Boolean): Boolean = on && registered && helperInstalled

    enum class Action {
        /** The private network is off: nothing to hand over. */
        NOTHING,
        /** Back to its own VPN, without the person. */
        SYSTEM,
        /** It stops, and the notification "Tap to turn the private network back on" says why. */
        ASK,
    }

    data class Next(val action: Action, val problem: String? = null)

    /**
     * The T-Agent VPN ended. [revoked]: Android took it away (another app's VPN, or the person disconnected it in Android's settings): then nothing is
     * started and prepare() is not called, since it would take the slot from the VPN that is coming ([other] says whether one is there already). Otherwise the
     * slot is free, and the private network's own VPN starts when Android's consent is there.
     */
    fun afterVpnEnds(on: Boolean, registered: Boolean, helperInstalled: Boolean, revoked: Boolean, other: OtherVpn, consent: () -> Boolean): Next = when {
        !on || !registered -> Next(Action.NOTHING)
        revoked -> Next(Action.ASK, if (other == OtherVpn.OTHER) MeshRestore.OTHER_VPN else MeshRestore.VPN_ENDED)
        !helperInstalled -> Next(Action.ASK, MeshReason.NO_HELPER)
        !consent() -> Next(Action.ASK, MeshRestore.NEEDS_CONSENT)
        else -> Next(Action.SYSTEM)
    }
}
