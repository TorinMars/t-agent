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
    private val k1 = "https://k01.example.com"
    private val k2 = "http://192.168.1.30:3000"
    private val m1 = "https://m02.example.com"
    private val noAnswer = ProbeResult.NoAnswer
    private val timedOut = ProbeResult.TimedOut

    private fun engine(linked: List<LinkedEngine>? = null) = SavedEngine(
        "T01", "t-1", listOf(a, b, c),
        linked ?: listOf(LinkedEngine("K01", "k-1", listOf(k1, k2)), LinkedEngine("M02", "m-2", listOf(m1))),
    )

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
    fun offlineViewRowsChoicesAndTheFiveSecondRecheck() {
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
        assertEquals(listOf("K01", "M02"), info.choices)
        assertNull(info.notice)
        assertFalse(info.checking)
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
        s.controller.continueOn(0)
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
        val s = setup(SavedEngine("S", "", listOf(a), emptyList()))
        s.controller.start()
        s.world.answer(a, answered)
        s.world.advance(10.0)
        s.controller.becameActive()
        s.world.answer(a, noAnswer)
        assertEquals(1, s.info?.rows?.size)
        assertEquals(emptyList<String>(), s.info?.choices)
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

    // ---- Linked engines ----

    @Test
    fun continuingOnALinkedEngine() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.world.clearAsked()
        s.controller.continueOn(0)
        assertEquals(listOf(k1, k2), s.world.asked)
        assertEquals(true, s.info?.checking)
        s.world.answer(k2, answered)
        assertTrue(s.actions.last() is ReachabilityAction.UpdateOffline)
        s.world.answer(k1, noAnswer)
        assertEquals(ReachabilityAction.Load(k2), s.actions.last())
        assertEquals("K01", s.controller.target.name)
        assertEquals("k-1", s.controller.target.id)
        assertEquals(listOf("M02", "T01"), s.controller.target.linked.map { it.name })
        assertEquals(listOf(a, b, c), s.controller.target.linked.last().urls)
        assertEquals(ReachabilityState.Showing(k2), s.controller.state)
    }

    @Test
    fun theSecondChoiceAndGoingBack() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.controller.continueOn(1)
        s.world.answer(m1, answered)
        assertEquals(ReachabilityAction.Load(m1), s.actions.last())
        s.world.advance(10.0)
        s.controller.becameActive()
        s.world.answer(m1, noAnswer)
        assertEquals(listOf("K01", "T01"), s.info?.choices)
        assertEquals("M02", s.info?.engineName)
    }

    @Test
    fun aLinkedEngineThatDoesNotAnswerEither() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        s.controller.continueOn(0)
        s.world.answer(k1, timedOut)
        s.world.answer(k2, noAnswer)
        val info = s.info!!
        assertEquals("T01", info.engineName)
        assertEquals("K01 is not reachable either.", info.notice)
        assertEquals(listOf(a, b, c), info.rows.map { it.url })
        assertFalse(info.checking)
        assertEquals(1, s.world.pendingTimers.size)
        assertEquals("T01", s.controller.target.name)
        s.world.clearAsked()
        s.world.advance(5.0)
        s.world.answer(a, answered)
        assertEquals(ReachabilityAction.Load(a), s.actions.last())
    }

    @Test
    fun aChoiceThatDoesNotExistDoesNothing() {
        val s = setup()
        s.controller.start()
        s.world.answerAll(noAnswer)
        val before = s.actions.size
        s.controller.continueOn(2)
        s.controller.continueOn(-1)
        assertEquals(before, s.actions.size)
    }

    @Test
    fun atMostTwoButtons() {
        val many = engine(
            listOf(
                LinkedEngine("K01", "k-1", listOf(k1)), LinkedEngine("M02", "m-2", listOf(m1)),
                LinkedEngine("Z03", "z-3", listOf("https://z03.example.com")),
            ),
        )
        val s = setup(many)
        s.controller.start()
        s.world.answerAll(noAnswer)
        assertEquals(listOf("K01", "M02"), s.info?.choices)
        val asked = s.world.asked.size
        s.controller.continueOn(2)
        assertEquals(asked, s.world.asked.size)
        val none = setup(engine(emptyList()))
        none.controller.start()
        none.world.answerAll(noAnswer)
        assertEquals(emptyList<String>(), none.info?.choices)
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
        s.controller.retarget(SavedEngine("Other", "o-1", listOf("https://other.example.com"), emptyList()))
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
        assertEquals("Continue on K01", Reachability.continueButtonTitle("K01"))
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
