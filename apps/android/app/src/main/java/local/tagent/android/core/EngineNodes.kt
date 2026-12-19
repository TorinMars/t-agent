package local.tagent.android.core

// The node tests of the main engine ("Node tests" in docs/design/vpn-engine-core.md): the engine runs a twin of this phone's core, tests the url-test and
// fallback groups with real requests and tells the phone what mihomo chose (the event `vpn-nodes`, `GET /api/android-app/vpn-nodes`). The phone pins
// that choice in its own core (`PUT /proxies/<group>`, which mihomo allows for both types and drops by itself when the pinned node fails its test) and
// turns its own periodic checks off for the run (VpnConfig's `engineTests`). The pure decisions are here; the calls are in EngineNodesRunner.kt.
// No android.* import: covered by EngineNodesTest.

object EngineNodes {
    /** The engine's tests count as current this long after it last tested (said by a poll's answer, an event or a fetch). */
    const val STALE_MS = 30L * 60 * 1000
    /** At most one test round of the phone's own core this often, and only at a wake-up the phone has anyway. */
    const val OWN_ROUND_GAP_MS = 30L * 60 * 1000

    /**
     * The interval the phone's config gives a url-test or fallback group (and a provider's health check) while the engine tests: a ticker that never fires
     * in practice. mihomo has no "off" for a group that lists proxies: its parser turns 0 into 300 s (adapter/outboundgroup/parser.go, v1.19.34). The
     * check after failed dials (`max-failed-times`, GroupBase.onDialFailed) and the one check when the core starts do not depend on it.
     */
    const val NO_PERIODIC_CHECK_S = 31_536_000

    /** The group types of the profile whose periodic check the engine replaces, and the same types as the controller names them. */
    val PROFILE_TYPES = setOf("url-test", "fallback")
    val CONTROLLER_TYPES = setOf("URLTest", "Fallback")

    /** The answer of `GET /api/android-app/vpn-nodes`. */
    data class Choices(
        val enabled: Boolean, val testing: Boolean, val groups: Map<String, String>, val testedAgoS: Long?,
        /** The engine's view of every node (`nodes`); null from an older engine, which has none. */
        val health: SelectFailover.Health? = null,
        val counts: SelectFailover.Counts? = null,
    )

    /** The part of a poll's answer for a phone whose VPN is on: `vpn: { testing, tested_ago_s }`. */
    data class PollInfo(val testing: Boolean, val testedAgoS: Long?)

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
        return Choices(enabled, testing, groupsOf(map["groups"]), whole(map["tested_ago_s"]), SelectFailover.parseNodes(map["nodes"]), SelectFailover.counts(map["nodes"]))
    }

    fun parsePollInfo(value: Any?): PollInfo? {
        val map = value as? Map<*, *> ?: return null
        val testing = map["testing"] as? Boolean ?: return null
        return PollInfo(testing, whole(map["tested_ago_s"]))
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
        answer != null -> answer.enabled && answer.testing
        answered -> false // an answer that is not the route's (404 of an older engine, an error)
        else -> fresh(freshMs, nowMs)
    }

    /**
     * Whether the phone runs one test round of its own core now, at a wake-up it has anyway (a poll ending, the screen turning on): only in a run that uses
     * the engine, when the engine was quiet for [STALE_MS] (the run's start counts as current, since the engine answered then), and at most every
     * [OWN_ROUND_GAP_MS]. No timer of its own.
     */
    fun ownRoundDue(engineRun: Boolean, freshMs: Long?, runStartMs: Long, lastOwnMs: Long?, nowMs: Long): Boolean {
        if (!engineRun) return false
        val since = maxOf(freshMs ?: Long.MIN_VALUE, runStartMs)
        if (nowMs - since < STALE_MS) return false
        return lastOwnMs == null || nowMs - lastOwnMs >= OWN_ROUND_GAP_MS
    }

    /** The pins to send to the running core: the engine's choice for each url-test or fallback group the core has, when it names one of its members. */
    fun pins(choices: Map<String, String>, groups: List<MihomoApi.Group>): List<Pair<String, String>> =
        groups.filter { it.type in CONTROLLER_TYPES }.mapNotNull { group ->
            val proxy = choices[group.name] ?: return@mapNotNull null
            if (group.proxies.none { it.name == proxy }) null else group.name to proxy
        }

    /** The groups whose pin is dropped at a start where the phone tests itself: `profile.store-selected` keeps a pin of an earlier run in the core's cache. */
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
        /** "This phone tests nodes itself: the engine has not answered for 30 min". */
        STALE,

        /** "The engine's choice is a starting point: this phone's core still switches by itself when the chosen node fails for it." */
        STARTING_POINT,

        /** "This phone tests nodes itself: the switch is off". */
        SWITCH_OFF,

        /** "This phone tests nodes itself: the engine could not be asked when the VPN started". */
        NOT_ASKED,
    }

    /** What this phone does itself now, while the VPN is on; null while it is off. */
    fun phoneLine(vpnOn: Boolean, engineRun: Boolean, freshMs: Long?, runStartMs: Long, enabled: Boolean, nowMs: Long): PhoneLine? = when {
        !vpnOn -> null
        engineRun && nowMs - maxOf(freshMs ?: Long.MIN_VALUE, runStartMs) >= STALE_MS -> PhoneLine.STALE
        engineRun -> PhoneLine.STARTING_POINT
        !enabled -> PhoneLine.SWITCH_OFF
        else -> PhoneLine.NOT_ASKED
    }

    /**
     * The rewrite of the profile for a run that uses the engine's tests ([VpnConfig.Options.engineTests]): each url-test and fallback group gets
     * [NO_PERIODIC_CHECK_S] where mihomo would check periodically (it lists proxies, so 0 or no interval means 300 s; or it sets an interval of its own), and
     * so does the health check of each proxy provider that is on, except one a load-balance group uses (the phone keeps testing load-balance groups,
     * which cannot be pinned). Everything else stays.
     */
    @Suppress("UNCHECKED_CAST")
    fun turnOffPeriodicChecks(root: MutableMap<Any?, Any?>) {
        val groups = root["proxy-groups"] as? List<*> ?: emptyList<Any?>()
        val loadBalanced = HashSet<String>()
        for (item in groups) {
            val group = item as? MutableMap<Any?, Any?> ?: continue
            if (group["type"] == "load-balance") (group["use"] as? List<*>)?.filterIsInstance<String>()?.let { loadBalanced += it }
        }
        for (item in groups) {
            val group = item as? MutableMap<Any?, Any?> ?: continue
            if (group["type"] !in PROFILE_TYPES) continue
            val listsProxies = (group["proxies"] as? List<*>)?.isNotEmpty() == true
            val own = number(group["interval"])
            if (listsProxies || (own != null && own > 0)) group["interval"] = NO_PERIODIC_CHECK_S
        }
        val providers = root["proxy-providers"] as? Map<*, *> ?: return
        for ((name, item) in providers) {
            if (name in loadBalanced) continue
            val check = (item as? Map<*, *>)?.get("health-check") as? MutableMap<Any?, Any?> ?: continue
            val on = check["enable"] == true || check["enable"] == "true"
            if (on) check["interval"] = NO_PERIODIC_CHECK_S
        }
    }

    private fun number(value: Any?): Long? = when (value) {
        is Number -> value.toLong()
        is String -> value.trim().toLongOrNull()
        else -> null
    }
}
