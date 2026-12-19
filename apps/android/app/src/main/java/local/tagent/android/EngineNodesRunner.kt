package local.tagent.android

import android.content.Context
import android.webkit.CookieManager
import local.tagent.android.core.EngineEvent
import local.tagent.android.core.EngineNodes
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.SelectFailover

/**
 * The phone's side of the main engine's node tests ("Node tests" in docs/design/vpn-engine-core.md); the decisions are in core/EngineNodes.kt.
 * - At a start of the core ([decideAtStart], on the VPN service's thread): asks the engine (`GET /api/android-app/vpn-nodes`, 5 s) whether it tests; the
 *   answer decides whether the config turns the phone's periodic checks off. After the core answers ([afterStart]): the engine's choice is pinned, or,
 *   in a run where the phone tests itself, the pins an earlier run left in the core's cache are dropped.
 * - The event `vpn-nodes` ([onEvent]): the new choice (its data, or the route when it did not fit) is pinned in the running core, no restart.
 * - A poll's answer ([pollInfo]) says whether the engine's tests are current, without waking the phone for it.
 * - A wake-up the phone has anyway ([wake]: a poll ending, the screen turning on): when the engine was quiet for 30 minutes, one test round of the
 *   phone's own core (at most every 30 minutes); when the engine is current again after that, its choice is fetched and pinned again.
 * Everything that calls the core or the engine runs on Live.background or the caller's thread; nothing runs on a timer.
 */
object EngineNodesRunner {
    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
    @Volatile private var ownRunning = false
    @Volatile private var refetching = false
    @Volatile private var watching = false

    /** The screen turning on is a wake-up too (the broadcast PowerCounters already receives); registered once per process. */
    fun watchScreen(context: Context) {
        if (watching) return
        watching = true
        val app = context.applicationContext
        PowerCounters.init(app)
        PowerCounters.onScreenOn { try { wake(app); EngineFilesRunner.wake(app) } catch (e: RuntimeException) { /* the VPN goes on */ } }
    }

    class Decision(val use: Boolean, val choices: Map<String, String>, val health: SelectFailover.Health? = null)

    fun engineBase(context: Context): String? {
        val engines = EngineStore(PrefsStore(context.applicationContext))
        return engines.notifyBase ?: VpnStore(context).base ?: engines.engine?.primaryUrl
    }

    fun cookieOf(base: String): String? = try { CookieManager.getInstance().getCookie(base) } catch (e: Exception) { null }

    /** `GET /api/android-app/vpn-nodes`: the parsed answer, and whether the engine answered at all. Blocking. */
    private fun fetch(context: Context, base: String, timeoutMs: Int): Pair<EngineNodes.Choices?, Boolean> {
        val answer = HttpCall("GET", base.trimEnd('/') + "/api/android-app/vpn-nodes", cookieOf(base), userAgent(), readTimeoutMs = timeoutMs, maxBytes = 64 * 1024).execute()
        MainEngineFlag.note(context, answer)
        val choices = if (answer?.status == 200) EngineNodes.parseChoices(answer.body) else null
        // An engine that tests counts as current from its answer (its twin may not have tested yet: it starts when the phone's VPN does).
        if (choices != null) noteCounts(choices)
        if (choices != null) VpnRuntime.engineFreshMs = if (choices.testing) EngineNodes.testedAt(true, choices.testedAgoS, System.currentTimeMillis()) ?: System.currentTimeMillis() else null
        return choices to (answer != null)
    }

    /** Whether this start uses the engine's tests. Blocking (at most about 5 s): call it on the VPN service's thread before the config is written. */
    fun decideAtStart(context: Context): Decision {
        val engines = EngineStore(PrefsStore(context.applicationContext))
        val live = NotifyPolicy.shouldRun(engines.engine != null, engines.notificationsEnabled, engines.notifyNeedsSignIn)
        val base = engineBase(context)
        if (!live || base == null) return Decision(false, emptyMap())
        val (choices, answered) = try { fetch(context, base, 5000) } catch (e: RuntimeException) { null to false }
        val use = EngineNodes.useEngine(live, choices, answered, VpnRuntime.engineFreshMs, System.currentTimeMillis())
        return Decision(use, if (use) choices?.groups ?: VpnRuntime.engineChoices else emptyMap(), if (use) choices?.health else null)
    }

    /** After the core answered: the engine's choice pinned, or the pins of an earlier run dropped. On the VPN service's thread. */
    fun afterStart(context: Context, decision: Decision) {
        VpnRuntime.engineTests = decision.use
        VpnRuntime.ownRoundMs = null
        VpnRuntime.ownSinceEngine = false
        val groups = groups() ?: return
        if (decision.use) {
            if (decision.choices.isNotEmpty()) pin(decision.choices, groups)
            watch(context.applicationContext, decision.health, decision.choices)
        } else {
            for (name in EngineNodes.unpins(groups)) VpnController.call("DELETE", MihomoApi.selectPath(name))
            VpnRuntime.engineChoices = emptyMap()
            VpnRuntime.engineChoicesMs = null
        }
    }

    private fun groups(): List<MihomoApi.Group>? =
        VpnController.get(MihomoApi.proxiesPath(), 8000)?.takeIf { it.status == 200 }?.let { MihomoApi.parseGroups(it.body) }

    private fun noteCounts(choices: EngineNodes.Choices) {
        val counts = choices.counts ?: return
        VpnRuntime.engineNodeCounts = counts
        VpnRuntime.engineNodeCountsMs = EngineNodes.testedAt(true, choices.testedAgoS, System.currentTimeMillis()) ?: System.currentTimeMillis()
        VpnRuntime.notifyChanged()
    }

    /**
     * The engine's view of the nodes applied to the running core (blocking; null [health] is an older engine: nothing happens):
     * - a url-test or fallback group pinned to a node that is dead and has no new choice is unpinned, so mihomo chooses again;
     * - a select group whose current node is dead is switched to the alive member with the lowest delay, and a group switched earlier goes back to the
     *   person's pick when that works again ([SelectFailover.plan]).
     */
    @Synchronized private fun watch(app: Context, health: SelectFailover.Health?, choices: Map<String, String>) {
        if (health == null) return
        val groups = groups() ?: return
        for (name in SelectFailover.deadPins(groups, health, choices)) VpnController.call("DELETE", MihomoApi.selectPath(name))
        val current = if (SelectFailover.deadPins(groups, health, choices).isEmpty()) groups else groups() ?: return
        val store = VpnStore(app)
        val before = store.selectPicks
        val plan = SelectFailover.plan(current, health, before)
        val picks = LinkedHashMap(plan.picks)
        var changed = false
        for (switch in plan.switches) {
            val answer = VpnController.call("PUT", MihomoApi.selectPath(switch.group), MihomoApi.selectBody(switch.to))
            if (answer != null && answer.status in 200..299) {
                changed = true
                PowerCounters.selectSwitched()
                VpnRuntime.lastSelectSwitch = SelectFailover.LastSwitch(switch, System.currentTimeMillis())
            } else {
                // Not switched: the group stays as it was, so its remembered pick does too.
                before[switch.group]?.let { picks[switch.group] = it } ?: picks.remove(switch.group)
            }
        }
        if (picks != before) store.selectPicks = picks
        if (changed) VpnRuntime.notifyChanged()
    }

    /** Pins [choices] in the running core (blocking): only the url-test and fallback groups it has, each to a member of its own. */
    private fun pin(choices: Map<String, String>, groups: List<MihomoApi.Group>) {
        val pins = EngineNodes.pins(choices, groups)
        var done = 0
        for ((group, proxy) in pins) {
            val answer = VpnController.call("PUT", MihomoApi.selectPath(group), MihomoApi.selectBody(proxy))
            if (answer != null && answer.status in 200..299) done++
        }
        if (done > 0) {
            VpnRuntime.engineChoices = choices
            VpnRuntime.engineChoicesMs = System.currentTimeMillis()
            VpnRuntime.ownSinceEngine = false
            PowerCounters.nodesApplied()
            VpnRuntime.notifyChanged()
        }
    }

    /** The event `vpn-nodes`: the choice is current now; pinned at once when the VPN runs with the engine's tests. */
    fun onEvent(context: Context, base: String, event: EngineEvent) {
        val app = context.applicationContext
        VpnRuntime.engineFreshMs = System.currentTimeMillis()
        if (VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        val data = EngineNodes.groupsOf(event.data["groups"])
        val dead = SelectFailover.parseDead(event.data["dead"])
        Live.background {
            // The route also has the delays the choice of a replacement needs, so it is fetched for every event (the event itself only has the names).
            val route = if (data.isNotEmpty() && dead == null) null else try { fetch(app, base, 15_000).first } catch (e: RuntimeException) { null }
            val choices = if (data.isNotEmpty()) data else route?.groups ?: emptyMap()
            val groups = groups()
            if (choices.isNotEmpty() && groups != null) pin(choices, groups)
            val health = route?.health ?: dead?.let { SelectFailover.Health(it, emptyMap()) }
            watch(app, health, choices)
        }
    }

    /** A poll's answer for a phone whose VPN is on: when the engine last tested (its tests stop being current 30 minutes after). */
    fun pollInfo(info: EngineNodes.PollInfo) {
        VpnRuntime.engineFreshMs = EngineNodes.testedAt(info.testing, info.testedAgoS, System.currentTimeMillis())
    }

    /** A wake-up the phone has anyway: the phone's own test round when the engine was quiet, or the engine's choice again once it is back. */
    fun wake(context: Context) {
        if (VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        val now = System.currentTimeMillis()
        val app = context.applicationContext
        if (EngineNodes.ownRoundDue(true, VpnRuntime.engineFreshMs, VpnRuntime.startedMs, VpnRuntime.ownRoundMs, now)) {
            if (ownRunning) return
            ownRunning = true
            VpnRuntime.ownRoundMs = now
            Live.background {
                try { ownRound() } finally { ownRunning = false }
            }
            return
        }
        if (VpnRuntime.ownSinceEngine && EngineNodes.fresh(VpnRuntime.engineFreshMs, now) && !refetching) {
            val base = engineBase(app) ?: return
            refetching = true
            Live.background {
                try {
                    val choices = fetch(app, base, 15_000).first
                    val groups = groups()
                    if (choices != null && choices.testing && choices.groups.isNotEmpty() && groups != null) pin(choices.groups, groups)
                    if (choices != null && choices.testing) watch(app, choices.health, choices.groups)
                } finally { refetching = false }
            }
        }
    }

    /**
     * One test round of the phone's own core: each url-test and fallback group's delay test with its own address (mihomo then chooses by its own rules; the
     * test also drops the engine's pin, as mihomo does for these groups).
     */
    private fun ownRound() {
        val groups = groups() ?: return
        var tested = false
        for (group in groups) {
            if (group.type !in EngineNodes.CONTROLLER_TYPES) continue
            val url = group.testUrl ?: MihomoApi.DELAY_TEST_URL
            VpnController.get(MihomoApi.groupDelayPath(group.name, url), MihomoApi.DELAY_TIMEOUT_MS + 3000)
            tested = true
        }
        if (tested) {
            VpnRuntime.ownSinceEngine = true
            PowerCounters.ownTestRound()
            VpnRuntime.notifyChanged()
        }
    }
}
