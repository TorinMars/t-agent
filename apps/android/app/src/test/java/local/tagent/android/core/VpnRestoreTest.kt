package local.tagent.android.core

import local.tagent.android.core.VpnRestore.Action
import local.tagent.android.core.VpnRestore.Decision
import local.tagent.android.core.VpnRestore.Event
import local.tagent.android.core.VpnRestore.Missing
import local.tagent.android.core.VpnRestore.Reason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnRestoreTest {
    @Test
    fun everyCombinationOfTheRestoreRule() {
        val flags = listOf(false, true)
        for (wanted in flags) for (consent in flags) for (profile in flags) for (core in flags) for (running in flags) {
            val expected = when {
                !wanted || running -> Decision(Action.NOTHING)
                !core -> Decision(Action.ASK, Missing.CORE)
                !profile -> Decision(Action.ASK, Missing.PROFILE)
                !consent -> Decision(Action.ASK, Missing.CONSENT)
                else -> Decision(Action.START)
            }
            val label = "wanted=$wanted consent=$consent profile=$profile core=$core running=$running"
            assertEquals(label, expected, VpnRestore.decide(wanted, profile, core, running) { consent })
        }
        assertEquals("only a wish with everything in place starts without the person", Decision(Action.START), VpnRestore.decide(true, true, true, false) { true })
        assertEquals("the consent withdrawn asks for a tap", Decision(Action.ASK, Missing.CONSENT), VpnRestore.decide(true, true, true, false) { false })
    }

    @Test
    fun whoSetsAndClearsTheWish() {
        val table = listOf(
            Triple(Event.TURNED_ON, false, true),
            Triple(Event.TURNED_ON, true, true),
            Triple(Event.SYSTEM_START, false, true),
            Triple(Event.TURNED_OFF, true, false),
            Triple(Event.TURNED_OFF, false, false),
            Triple(Event.REVOKED, true, false),
            Triple(Event.STOPPED_WITH_ERROR, true, true),
            Triple(Event.STOPPED_WITH_ERROR, false, false),
            Triple(Event.RESTORED, true, true),
        )
        for ((event, before, after) in table) assertEquals("$event from $before", after, VpnRestore.next(before, event))
    }

    @Test
    fun theWishOfAnOlderVersionComesFromTheCoreThatWasRunning() {
        assertTrue("no wish saved, a core was running when the process ended", VpnRestore.wanted(null, 12345))
        assertFalse("no wish saved, no core running", VpnRestore.wanted(null, 0))
        assertFalse("a saved wish wins over a stale pid", VpnRestore.wanted(false, 12345))
        assertTrue(VpnRestore.wanted(true, 0))
    }

    @Test
    fun stickyOnlyWhileWanted() {
        assertTrue(VpnRestore.sticky(true))
        assertFalse(VpnRestore.sticky(false))
        // The person turns it off: the stop command's answer is not sticky.
        assertFalse(VpnRestore.sticky(VpnRestore.next(true, Event.TURNED_OFF)))
        // A stop with an error keeps the wish, but the service ends itself (stopSelf), and Android restarts only a service whose process it ended.
        assertTrue(VpnRestore.sticky(VpnRestore.next(true, Event.STOPPED_WITH_ERROR)))
    }

    /** A tiny model of the service's serial start commands: a start command starts the core unless it runs already. */
    private class Service {
        var coreAlive = false
        var running = false
        var coreStarts = 0
        fun startCommand() {
            if (VpnRestore.startNeeded(coreAlive, running)) {
                coreStarts++
                coreAlive = true
                running = true
            }
        }
    }

    @Test
    fun androidsAlwaysOnStartThenOurRestoreMakeOneVpn() {
        val service = Service()
        service.startCommand() // Android's Always-on start at boot
        // Our restore after BOOT_COMPLETED finds it running and does nothing.
        assertEquals(Decision(Action.NOTHING), VpnRestore.decide(true, true, true, alreadyRunning = service.running) { true })
        assertEquals(1, service.coreStarts)
    }

    @Test
    fun ourRestoreThenAndroidsAlwaysOnStartMakeOneVpn() {
        val service = Service()
        assertEquals(Decision(Action.START), VpnRestore.decide(true, true, true, alreadyRunning = service.running) { true })
        service.startCommand() // our restore
        service.startCommand() // Android's Always-on start arrives after it, on the same command thread
        assertEquals(1, service.coreStarts)
        assertFalse(VpnRestore.startNeeded(coreAlive = true, running = true))
        assertTrue("a core that ended is started again", VpnRestore.startNeeded(coreAlive = false, running = true))
        assertTrue(VpnRestore.startNeeded(coreAlive = false, running = false))
    }

    @Test
    fun androidsRestartsAreLimited() {
        val minute = 60_000L
        var times = emptyList<Long>()
        var now = 1_000_000L
        repeat(VpnRestore.MAX_RESTARTS) {
            assertTrue(VpnRestore.allowRestart(times, now))
            times = VpnRestore.restartsAfter(times, now)
            now += minute
        }
        assertFalse("a fourth restart within ten minutes is refused", VpnRestore.allowRestart(times, now))
        now = times.first() + VpnRestore.RESTART_WINDOW_MS
        assertTrue("the oldest one left the window", VpnRestore.allowRestart(times, now))
        assertEquals("only the recent ones are kept", listOf(times[1], times[2], now), VpnRestore.restartsAfter(times, now))
        assertEquals(times, VpnRestore.decodeTimes(VpnRestore.encodeTimes(times)))
        assertEquals(emptyList<Long>(), VpnRestore.decodeTimes(null))
        assertEquals(listOf(5L), VpnRestore.decodeTimes("x,5,"))
    }

    @Test
    fun aRestoreWaitsForANetworkOnceAndOnlyWithoutOne() {
        assertTrue(VpnRestore.retryOnNetwork(Reason.BOOT, retriedAlready = false, networkUp = false))
        assertFalse("the person's own start does not wait", VpnRestore.retryOnNetwork(null, false, false))
        assertFalse("only once", VpnRestore.retryOnNetwork(Reason.UPDATE, true, false))
        assertFalse("a start that failed with a network would fail again", VpnRestore.retryOnNetwork(Reason.RESTART, false, true))
    }

    @Test
    fun theCounterNamesAreValidRecordNames() {
        for (reason in Reason.values()) assertTrue(reason.counter, Regex("^[a-z0-9-]{1,40}$").matches(reason.counter))
    }

    /** A fake network callback and timer for [OnceWait]. */
    private class Fakes {
        var listening = 0
        var stoppedListening = 0
        var onCome: (() -> Unit)? = null
        var timerMs = 0L
        var timer: (() -> Unit)? = null
        var timerCancelled = false
        val wait = OnceWait(
            listen = { come ->
                listening++
                onCome = come
                object : Cancellable { override fun cancel() { stoppedListening++ } }
            },
            after = { ms, block ->
                timerMs = ms
                timer = block
                object : Cancellable { override fun cancel() { timerCancelled = true } }
            },
        )
    }

    @Test
    fun theNetworkWaitEndsWithTheFirstNetwork() {
        val fakes = Fakes()
        var came = 0
        var timedOut = 0
        assertTrue(fakes.wait.start(VpnRestore.NETWORK_WAIT_MS, { came++ }, { timedOut++ }))
        assertEquals(VpnRestore.NETWORK_WAIT_MS, fakes.timerMs)
        assertEquals(1, fakes.listening)
        fakes.onCome!!()
        fakes.onCome!!() // a second network
        fakes.timer!!() // the timer fires late
        assertEquals(1, came)
        assertEquals(0, timedOut)
        assertEquals(1, fakes.stoppedListening)
        assertTrue(fakes.timerCancelled)
        assertTrue(fakes.wait.finished)
        assertFalse("one wait per object", fakes.wait.start(1, {}, {}))
    }

    @Test
    fun theNetworkWaitGivesUpAtItsTimeLimit() {
        val fakes = Fakes()
        var came = 0
        var timedOut = 0
        fakes.wait.start(VpnRestore.NETWORK_WAIT_MS, { came++ }, { timedOut++ })
        fakes.timer!!()
        fakes.onCome!!()
        assertEquals(0, came)
        assertEquals(1, timedOut)
        assertEquals("the callback is unregistered", 1, fakes.stoppedListening)
    }

    @Test
    fun aNetworkThatIsThereAtOnceEndsTheWaitAndStillStopsTheTimer() {
        var cancelled = false
        var stopped = false
        var came = 0
        val wait = OnceWait(
            listen = { come -> come(); object : Cancellable { override fun cancel() { stopped = true } } },
            after = { _, _ -> object : Cancellable { override fun cancel() { cancelled = true } } },
        )
        wait.start(1000, { came++ }, {})
        assertEquals(1, came)
        assertTrue(stopped)
        assertTrue(cancelled)
    }

    @Test
    fun aCancelledWaitRunsNothing() {
        val fakes = Fakes()
        var ran = 0
        fakes.wait.start(1000, { ran++ }, { ran++ })
        fakes.wait.cancel()
        fakes.onCome!!()
        fakes.timer!!()
        assertEquals(0, ran)
        assertEquals(1, fakes.stoppedListening)
    }

    @Test
    fun `another VPN is left alone and the person is asked with that reason`() {
        assertEquals(Decision(Action.ASK, Missing.OTHER_VPN), VpnRestore.decide(true, true, true, false, other = OtherVpn.OTHER) { true })
        assertEquals(Decision(Action.NOTHING), VpnRestore.decide(false, true, true, false, other = OtherVpn.OTHER) { true })
    }
}
