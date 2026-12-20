package local.tagent.android.core

// The node tests of the main engine ("Node tests" in docs/design/vpn-engine-core.md): the engine runs a twin of this phone's core, tests the url-test and
// fallback groups with real requests and tells the phone what mihomo chose (the event `vpn-nodes`, `GET /api/android-app/vpn-nodes`). In a run that uses
// the engine, VpnConfig (`engineTests`) turns every url-test and fallback group into a plain select group, so the phone's core tests nothing and switches
// nothing for them; the phone sets each one to the engine's choice (`PUT /proxies/<group>`). The pure decisions are here; the calls are in EngineNodesRunner.kt.
// No android.* import: covered by EngineNodesTest.

object EngineNodes {
    /** The engine's tests count as current this long after it last tested (said by a poll's answer, an event or a fetch). */
    const val STALE_MS = EngineMode.FRESH_MS

    /**
     * The interval the phone's config gives a provider's health check while the engine tests: a ticker that never fires in practice (mihomo has no "off"
     * for a check that is on). The groups need none: they are select groups in such a run.
     */
    const val NO_PERIODIC_CHECK_S = 31_536_000

    /** A start asks the engine to test now ("test now") instead of just reading its result when the result the phone knows is older than this. */
    const val TEST_NOW_START_MS = 2L * 60 * 1000
    /** The time a start gives the call "test now", and the rest of its 5 s for the plain read that follows when it did not answer in time. */
    const val START_TEST_NOW_MS = 3500
    const val START_READ_MS = 1500

    /** Whether a start of the VPN asks the engine to test now: the result the phone knows ([freshMs], the phone's clock) is older than [TEST_NOW_START_MS] or unknown. */
    fun startUsesTestNow(freshMs: Long?, nowMs: Long): Boolean = freshMs == null || nowMs - freshMs > TEST_NOW_START_MS

    /** What the "Test now" row of the VPN screen says. */
    enum class TestNow { IDLE, RUNNING, SLOW, FAILED }

    /** The group types of the profile whose periodic check the engine replaces, and the same types as the controller names them. */
    val PROFILE_TYPES = setOf("url-test", "fallback")
    val CONTROLLER_TYPES = setOf("URLTest", "Fallback")

    /** The answer of `GET /api/android-app/vpn-nodes`. */
    data class Choices(
        val enabled: Boolean, val testing: Boolean, val groups: Map<String, String>, val testedAgoS: Long?,
        /** The engine's view of every node (`nodes`); null from an older engine, which has none. */
        val health: SelectFailover.Health? = null,
        val counts: SelectFailover.Counts? = null,
        /** `twin_started_s` and `round_s` of the answer (null from an older engine): how long ago the twin started, and the engine's round interval. */
        val twinStartedS: Long? = null,
        val roundS: Long? = null,
        /** `profile_quiet_s`: seconds since the engine's first quiet change of the profile that the phone has not taken (null: none, or an older engine). */
        val profileQuietS: Long? = null,
    )

    /** The part of a poll's answer for a phone whose VPN is on: `vpn: { testing, tested_ago_s, round_s, twin_started_s }`. */
    data class PollInfo(val testing: Boolean, val testedAgoS: Long?, val twinStartedS: Long? = null, val roundS: Long? = null, val profileQuietS: Long? = null)

    private fun whole(value: Any?): Long? = (value as? Number)?.toDouble()?.takeIf { it >= 0 && it == Math.floor(it) && it < 1e15 }?.toLong()

    /** The groups of an answer or an event: names of at most 200 characters, at most 200 groups; anything else is left out. */
    fun groupsOf(value: Any?): Map<String, String> {
        val map = value as? Map<*, *> ?: return emptyMap()
        val out = LinkedHashMap<String, String>()
        for ((key, item) in map) {
            if (out.size >= 200) break
            val group = key as? String ?: continue
            val proxy = item as? String ?: continue
            if (group.isEmpty() || group.length > 200 || proxy.isEmpty() || proxy.length > 200) continue
            out[group] = proxy
        }
        return out
    }

    fun parseChoices(body: String?): Choices? {
        val map = (try { Json.parse(body ?: return null) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val enabled = map["enabled"] as? Boolean ?: return null
        val testing = map["testing"] as? Boolean ?: return null
        return Choices(enabled, testing, groupsOf(map["groups"]), whole(map["tested_ago_s"]), SelectFailover.parseNodes(map["nodes"]), SelectFailover.counts(map["nodes"]), whole(map["twin_started_s"]), whole(map["round_s"]), whole(map["profile_quiet_s"]))
    }

    fun parsePollInfo(value: Any?): PollInfo? {
        val map = value as? Map<*, *> ?: return null
        val testing = map["testing"] as? Boolean ?: return null
        return PollInfo(testing, whole(map["tested_ago_s"]), whole(map["twin_started_s"]), whole(map["round_s"]), whole(map["profile_quiet_s"]))
    }

    /** When the engine last tested, on the phone's clock (from the engine's "how long ago", so the two clocks need not agree); null when it does not test. */
    fun testedAt(testing: Boolean, testedAgoS: Long?, nowMs: Long): Long? = if (testing && testedAgoS != null) nowMs - testedAgoS * 1000 else null

    /** Whether the engine's tests are current at [nowMs]: it tested less than [STALE_MS] ago. */
    fun fresh(freshMs: Long?, nowMs: Long): Boolean = freshMs != null && nowMs - freshMs < STALE_MS

    /**
     * Whether a VPN start uses the engine's tests (and turns the phone's periodic checks off): the live connection runs (without it the engine never hears
     * that the VPN is on, so its twin would not run), and the engine says it tests ([answer] of the fetch at the start), or, when it could not be asked,
     * its tests were current a moment ago ([freshMs]). An engine without the route (older) or with the switch off: the phone tests itself, as before.
     */
    fun useEngine(liveConnection: Boolean, answer: Choices?, answered: Boolean, freshMs: Long?, nowMs: Long): Boolean = when {
        !liveConnection -> false
        answer != null -> answer.enabled && answer.testing && (answer.testedAgoS == null || answer.testedAgoS * 1000 < STALE_MS) // a result older than 5 min is no result
        answered -> false // an answer that is not the route's (404 of an older engine, an error)
        else -> fresh(freshMs, nowMs)
    }

    /**
     * The node each engine-chosen select group is set to: the engine's choice when it is a member; for a group the engine named no choice for, the first member
     * that works (not DIRECT and the like, not dead by [health]; a nested group counts by its own current node), else the first member. A choice that is dead by
     * [health] (the nodes bad for this phone are counted there, [DialFailures.effective]) is replaced by the working member with the lowest delay. A group already on that
     * node gets no call. [engineGroups] are the groups [convertGroups] made select groups in this run.
     */
    fun pins(choices: Map<String, String>, groups: List<MihomoApi.Group>, engineGroups: Set<String>, health: SelectFailover.Health?): List<Pair<String, String>> {
        val byName = groups.associateBy { it.name }
        return groups.filter { it.name in engineGroups && it.selectable }.mapNotNull { group ->
            val named = choices[group.name]?.takeIf { name -> group.proxies.any { it.name == name } }
            val chosen = named?.takeIf { health == null || SelectFailover.alive(it, byName, health, setOf(group.name)) }
            val proxy = chosen ?: when {
                // The engine's choice is dead for this phone (it is in the phone's bad list, or dead by [health]): the best other node that works.
                named != null && health != null -> SelectFailover.replacement(group, byName, health, skip = named)
                health == null -> group.proxies.firstOrNull { !SelectFailover.isSpecial(it.name) }?.name
                else -> group.proxies.map { it.name }.firstOrNull { !SelectFailover.isSpecial(it) && SelectFailover.alive(it, byName, health, setOf(group.name)) } ?: group.proxies.firstOrNull()?.name
            }
            if (proxy == null || proxy == group.now) null else group.name to proxy
        }
    }

    /** The groups whose pin is dropped at a start where the phone tests itself: `profile.store-selected` keeps a choice of an earlier run in the core's cache. */
    fun unpins(groups: List<MihomoApi.Group>): List<String> = groups.filter { it.type in CONTROLLER_TYPES }.map { it.name }

    /** The engine's choice for the screen: the first group and its node, and how many other groups it chose for (shown "Auto → HK 01 + 2 more"). */
    data class Choice(val group: String, val proxy: String, val more: Int)

    /** The choice of the first group, with the count of the others; null without groups. */
    fun choice(groups: Map<String, String>): Choice? {
        val first = groups.entries.firstOrNull() ?: return null
        return Choice(first.key, first.value, groups.size - 1)
    }

    /** How long ago, for the words "just now", "2 min ago", "3 h ago": [AgoUnit.NOW] under a minute, then whole minutes, then whole hours. */
    enum class AgoUnit { NOW, MINUTES, HOURS }

    data class Ago(val unit: AgoUnit, val count: Long)

    fun ago(ms: Long): Ago {
        val minutes = ms.coerceAtLeast(0L) / 60_000
        return when {
            minutes < 1 -> Ago(AgoUnit.NOW, 0)
            minutes < 60 -> Ago(AgoUnit.MINUTES, minutes)
            else -> Ago(AgoUnit.HOURS, minutes / 60)
        }
    }

    // ---- The VPN screen's section "Main engine" (GET /api/android-app/vpn-engine-core) ----

    /** The engine's status: the switch, its system, its copy of mihomo (`coreState`: unsupported, missing, downloading, ready, failed), its twin, its tests. */
    data class Status(
        val enabled: Boolean,
        val supported: Boolean,
        val coreState: String,
        val coreVersion: String?,
        val percent: Long?,
        val coreError: String?,
        val twin: String,
        val error: String?,
        val testedAgoS: Long?,
        val groups: Map<String, String>,
        /** The engine's computer runs a proxy of its own (`host_proxy.detected`: a TUN route, system proxy settings or a proxy program; best effort). */
        val hostProxy: Boolean = false,
    )

    fun parseStatus(body: String?): Status? {
        val map = (try { Json.parse(body ?: return null) } catch (e: JsonException) { null }) as? Map<*, *> ?: return null
        val enabled = map["enabled"] as? Boolean ?: return null
        val core = map["core"] as? Map<*, *> ?: return null
        val nodes = map["nodes"] as? Map<*, *>
        fun line(value: Any?): String? = (value as? String)?.replace(Regex("\\s+"), " ")?.trim()?.take(200)?.takeIf { it.isNotEmpty() }
        return Status(
            enabled = enabled,
            supported = map["supported"] as? Boolean ?: false,
            coreState = core["state"] as? String ?: "missing",
            coreVersion = (core["version"] as? String)?.takeIf { Regex("^[0-9]{1,4}(\\.[0-9]{1,4}){2}$").matches(it) },
            percent = whole(core["percent"]),
            coreError = line(core["error"]),
            twin = map["twin"] as? String ?: "off",
            error = line(map["error"]),
            testedAgoS = whole(nodes?.get("tested_ago_s")),
            groups = groupsOf(nodes?.get("groups")),
            hostProxy = (map["host_proxy"] as? Map<*, *>)?.get("detected") == true,
        )
    }

    /** What the line of the engine's core says; the Android side has the words ("Ready, mihomo v1.19.34", "Downloading 40%", "Failed: ..."). */
    enum class CoreState { UNSUPPORTED, OFF, DOWNLOADING, FAILED, READY, READY_RUNNING, NOT_DOWNLOADED }

    /** [detail]: the percent of DOWNLOADING, the engine's error of FAILED (null: the download did not work), the mihomo version of READY ("?" when unknown). */
    data class CoreLine(val state: CoreState, val detail: String? = null)

    fun coreLine(status: Status): CoreLine = when {
        !status.supported -> CoreLine(CoreState.UNSUPPORTED)
        !status.enabled -> CoreLine(CoreState.OFF)
        status.coreState == "downloading" -> CoreLine(CoreState.DOWNLOADING, "${status.percent ?: 0}")
        status.coreState == "failed" -> CoreLine(CoreState.FAILED, status.coreError)
        status.coreState == "ready" && status.twin == "off" && status.error != null -> CoreLine(CoreState.FAILED, status.error)
        status.coreState == "ready" -> CoreLine(if (status.twin == "running") CoreState.READY_RUNNING else CoreState.READY, status.coreVersion ?: "?")
        else -> CoreLine(CoreState.NOT_DOWNLOADED)
    }

    /** The engine's last test ("Nodes tested 2 min ago by T01: Auto → HK 01 + 2 more"): how long ago (ms) and its choice; null before its first test. */
    data class Tested(val agoMs: Long, val choice: Choice)

    fun tested(testedAgoS: Long?, groups: Map<String, String>): Tested? {
        val ago = testedAgoS ?: return null
        return Tested(ago * 1000, choice(groups) ?: return null)
    }

    /** Whether to say that the engine's computer runs its own proxy, so its node tests may not be accurate. */
    fun hostProxy(status: Status): Boolean = status.hostProxy && status.enabled && status.supported

    /** What this phone does itself while the VPN is on; the Android side has the words. */
    enum class PhoneLine {
        /** "The engine chooses the node of each automatic group of this phone; the phone does not test them." */
        STARTING_POINT,

        /** "This phone tests nodes itself: \"Let the engine choose nodes\" is off". */
        CHOICE_OFF,

        /** "This phone tests nodes itself: the switch is off" (the engine's switch). */
        SWITCH_OFF,

        /** "This phone tests nodes itself: the engine could not be asked when the VPN started". */
        NOT_ASKED,
    }

    /** What this phone does itself now, while the VPN is on; null while it is off. [chooses] is the person's switch ([VpnStore.engineChooses]). */
    fun phoneLine(vpnOn: Boolean, engineRun: Boolean, chooses: Boolean, enabled: Boolean): PhoneLine? = when {
        !vpnOn -> null
        engineRun -> PhoneLine.STARTING_POINT
        !chooses -> PhoneLine.CHOICE_OFF
        !enabled -> PhoneLine.SWITCH_OFF
        else -> PhoneLine.NOT_ASKED
    }

    /**
     * The rewrite of the profile for a run that uses the engine's tests ([VpnConfig.Options.engineTests]): each url-test and fallback group becomes a plain
     * `select` group with the same members (`proxies`, `use`, `filter` stay; `url`, `interval`, `tolerance`, `lazy`, `timeout`, `max-failed-times` and
     * `expected-status` go), so the phone's core does no delay test and no automatic switching for them. The health check of each proxy provider that is on gets
     * [NO_PERIODIC_CHECK_S], except one a load-balance group uses (the phone keeps testing load-balance groups, which the engine does not choose for). Returns
     * the names of the groups that were turned into select groups, in the profile's order.
     */
    @Suppress("UNCHECKED_CAST")
    fun convertGroups(root: MutableMap<Any?, Any?>): List<String> {
        val groups = root["proxy-groups"] as? List<*> ?: emptyList<Any?>()
        val loadBalanced = HashSet<String>()
        for (item in groups) {
            val group = item as? MutableMap<Any?, Any?> ?: continue
            if (group["type"] == "load-balance") (group["use"] as? List<*>)?.filterIsInstance<String>()?.let { loadBalanced += it }
        }
        val converted = ArrayList<String>()
        for (item in groups) {
            val group = item as? MutableMap<Any?, Any?> ?: continue
            if (group["type"] !in PROFILE_TYPES) continue
            group["type"] = "select"
            for (key in GROUP_TEST_KEYS) group.remove(key)
            (group["name"] as? String)?.let { converted += it }
        }
        val providers = root["proxy-providers"] as? Map<*, *> ?: return converted
        for ((name, item) in providers) {
            if (name in loadBalanced) continue
            val check = (item as? Map<*, *>)?.get("health-check") as? MutableMap<Any?, Any?> ?: continue
            val on = check["enable"] == true || check["enable"] == "true"
            if (on) check["interval"] = NO_PERIODIC_CHECK_S
        }
        return converted
    }

    /** The keys of a url-test or fallback group that only matter for its tests and switching. */
    private val GROUP_TEST_KEYS = listOf("url", "interval", "tolerance", "lazy", "timeout", "max-failed-times", "expected-status")
}
