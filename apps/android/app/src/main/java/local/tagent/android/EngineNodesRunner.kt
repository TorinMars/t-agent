package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.webkit.CookieManager
import local.tagent.android.core.DialFailures
import local.tagent.android.core.EngineEvent
import local.tagent.android.core.EngineMode
import local.tagent.android.core.EngineNodes
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
import local.tagent.android.core.LogTail
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.SelectFailover
import local.tagent.android.core.VpnLogEvents

/**
 * The phone's side of the main engine's node tests ("Node tests" in docs/design/vpn-engine-core.md); the decisions are in core/EngineNodes.kt.
 * - At a start of the core ([decideAtStart], on the VPN service's thread): asks the engine (`GET /api/android-app/vpn-nodes`, 5 s) whether it tests with a
 *   fresh result; the answer decides whether the config turns the url-test and fallback groups into select groups. After the core answers ([afterStart]):
 *   each such group is set to the engine's choice, or, in a run where the phone tests itself, the choices an earlier run left in the core's cache are dropped.
 * - The event `vpn-nodes` ([onEvent]): the new choices (its data, or the route when it did not fit) are set in the running core, no restart; the select
 *   groups of the profile are moved away from dead nodes ([SelectFailover]).
 * - A poll's answer ([pollInfo]) says whether the engine's tests are current, without waking the phone for it.
 * - The mode is the person's switch ([setChooses], "Let the engine choose nodes"); a start with no fresh answer of the engine runs in self mode (decideAtStart).
 * - A wake-up the phone has anyway ([wake]: a poll ending, the screen turning on): the nodes the core uses are told to the engine ([reportInUse],
 *   `POST /api/android-app/vpn-in-use`) at the start, after each switch and when the set changed or the last list is 5 minutes old: the engine pushes at
 *   once only when one of them dies.
 * - The phone's own network ([checkDials], at the same wake-ups): a node whose dials fail three times in a minute in the core's log is tested once by the
 *   phone; when that fails too it is bad for this phone for 30 minutes (memory only): the groups on it move to the best other node, and the engine is told
 *   (`POST /api/android-app/vpn-node-failed`), which tests the node itself at once.
 * - The VPN log ([VpnLog], "The VPN log" in docs/design/vpn-log.md): the start with its mode and reason, the engine's choices applied, the switches, the dial failures
 *   and the mode switch are recorded here; they are sent at the wake-ups the phone has anyway.
 * Everything that calls the core or the engine runs on Live.background or the caller's thread; nothing runs on a timer.
 */
object EngineNodesRunner {
    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
    @Volatile private var reporting = false
    @Volatile private var inUseUnsupported = false
    @Volatile private var lastInUse: List<String>? = null
    @Volatile private var lastInUseMs: Long? = null
    @Volatile private var failedUnsupported = false
    @Volatile private var checking = false
    /** The nodes bad for this phone: node -> when the phone found it so (memory only, [DialFailures.BAD_MS] each). */
    private val bad = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** The nodes the phone tested itself after a dial failure: node -> when, so one that passed is not tested again for 5 minutes. */
    private val ownTested = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** The engine's health as last heard (the delays are kept when an event brings only the dead list). */
    @Volatile private var lastHealth: SelectFailover.Health? = null
    @Volatile private var watching = false

    /** The phone's core takes another subscription's profile: what is known by node or group name belongs to the old one and is dropped. */
    fun subscriptionChanged() {
        bad.clear()
        ownTested.clear()
        lastHealth = null
        lastInUse = null
        VpnRuntime.engineChoices = emptyMap()
        VpnRuntime.engineChoicesMs = null
        VpnRuntime.engineNodeCounts = null
        VpnRuntime.engineNodeCountsMs = null
        VpnRuntime.lastSelectSwitch = null
    }

    /** The screen turning on is a wake-up too (the broadcast PowerCounters already receives); registered once per process. */
    fun watchScreen(context: Context) {
        val app = context.applicationContext
        val interactive = (app.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager)?.isInteractive ?: true
        VpnRuntime.awakeSinceMs = if (interactive) System.currentTimeMillis() else null
        if (watching) return
        watching = true
        PowerCounters.init(app)
        PowerCounters.onScreenOff { VpnRuntime.awakeSinceMs = null }
        PowerCounters.onScreenOn { VpnRuntime.awakeSinceMs = System.currentTimeMillis() }
        PowerCounters.onScreenOn { try { wake(app); EngineFilesRunner.wake(app) } catch (e: RuntimeException) { /* the VPN goes on */ } }
    }

    /** What the start decided: [reason] why (a fixed word for the log), [testNow] how "test now" went at the start, [ageS] the age of the engine's result when known. */
    class Decision(
        val use: Boolean, val choices: Map<String, String>, val health: SelectFailover.Health? = null,
        val reason: String = "", val testNow: String = "none", val ageS: Long? = null,
    )

    fun engineBase(context: Context): String? {
        val engines = EngineStore(PrefsStore(context.applicationContext))
        return engines.notifyBase ?: VpnStore(context).base ?: engines.engine?.primaryUrl
    }

    fun cookieOf(base: String): String? = try { CookieManager.getInstance().getCookie(base) } catch (e: Throwable) { null }

    /** `GET /api/android-app/vpn-nodes`: the parsed answer, and whether the engine answered at all. Blocking. */
    private fun fetch(context: Context, base: String, timeoutMs: Int, testNow: Boolean = false): Pair<EngineNodes.Choices?, Boolean> {
        val call = if (testNow) HttpCall("POST", base.trimEnd('/') + "/api/android-app/vpn-test-now", cookieOf(base), userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"), readTimeoutMs = timeoutMs, maxBytes = 64 * 1024)
        else HttpCall("GET", base.trimEnd('/') + "/api/android-app/vpn-nodes", cookieOf(base), userAgent(), readTimeoutMs = timeoutMs, maxBytes = 64 * 1024)
        val answer = call.execute()
        MainEngineFlag.note(context, answer)
        val choices = if (answer?.status == 200) EngineNodes.parseChoices(answer.body) else null
        // An engine that tests counts as current from its answer (its twin may not have tested yet: it starts when the phone's VPN does).
        if (choices != null) noteCounts(choices)
        if (choices != null) VpnRuntime.engineFreshMs = if (choices.testing) EngineNodes.testedAt(true, choices.testedAgoS, System.currentTimeMillis()) ?: System.currentTimeMillis() else null
        if (choices != null) VpnRuntime.engineReport = if (choices.testing) EngineMode.Report(System.currentTimeMillis(), choices.testedAgoS, choices.twinStartedS, choices.roundS) else null
        return choices to (answer != null)
    }

    /** Whether this start uses the engine's tests. Blocking (at most about 5 s): call it on the VPN service's thread before the config is written. */
    fun decideAtStart(context: Context): Decision {
        val engines = EngineStore(PrefsStore(context.applicationContext))
        val live = NotifyPolicy.shouldRun(engines.engine != null, engines.notificationsEnabled, engines.notifyNeedsSignIn)
        val base = engineBase(context)
        // The person's switch "Let the engine choose nodes" (per phone) off: this run is in self mode, the engine is not asked.
        if (!live || base == null) return Decision(false, emptyMap(), reason = "no-engine")
        if (!VpnStore(context.applicationContext).engineChooses) return Decision(false, emptyMap(), reason = "switch-off")
        var asked = false
        var forcedAnswered = false
        val (choices, answered) = try {
            // An answer older than 2 minutes is refreshed by a forced round, within the 5 s of the start; when that does not answer in time the plain read follows.
            asked = EngineNodes.startUsesTestNow(VpnRuntime.engineFreshMs, System.currentTimeMillis())
            val forced = if (asked) fetch(context, base, EngineNodes.START_TEST_NOW_MS, testNow = true).first else null
            forcedAnswered = forced != null
            if (forced != null) forced to true else fetch(context, base, if (EngineNodes.startUsesTestNow(VpnRuntime.engineFreshMs, System.currentTimeMillis())) EngineNodes.START_READ_MS else 5000)
        } catch (e: RuntimeException) { null to false }
        val use = EngineNodes.useEngine(live, choices, answered, VpnRuntime.engineFreshMs, System.currentTimeMillis())
        val ageS = choices?.testedAgoS
        val testNow = when {
            !asked -> "none"
            forcedAnswered -> "fresh"
            ageS != null && ageS * 1000 > EngineNodes.TEST_NOW_START_MS -> "stale"
            else -> "timeout"
        }
        val reason = when {
            use -> "engine-fresh"
            !answered -> "unreachable"
            choices == null -> "refused"
            !choices.enabled || !choices.testing -> "engine-not-testing"
            else -> "stale"
        }
        return Decision(use, if (use) choices?.groups ?: VpnRuntime.engineChoices else emptyMap(), if (use) choices?.health else null, reason, testNow, ageS)
    }

    /** After the core answered: the engine's choices set, or the choices of an earlier run dropped. On the VPN service's thread. */
    fun afterStart(context: Context, decision: Decision) {
        VpnRuntime.engineTests = decision.use
        VpnRuntime.engineReverted = false
        VpnLog.record(context, VpnLogEvents.start(System.currentTimeMillis(), if (decision.use) "engine" else "self", decision.reason, decision.ageS, decision.testNow))
        lastInUse = null
        bad.clear()
        ownTested.clear()
        lastHealth = decision.health
        val groups = groups() ?: return
        if (decision.use) {
            pin(context.applicationContext, decision.choices, groups, decision.health)
            watch(context.applicationContext, decision.health)
            reportInUse(context.applicationContext, force = true)
        } else {
            // `profile.store-selected` keeps a choice of an earlier run (a select group of the engine's) in the core's cache: the url-test and fallback groups start free.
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
     * The engine's view of the nodes applied to the running core (blocking; null [health] is an older engine: nothing happens): a select group of the profile
     * whose current node is dead is switched to the alive member with the lowest delay, and a group switched earlier goes back to the person's pick when that
     * works again ([SelectFailover.plan]). The groups the engine chooses for are left to it.
     */
    @Synchronized private fun watch(app: Context, heard: SelectFailover.Health?) {
        val health = DialFailures.effective(remember(heard), bad.keys.toSet())
        if (health == null) return
        val current = groups() ?: return
        val store = VpnStore(app)
        val before = store.selectPicks
        val plan = SelectFailover.plan(current, health, before, skip = VpnRuntime.engineGroups)
        val picks = LinkedHashMap(plan.picks)
        var changed = false
        for (switch in plan.switches) {
            val answer = VpnController.call("PUT", MihomoApi.selectPath(switch.group), MihomoApi.selectBody(switch.to))
            if (answer != null && answer.status in 200..299) {
                changed = true
                PowerCounters.selectSwitched()
                VpnLog.record(app, VpnLogEvents.selectSwitch(System.currentTimeMillis(), switch.group, switch.from, switch.to, if (bad.containsKey(switch.from)) "dial-failure" else if (switch.back) "back" else "engine-dead"))
                VpnRuntime.lastSelectSwitch = SelectFailover.LastSwitch(switch, System.currentTimeMillis(), phoneFailed = bad.containsKey(switch.from))
            } else {
                // Not switched: the group stays as it was, so its remembered pick does too.
                before[switch.group]?.let { picks[switch.group] = it } ?: picks.remove(switch.group)
            }
        }
        if (picks != before) store.selectPicks = picks
        if (changed) { VpnRuntime.notifyChanged(); reportInUse(app, force = true) }
    }

    /** The health to use: [heard] with the delays of the last one when it brings none (an event has only the dead list). Null stays null (an older engine). */
    private fun remember(heard: SelectFailover.Health?): SelectFailover.Health? {
        if (heard == null) return lastHealth
        val kept = if (heard.delays.isEmpty()) lastHealth?.delays ?: emptyMap() else heard.delays
        return SelectFailover.Health(heard.dead, kept).also { lastHealth = it }
    }

    /** Sets the engine's choices in the running core (blocking): each group the run made a select group goes to its node ([EngineNodes.pins]). */
    private fun pin(app: Context, choices: Map<String, String>, groups: List<MihomoApi.Group>, heard: SelectFailover.Health?) {
        val health = DialFailures.effective(remember(heard), bad.keys.toSet())
        val pins = EngineNodes.pins(choices, groups, VpnRuntime.engineGroups, health)
        val nowOf = groups.associate { it.name to it.now }
        var failed = false
        var done = 0
        val applied = ArrayList<Triple<String, String, String>>()
        for ((group, proxy) in pins) {
            val answer = VpnController.call("PUT", MihomoApi.selectPath(group), MihomoApi.selectBody(proxy))
            if (answer != null && answer.status in 200..299) {
                done++
                val from = nowOf[group]
                if (from != null && from != proxy) applied += Triple(group, from, proxy)
                if (from != null && bad.containsKey(from)) {
                    PowerCounters.selectSwitched()
                    VpnLog.record(app, VpnLogEvents.selectSwitch(System.currentTimeMillis(), group, from, proxy, "dial-failure"))
                    VpnRuntime.lastSelectSwitch = SelectFailover.LastSwitch(SelectFailover.Switch(group, from, proxy), System.currentTimeMillis(), phoneFailed = true)
                }
            } else failed = true
        }
        if (applied.isNotEmpty()) VpnLog.record(app, VpnLogEvents.apply(System.currentTimeMillis(), pins.size, applied))
        if (choices.isNotEmpty() && !failed) {
            VpnRuntime.engineChoices = choices
            VpnRuntime.engineChoicesMs = System.currentTimeMillis()
        }
        if (done > 0) {
            PowerCounters.nodesApplied()
            VpnRuntime.notifyChanged()
        }
    }

    /** The event `vpn-nodes`: the choices are current now; set at once when the VPN runs with the engine's tests. */
    fun onEvent(context: Context, base: String, event: EngineEvent) {
        val app = context.applicationContext
        VpnRuntime.engineFreshMs = System.currentTimeMillis()
        VpnRuntime.engineReport = EngineMode.Report(System.currentTimeMillis(), 0L) // an event is sent right after a round: the results are current
        if (VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        val data = EngineNodes.groupsOf(event.data["groups"])
        val dead = SelectFailover.parseDead(event.data["dead"])
        Live.background {
            // The route also has the delays the choice of a replacement needs, so it is fetched for every event (the event itself only has the names).
            val route = if (data.isNotEmpty() && dead == null) null else try { fetch(app, base, 15_000).first } catch (e: RuntimeException) { null }
            val choices = if (data.isNotEmpty()) data else route?.groups ?: emptyMap()
            val health = route?.health ?: dead?.let { SelectFailover.Health(it, emptyMap()) }
            val groups = groups()
            if (groups != null) pin(app, choices, groups, health)
            watch(app, health)
            reportInUse(app, force = true)
        }
    }

    /** A result of the engine ([route], from the plain read or from "test now") applied like an event: the choices set, the select groups moved, the nodes in use told. Blocking. */
    private fun applyRoute(app: Context, route: EngineNodes.Choices) {
        if (VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        val groups = groups()
        if (groups != null) pin(app, route.groups, groups, route.health)
        watch(app, route.health)
        reportInUse(app, force = true)
    }

    /**
     * "Test now" (the VPN screen's engine section, and after a dial failure with no other node to go to): `POST /api/android-app/vpn-test-now` asks the engine for
     * a full round and waits for it (25 s); the answer is applied like an event. [VpnRuntime.testNow] says how it went. Blocking: call it on Live.background.
     */
    fun testNow(context: Context) {
        val app = context.applicationContext
        if (VpnRuntime.testNow == EngineNodes.TestNow.RUNNING) return
        VpnRuntime.testNow = EngineNodes.TestNow.RUNNING
        VpnRuntime.notifyChanged()
        var result = EngineNodes.TestNow.FAILED
        try {
            val base = engineBase(app) ?: return
            val (choices, answered) = try { fetch(app, base, 25_000, testNow = true) } catch (e: RuntimeException) { null to false }
            result = when {
                choices != null -> { applyRoute(app, choices); EngineNodes.TestNow.IDLE }
                answered -> EngineNodes.TestNow.SLOW // 202: the round goes on, its result comes by the usual push rules
                else -> EngineNodes.TestNow.FAILED
            }
        } finally {
            VpnRuntime.testNow = result
            VpnRuntime.notifyChanged()
        }
    }

    /**
     * Tells the engine which nodes the running core uses ([SelectFailover.inUse]). Blocking; sent when [force] (a start, a switch, a pin or an event) or when the
     * set changed or the last list is old. An engine without the route (404) is not asked again in this process.
     */
    @Synchronized private fun reportInUse(app: Context, force: Boolean = false) {
        if (inUseUnsupported || VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        val base = engineBase(app) ?: return
        val list = SelectFailover.inUse(groups() ?: return)
        val now = System.currentTimeMillis()
        if (!force && !SelectFailover.inUseDue(list, lastInUse, lastInUseMs, now)) return
        if (force && lastInUse != null && list.toSet() == lastInUse!!.toSet() && lastInUseMs != null && now - lastInUseMs!! < 60_000L) return // nothing new
        val answer = HttpCall(
            "POST", base.trimEnd('/') + "/api/android-app/vpn-in-use", cookieOf(base), userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 10_000, maxBytes = 4 * 1024, jsonBody = SelectFailover.inUseBody(list),
        ).execute() ?: return
        MainEngineFlag.note(app, answer)
        if (answer.status == 404) inUseUnsupported = true
        if (answer.status in 200..299) { lastInUse = list; lastInUseMs = now }
    }

    /** A poll's answer for a phone whose VPN is on: when the engine last tested (the hint of the VPN screen reads it, [EngineMode.hint]). */
    fun pollInfo(info: EngineNodes.PollInfo) {
        ProfilePickupRunner.pollInfo(info.profileQuietS)
        VpnRuntime.engineFreshMs = EngineNodes.testedAt(info.testing, info.testedAgoS, System.currentTimeMillis())
        VpnRuntime.engineReport = if (info.testing) EngineMode.Report(System.currentTimeMillis(), info.testedAgoS, info.twinStartedS, info.roundS) else null
    }

    /**
     * A wake-up the phone has anyway (a poll ending, the screen turning on): the dial failures are looked at and the nodes in use are told to the engine when
     * they changed or the last list is old. The mode is never changed here: it is the person's switch ([setChooses]).
     */
    fun wake(context: Context) {
        VpnLog.wake(context) // the hint, the hourly summary and the upload of the VPN log, also in self mode
        if (VpnRuntime.status != VpnRuntime.Status.ON) return
        // A copy of the profile that is old, or a quiet change the engine did not send: fetched now ([ProfilePickup]); also in self mode.
        Live.background { try { ProfilePickupRunner.onWake(context.applicationContext) } catch (e: Throwable) { /* the VPN goes on */ } }
        if (!VpnRuntime.engineTests) return
        val app = context.applicationContext
        if (!reporting && !inUseUnsupported) {
            reporting = true
            Live.background { try { checkDials(app); reportInUse(app) } finally { reporting = false } }
        }
    }

    /**
     * The person's switch "Let the engine choose nodes" ([VpnStore.engineChooses], stored per phone) changed. A running core is reloaded into the other mode at once
     * (the reload of a new profile; MihomoVpnService.reloadNow builds the config with the run's flags): on = the url-test and fallback groups become select groups
     * and take the engine's choices when the reload is done ([afterReload]); off = they are the profile's own groups again and the phone's core tests by itself.
     */
    fun setChooses(context: Context, on: Boolean) {
        val app = context.applicationContext
        VpnStore(app).engineChooses = on
        VpnLog.record(app, VpnLogEvents.modeSwitch(System.currentTimeMillis(), on))
        if (VpnRuntime.status != VpnRuntime.Status.ON || VpnRuntime.engineTests == on) { VpnRuntime.notifyChanged(); return }
        if (on) {
            VpnRuntime.engineTests = true
            VpnRuntime.engineReverted = false
            bad.clear()
        } else {
            VpnRuntime.engineTests = false
            VpnRuntime.engineReverted = true
            VpnRuntime.engineGroups = emptySet()
            VpnRuntime.engineChoices = emptyMap()
            VpnRuntime.engineChoicesMs = null
        }
        VpnRuntime.notifyChanged()
        MihomoVpnService.reload(app)
    }

    /** The reload of a run in engine mode is done (MihomoVpnService.reloadNow): its select groups get the engine's choices. Blocking: call it on Live.background. */
    fun afterReload(context: Context) {
        val app = context.applicationContext
        val base = engineBase(app) ?: return
        val route = (try { fetch(app, base, 15_000).first } catch (e: RuntimeException) { null }) ?: return
        if (route.testing) applyRoute(app, route)
    }

    // ---- The phone's own network ("The phone's own network" in docs/design/vpn-engine-core.md) ----

    /** Whether some network that is not a VPN is validated by Android: without one every dial fails for every node, and nothing is learnt from it. */
    @Suppress("DEPRECATION")
    private fun networkValidated(app: Context): Boolean {
        val manager = app.getSystemService(ConnectivityManager::class.java) ?: return true
        return try {
            manager.allNetworks.any { network ->
                val caps = manager.getNetworkCapabilities(network)
                caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            }
        } catch (e: RuntimeException) { true }
    }

    /** The end of the core's log (this run's part is at its end; the lines are filtered by their own time). */
    private fun logLines(app: Context): List<String> = try {
        java.io.RandomAccessFile(VpnStore(app).log, "r").use { file ->
            val size = file.length()
            val from = maxOf(0L, size - LogTail.MAX_BYTES)
            file.seek(from)
            val buffer = ByteArray((size - from).toInt())
            file.readFully(buffer)
            LogTail.lines(String(buffer, Charsets.UTF_8), 400, partialStart = from > 0)
        }
    } catch (e: Exception) { emptyList() }

    /** One test of [node] by the phone's own core: `GET /proxies/<node>/delay` (gstatic generate_204, 5 s). */
    private fun ownTest(node: String): Boolean {
        val answer = VpnController.get(MihomoApi.delayPath(node), MihomoApi.DELAY_TIMEOUT_MS + 4000)
        return DialFailures.testPassed(answer?.status, answer?.body)
    }

    /**
     * At a wake-up (blocking, in a run that uses the engine): the bad list is looked at (a node bad for 30 minutes is tested once more and dropped when it
     * works), then the log is read for dials that failed through a node the groups use now ([DialFailures.suspects]); each suspect is tested by the phone, and
     * one that fails is put in the bad list, the groups on it move away at once ([applyBad]) and the engine is told. This works without the engine: the
     * replacement comes from the last data the phone has, or from a test of the group's members by the phone itself; with the engine out of reach the run then
     * goes to self mode.
     */
    /** [ProfilePickupRunner.beforeSwitch] that never throws: a problem there is "no newer profile" and the round goes on. */
    private fun pickedBeforeSwitch(app: Context): Boolean = try { ProfilePickupRunner.beforeSwitch(app) } catch (e: Throwable) { false }

    private fun checkDials(app: Context) {
        if (checking || VpnRuntime.status != VpnRuntime.Status.ON || !VpnRuntime.engineTests) return
        checking = true
        try {
            val now = System.currentTimeMillis()
            var changed = false
            var needNew = false
            for (node in DialFailures.expired(bad, now)) {
                val works = ownTest(node)
                VpnLog.record(app, VpnLogEvents.badExpire(System.currentTimeMillis(), node, works))
                if (works) { bad.remove(node); changed = true } else bad[node] = now // still bad: 30 more minutes
            }
            ownTested.entries.removeIf { now - it.value >= 5 * 60_000L }
            val byName = (groups() ?: emptyList()).associateBy { it.name }
            if (networkValidated(app)) {
                val failures = DialFailures.failures(logLines(app), ProfilePickupRunner.reloadedAtMs + 15_000L, now)
                // The old server names of a quiet change may be why the dials fail: the profile is fetched first, and a newer one goes to the core before any node is
                // marked bad; the next round looks again with the dial errors of the new core only.
                if (failures.isNotEmpty() && DialFailures.suspects(failures, byName, bad.keys + ownTested.keys).isNotEmpty() && pickedBeforeSwitch(app)) return
                if (failures.isNotEmpty()) {
                    for (node in DialFailures.suspects(failures, byName, bad.keys + ownTested.keys)) {
                        ownTested[node] = now
                        val testStarted = System.currentTimeMillis()
                        val passed = ownTest(node)
                        val targets = failures.filter { DialFailures.leaf(it.outbound, byName) == node }.map { it.target }.toSet().size
                        VpnLog.record(app, VpnLogEvents.dialFail(System.currentTimeMillis(), node, targets, if (passed) "ok" else "fail", System.currentTimeMillis() - testStarted))
                        if (passed) continue
                        bad[node] = now
                        changed = true
                        reportFailed(app, node)
                        if (!hasAlternative(node, byName)) needNew = true
                    }
                }
            }
            if (changed) applyBad(app)
            // A group still on a bad node has no other node that works as far as the phone knows. The engine reachable: it is asked for a fresh round, and its answer
            // is applied like an event. Not reachable: the phone tests the members itself and takes the fastest. Only nodes change, never the mode.
            val stuck = (groups() ?: emptyList()).filter { it.selectable && it.now != null && bad.containsKey(it.now) }
            if (stuck.isNotEmpty() || needNew) {
                if (VpnRuntime.engineCantReachSinceMs == null && EngineMode.hint(true, now, VpnRuntime.engineReport, VpnRuntime.startedMs, null, VpnRuntime.pollWaitMs, VpnRuntime.awakeSinceMs) == null) testNow(app)
                else {
                    for (group in stuck) {
                        val answer = VpnController.get(MihomoApi.groupDelayPath(group.name), MihomoApi.DELAY_TIMEOUT_MS + 5000)
                        val best = DialFailures.fastest(if (answer?.status == 200) answer.body else null, bad.keys.toSet()) ?: continue
                        val put = VpnController.call("PUT", MihomoApi.selectPath(group.name), MihomoApi.selectBody(best))
                        if (put != null && put.status in 200..299) {
                            PowerCounters.selectSwitched()
                            VpnLog.record(app, VpnLogEvents.selectSwitch(System.currentTimeMillis(), group.name, group.now ?: "", best, "dial-failure"))
                            VpnRuntime.lastSelectSwitch = SelectFailover.LastSwitch(SelectFailover.Switch(group.name, group.now ?: "", best), System.currentTimeMillis(), phoneFailed = true)
                        }
                    }
                }
            }
        } finally { checking = false }
    }

    /** Whether every group that is on [node] has another node that works for this phone (the engine's health with the bad list counted). */
    private fun hasAlternative(node: String, byName: Map<String, MihomoApi.Group>): Boolean {
        val health = DialFailures.effective(lastHealth, bad.keys.toSet()) ?: return true
        return byName.values.filter { DialFailures.leaf(it.name, byName) == node && it.now == node }.all { SelectFailover.replacement(it, byName, health, skip = node) != null }
    }

    /** The groups are set again with the bad list counted: the engine's choices and the select groups move away from a bad node, or back when it left the list. */
    private fun applyBad(app: Context) {
        val groups = groups() ?: return
        pin(app, VpnRuntime.engineChoices, groups, null)
        watch(app, null)
        reportInUse(app, force = true)
    }

    /** Tells the engine that this phone's core could not dial through [node] (`POST /api/android-app/vpn-node-failed`): it tests the node at once. */
    private fun reportFailed(app: Context, node: String) {
        if (failedUnsupported) return
        val base = engineBase(app) ?: return
        val answer = HttpCall(
            "POST", base.trimEnd('/') + "/api/android-app/vpn-node-failed", cookieOf(base), userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 10_000, maxBytes = 4 * 1024, jsonBody = Json.write(mapOf("node" to node.take(200))),
        ).execute() ?: return
        MainEngineFlag.note(app, answer)
        if (answer.status == 404) failedUnsupported = true
    }
}
