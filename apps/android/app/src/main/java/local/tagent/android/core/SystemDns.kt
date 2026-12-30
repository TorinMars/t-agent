package local.tagent.android.core

import java.net.InetAddress

/**
 * The `system` DNS servers of a profile ("The system DNS servers" in docs/design/android-vpn.md). Our core is built for linux, so mihomo's `system` client reads
 * /etc/resolv.conf, which Android does not have, and every name that asks `system` fails. The app knows the phone's servers, so it writes them in place of `system`.
 * No android.* import (JVM tests); the reading of the phone's networks is UnderlyingDns.kt.
 */
object SystemDns {
    /** Used when the phone's network names no usable server. */
    val FALLBACK = listOf("223.5.5.5", "119.29.29.29")

    private val LISTS = listOf("nameserver", "fallback", "default-nameserver", "proxy-server-nameserver", "direct-nameserver")
    private val POLICIES = listOf("nameserver-policy", "proxy-server-nameserver-policy")

    /** A network of the phone that is not a VPN, as far as the choice needs it. A lower [rank] is preferred (wired, then Wi-Fi, then mobile). */
    class Net(val validated: Boolean, val rank: Int, val dns: List<String>)

    /**
     * The servers of the network Android sends this phone's own traffic by (the validated one of the best kind); null when the phone has no network, and then
     * the core keeps the servers it has.
     */
    fun choose(networks: List<Net>): List<String>? =
        networks.minWithOrNull(compareBy<Net> { !it.validated }.thenBy { it.rank })?.let { usable(it.dns) }

    /**
     * [addresses] without those the core cannot ask: not an address, loopback, unspecified, multicast, link-local or with a scope, or an address of the tunnel
     * itself; [FALLBACK] when none is left.
     */
    fun usable(addresses: List<String>): List<String> {
        val tunnel = listOf(VpnConfig.TUN_ADDRESS_V4, VpnConfig.TUN_ADDRESS_V6, VpnConfig.DNS_ADDRESS).map { InetAddress.getByName(it.substringBefore('/')) }
        return addresses.map { it.trim() }.filter { text ->
            // Only literals reach getByName, so nothing is looked up.
            val literal = IPV4.matches(text) || (text.contains(':') && !text.contains('%') && IPV6.matches(text))
            val address = if (literal) try { InetAddress.getByName(text) } catch (e: java.net.UnknownHostException) { null } else null
            address != null && !address.isLoopbackAddress && !address.isAnyLocalAddress && !address.isMulticastAddress && !address.isLinkLocalAddress && address !in tunnel
        }.distinct().ifEmpty { FALLBACK }
    }

    private val IPV4 = Regex("""((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)""")
    private val IPV6 = Regex("""[0-9a-fA-F:.]+""")

    /** Whether [entry] asks for the system's servers: `system`, `system://` or the old `dhcp://system`, with or without `#...` parameters. */
    fun isSystem(entry: Any?): Boolean {
        val server = (entry as? String)?.trim() ?: return false
        if (server == "system") return true
        val address = server.substringBefore('#')
        return address.startsWith("system://") || address == "dhcp://system"
    }

    /** Whether the DNS block [dns] asks for the system's servers anywhere. */
    fun uses(dns: Map<*, *>): Boolean {
        fun any(value: Any?) = if (value is List<*>) value.any { isSystem(it) } else isSystem(value)
        return LISTS.any { any(dns[it]) } || POLICIES.any { key -> (dns[key] as? Map<*, *>)?.values?.any { any(it) } == true }
    }

    /**
     * Puts [servers] in place of every `system` entry of the DNS block: the server lists and every value of the policies. New lists and maps are set (the
     * profile's aliases may share the old ones). With `respect-rules` a plain server would be reached through the rules, maybe by a proxy, which `system`
     * never is: it gets `#DIRECT`. An entry's own `#...` stays.
     */
    fun replace(dns: MutableMap<Any?, Any?>, servers: List<String>) {
        val respectRules = dns["respect-rules"] == true || dns["respect-rules"] == "true"
        fun entries(entry: Any?, direct: Boolean): List<Any?> {
            if (!isSystem(entry)) return listOf(entry)
            val own = (entry as String).substringAfter('#', "")
            val suffix = own.ifEmpty { if (direct) "DIRECT" else "" }
            if (suffix.isEmpty()) return servers
            return servers.map { (if (':' in it) "udp://[$it]" else it) + "#" + suffix }
        }
        fun value(old: Any?, direct: Boolean): Any? = when {
            old is List<*> && old.any { isSystem(it) } -> old.flatMap { entries(it, direct) }.distinct()
            isSystem(old) -> entries(old, direct)
            else -> old
        }
        // The servers that find the servers (default, proxy servers) never go by the rules.
        for (key in LISTS) if (dns.containsKey(key)) dns[key] = value(dns[key], respectRules && key != "default-nameserver" && key != "proxy-server-nameserver")
        for (key in POLICIES) {
            val policy = dns[key] as? Map<*, *> ?: continue
            dns[key] = LinkedHashMap<Any?, Any?>().apply { for ((name, item) in policy) put(name, value(item, respectRules && key == "nameserver-policy")) }
        }
    }
}
