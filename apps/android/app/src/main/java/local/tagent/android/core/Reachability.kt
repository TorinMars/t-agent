package local.tagent.android.core

// Is the engine's page reachable, which of its addresses to use, and what to do when none answers. The state machine is pure: the health
// check, the timer and the clock are injected, so the unit tests drive it with fakes (the real ones are in the app's HealthCheck.kt).
// Everything runs on one thread (the main thread in the app).

sealed class ProbeResult {
    /** Any HTTP answer, whatever its status: the server is there. */
    data class Answered(val status: Int) : ProbeResult()
    object NoAnswer : ProbeResult() {
        override fun toString() = "NoAnswer"
    }
    object TimedOut : ProbeResult() {
        override fun toString() = "TimedOut"
    }
}

/** Asks one server address whether it answers; calls back once. */
typealias HealthCheck = (String, (ProbeResult) -> Unit) -> Unit

interface Cancellable {
    fun cancel()
}

/** Runs the block after the given number of seconds. */
typealias Scheduler = (Double, () -> Unit) -> Cancellable

/**
 * Asks every address at the same time and settles as soon as the answer is known: the first address in the list that answers wins, but
 * only once every address before it has failed (so the order of the list is kept without waiting for the slow ones). [done] gets the index
 * of the winner (null when none answers) and one result per address.
 */
class ProbeRound(private val urls: List<String>, done: (Int?, List<ProbeResult>) -> Unit) {
    private val results = arrayOfNulls<ProbeResult>(urls.size)
    private var done: ((Int?, List<ProbeResult>) -> Unit)? = done
    private var settled = false

    fun start(check: HealthCheck) {
        if (urls.isEmpty()) {
            settle(null)
            return
        }
        urls.forEachIndexed { index, url -> check(url) { result -> receive(index, result) } }
    }

    /** Late answers of a round that is over are ignored. */
    fun cancel() {
        settled = true
        done = null
    }

    private fun receive(index: Int, result: ProbeResult) {
        if (settled || index >= results.size || results[index] != null) return
        results[index] = result
        for (position in results.indices) {
            val value = results[position] ?: return
            if (value is ProbeResult.Answered) {
                settle(position)
                return
            }
        }
        settle(null)
    }

    private fun settle(winner: Int?) {
        if (settled) return
        settled = true
        val callback = done
        done = null
        callback?.invoke(winner, results.map { it ?: ProbeResult.NoAnswer })
    }
}

data class AddressRow(val url: String, val result: ProbeResult)

data class OfflineInfo(
    val engineName: String,
    val rows: List<AddressRow>,
    /** Names of the linked engines offered as buttons (at most 2), in the order of [SavedEngine.linked]. */
    val choices: List<String>,
    /** A line under the rows, for example that a linked engine does not answer either. */
    val notice: String?,
    /** A check started by the person is running. */
    val checking: Boolean,
)

sealed class ReachabilityState {
    object Idle : ReachabilityState()
    object Probing : ReachabilityState()

    /** The page of this address is shown. */
    data class Showing(val url: String) : ReachabilityState()
    data class Offline(val info: OfflineInfo) : ReachabilityState()
}

sealed class ReachabilityAction {
    /** Load the page at this server address (the caller keeps the page the person was on). */
    data class Load(val url: String) : ReachabilityAction()
    data class ShowOffline(val info: OfflineInfo) : ReachabilityAction()
    data class UpdateOffline(val info: OfflineInfo) : ReachabilityAction()
}

object Reachability {
    const val RECHECK_INTERVAL_SECONDS = 5.0

    /** The app comes to the front often (a permission dialog, the lock prompt): check at most this often. */
    const val MINIMUM_GAP_MS = 2_000L

    /** After this long in the background the page is checked again when the app returns. */
    const val RECHECK_AFTER_AWAY_MS = 30_000L

    fun shouldRecheckAfter(awayMs: Long): Boolean = awayMs > RECHECK_AFTER_AWAY_MS

    fun offlineTitle(engineName: String) = "$engineName is not reachable"

    fun rowText(result: ProbeResult): String = when (result) {
        is ProbeResult.Answered -> "HTTP ${result.status}, but the page did not load"
        ProbeResult.NoAnswer -> "no answer"
        ProbeResult.TimedOut -> "timed out"
    }

    fun continueButtonTitle(name: String) = "Continue on $name"

    fun recheckLine(engineName: String) = "The app checks $engineName again every 5 seconds."
}

/**
 * Keeps the page on an address that answers. While the page is shown it checks the address when the app comes back after a while and
 * after a load error; when it does not answer it takes the first other address that does. When none answers it reports the offline
 * view and asks again every 5 seconds until one does.
 */
class ReachabilityController(
    target: SavedEngine,
    private val check: HealthCheck,
    private val schedule: Scheduler,
    private val nowMs: () -> Long,
    private val onAction: (ReachabilityAction) -> Unit,
) {
    var target: SavedEngine = target
        private set
    var state: ReachabilityState = ReachabilityState.Idle
        private set

    private var round: ProbeRound? = null
    private var timer: Cancellable? = null
    private var lastCheckMs: Long? = null
    private var lastRows: List<AddressRow> = emptyList()
    private var retriedAfterError = false

    // ---- Events from the app ----

    /** The first look: the first address of the list that answers is loaded. */
    fun start() {
        state = ReachabilityState.Probing
        lastCheckMs = nowMs()
        probeAll(checking = false)
    }

    /** The page of [url] is already on screen (a sign-in that just worked): watch it from now on without asking first. */
    fun assumeShowing(url: String) {
        stop()
        retriedAfterError = false
        lastCheckMs = nowMs()
        state = ReachabilityState.Showing(url)
    }

    /** The engine changed (another one was connected): forget everything and start again with it. */
    fun retarget(engine: SavedEngine) {
        stop()
        target = engine
        lastRows = emptyList()
        state = ReachabilityState.Idle
    }

    fun stop() {
        round?.cancel()
        round = null
        timer?.cancel()
        timer = null
    }

    /** The app came to the front. */
    fun becameActive() {
        when (val current = state) {
            is ReachabilityState.Showing -> {
                val last = lastCheckMs
                if (last != null && nowMs() - last < Reachability.MINIMUM_GAP_MS) return
                lastCheckMs = nowMs()
                checkCurrent(current.url, afterLoadError = false)
            }
            is ReachabilityState.Offline -> {
                lastCheckMs = nowMs()
                probeAll(checking = false)
            }
            else -> {}
        }
    }

    /** The main frame failed to load. */
    fun loadFailed() {
        val current = state as? ReachabilityState.Showing ?: return
        lastCheckMs = nowMs()
        checkCurrent(current.url, afterLoadError = true)
    }

    /** The main frame loaded: the next load error is a new one. */
    fun loadFinished() {
        retriedAfterError = false
    }

    /** "Try again". */
    fun retry() {
        if (state !is ReachabilityState.Offline) return
        probeAll(checking = true)
    }

    /** "Continue on <name>": the first answering address of that linked engine (choice 0 or 1). */
    fun continueOn(index: Int) {
        val offline = state as? ReachabilityState.Offline ?: return
        val info = offline.info
        if (index < 0 || index >= info.choices.size || index >= target.linked.size) return
        val linked = target.linked[index]
        timer?.cancel()
        timer = null
        val busy = info.copy(checking = true, notice = null)
        state = ReachabilityState.Offline(busy)
        onAction(ReachabilityAction.UpdateOffline(busy))
        startRound(linked.urls) { winner, _ ->
            if (winner != null) {
                target = SavedEngine.taking(linked, target)
                show(linked.urls[winner])
            } else {
                goOffline(lastRows, "${linked.name} is not reachable either.")
            }
        }
    }

    // ---- Steps ----

    private fun startRound(urls: List<String>, done: (Int?, List<ProbeResult>) -> Unit) {
        round?.cancel()
        val next = ProbeRound(urls, done)
        round = next
        next.start(check)
    }

    private fun probeAll(checking: Boolean) {
        timer?.cancel()
        timer = null
        val current = state
        if (checking && current is ReachabilityState.Offline) {
            val info = current.info.copy(checking = true)
            state = ReachabilityState.Offline(info)
            onAction(ReachabilityAction.UpdateOffline(info))
        }
        val urls = target.urls
        startRound(urls) { winner, results ->
            if (winner != null) show(urls[winner]) else goOffline(rows(urls, results), null)
        }
    }

    /** Checks the address on show; when it does not answer (or answered and still failed to load twice) the other addresses are tried. */
    private fun checkCurrent(current: String, afterLoadError: Boolean) {
        startRound(listOf(current)) { winner, results ->
            if (winner != null) {
                if (!afterLoadError) return@startRound
                if (!retriedAfterError) {
                    // It answers, so the error may have been a hiccup: load once more. A second error in a row goes on to the other addresses.
                    retriedAfterError = true
                    onAction(ReachabilityAction.Load(current))
                    return@startRound
                }
            }
            tryOthers(current, results.firstOrNull() ?: ProbeResult.NoAnswer)
        }
    }

    private fun tryOthers(current: String, currentResult: ProbeResult) {
        val all = target.urls
        val others = all.filter { it != current }
        if (others.isEmpty()) {
            goOffline(rows(listOf(current), listOf(currentResult)), null)
            return
        }
        startRound(others) { winner, results ->
            if (winner != null) {
                show(others[winner])
                return@startRound
            }
            val byUrl = HashMap<String, ProbeResult>()
            byUrl[current] = currentResult
            others.forEachIndexed { i, url -> byUrl[url] = results[i] }
            goOffline(all.map { AddressRow(it, byUrl[it] ?: ProbeResult.NoAnswer) }, null)
        }
    }

    private fun show(url: String) {
        timer?.cancel()
        timer = null
        retriedAfterError = false
        state = ReachabilityState.Showing(url)
        onAction(ReachabilityAction.Load(url))
    }

    private fun goOffline(rows: List<AddressRow>, notice: String?) {
        lastRows = rows
        val info = OfflineInfo(target.name, rows, target.linked.take(2).map { it.name }, notice, false)
        val wasOffline = state is ReachabilityState.Offline
        state = ReachabilityState.Offline(info)
        onAction(if (wasOffline) ReachabilityAction.UpdateOffline(info) else ReachabilityAction.ShowOffline(info))
        timer?.cancel()
        timer = schedule(Reachability.RECHECK_INTERVAL_SECONDS) {
            if (state is ReachabilityState.Offline) {
                timer = null
                probeAll(checking = false)
            }
        }
    }

    private fun rows(urls: List<String>, results: List<ProbeResult>): List<AddressRow> =
        urls.zip(results).map { (url, result) -> AddressRow(url, result) }
}
