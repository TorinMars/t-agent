package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReachabilityTest {
    private val a = "https://t01.example.com"
    private val b = "http://192.168.1.20:3000"
    private val c = "http://t01.local:3000"
    private val noAnswer = ProbeResult.NoAnswer
    private val timedOut = ProbeResult.TimedOut

    private fun engine() = SavedEngine("T01", "t-1", listOf(a, b, c))

    private class Setup(saved: SavedEngine, val world: FakeWorld = FakeWorld()) {
        val actions = ArrayList<ReachabilityAction>()
        val controller = ReachabilityController(saved, world.healthCheck, world.scheduler, { world.nowMs }) { actions.add(it) }
        val info: OfflineInfo?
            get() = when (val last = actions.lastOrNull()) {
                is ReachabilityAction.ShowOffline -> last.info
                is ReachabilityAction.UpdateOffline -> last.info
                else -> null
            }
    }

    private fun setup(saved: SavedEngine = engine()) = Setup(saved)

    // ---- ProbeRound ----

    @Test
    fun aRoundKeepsTheOrderOfTheList() {
        val world = FakeWorld()
        var result: Pair<Int?, List<ProbeResult>>? = null
        ProbeRound(listOf(a, b, c)) { winner, results -> result = winner to results }.start(world.healthCheck)
        assertEquals(listOf(a, b, c), world.asked)
        world.answer(c, answered)
        assertNull(result)
        world.answer(b, noAnswer)
        assertNull(result)
        world.answer(a, timedOut)
        assertEquals(2, result?.first)
        assertEquals(listOf(timedOut, noAnswer, answered), result?.second)
    }

    @Test
    fun aRoundWithNoWinnerAndAnEmptyRound() {
        val world = FakeWorld()
        var result: Pair<Int?, List<ProbeResult>>? = null
        ProbeRound(listOf(a, b)) { winner, results -> result = winner to results }.start(world.healthCheck)
        world.answerAll(noAnswer)
        assertNull(result!!.first)
        assertEquals(2, result!!.second.size)
        var empty: Int? = 5
        ProbeRound(emptyList()) { winner, _ -> empty = winner }.start(world.healthCheck)
        assertNull(empty)
    }

    @Test
    fun aCancelledRoundIsSilent() {
        val world = FakeWorld()
        var calls = 0
        val round = ProbeRound(listOf(a)) { _, _ -> calls++ }
        round.start(world.healthCheck)
        round.cancel()
        world.answerAll(answered)
        assertEquals(0, calls)
    }

    // ---- Start ----

    @Test
    fun startAsksEveryAddressAtOnceAndTheFirstThatAnswersWins() {
        val s = setup()
        assertEquals(ReachabilityState.Idle, s.controller.state)
        s.controller.start()
        assertEquals(ReachabilityState.Probing, s.controller.state)
        assertEquals(listOf(a, b, c), s.world.asked)
        s.world.answer(b, answered)
        assertEquals(0, s.actions.size)
        s.world.answer(a, noAnswer)
        assertEquals(listOf<ReachabilityAction>(ReachabilityAction.Load(b)), s.actions)
        assertEquals(ReachabilityState.Showing(b), s.controller.state)
        s.world.answer(c, answered)
        assertEquals(1, s.actions.size)
        assertEquals(0, s.world.pendingTimers.size)
    }

    @Test
    fun anHttpErrorStatusStillCountsAsReachable() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, ProbeResult.Answered(502))
        assertEquals(listOf<ReachabilityAction>(ReachabilityAction.Load(a)), s.actions)
    }

    // ---- Offline ----

    @Test
    fun inTheBackgroundTheOfflineViewStopsRecheckingAndChecksAtOnceOnReturn() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        assertTrue(s.controller.state is ReachabilityState.Offline)
        assertEquals(1, s.world.pendingTimers.size)
        // The app goes to the background: no timer, no probe for as long as it stays there.
        s.controller.wentAway()
        assertEquals(0, s.world.pendingTimers.size)
        s.world.clearAsked()
        s.world.advance(3600.0)
        assertEquals(0, s.world.asked.size)
        assertTrue("still offline", s.controller.state is ReachabilityState.Offline)
        // Back in front: every address is asked at once.
        s.controller.becameActive()
        assertEquals(listOf(a, b, c), s.world.asked)
        s.world.answer(a, answered)
        assertEquals(ReachabilityState.Showing(a), s.controller.state)
    }

    @Test
    fun goingAwayWhileShowingChangesNothing() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        val state = s.controller.state
        s.controller.wentAway()
        assertEquals(state, s.controller.state)
    }

    @Test
    fun offlineViewRowsAndTheFiveSecondRecheck() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, timedOut)
        s.world.answer(b, noAnswer)
        s.world.answer(c, noAnswer)
        assertTrue(s.actions.last() is ReachabilityAction.ShowOffline)
        val info = s.info!!
        assertEquals("T01", info.engineName)
        assertEquals(listOf(a, b, c), info.rows.map { it.url })
        assertEquals(listOf(timedOut, noAnswer, noAnswer), info.rows.map { it.result })
        assertFalse(info.checking)
        assertEquals("the app knows one engine: the offline view offers no other", OfflineInfo("T01", info.rows, false), info)
        assertEquals(ReachabilityState.Offline(info), s.controller.state)
        assertEquals(1, s.world.pendingTimers.size)
        assertEquals(5.0, s.world.pendingTimers[0].fireAt - s.world.seconds, 0.0001)
        s.world.clearAsked()
        s.world.advance(4.9)
        assertEquals(0, s.world.asked.size)
        s.world.advance(0.2)
        assertEquals(listOf(a, b, c), s.world.asked)
        s.world.answerAll(noAnswer)
        assertTrue(s.actions.last() is ReachabilityAction.UpdateOffline)
        assertEquals(1, s.world.pendingTimers.size)
        s.world.clearAsked()
        s.world.advance(5.0)
        assertEquals(3, s.world.asked.size)
        s.world.answer(a, noAnswer)
        s.world.answer(b, noAnswer)
        s.world.answer(c, answered)
        assertEquals(ReachabilityAction.Load(c), s.actions.last())
        assertEquals(ReachabilityState.Showing(c), s.controller.state)
        assertEquals(0, s.world.pendingTimers.size)
        s.world.clearAsked()
        s.world.advance(30.0)
        assertEquals(0, s.world.asked.size)
    }

    @Test
    fun retryAsksAgainAndShowsChecking() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.world.clearAsked()
        s.controller.retry()
        assertEquals(listOf(a, b, c), s.world.asked)
        assertEquals(true, s.info?.checking)
        assertEquals(0, s.world.pendingTimers.size)
        s.world.answer(a, answered)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
    }

    @Test
    fun aFailedRetryShowsTheNewResultsAndTheTimerRunsAgain() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.controller.retry()
        s.world.answerAll(timedOut)
        assertEquals(listOf(timedOut, timedOut, timedOut), s.info?.rows?.map { it.result })
        assertEquals(false, s.info?.checking)
        assertEquals(1, s.world.pendingTimers.size)
    }

    @Test
    fun eventsBeforeStartDoNothing() {
        val s = setup()
        s.controller.retry()
        s.controller.becameActive()
        s.controller.loadFailed()
        assertTrue(s.actions.isEmpty())
        assertEquals(ReachabilityState.Idle, s.controller.state)
    }

    // ---- Coming back to the app ----

    @Test
    fun becomingActiveChecksTheShownAddressAtMostEveryTwoSeconds() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        s.world.advance(10.0)
        s.world.clearAsked()
        s.controller.becameActive()
        assertEquals(listOf(a), s.world.asked)
        s.world.answer(a, answered)
        assertEquals(1, s.actions.size)
        s.world.clearAsked()
        s.world.advance(1.0)
        s.controller.becameActive()
        assertEquals(0, s.world.asked.size)
        s.world.advance(1.5)
        s.controller.becameActive()
        assertEquals(listOf(a), s.world.asked)
        s.world.answer(a, noAnswer)
        assertEquals(listOf(b, c), s.world.asked.takeLast(2))
        s.world.answer(c, answered)
        s.world.answer(b, noAnswer)
        assertEquals(ReachabilityAction.Load(c), s.actions.last())
        assertEquals(ReachabilityState.Showing(c), s.controller.state)
    }

    @Test
    fun whenNothingAnswersTheOfflineViewKeepsTheOrderAndEachResult() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        s.world.advance(10.0)
        s.controller.becameActive()
        s.world.answer(a, timedOut)
        s.world.answer(b, noAnswer)
        s.world.answer(c, timedOut)
        assertEquals(2, s.actions.size)
        assertEquals(listOf(a, b, c), s.info?.rows?.map { it.url })
        assertEquals(listOf(timedOut, noAnswer, timedOut), s.info?.rows?.map { it.result })
        assertTrue(s.actions.last() is ReachabilityAction.ShowOffline)
        s.world.clearAsked()
        s.world.advance(3.0)
        s.controller.becameActive()
        assertEquals(3, s.world.asked.size)
    }

    @Test
    fun aSingleAddressGoesOfflineAtOnce() {
        val s = setup(SavedEngine("S", "", listOf(a)))
        s.controller.start()
        s.world.answer(a, answered)
        s.world.advance(10.0)
        s.controller.becameActive()
        s.world.answer(a, noAnswer)
        assertEquals(1, s.info?.rows?.size)
    }

    // ---- Load errors ----

    @Test
    fun aLoadErrorReloadsOnceThenTriesTheOthers() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        s.world.advance(10.0)
        s.world.clearAsked()
        s.controller.loadFailed()
        assertEquals(listOf(a), s.world.asked)
        s.world.answer(a, answered)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
        s.controller.loadFailed()
        s.world.answer(a, answered)
        assertEquals(listOf(b, c), s.world.asked.takeLast(2))
        s.world.answer(b, answered)
        assertEquals(ReachabilityAction.Load(b), s.actions.last())
    }

    @Test
    fun afterALoadFinishedTheNextErrorIsNew() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        s.controller.loadFailed()
        s.world.answer(a, answered)
        s.controller.loadFinished()
        s.world.clearAsked()
        s.controller.loadFailed()
        s.world.answer(a, answered)
        assertEquals(listOf(a), s.world.asked)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
    }

    @Test
    fun aLoadErrorWithNothingAnsweringGoesOffline() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, answered)
        s.controller.loadFailed()
        s.world.answer(a, noAnswer)
        s.world.answer(b, noAnswer)
        s.world.answer(c, noAnswer)
        assertEquals(listOf(noAnswer, noAnswer, noAnswer), s.info?.rows?.map { it.result })
    }

    @Test
    fun anAddressThatAnswersButNeverLoadsIsReported() {
        val s = setup()
        s.controller.start()
        s.world.answer(a, ProbeResult.Answered(503))
        s.controller.loadFailed()
        s.world.answer(a, ProbeResult.Answered(503))
        s.controller.loadFailed()
        s.world.answer(a, ProbeResult.Answered(503))
        s.world.answer(b, noAnswer)
        s.world.answer(c, noAnswer)
        assertEquals(ProbeResult.Answered(503), s.info?.rows?.first()?.result)
        assertEquals("HTTP 503, but the page did not load", Reachability.rowText(ProbeResult.Answered(503)))
    }

    @Test
    fun aLoadErrorDuringTheFirstLookIsIgnored() {
        val s = setup()
        s.controller.start()
        s.controller.loadFailed()
        s.world.clearAsked()
        assertTrue(s.actions.isEmpty())
        assertEquals(0, s.world.asked.size)
        assertEquals(ReachabilityState.Probing, s.controller.state)
    }

    // ---- One engine ----

    @Test
    fun whileTheEngineIsDownTheAppOnlyKeepsTryingItsAddresses() {
        // No other engine is offered: the app works only with the main engine ("Phone apps" in docs/design/settings-sync.md).
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        repeat(3) {
            s.world.clearAsked()
            s.world.advance(5.0)
            assertEquals(listOf(a, b, c), s.world.asked)
            s.world.answerAll(noAnswer)
            assertEquals("T01", s.controller.target.name)
        }
        s.world.clearAsked()
        s.world.advance(5.0)
        s.world.answer(a, answered)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
    }

    // ---- Other events ----

    @Test
    fun aPageThatIsOnScreenAlreadyIsWatched() {
        val s = setup()
        s.controller.assumeShowing(b)
        assertEquals(ReachabilityState.Showing(b), s.controller.state)
        assertEquals(0, s.world.asked.size)
        s.world.advance(10.0)
        s.controller.becameActive()
        assertEquals(listOf(b), s.world.asked)
        s.world.answer(b, noAnswer)
        s.world.answer(a, answered)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
    }

    @Test
    fun stoppingCancelsTheTimerAndIgnoresLateAnswers() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.controller.stop()
        assertEquals(0, s.world.pendingTimers.size)
        val count = s.actions.size
        s.controller.retry()
        s.controller.stop()
        s.world.answerAll(answered)
        assertEquals(count + 1, s.actions.size)
    }

    @Test
    fun retargetForgetsTheOldEngine() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.controller.retarget(SavedEngine("Other", "o-1", listOf("https://other.example.com")))
        assertEquals("Other", s.controller.target.name)
        assertEquals(ReachabilityState.Idle, s.controller.state)
        assertEquals(0, s.world.pendingTimers.size)
    }

    // ---- Texts and rules ----

    @Test
    fun theTexts() {
        assertEquals("T01 is not reachable", Reachability.offlineTitle("T01"))
        assertEquals("no answer", Reachability.rowText(ProbeResult.NoAnswer))
        assertEquals("timed out", Reachability.rowText(ProbeResult.TimedOut))
        assertEquals("The app checks T01 again every 5 seconds.", Reachability.recheckLine("T01"))
    }

    @Test
    fun recheckAfterThirtySecondsAway() {
        assertFalse(Reachability.shouldRecheckAfter(0))
        assertFalse(Reachability.shouldRecheckAfter(30_000))
        assertTrue(Reachability.shouldRecheckAfter(30_001))
        assertTrue(Reachability.shouldRecheckAfter(10 * 60_000L))
    }
}
