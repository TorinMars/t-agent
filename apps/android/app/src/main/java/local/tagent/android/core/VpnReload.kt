package local.tagent.android.core

import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings

/**
 * Taking a changed profile into a running core without restarting it ("Applying a change" in docs/design/android-vpn.md). A restart sets the tunnel up again and
 * drops every connection; most changes of a subscription are only a few proxies, groups, rules or providers, and mihomo can take those while it runs
 * (`PUT /configs`, [MihomoApi.reloadPath]). The tunnel stays (the core opens it itself on the VpnService's descriptor, which a reload does not touch), so do the
 * controller (its port and secret), the sockets taken out of the tunnel and the connections that are open.
 *
 * This file is the decision and the bookkeeping, with no android.* import (JVM tests): which parts of the config changed ([plan]), and which choices of the groups
 * to put back afterwards ([selectionsToKeep]). The calls are made by MihomoVpnService.
 */
object VpnReload {
    /** The name of the count of the reloads (PowerCounters.count): beside the core starts, so the Battery report can show how many restarts a reload saved. */
    const val COUNTER = "vpn-profile-reloads"

    /**
     * The keys of the config that a reload may change: the five sections of the profile that decide what the VPN does (the same as `CONTENT_SECTIONS` of
     * services/vpn.js, which is what makes the engine send an event), and the two the phone sets itself and sends to a running core anyway (the mode and the
     * log level of the VPN screen). A change in any other key (dns, hosts, the tun, the controller, ...) is a restart.
     */
    val RELOADABLE: Set<String> = setOf("proxies", "proxy-groups", "rules", "proxy-providers", "rule-providers", "mode", "log-level")

    enum class Kind {
        /** The config is the one that runs: nothing to do. */
        NOTHING,

        /** Only [RELOADABLE] keys differ: reload in place. */
        RELOAD,

        /** Another part differs, or a config cannot be read: set the tunnel up again. */
        RESTART,
    }

    /** [changed] are the top-level keys that differ (null when a config could not be read), [other] those of them that a reload cannot take. */
    class Plan(val kind: Kind, val changed: Set<String>?, val other: Set<String>)

    /**
     * What to do with the config the running core was started or reloaded with ([running]; null when it is not there) and the config the profile gives now
     * ([next], made with the options of the running core: the same controller port, secret and tun descriptor, the mode and detail of the log now). The two are
     * compared key by key; the order of the keys of a map does not matter, the order of a list does (rules, group members).
     */
    fun plan(running: String?, next: String): Plan {
        val before = running?.let { read(it) }
        val after = read(next)
        if (before == null || after == null) return Plan(Kind.RESTART, null, emptySet())
        val changed = (before.keys + after.keys).filter { before[it] != after[it] }.toSet()
        val other = changed - RELOADABLE
        return Plan(
            when {
                changed.isEmpty() -> Kind.NOTHING
                other.isEmpty() -> Kind.RELOAD
                else -> Kind.RESTART
            },
            changed, other,
        )
    }

    @Suppress("UNCHECKED_CAST")
    private fun read(text: String): Map<String, Any?>? = try {
        (Load(LoadSettings.builder().setMaxAliasesForCollections(100).setAllowDuplicateKeys(true).setAllowRecursiveKeys(false).build()).loadFromString(text) as? Map<Any?, Any?>)
            ?.entries?.mapNotNull { (key, value) -> (key as? String)?.let { it to value } }?.toMap()
    } catch (e: RuntimeException) {
        null
    }

    /**
     * The choices to put back after a reload: for each select group that the core had and still has, the proxy it was on, when that proxy is still a member and
     * the group is on another one now. mihomo restores the choices of its cache itself (`profile.store-selected`); this covers a choice that the cache does
     * not hold (a group on its default member, a member that was on only because it came first) so that the proxy a connection was using stays the one in use.
     * Only a Selector can be set; the pins of url-test and fallback groups are the engine's ("Node tests" in docs/design/vpn-engine-core.md).
     */
    fun selectionsToKeep(before: List<MihomoApi.Group>, after: List<MihomoApi.Group>): Map<String, String> {
        val now = after.associateBy { it.name }
        val keep = LinkedHashMap<String, String>()
        for (group in before) {
            if (!group.selectable) continue
            val chosen = group.now ?: continue
            val next = now[group.name]?.takeIf { it.selectable } ?: continue
            if (next.now != chosen && next.proxies.any { it.name == chosen }) keep[group.name] = chosen
        }
        return keep
    }
}
