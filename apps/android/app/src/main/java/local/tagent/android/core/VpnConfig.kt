package local.tagent.android.core

import org.snakeyaml.engine.v2.api.Dump
import org.snakeyaml.engine.v2.api.DumpSettings
import org.snakeyaml.engine.v2.common.FlowStyle

class VpnConfigException(message: String) : Exception(message)

/**
 * The one function that turns the person's Clash profile into the config the core runs ("The config the core gets" in docs/design/android-vpn.md). The profile is
 * the engine's copy of the subscription; this changes only what the app has to own, and leaves proxies, groups, rules, providers and DNS rules as they are:
 * - the tun device is the VpnService's descriptor (`file-descriptor`), there is no auto route (Android routes by the VpnService's Builder), the MTU and the IPv6
 *   address are the Builder's, and DNS is taken from every app (`dns-hijack`);
 * - the stack is `gvisor`, a network stack inside the core that answers every packet of the descriptor itself. `system` and `mixed` (system for TCP) hand TCP to
 *   the kernel on the tun's own address, and the kernel's replies would have to be routed back into the tunnel; but the core runs under this app's UID, which is
 *   outside the tunnel, so they would not be. mihomo also takes the tun's IPv4 address from `dns.fake-ip-range` (`inet4-address` is not read since v1.18), so it
 *   cannot be told the Builder's 172.19.0.1; gvisor does not need it to match;
 * - the controller listens on 127.0.0.1 on a free port with a random secret (only this app knows both), and no other way in is left: no unix socket, no TLS
 *   controller, no UI folder, no proxy listeners (`port`, `socks-port`, `mixed-port`, `redir-port`, `tproxy-port`, `listeners`), no LAN access;
 * - no process lookup (`find-process-mode: off`: Android forbids it), no interface detection or binding (the core's own sockets bypass the tunnel because the
 *   app is outside it), the choice of a proxy in a group is kept between runs (`profile.store-selected`, in the core's folder on this phone: which proxy is
 *   chosen is a per-device choice, like the running core it belongs to; the proxies one phone reaches best are not those of another network), and the DNS block
 *   is turned on and completed from [defaultDns] (every key the profile lacks; its own keys stay), or added when the profile has none: mihomo refuses DNS that
 *   is on without a nameserver, and a profile often has just `dns: { enable: false }`. Every `system` server of the block becomes the phone's own servers
 *   ([SystemDns]: the core cannot find them itself);
 * - power ("The core's settings for power" in docs/design/android-vpn.md): TCP keep-alive is off (`disable-keep-alive: true`, the keep-alive keys of the
 *   profile are dropped), as mihomo forces it on Android builds (`keepalive.SetDisableKeepAlive`: `runtime.GOOS == "android"`) and so the owner's
 *   ClashMetaForAndroid fork runs; our core is built for linux, where mihomo would probe every idle outbound connection every 15 s (Go's default) and wake the
 *   radio for it. The log level is `warning` unless the person turned on "Detailed log" ([logLevel]): at `info` mihomo writes a line for every connection.
 */
object VpnConfig {
    /** What the Builder of the VpnService sets up; the core's tun device must say the same. */
    const val TUN_ADDRESS_V4 = "172.19.0.1/30"
    const val TUN_ADDRESS_V6 = "fdfe:dcba:9876::1/126"
    const val DNS_ADDRESS = "172.19.0.2"
    const val MTU = 9000
    /** The core's network stack (see the class comment for why not `mixed`). */
    const val STACK = "gvisor"
    val MODES = listOf("rule", "global", "direct")

    class Options(
        val controllerPort: Int,
        val secret: String,
        val tunFd: Int,
        /** rule, global or direct; null keeps the profile's own `mode`. */
        val mode: String? = null,
        val mtu: Int = MTU,
        /** "Detailed log" on the VPN screen: the profile's own level (info when it has none) instead of [QUIET_LOG_LEVEL]. */
        val detailedLog: Boolean = false,
        /**
         * "Test nodes less often" on the VPN screen ("The core's settings for power" in docs/design/android-vpn.md): the url-test, fallback and load-balance
         * groups and the providers' health checks are tested only while in use and at most every [RARE_TEST_S].
         */
        val testLessOften: Boolean = false,
        /** The private network carried by this core ("Together with the T-Agent VPN" in docs/design/private-network.md): its proxy and first rules ([MeshConfig]). */
        val mesh: MeshCarry? = null,
        val onMeshName: ((String) -> Unit)? = null,
        /**
         * The config is for a core that already runs (`PUT /configs`, "Applying a change" in docs/design/android-vpn.md): its `tun` block says `enable: false`.
         * The core opens the tun itself on the VpnService's descriptor (main.go, tunhook), so mihomo must not open a second one on it, exactly as main.go
         * switches the tun off in its own `hub.ApplyConfig`. Everything else is the same as for a start.
         */
        val reload: Boolean = false,
        /** The DNS servers of the phone's network, written in place of the profile's `system` ([SystemDns]); none usable: [SystemDns.FALLBACK]. */
        val systemDns: List<String> = emptyList(),
    )

    /** The shortest time between the periodic tests of a group or a provider while "Test nodes less often" is on. */
    const val RARE_TEST_S = 600
    private val TESTED_TYPES = setOf("url-test", "fallback", "load-balance")

    /** The level of the core's log while "Detailed log" is off: warnings and errors only (the app's own `protect:` lines are written whatever the level). */
    const val QUIET_LOG_LEVEL = "warning"
    private val LOG_LEVELS = listOf("debug", "info", "warning", "error", "silent")

    /**
     * The log level the core runs with: [QUIET_LOG_LEVEL] unless [detailed]; with it the profile's own level, `info` when it has none (or an unknown one).
     * A profile that asks for less than warning (`error`, `silent`) keeps it either way.
     */
    fun logLevel(profileLevel: Any?, detailed: Boolean): String {
        val own = (profileLevel as? String)?.trim()?.lowercase()?.takeIf { it in LOG_LEVELS }
        if (detailed) return own ?: "info"
        return if (own == "error" || own == "silent") own else QUIET_LOG_LEVEL
    }

    /** The same list as `DROPPED` of services/vpn-core-config.js, the engine's twin core (test/vpn-core.test.js compares them). */
    private val DROPPED = listOf(
        "port", "socks-port", "mixed-port", "redir-port", "tproxy-port", "listeners", "tunnels", "authentication", "skip-auth-prefixes", "lan-allowed-ips", "lan-disallowed-ips",
        "bind-address", "external-controller-unix", "external-controller-tls", "external-controller-cors", "external-controller-pipe", "external-ui", "external-ui-name", "external-ui-url",
        "external-doh-server", "interface-name", "routing-mark", "tun", "iptables", "ebpf", "experimental", "keep-alive-idle", "keep-alive-interval",
    )

    /** The profile with the overrides applied, as YAML text for the core's `-f`. Throws [VpnConfigException] when the text is not a Clash profile. */
    @Suppress("UNCHECKED_CAST")
    fun build(profile: String, options: Options): String {
        require(options.controllerPort in 1..65535) { "controllerPort" }
        require(options.secret.isNotEmpty()) { "secret" }
        require(options.tunFd >= 3) { "tunFd" }
        require(options.mode == null || options.mode in MODES) { "mode" }
        val root = read(profile)
        for (key in DROPPED) root.remove(key)
        root["allow-lan"] = false
        root["external-controller"] = "127.0.0.1:${options.controllerPort}"
        root["secret"] = options.secret
        root["find-process-mode"] = "off"
        if (options.mode != null) root["mode"] = options.mode
        root["log-level"] = logLevel(root["log-level"], options.detailedLog)
        root["disable-keep-alive"] = true
        root["tun"] = linkedMapOf<Any?, Any?>(
            "enable" to !options.reload,
            "stack" to STACK,
            "file-descriptor" to options.tunFd,
            "auto-route" to false,
            "auto-detect-interface" to false,
            "strict-route" to false,
            "mtu" to options.mtu,
            "inet6-address" to listOf(TUN_ADDRESS_V6),
            "dns-hijack" to listOf("any:53", "tcp://any:53"),
        )
        if (options.testLessOften) testLessOften(root)
        // After the changes to the groups: our proxy is in none of them.
        options.mesh?.let { carry -> MeshConfig.add(root, carry).also { options.onMeshName?.invoke(it) } }
        val profileBlock = (root["profile"] as? MutableMap<Any?, Any?>) ?: linkedMapOf<Any?, Any?>().also { root["profile"] = it }
        profileBlock["store-selected"] = true
        val dns = root["dns"] as? MutableMap<Any?, Any?>
        if (dns == null) {
            root["dns"] = defaultDns()
        } else {
            dns["enable"] = true
            dns.remove("listen") // nothing but the tunnel needs to reach it
            // A key that is missing, null or an empty list is taken from the defaults ("nameserver cannot be empty" otherwise).
            for ((key, value) in defaultDns()) {
                val own = dns[key]
                if (own == null || (own is List<*> && own.isEmpty()) || (own is String && own.isBlank())) dns[key] = value
            }
            SystemDns.replace(dns, SystemDns.usable(options.systemDns))
        }
        return Dump(DumpSettings.builder().setDefaultFlowStyle(FlowStyle.BLOCK).setWidth(Int.MAX_VALUE).build()).dumpToString(root)
    }

    /**
     * "Test nodes less often": every url-test, fallback and load-balance group gets `lazy: true` and an `interval` of at least [RARE_TEST_S] (that when it has
     * none), and so does the health check of every proxy provider where it is on. Nothing else changes.
     */
    @Suppress("UNCHECKED_CAST")
    private fun testLessOften(root: MutableMap<Any?, Any?>) {
        fun rarely(map: MutableMap<Any?, Any?>) {
            val own = map["interval"]
            val seconds = (own as? Number)?.toLong() ?: (own as? String)?.trim()?.toLongOrNull()
            if (seconds == null || seconds < RARE_TEST_S) map["interval"] = RARE_TEST_S
            map["lazy"] = true
        }
        for (item in root["proxy-groups"] as? List<*> ?: emptyList<Any?>()) {
            val group = item as? MutableMap<Any?, Any?> ?: continue
            if (group["type"] in TESTED_TYPES) rarely(group)
        }
        for (item in (root["proxy-providers"] as? Map<*, *>)?.values ?: emptyList<Any?>()) {
            val check = (item as? Map<*, *>)?.get("health-check") as? MutableMap<Any?, Any?> ?: continue
            if (check["enable"] == true || check["enable"] == "true") rarely(check)
        }
    }

    /** The `log-level` a profile asks for (for the VPN screen when "Detailed log" is turned on while the VPN runs); null when it is not readable. */
    fun profileLogLevel(profile: String): Any? = try {
        read(profile)["log-level"]
    } catch (e: VpnConfigException) {
        null
    }

    /** Whether the profile's DNS block asks for `system` anywhere: only then do the phone's servers matter to its config. */
    fun usesSystemDns(profile: String): Boolean = try {
        (read(profile)["dns"] as? Map<*, *>)?.let { SystemDns.uses(it) } == true
    } catch (e: VpnConfigException) {
        false
    }

    /** The DNS block of a profile that has none: fake IPs for names, encrypted resolvers, and plain ones only to find the encrypted ones. */
    fun defaultDns(): MutableMap<Any?, Any?> = linkedMapOf(
        "enable" to true,
        "ipv6" to false,
        "enhanced-mode" to "fake-ip",
        "fake-ip-range" to "198.18.0.1/16",
        "default-nameserver" to listOf("223.5.5.5", "119.29.29.29"),
        "nameserver" to listOf("https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"),
    )

    @Suppress("UNCHECKED_CAST")
    private fun read(profile: String): MutableMap<Any?, Any?> {
        val loaded = try {
            YamlRead.load(profile) { setMaxAliasesForCollections(100).setAllowDuplicateKeys(true).setAllowRecursiveKeys(false) }
        } catch (e: RuntimeException) {
            throw VpnConfigException("The profile is not valid YAML")
        }
        val map = loaded as? Map<Any?, Any?> ?: throw VpnConfigException("The profile is not a Clash profile")
        if (map["proxies"] !is List<*> && map["proxy-providers"] !is Map<*, *>) throw VpnConfigException("The profile has no proxies")
        return LinkedHashMap(map).also { resolved(it) }
    }

    /**
     * YAML 1.1 merge keys (`<<: *anchor`, which Clash profiles use for templates of proxies and groups) are not resolved by the reader, and written back they would be
     * a plain key that the core does not merge. So they are resolved here, as YAML 1.1 says: the keys of the merged map (or of the first map of a list that has the key)
     * are added unless the map has the key itself. Aliased maps are shared objects, so each one is resolved once.
     */
    private fun resolved(value: Any?, seen: MutableSet<Any> = java.util.Collections.newSetFromMap(java.util.IdentityHashMap())) {
        when (value) {
            is MutableMap<*, *> -> {
                if (!seen.add(value)) return
                @Suppress("UNCHECKED_CAST")
                val map = value as MutableMap<Any?, Any?>
                for (item in map.values.toList()) resolved(item, seen)
                if (map.containsKey("<<")) {
                    val merged = map.remove("<<")
                    val sources = if (merged is List<*>) merged else listOf(merged)
                    for (source in sources) {
                        if (source !is Map<*, *>) continue
                        for ((key, item) in source) if (!map.containsKey(key)) map[key] = item
                    }
                }
            }
            is List<*> -> {
                if (!seen.add(value)) return
                for (item in value) resolved(item, seen)
            }
        }
    }
}
