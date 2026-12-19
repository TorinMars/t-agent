package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import local.tagent.android.core.PollEnd
import local.tagent.android.core.PollEnds
import local.tagent.android.core.PollFailureRecord
import local.tagent.android.core.PowerCounts
import local.tagent.android.core.PowerWait
import java.util.concurrent.atomic.AtomicLong

/**
 * The counters of the Battery section ("Battery" in docs/design/android-app.md; the lines are made by core/PowerReport.kt). In memory, a few atomic adds
 * where the work happens, and one tiny record in a preferences file of its own, written when the screen turns off, when a service stops and when the
 * section is shown, so they cost nothing measurable. Per phone (scope device): they describe this phone's radio, screen and services.
 * It also watches the screen (on and off), only to count the time with the screen off: one broadcast per change, registered once per process.
 */
object PowerCounters {
    private const val FILE = "tagent_power"
    private const val KEY = "counters"

    private val since = AtomicLong(0)
    private val polls = AtomicLong(0)
    private val pollHeldMs = AtomicLong(0)
    private val pollCuts = AtomicLong(0)
    private val networkChanges = AtomicLong(0)
    private val rowPosts = AtomicLong(0)
    private val rowSkipped = AtomicLong(0)
    private val coreStarts = AtomicLong(0)
    private val coreEnded = AtomicLong(0)
    private val skipEvents = AtomicLong(0)
    private val skipScans = AtomicLong(0)
    private val skipContentOn = AtomicLong(0)
    private val pagePauses = AtomicLong(0)
    private val screenOffMs = AtomicLong(0)
    /** The engine's events the live connection ran, per topic (EngineEventRunner). */
    private val events = java.util.concurrent.ConcurrentHashMap<String, AtomicLong>()
    /** More counts by name (PowerCounts.extra): the engine's node choices applied, the phone's own test rounds (EngineNodesRunner). */
    private val extra = java.util.concurrent.ConcurrentHashMap<String, AtomicLong>()
    /** The last failed polls (PollFailureRecord.KEEP), oldest first; changed only under its own lock. */
    private val failures = ArrayList<PollFailureRecord>()
    /** Told on the main thread when the screen goes off (VpnApplier: a pending change of the VPN is applied then). */
    private val screenOffListeners = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()
    /** Told on the main thread when the screen turns on (EngineNodesRunner: a wake-up the phone has anyway). */
    private val screenOnListeners = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()

    @Volatile private var loaded = false
    @Volatile private var store: PrefsStore? = null
    /** When the screen went off (elapsed realtime), or 0 while it is on. */
    @Volatile private var screenOffAt = 0L
    @Volatile private var watching = false

    /** The live connection's wait now, set by NotificationService after each poll; null while it does not run. */
    @Volatile var wait: PowerWait? = null

    /** What the Skip ads service asks for now ("window changes", "window and content changes"); null while it is not connected. */
    @Volatile var skipAdsAsks: String? = null

    /** Reads the saved record once per process and starts watching the screen. Safe to call often, from any thread with a context. */
    fun init(context: Context) {
        if (loaded) return
        synchronized(this) {
            if (loaded) return
            val prefs = PrefsStore(context.applicationContext, FILE)
            store = prefs
            val saved = PowerCounts.decode(prefs.getString(KEY))
            // What was counted in this process before the record was read (a service that counted before it called init) is added to it.
            if (saved != null) set(saved.plus(snapshot())) else since.set(System.currentTimeMillis())
            loaded = true
        }
        watchScreen(context.applicationContext)
    }

    private fun set(counts: PowerCounts) {
        since.set(counts.sinceMs)
        polls.set(counts.polls); pollHeldMs.set(counts.pollHeldMs); pollCuts.set(counts.pollCuts); networkChanges.set(counts.networkChanges)
        rowPosts.set(counts.rowPosts); rowSkipped.set(counts.rowSkipped); coreStarts.set(counts.coreStarts); coreEnded.set(counts.coreEnded)
        skipEvents.set(counts.skipEvents); skipScans.set(counts.skipScans); skipContentOn.set(counts.skipContentOn); pagePauses.set(counts.pagePauses)
        screenOffMs.set(counts.screenOffMs)
        events.clear()
        counts.events.forEach { (topic, count) -> events[topic] = AtomicLong(count) }
        extra.clear()
        counts.extra.forEach { (name, count) -> extra[name] = AtomicLong(count) }
        synchronized(failures) {
            failures.clear()
            failures.addAll(counts.failures)
        }
    }

    fun snapshot(): PowerCounts = PowerCounts(
        since.get(), polls.get(), pollHeldMs.get(), pollCuts.get(), networkChanges.get(), rowPosts.get(), rowSkipped.get(), coreStarts.get(), coreEnded.get(),
        skipEvents.get(), skipScans.get(), skipContentOn.get(), pagePauses.get(), screenOffMs.get(), events.mapValues { it.value.get() },
        extra.mapValues { it.value.get() }, synchronized(failures) { failures.toList() },
    )

    /** The current stretch with the screen off, in ms (0 while it is on). */
    fun screenOffNowMs(): Long = screenOffAt.let { if (it == 0L) 0L else SystemClock.elapsedRealtime() - it }

    /** Writes the record (a few dozen bytes, `apply`: no wait). */
    fun save() {
        store?.putString(KEY, snapshot().encode())
    }

    /** Starts the counting again from now. */
    fun reset() {
        set(PowerCounts(sinceMs = System.currentTimeMillis()))
        if (screenOffAt != 0L) screenOffAt = SystemClock.elapsedRealtime()
        save()
    }

    fun poll(heldMs: Long, cut: Boolean, networkChanged: Boolean) {
        polls.incrementAndGet()
        pollHeldMs.addAndGet(heldMs.coerceAtLeast(0L))
        if (cut) pollCuts.incrementAndGet()
        if (networkChanged) networkChanges.incrementAndGet()
    }

    /** A poll of the live connection failed: kept for the Battery section, and counted unless it made a cut ([cut]). */
    fun pollFailed(elapsedMs: Long, askedS: Int, kind: String, cut: Boolean) {
        synchronized(failures) {
            failures.add(PollFailureRecord((elapsedMs.coerceAtLeast(0L) / 1000L).toInt(), askedS, kind))
            while (failures.size > PollFailureRecord.KEEP) failures.removeAt(0)
        }
        if (!cut) count(PowerCounts.POLL_FAILS_NOT_CUT)
    }

    /** A poll of the live connection ended for [end] ("Poll ends" in the Battery section; [PollEnds]); an early empty one also says whether it came at once. */
    fun pollEnded(end: PollEnd, elapsedMs: Long) {
        count(end.countName)
        if (end == PollEnd.EARLY && elapsedMs < PollEnds.FAST_MS) count(PollEnds.EARLY_FAST)
    }

    /** The live connection's worker started (a service start, or Android started it again). */
    fun serviceStarted() { count(PollEnds.SERVICE_STARTS) }

    fun rowPosted() { rowPosts.incrementAndGet() }
    fun rowLeftOut() { rowSkipped.incrementAndGet() }
    fun coreStarted() { coreStarts.incrementAndGet() }
    fun coreEndedByItself() { coreEnded.incrementAndGet() }
    fun skipEvent() { skipEvents.incrementAndGet() }
    fun skipScan() { skipScans.incrementAndGet() }
    fun skipContentWindow() { skipContentOn.incrementAndGet() }
    fun pagePaused() { pagePauses.incrementAndGet() }
    fun engineEvent(topic: String) { events.getOrPut(topic) { AtomicLong(0) }.incrementAndGet() }
    fun count(name: String, by: Long = 1L) { extra.getOrPut(name) { AtomicLong(0) }.addAndGet(by) }
    fun nodesApplied() = count(PowerCounts.NODES_APPLIED)
    fun ownTestRound() = count(PowerCounts.OWN_TEST_ROUNDS)
    fun selectSwitched() = count(PowerCounts.SELECT_SWITCHES)

    /** Adds a listener for the screen going off (the broadcast this object already receives; no polling). */
    fun onScreenOff(listener: () -> Unit) { screenOffListeners.add(listener) }

    /** Adds a listener for the screen turning on (the same broadcast). */
    fun onScreenOn(listener: () -> Unit) { if (!screenOnListeners.contains(listener)) screenOnListeners.add(listener) }

    private fun watchScreen(app: Context) {
        if (watching) return
        synchronized(this) {
            if (watching) return
            watching = true
        }
        val power = app.getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (power != null && !power.isInteractive) screenOffAt = SystemClock.elapsedRealtime()
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent?) {
                when (intent?.action) {
                    Intent.ACTION_SCREEN_OFF -> {
                        if (screenOffAt == 0L) screenOffAt = SystemClock.elapsedRealtime()
                        save()
                        screenOffListeners.forEach { it() }
                    }
                    Intent.ACTION_SCREEN_ON -> {
                        val off = screenOffAt
                        screenOffAt = 0L
                        if (off != 0L) screenOffMs.addAndGet(SystemClock.elapsedRealtime() - off)
                        screenOnListeners.forEach { it() }
                    }
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        try {
            // System broadcasts reach a receiver that is not exported.
            ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        } catch (e: RuntimeException) {
            watching = false
        }
    }
}
