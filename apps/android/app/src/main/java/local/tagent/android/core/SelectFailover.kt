package local.tagent.android.core

// The phone's part of the engine's continuous node tests for select groups ("Node tests" in docs/design/vpn-engine-core.md): the engine tests every node
// all the time and says which are dead (`nodes` of `GET /api/android-app/vpn-nodes`, `dead` of the event `vpn-nodes`). A url-test or fallback group is
// pinned by EngineNodes; a select group (which the engine never chose for) is switched here when its current node is dead, and switched back to the
// person's own pick when that node works again. Pure decisions, no android.* import: covered by SelectFailoverTest. The calls are in EngineNodesRunner.kt.

object SelectFailover {
    /** The outbounds that are no node: a group on one of them is left alone, and none is ever the replacement. */
    private val SPECIAL = setOf("DIRECT", "REJECT", "REJECT-DROP", "PASS")

    fun isSpecial(name: String): Boolean = name.uppercase() in SPECIAL

    /** What the engine knows about the nodes: [dead] names, and the [delays] (ms) of the alive ones. `null` health means an older engine: nothing is done. */
    data class Health(val dead: Set<String>, val delays: Map<String, Long>)

    /** The `nodes` map of the route: `{ name: { alive, delay } }`; null when the answer has none (an older engine). */
    fun parseNodes(value: Any?): Health? {
        val map = value as? Map<*, *> ?: return null
        val dead = HashSet<String>()
        val delays = HashMap<String, Long>()
        for ((key, item) in map) {
            val name = key as? String ?: continue
            if (name.isEmpty() || name.length > 200) continue
            val entry = item as? Map<*, *> ?: continue
            val alive = entry["alive"] as? Boolean ?: continue
            if (!alive) dead += name else delays[name] = ((entry["delay"] as? Number)?.toLong() ?: 0L).coerceAtLeast(0L)
        }
        return Health(dead, delays)
    }

    /** The `dead` list of the event; null when the event has none (then the route is fetched, or an older engine says nothing). */
    fun parseDead(value: Any?): Set<String>? {
        val list = value as? List<*> ?: return null
        return list.filterIsInstance<String>().filter { it.isNotEmpty() && it.length <= 200 }.toSet()
    }

    /** Counts for the screen: nodes that work and nodes that do not (the engine's last round). */
    data class Counts(val working: Int, val dead: Int)

    fun counts(value: Any?): Counts? {
        val map = value as? Map<*, *> ?: return null
        var working = 0
        var dead = 0
        for (item in map.values) {
            when ((item as? Map<*, *>)?.get("alive")) {
                true -> working++
                false -> dead++
            }
        }
        return Counts(working, dead)
    }

    /** What the app remembers for a select group it switched: the person's pick and the replacement the app set. */
    data class Pick(val original: String, val replacement: String)

    /** One switch to make: `PUT /proxies/<group>` to [to]; [back] is true for a return to the person's pick. */
    data class Switch(val group: String, val from: String, val to: String, val back: Boolean = false)

    class Plan(val switches: List<Switch>, val picks: Map<String, Pick>)

    /**
     * Whether the node [name] works now: a group (a member that is itself a group) works when its own current node works, resolved down the chain;
     * a cycle, a group without a current node and the special outbounds do not count as working.
     */
    fun alive(name: String, byName: Map<String, MihomoApi.Group>, health: Health, seen: Set<String> = emptySet()): Boolean {
        if (isSpecial(name)) return false
        val group = byName[name] ?: return name !in health.dead
        if (name in seen) return false
        val now = group.now ?: return false
        return alive(now, byName, health, seen + name)
    }

    /** The delay used to rank a member: its own, or for a group the delay of the node it reaches; unknown ranks last. */
    private fun delayOf(name: String, byName: Map<String, MihomoApi.Group>, health: Health, seen: Set<String> = emptySet()): Long {
        val group = byName[name] ?: return health.delays[name]?.takeIf { it > 0 } ?: Long.MAX_VALUE
        if (name in seen) return Long.MAX_VALUE
        return group.now?.let { delayOf(it, byName, health, seen + name) } ?: Long.MAX_VALUE
    }

    /** The replacement for a select [group]: the alive member with the lowest delay (the first of equals), never [skip] or a special outbound; null without one. */
    fun replacement(group: MihomoApi.Group, byName: Map<String, MihomoApi.Group>, health: Health, skip: String? = null): String? =
        group.proxies.map { it.name }
            .filter { it != group.name && it != skip && !isSpecial(it) && alive(it, byName, health, setOf(group.name)) }
            .minByOrNull { delayOf(it, byName, health, setOf(group.name)) }

    /**
     * The switches for the running core's select groups, and the picks to remember afterwards ([picks] are the ones remembered now). Without [health] (an
     * older engine) nothing changes. Rules per Selector group, with `now` as the core says it:
     * - `now` is DIRECT, REJECT, REJECT-DROP or PASS: left alone (a remembered pick is forgotten: the person chose);
     * - a pick is remembered and `now` is neither its original nor its replacement: the person chose by hand, the pick is forgotten, then `now` is judged as usual;
     * - `now` is the replacement and the original works again: switch back, forget the pick;
     * - `now` is the replacement and it is dead: another replacement (the original stays remembered);
     * - `now` is the original again (a person's pick): forget;
     * - `now` is dead: switch to the best alive member and remember the old one; no alive member: left alone.
     */
    fun plan(groups: List<MihomoApi.Group>, health: Health?, picks: Map<String, Pick>): Plan {
        if (health == null) return Plan(emptyList(), picks)
        val byName = groups.associateBy { it.name }
        val out = ArrayList<Switch>()
        val next = LinkedHashMap<String, Pick>()
        for (group in groups) {
            val pick = picks[group.name]
            if (!group.selectable) { if (pick != null) next[group.name] = pick; continue }
            val now = group.now
            if (now == null || isSpecial(now)) continue
            var current: Pick? = pick
            if (current != null && now != current.original && now != current.replacement) current = null
            if (current != null && now == current.original) current = null
            if (current != null && now == current.replacement && current.original in group.proxies.map { it.name } && alive(current.original, byName, health, setOf(group.name))) {
                out += Switch(group.name, now, current.original, back = true)
                continue
            }
            if (alive(now, byName, health, setOf(group.name))) {
                if (current != null) next[group.name] = current
                continue
            }
            val to = replacement(group, byName, health, skip = now)
            if (to == null) {
                if (current != null) next[group.name] = current
                continue
            }
            out += Switch(group.name, now, to)
            next[group.name] = Pick(current?.original ?: now, to)
        }
        return Plan(out, next)
    }

    /** The url-test and fallback groups whose pin (`fixed`) is a dead node and is not replaced by a new choice: their pin is dropped, so mihomo chooses again. */
    fun deadPins(groups: List<MihomoApi.Group>, health: Health?, newChoices: Map<String, String>): List<String> {
        if (health == null) return emptyList()
        return groups.filter { it.type in EngineNodes.CONTROLLER_TYPES && it.fixed != null && it.fixed in health.dead && newChoices[it.name] == null }.map { it.name }
    }

    // ---- What the phone keeps (VpnStore), per profile content ----

    /** The remembered picks as a small JSON text: `{ "profile": "<key>", "picks": { group: [original, replacement] } }`. */
    fun encodePicks(profileKey: String, picks: Map<String, Pick>): String =
        Json.write(mapOf("profile" to profileKey, "picks" to picks.mapValues { listOf(it.value.original, it.value.replacement) }))

    /** The picks saved for [profileKey]; empty for another profile, no text or a text that does not parse. */
    fun decodePicks(text: String?, profileKey: String): Map<String, Pick> {
        val root = (try { Json.parse(text ?: return emptyMap()) } catch (e: JsonException) { null }) as? Map<*, *> ?: return emptyMap()
        if (root["profile"] != profileKey) return emptyMap()
        val out = LinkedHashMap<String, Pick>()
        for ((key, item) in root["picks"] as? Map<*, *> ?: return emptyMap()) {
            val list = item as? List<*> ?: continue
            val a = list.getOrNull(0) as? String ?: continue
            val b = list.getOrNull(1) as? String ?: continue
            if (key is String && a.isNotEmpty() && b.isNotEmpty() && out.size < 200) out[key] = Pick(a, b)
        }
        return out
    }

    /** The key of a profile's content: its length and hash; the picks of one profile mean nothing for another. */
    fun profileKey(profile: String?): String = if (profile == null) "" else "${profile.length}-${Integer.toHexString(profile.hashCode())}"

    /** The last switch the app made, for the screen: "GPT: switched from A to B (A not reachable from the engine)" or the return. */
    data class LastSwitch(val switch: Switch, val atMs: Long)
}
