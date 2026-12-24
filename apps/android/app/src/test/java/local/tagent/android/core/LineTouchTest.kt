package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LineTouchTest {
    // 1 px is 1 dp unless a test says otherwise: a 400 x 800 area, the line at its left edge (a touch at x = 8) or right edge (x = 392), at mid height.
    private val area = Area(0f, 0f, 400f, 800f)
    private fun touch(density: Float = 1f) = LineTouch(LineTouch.Config(density))

    // The tap is None here (its default passes it on, tested with the taps below).
    private val everySlot = GestureAssignment(
        mapOf(
            GestureSlot.TAP to GestureAction.NONE,
            GestureSlot.SIDE_SHORT to GestureAction.BACK, GestureSlot.SIDE_LONG to GestureAction.HOME,
            GestureSlot.UP_SHORT to GestureAction.RECENTS, GestureSlot.UP_LONG to GestureAction.NOTIFICATIONS,
            GestureSlot.DOWN_SHORT to GestureAction.QUICK_SETTINGS, GestureSlot.DOWN_LONG to GestureAction.LOCK_SCREEN,
            GestureSlot.HOLD to GestureAction.SELECT,
        ),
    )

    private fun plan(
        assignment: GestureAssignment = GestureAssignment.DEFAULT,
        x: Float = 8f,
        y: Float = 400f,
        dock: LineEdge = LineEdge.LEFT,
        fan: Boolean = false,
        distances: PullDistances = PullDistances.DEFAULT,
        density: Float = 1f,
        on: Area = area,
    ) = LinePlan.of(assignment, x, y, on, density, distances, dock, fan)

    private fun stages(events: List<LineEvent>) = events.filterIsInstance<LineEvent.StageChanged>()
    private fun moves(events: List<LineEvent>) = events.filterIsInstance<LineEvent.PullMove>()

    /** A pull sideways from the left line: down at (8, 400), then moves along y = 400 to each distance in turn; returns the last events. */
    private fun pullTo(t: LineTouch, r: Float, time: Long, fromX: Float = 8f, y: Float = 400f): List<LineEvent> = t.move(fromX + r, y, time)

    // ---- The stages and their thresholds ----

    @Test
    fun theStagesFollowTheRadialDistanceFromWhereTheFingerTouched() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        assertEquals("inside 10 dp nothing starts", emptyList<LineEvent>(), pullTo(t, 9f, 10))
        assertEquals(
            listOf(
                LineEvent.PullStart,
                LineEvent.StageChanged(PullStage.EARLY, null, Region.RIGHT, Haptic.NONE),
                LineEvent.PullMove(10f, 0f, Region.RIGHT, PullStage.EARLY, 10f, null),
            ),
            pullTo(t, 10f, 20),
        )
        assertEquals("EARLY has no action and no tick until 24 dp", listOf(LineEvent.PullMove(23f, 0f, Region.RIGHT, PullStage.EARLY, 23f, null)), pullTo(t, 23f, 30))
        assertEquals(
            "ARMED at 24 dp: the short slot, one tick",
            listOf(
                LineEvent.StageChanged(PullStage.ARMED, GestureSlot.SIDE_SHORT, Region.RIGHT, Haptic.TICK),
                LineEvent.PullMove(24f, 0f, Region.RIGHT, PullStage.ARMED, 24f, GestureSlot.SIDE_SHORT),
            ),
            pullTo(t, 24f, 40),
        )
        assertEquals(listOf(LineEvent.PullMove(71f, 0f, Region.RIGHT, PullStage.ARMED, 71f, GestureSlot.SIDE_SHORT)), pullTo(t, 71f, 50))
        assertEquals(
            "LONG at the long distance (72 dp): the long slot, one tick",
            listOf(
                LineEvent.StageChanged(PullStage.LONG, GestureSlot.SIDE_LONG, Region.RIGHT, Haptic.TICK),
                LineEvent.PullMove(72f, 0f, Region.RIGHT, PullStage.LONG, 72f, GestureSlot.SIDE_LONG),
            ),
            pullTo(t, 72f, 60),
        )
        assertEquals(listOf(LineEvent.PullEnd(GestureSlot.SIDE_LONG, false)), t.up(8f + 72f, 400f, 70))
        assertEquals(PullStage.NONE, t.currentStage)
    }

    @Test
    fun aLiftInEachStageRunsWhatTheStageSays() {
        fun lift(r: Float): GestureSlot? {
            val t = touch()
            t.down(8f, 400f, 0, plan(everySlot))
            pullTo(t, r, 10)
            val events = t.up(8f + r, 400f, 20)
            if (events.isEmpty()) return null // inside the 10 dp circle the touch is only a tap that does nothing
            val end = events.single() as LineEvent.PullEnd
            assertFalse(end.cancelled)
            return end.slot
        }
        assertNull("inside the 10 dp circle", lift(5f))
        assertNull("before 24 dp (EARLY): nothing", lift(23f))
        assertEquals(GestureSlot.SIDE_SHORT, lift(24f))
        assertEquals(GestureSlot.SIDE_SHORT, lift(71f))
        assertEquals(GestureSlot.SIDE_LONG, lift(72f))
        assertEquals(GestureSlot.SIDE_LONG, lift(119f))
        assertEquals("a lift in the ring (120 dp, not 300 ms yet) is the long slot", GestureSlot.SIDE_LONG, lift(130f))
    }

    @Test
    fun aLiftInEachStageOfEachOfTheFourWays() {
        // From the middle of the screen so every way has room; the region is the finger's sector, the slot the stage's.
        val cases = listOf(
            Triple(Region.RIGHT, 1f to 0f, GestureSlot.SIDE_SHORT to GestureSlot.SIDE_LONG),
            Triple(Region.LEFT, -1f to 0f, GestureSlot.SIDE_SHORT to GestureSlot.SIDE_LONG),
            Triple(Region.UP, 0f to -1f, GestureSlot.UP_SHORT to GestureSlot.UP_LONG),
            Triple(Region.DOWN, 0f to 1f, GestureSlot.DOWN_SHORT to GestureSlot.DOWN_LONG),
        )
        for ((region, dir, slots) in cases) {
            fun lift(r: Float): LineEvent.PullEnd {
                val t = touch()
                t.down(200f, 400f, 0, plan(everySlot, x = 200f, y = 400f))
                t.move(200f + dir.first * r, 400f + dir.second * r, 10)
                return t.up(200f + dir.first * r, 400f + dir.second * r, 20).single() as LineEvent.PullEnd
            }
            assertNull("$region 15 dp", lift(15f).slot)
            assertEquals("$region 30 dp", slots.first, lift(30f).slot)
            assertEquals("$region 80 dp", slots.second, lift(80f).slot)
            assertEquals("$region 130 dp (ring)", slots.second, lift(130f).slot)
            val t = touch()
            t.down(200f, 400f, 0, plan(everySlot, x = 200f, y = 400f))
            val first = moves(t.move(200f + dir.first * 30f, 400f + dir.second * 30f, 10)).single()
            assertEquals(region, first.region)
            assertEquals(PullStage.ARMED, first.stage)
        }
    }

    @Test
    fun goingBackUnderAThresholdIsHeldFor8DpAndGivesATick() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        pullTo(t, 80f, 10)
        assertEquals(PullStage.LONG, t.currentStage)
        assertEquals("64 dp is still LONG (72 - 8)", emptyList<LineEvent.StageChanged>(), stages(pullTo(t, 64f, 20)))
        assertEquals(
            "under 64 dp it is ARMED again, with a tick",
            listOf(LineEvent.StageChanged(PullStage.ARMED, GestureSlot.SIDE_SHORT, Region.RIGHT, Haptic.TICK)),
            stages(pullTo(t, 63f, 30)),
        )
        assertEquals("16 dp is still ARMED (24 - 8)", emptyList<LineEvent.StageChanged>(), stages(pullTo(t, 16f, 40)))
        assertEquals(
            "under 16 dp it is NONE: the lens shrinks, nothing runs, a tick",
            listOf(LineEvent.StageChanged(PullStage.NONE, null, Region.RIGHT, Haptic.TICK)),
            stages(pullTo(t, 15f, 50)),
        )
        assertEquals(listOf(LineEvent.PullEnd(null, false)), t.up(8f + 15f, 400f, 60))
    }

    @Test
    fun aCancelledPullDoesNotComeBackAsEarlyAndArmsAgainAt24() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        pullTo(t, 30f, 10)
        pullTo(t, 14f, 20) // NONE, cancelled
        assertEquals("rising again from 14 to 23 shows nothing new", emptyList<LineEvent.StageChanged>(), stages(pullTo(t, 23f, 30)))
        assertEquals(PullStage.NONE, t.currentStage)
        assertEquals(
            listOf(LineEvent.StageChanged(PullStage.ARMED, GestureSlot.SIDE_SHORT, Region.RIGHT, Haptic.TICK)),
            stages(pullTo(t, 24f, 40)),
        )
        // Back into the cancel circle starts the pull afresh: EARLY shows again.
        pullTo(t, 5f, 50)
        assertEquals(listOf(PullStage.EARLY), stages(pullTo(t, 12f, 60)).map { it.stage })
    }

    @Test
    fun aFlickPastEveryThresholdInOneMoveIsOneTickAndTheLongSlot() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        val events = pullTo(t, 150f, 10)
        assertEquals(
            listOf(LineEvent.StageChanged(PullStage.RING, GestureSlot.SIDE_LONG, Region.RIGHT, Haptic.TICK)),
            stages(events),
        )
        assertEquals("the ring started at the move", 310L, t.deadline())
        assertEquals("a flick lifted before the ring ends is the long slot, never the tool", listOf(LineEvent.PullEnd(GestureSlot.SIDE_LONG, false)), t.up(158f, 400f, 200))
    }

    @Test
    fun theThresholdsAreInDpAndFollowTheDensity() {
        val t = touch(2f)
        val p = plan(density = 2f)
        t.down(16f, 800f, 0, p)
        assertEquals("19 px is 9.5 dp", emptyList<LineEvent>(), t.move(16f + 19f, 800f, 10))
        assertEquals(PullStage.EARLY, moves(t.move(16f + 20f, 800f, 20)).single().stage)
        assertEquals(PullStage.EARLY, moves(t.move(16f + 47f, 800f, 30)).single().stage)
        val armed = moves(t.move(16f + 48f, 800f, 40)).single()
        assertEquals(PullStage.ARMED, armed.stage)
        assertEquals("the pull is told in dp", 24f, armed.pullDp, 0.001f)
        assertEquals(PullStage.LONG, moves(t.move(16f + 144f, 800f, 50)).single().stage)
        assertEquals("the ring starts at 120 dp = 240 px", PullStage.RING, moves(t.move(16f + 240f, 800f, 60)).single().stage)
    }

    @Test
    fun theDistanceIsRadialNotPerAxis() {
        val t = touch()
        t.down(200f, 400f, 0, plan(x = 200f, y = 400f))
        // 18 and 18 dp: neither axis reaches 24, the radius is 25.5.
        val events = t.move(218f, 418f, 10)
        assertEquals(PullStage.ARMED, moves(events).single().stage)
        assertEquals("on the diagonal the region is down", Region.DOWN, moves(events).single().region)
        assertEquals(25.455f, moves(events).single().pullDp, 0.01f)
    }

    @Test
    fun theRegionChoosesTheSlotPairWithItsHysteresisAndABorderCrossingTicks() {
        val t = touch()
        t.down(200f, 400f, 0, plan(everySlot, x = 200f, y = 400f))
        fun at(deg: Double, r: Float = 40f, time: Long): List<LineEvent> =
            t.move(200f + (r * Math.cos(Math.toRadians(deg))).toFloat(), 400f + (r * Math.sin(Math.toRadians(deg))).toFloat(), time)
        assertEquals(Region.RIGHT, moves(at(0.0, time = 10)).single().region)
        assertEquals("50 degrees: past the diagonal but inside the 10 degree hysteresis", Region.RIGHT, moves(at(50.0, time = 20)).single().region)
        val crossed = at(60.0, time = 30)
        assertEquals(Region.DOWN, moves(crossed).single().region)
        assertEquals(
            "the border changed the slot: one tick",
            listOf(LineEvent.StageChanged(PullStage.ARMED, GestureSlot.DOWN_SHORT, Region.DOWN, Haptic.TICK)),
            stages(crossed),
        )
    }

    // ---- The pull-out: the ring and the ball ----

    @Test
    fun theBallComesOutAfterTheRingInAnyRegion() {
        // Sideways from the left line, up and down from the middle: 120 dp and 300 ms.
        val cases = listOf(
            Triple(8f to 400f, 1f to 0f, Region.RIGHT),
            Triple(200f to 400f, -1f to 0f, Region.LEFT),
            Triple(200f to 400f, 0f to -1f, Region.UP),
            Triple(200f to 400f, 0f to 1f, Region.DOWN),
        )
        for ((from, dir, region) in cases) {
            val t = touch()
            t.down(from.first, from.second, 0, plan(everySlot, x = from.first, y = from.second))
            val x = from.first + dir.first * 120f
            val y = from.second + dir.second * 120f
            val events = t.move(x, y, 100)
            assertEquals("$region: the ring starts at 120 dp", PullStage.RING, moves(events).single().stage)
            assertEquals(400L, t.deadline())
            assertEquals(0f, t.ringProgress(100), 0.001f)
            assertEquals(0.5f, t.ringProgress(250), 0.001f)
            assertEquals("$region: not yet", emptyList<LineEvent>(), t.tick(399))
            assertEquals(
                "$region: the ball is out, with a click",
                listOf(
                    LineEvent.StageChanged(PullStage.BALL, GestureSlot.HOLD, region, Haptic.CLICK),
                    LineEvent.ToolStart(x, y),
                    LineEvent.ToolMove(x, y, 400),
                ),
                t.tick(400),
            )
            assertEquals(PullStage.BALL, t.currentStage)
            assertEquals(1f, t.ringProgress(500), 0.001f)
            assertNull("no timer once the ball is out", t.deadline())
        }
    }

    @Test
    fun afterTheBallIsOutThereIsNoCancelByReturningAndALiftEndsTheTool() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        pullTo(t, 120f, 100)
        t.tick(400)
        assertEquals(listOf(LineEvent.ToolMove(10f, 400f, 450)), t.move(10f, 400f, 450))
        assertEquals("back at the touch point: still the tool", listOf(LineEvent.ToolMove(8f, 400f, 460)), t.move(8f, 400f, 460))
        assertEquals(listOf(LineEvent.ToolEnd(8f, 400f, 470, false)), t.up(8f, 400f, 470))
    }

    @Test
    fun aLiftAtTheRingsDeadlineIsTheToolAndOneJustBeforeIsTheLongSlot() {
        val at = touch()
        at.down(8f, 400f, 0, plan())
        pullTo(at, 130f, 100)
        at.tick(400)
        assertEquals(listOf(LineEvent.ToolEnd(138f, 400f, 400, false)), at.up(138f, 400f, 400))

        val before = touch()
        before.down(8f, 400f, 0, plan())
        pullTo(before, 130f, 100)
        assertEquals(emptyList<LineEvent>(), before.tick(399))
        assertEquals(listOf(LineEvent.PullEnd(GestureSlot.SIDE_LONG, false)), before.up(138f, 400f, 399))
    }

    @Test
    fun goingBackUnderThePullOutDistanceUndoesTheRingWithoutATickAndItStartsAgain() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        pullTo(t, 130f, 100)
        assertEquals("112 dp is still RING (120 - 8)", emptyList<LineEvent.StageChanged>(), stages(pullTo(t, 112f, 150)))
        assertEquals(400L, t.deadline())
        assertEquals(
            "under it: LONG again, no tick (the ring's start had none either)",
            listOf(LineEvent.StageChanged(PullStage.LONG, GestureSlot.SIDE_LONG, Region.RIGHT, Haptic.NONE)),
            stages(pullTo(t, 111f, 200)),
        )
        assertNull(t.deadline())
        assertEquals(0f, t.ringProgress(250), 0.001f)
        assertEquals(PullStage.RING, moves(pullTo(t, 125f, 300)).single().stage)
        assertEquals("the clock started again", 600L, t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(450))
    }

    @Test
    fun theLongDistanceSettingMovesThePullOut() {
        assertEquals(120f, PullRules.pullOutDp(72), 0f)
        assertEquals(120f, PullRules.pullOutDp(88), 0f)
        assertEquals(132f, PullRules.pullOutDp(100), 0f)
        assertEquals(192f, PullRules.pullOutDp(160), 0f)
        val t = touch()
        t.down(8f, 400f, 0, plan(distances = PullDistances(sideways = 100, up = 72, down = 72)))
        assertEquals("131 dp is still LONG for a 100 dp long distance", PullStage.LONG, moves(pullTo(t, 131f, 10)).single().stage)
        assertEquals(PullStage.RING, moves(pullTo(t, 132f, 20)).single().stage)
    }

    @Test
    fun withTheHoldNoneThereIsNoRingAndNoBallAndTheLongPullIsTheLastStage() {
        val noHold = everySlot.with(GestureSlot.HOLD, GestureAction.NONE)
        val p = plan(noHold)
        assertEquals(Reach.NONE, p.pullOut)
        val t = touch()
        t.down(8f, 400f, 0, p)
        assertEquals(PullStage.LONG, moves(pullTo(t, 300f, 10)).single().stage)
        assertNull(t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(100000))
        assertEquals(0f, t.ringProgress(100000), 0f)
        assertEquals(listOf(LineEvent.PullEnd(GestureSlot.SIDE_LONG, false)), t.up(308f, 400f, 20))
    }

    @Test
    fun aWayWithNoRoomHasNoPullOutThere() {
        // 100 dp from the top: up has 100 dp of room, the pull-out needs 120 + 12.
        val near = plan(everySlot, x = 200f, y = 100f)
        assertNull(near.pullOut.up)
        assertEquals(120f, near.pullOut.down!!, 0f)
        assertEquals(120f, near.pullOut.left!!, 0f)
        assertEquals(120f, near.pullOut.right!!, 0f)
        val t = touch()
        t.down(200f, 100f, 0, near)
        assertEquals("up has its long stage (shortened to the room) but no ring", PullStage.LONG, moves(t.move(200f, 100f - 95f, 10)).single().stage)
        assertNull(t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(5000))
        t.up(200f, 5f, 20)
        // The same at the bottom, and the exact edge of the rule: 132 dp of room is enough, 131.9 is not.
        assertNull(plan(everySlot, x = 200f, y = 700f).pullOut.down)
        assertEquals(120f, plan(everySlot, x = 200f, y = 800f - 132f).pullOut.down!!, 0f)
        assertNull(plan(everySlot, x = 200f, y = 800f - 131.9f).pullOut.down)
        // Pulling left from a line at the left edge has no room either; inward it always has.
        assertNull(plan(x = 8f).pullOut.left)
        assertEquals(120f, plan(x = 8f).pullOut.right!!, 0f)
    }

    @Test
    fun aRegionThatLosesItsPullOutFallsBackToItsLongStageWhenTheFingerTurns() {
        // From (200, 100): pulled right to the ring, then swung up (no room): the ring goes, the stage is up's.
        val t = touch()
        t.down(200f, 100f, 0, plan(everySlot, x = 200f, y = 100f))
        assertEquals(PullStage.RING, moves(t.move(200f + 125f, 100f, 10)).single().stage)
        val swung = t.move(200f, 100f - 90f, 20)
        assertEquals(Region.UP, moves(swung).single().region)
        assertEquals(PullStage.LONG, moves(swung).single().stage)
        assertNull(t.deadline())
    }

    @Test
    fun theSameRulesOnTheRightLineAreTheLeftLinesMirrored() {
        fun run(dock: LineEdge, sign: Float): List<Any?> {
            val x = if (dock == LineEdge.LEFT) 8f else 392f
            val t = touch()
            t.down(x, 400f, 0, plan(everySlot, x = x, y = 400f, dock = dock))
            val seen = mutableListOf<Any?>()
            for ((i, r) in listOf(9f, 10f, 24f, 72f, 90f, 120f, 63f, 15f).withIndex()) {
                for (e in t.move(x + sign * r, 400f, 10L * (i + 1))) {
                    seen.add(
                        when (e) {
                            is LineEvent.PullMove -> Triple(e.stage, e.slot, e.pullDp)
                            is LineEvent.StageChanged -> Triple(e.stage, e.slot, e.haptic)
                            else -> e
                        },
                    )
                }
            }
            seen.addAll(t.up(x + sign * 15f, 400f, 100))
            return seen
        }
        assertEquals(run(LineEdge.LEFT, 1f), run(LineEdge.RIGHT, -1f))
        // And the ring and the ball.
        val right = touch()
        right.down(392f, 400f, 0, plan(x = 392f, dock = LineEdge.RIGHT))
        right.move(392f - 125f, 400f, 10)
        assertEquals(310L, right.deadline())
        assertEquals(LineEvent.ToolStart(267f, 400f), right.tick(310)[1])
    }

    @Test
    fun theRegionIsForgottenInsideTheCancelCircle() {
        val t = touch()
        t.down(200f, 400f, 0, plan(everySlot, x = 200f, y = 400f))
        t.move(200f + 40f, 400f, 10)
        val back = t.move(200f + 5f, 400f, 20)
        assertNull(moves(back).single().region)
        // Going out the other way is a fresh region: left, not held to right by the hysteresis.
        assertEquals(Region.LEFT, moves(t.move(200f - 40f, 400f, 30)).single().region)
    }

    // ---- Touches that begin anywhere in the line's box ----

    @Test
    fun aTouchThatBeginsAtAnyPointOfTheBoxMeasuresFromThere() {
        val d = 2.75f
        val phone = Area(0f, 66f, 1080f, 2250f)
        val centre = LinePlace.centreY(LineHome.DEFAULT, phone, 40f * d, 64f * d, null, 16f * d)
        for (edge in LineEdge.entries) {
            val box = LinePlace.box(edge, centre, phone, d, 0f, 16f, 64f)
            val corners = listOf(
                box.left + 1f to box.top + 1f, box.right - 1f to box.top + 1f, box.left + 1f to box.bottom - 1f, box.right - 1f to box.bottom - 1f,
                (box.left + box.right) / 2f to centre,
            )
            for ((x, y) in corners) {
                val inward = if (edge == LineEdge.LEFT) 1f else -1f
                val p = plan(GestureAssignment.DEFAULT, x, y, edge, density = d, on = phone)
                val t = touch(d)
                t.down(x, y, 0, p)
                val armed = moves(t.move(x + inward * 30f * d, y, 10)).single()
                assertEquals("$edge from ($x, $y)", PullStage.ARMED, armed.stage)
                assertEquals(30f, armed.pullDp, 0.01f)
                assertEquals(Region.RIGHT.takeIf { edge == LineEdge.LEFT } ?: Region.LEFT, armed.region)
                assertEquals(listOf(LineEvent.PullEnd(GestureSlot.SIDE_SHORT, false)), t.up(x + inward * 30f * d, y, 20))
                // The ball comes out 120 dp from the touch point, whatever the point.
                val u = touch(d)
                u.down(x, y, 100, p)
                u.move(x + inward * 121f * d, y, 110)
                assertEquals(410L, u.deadline())
            }
        }
    }

    // ---- The long press: the fan and Place ----

    @Test
    fun theLongPressOpensTheFanAndTheTouchGoesOnAsTheFans() {
        val t = touch()
        t.down(8f, 400f, 0, plan(fan = true))
        assertEquals(500L, t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(499))
        assertEquals(listOf(LineEvent.FanOpen(8f, 400f)), t.tick(500))
        assertNull(t.deadline())
        assertEquals(listOf(LineEvent.FanMove(100f, 300f, 600)), t.move(100f, 300f, 600))
        assertEquals(listOf(LineEvent.FanEnd(100f, 300f, 700, false)), t.up(100f, 300f, 700))
        // A cancelled touch closes it.
        val c = touch()
        c.down(8f, 400f, 0, plan(fan = true))
        c.tick(500)
        c.move(50f, 400f, 520)
        assertEquals(listOf(LineEvent.FanEnd(50f, 400f, 530, true)), c.cancel(530))
    }

    @Test
    fun theFansToolButtonHandsTheTouchToTheToolAndPlaceToPlace() {
        val tool = touch()
        tool.down(8f, 400f, 0, plan(fan = true))
        tool.tick(500)
        tool.move(300f, 200f, 700)
        assertEquals(listOf(LineEvent.ToolStart(300f, 200f), LineEvent.ToolMove(300f, 200f, 800)), tool.fanToTool(800))
        assertEquals(emptyList<LineEvent>(), tool.fanToTool(900))
        assertEquals(listOf(LineEvent.ToolEnd(300f, 200f, 900, false)), tool.up(300f, 200f, 900))

        val place = touch()
        place.down(8f, 400f, 0, plan(fan = true))
        place.tick(500)
        place.move(380f, 300f, 700) // the fan's Place button is on the far edge: the finger is in the right half
        assertEquals(
            "the line is picked up at the half the finger is in",
            listOf(LineEvent.PlaceStart(LineEdge.RIGHT), LineEvent.PlaceMove(380f, 300f, LineEdge.RIGHT, Haptic.NONE)),
            place.fanToPlace(),
        )
        assertEquals(listOf(LineEvent.PlaceDrop(380f, 300f, LineEdge.RIGHT, false)), place.up(380f, 300f, 800))
        assertEquals(emptyList<LineEvent>(), touch().fanToPlace())
    }

    @Test
    fun withTheFanOffTheLongPressStartsPlaceAndTheEdgeFollowsTheFingersHalf() {
        val t = touch()
        t.down(8f, 400f, 0, plan(fan = false))
        assertEquals(
            listOf(LineEvent.PlaceStart(LineEdge.LEFT, Haptic.HEAVY_CLICK), LineEvent.PlaceMove(8f, 400f, LineEdge.LEFT, Haptic.NONE)),
            t.tick(500),
        )
        assertEquals("still the left half: no tick", listOf(LineEvent.PlaceMove(150f, 300f, LineEdge.LEFT, Haptic.NONE)), t.move(150f, 300f, 600))
        assertEquals("the right half: the edge changes, a tick", listOf(LineEvent.PlaceMove(250f, 350f, LineEdge.RIGHT, Haptic.TICK)), t.move(250f, 350f, 610))
        assertEquals(listOf(LineEvent.PlaceMove(390f, 500f, LineEdge.RIGHT, Haptic.NONE)), t.move(390f, 500f, 620))
        assertEquals("back to the left half: a tick again", listOf(LineEvent.PlaceMove(100f, 520f, LineEdge.LEFT, Haptic.TICK)), t.move(100f, 520f, 630))
        assertEquals(listOf(LineEvent.PlaceDrop(100f, 520f, LineEdge.LEFT, false)), t.up(100f, 520f, 700))

        val c = touch()
        c.down(392f, 400f, 0, plan(x = 392f, dock = LineEdge.RIGHT))
        assertEquals(LineEvent.PlaceStart(LineEdge.RIGHT), c.tick(500)[0])
        c.move(50f, 100f, 520)
        assertEquals("cancelled: the old home stays, the drop is told so", listOf(LineEvent.PlaceDrop(50f, 100f, LineEdge.LEFT, true)), c.cancel(530))
    }

    @Test
    fun aTapWithoutMovingDropsThePlacedLineWhereItIs() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        t.tick(500)
        assertEquals(listOf(LineEvent.PlaceDrop(8f, 400f, LineEdge.LEFT, false)), t.up(8f, 400f, 600))
    }

    @Test
    fun theLongPressStopsCountingPastTheHoldSlopAndAPullTakesOver() {
        val t = touch()
        t.down(8f, 400f, 0, plan(fan = true))
        assertEquals(emptyList<LineEvent>(), t.move(8f + 7f, 400f, 100)) // past 6 dp: no long press, not yet a pull (10 dp)
        assertNull(t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(500))
        assertEquals(LineEvent.PullStart, t.move(8f + 12f, 400f, 600)[0])
    }

    // ---- Taps ----

    @Test
    fun aTapAndADoubleTapWaitForEachOther() {
        val both = everySlot.with(GestureSlot.TAP, GestureAction.BACK).with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        val t = touch()
        t.down(8f, 400f, 0, plan(both))
        assertEquals("a tap waits for a second one", emptyList<LineEvent>(), t.up(10f, 402f, 60))
        assertEquals(310L, t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(309))
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.tick(310))
        assertNull(t.deadline())
        // Two taps: the double tap.
        t.down(8f, 400f, 1000, plan(both))
        t.up(8f, 400f, 1040)
        t.down(9f, 401f, 1290, plan(both))
        assertEquals("a second touch at the wait's last moment is still the second tap", listOf(LineEvent.Tapped(GestureSlot.DOUBLE_TAP, 9f, 401f)), t.up(9f, 401f, 1330))
        // A second touch after the wait: the first tap is told with it, the new one waits again.
        t.down(8f, 400f, 2000, plan(both))
        t.up(8f, 400f, 2040)
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.down(8f, 400f, 2291, plan(both)))
    }

    @Test
    fun aSecondTouchThatBecomesAPullTellsTheFirstTapAtOnce() {
        val both = everySlot.with(GestureSlot.TAP, GestureAction.BACK).with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        val t = touch()
        t.down(8f, 400f, 0, plan(both))
        t.up(8f, 400f, 40)
        t.down(8f, 400f, 100, plan(both))
        val events = t.move(8f + 12f, 400f, 120)
        assertEquals(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f), events[0])
        assertEquals(LineEvent.PullStart, events[1])
    }

    @Test
    fun withTheDoubleTapNoneATapFiresAtOnceAndWithBothNoneNothingHappensAndNothingWaits() {
        val tapOnly = everySlot.with(GestureSlot.TAP, GestureAction.BACK)
        val t = touch()
        t.down(8f, 400f, 0, plan(tapOnly))
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.up(8f, 400f, 50))
        assertNull(t.deadline())

        val none = touch()
        none.down(8f, 400f, 0, plan(everySlot))
        assertEquals(emptyList<LineEvent>(), none.up(8f, 400f, 50))
        assertNull(none.deadline())

        // A double tap only: the first tap waits, fires nothing, and sets no timer.
        val doubleOnly = everySlot.with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        val d = touch()
        d.down(8f, 400f, 0, plan(doubleOnly))
        d.up(8f, 400f, 50)
        assertNull(d.deadline())
        d.down(8f, 400f, 100, plan(doubleOnly))
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.DOUBLE_TAP, 8f, 400f)), d.up(8f, 400f, 150))
    }

    @Test
    fun aLiftWithinTheSlopIsATapAndOneBeyondItWithoutAPullDoesNothing() {
        val t = touch()
        val tap = everySlot.with(GestureSlot.TAP, GestureAction.BACK)
        t.down(8f, 400f, 0, plan(tap))
        t.move(8f, 400f + 8f, 20)
        assertEquals("8 dp is the tap's slop", listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.up(8f, 408f, 40))
        t.down(8f, 400f, 100, plan(tap))
        t.move(8f, 400f + 9.5f, 120) // past the slop, inside the 10 dp circle
        assertEquals(emptyList<LineEvent>(), t.up(8f, 409.5f, 140))
    }

    @Test
    fun theDefaultTapPassesAtTheLiftWithThePointWhereTheFingerWentDown() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        t.move(10f, 403f, 20)
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.up(10f, 403f, 40))
        assertNull("nothing waits", t.deadline())
        // A pull is no tap.
        t.down(8f, 400f, 100, plan())
        assertTrue((pullTo(t, 40f, 110) + t.up(48f, 400f, 130)).none { it is LineEvent.Tapped })
    }

    @Test
    fun withADoubleTapActionThePassingTapWaitsAndADoubleTapPassesNothing() {
        val a = GestureAssignment.DEFAULT.with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        val t = touch()
        t.down(8f, 400f, 0, plan(a))
        assertEquals(emptyList<LineEvent>(), t.up(8f, 400f, 50))
        assertEquals(300L, t.deadline())
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.TAP, 8f, 400f)), t.tick(300))
        t.down(8f, 400f, 1000, plan(a))
        t.up(8f, 400f, 1040)
        t.down(9f, 402f, 1100, plan(a))
        assertEquals(listOf(LineEvent.Tapped(GestureSlot.DOUBLE_TAP, 9f, 402f)), t.up(9f, 402f, 1140))
        assertNull(t.deadline())
    }

    @Test
    fun aWaitingPassingTapIsDroppedWhenAFingerIsBackOnTheLine() {
        val a = GestureAssignment.DEFAULT.with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        // The second touch becomes a pull, or a long press.
        val pull = touch()
        pull.down(8f, 400f, 0, plan(a))
        pull.up(8f, 400f, 40)
        pull.down(8f, 400f, 100, plan(a))
        assertTrue(pullTo(pull, 40f, 120).none { it is LineEvent.Tapped })
        val held = touch()
        held.down(8f, 400f, 0, plan(a))
        held.up(8f, 400f, 40)
        held.down(8f, 400f, 100, plan(a))
        assertTrue(held.tick(600).none { it is LineEvent.Tapped })
        // A touch after the wait, before the clock told the first tap.
        val late = touch()
        late.down(8f, 400f, 0, plan(a))
        late.up(8f, 400f, 40)
        assertEquals(emptyList<LineEvent>(), late.down(8f, 400f, 291, plan(a)))
    }

    // ---- A cancelled touch ----

    @Test
    fun aCancelledTouchEndsWhatIsOpenAndRunsNothing() {
        val t = touch()
        t.down(8f, 400f, 0, plan())
        pullTo(t, 50f, 10)
        assertEquals(listOf(LineEvent.PullEnd(null, true)), t.cancel(20))
        assertEquals(PullStage.NONE, t.currentStage)
        assertNull(t.deadline())

        val ring = touch()
        ring.down(8f, 400f, 0, plan())
        pullTo(ring, 130f, 10)
        assertEquals(listOf(LineEvent.PullEnd(null, true)), ring.cancel(20))
        assertNull(ring.deadline())
        assertEquals(emptyList<LineEvent>(), ring.tick(1000))

        val tool = touch()
        tool.down(8f, 400f, 0, plan())
        pullTo(tool, 130f, 10)
        tool.tick(310)
        tool.move(150f, 410f, 320)
        assertEquals(listOf(LineEvent.ToolEnd(150f, 410f, 330, true)), tool.cancel(330))

        val idle = touch()
        idle.down(8f, 400f, 0, plan())
        assertEquals("a touch cancelled before anything: nothing", emptyList<LineEvent>(), idle.cancel(10))
        assertEquals(emptyList<LineEvent>(), idle.up(8f, 400f, 20))
    }

    @Test
    fun aCancelledFirstTapIsNotToldAndANewTouchWhileOneIsOpenEndsTheOldOne() {
        val both = everySlot.with(GestureSlot.TAP, GestureAction.BACK).with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN)
        val t = touch()
        t.down(8f, 400f, 0, plan(both))
        t.up(8f, 400f, 40)
        t.cancel(60)
        assertNull("the waiting tap is dropped", t.deadline())
        assertEquals(emptyList<LineEvent>(), t.tick(500))

        val open = touch()
        open.down(8f, 400f, 0, plan())
        pullTo(open, 50f, 10)
        assertEquals("a lost lift: the old pull ends cancelled", listOf(LineEvent.PullEnd(null, true)), open.down(8f, 400f, 100, plan()))
    }

    // ---- Which slots tick ----

    @Test
    fun aRegionThatDoesNothingHasNoTicksButTheBallStillComesOut() {
        val quiet = everySlot.with(GestureSlot.SIDE_SHORT, GestureAction.NONE).with(GestureSlot.SIDE_LONG, GestureAction.NONE)
        val t = touch()
        t.down(8f, 400f, 0, plan(quiet))
        assertEquals(setOf(Haptic.NONE), stages(pullTo(t, 30f, 10)).map { it.haptic }.toSet())
        assertEquals("the slot is told, its action is None", GestureSlot.SIDE_SHORT, (t.up(38f, 400f, 20).single() as LineEvent.PullEnd).slot)
        val u = touch()
        u.down(8f, 400f, 0, plan(quiet))
        pullTo(u, 125f, 10)
        assertEquals(LineEvent.ToolStart(133f, 400f), u.tick(310)[1])
    }

    @Test
    fun aRegionWhoseShortAndLongAreOneActionHasNoLongStageAndNoTick() {
        // The default up: OPEN_APP for both.
        val t = touch()
        t.down(200f, 400f, 0, plan(x = 200f, y = 400f))
        val armed = t.move(200f, 400f - 24f, 10)
        assertEquals(listOf(LineEvent.StageChanged(PullStage.ARMED, GestureSlot.UP_SHORT, Region.UP, Haptic.TICK)), stages(armed))
        assertEquals("no stage and no tick at 72 dp", emptyList<LineEvent.StageChanged>(), stages(t.move(200f, 400f - 90f, 20)))
        assertEquals(listOf(LineEvent.PullEnd(GestureSlot.UP_SHORT, false)), t.up(200f, 310f, 30))
        // The ring still comes from the ARMED stage at 120 dp.
        val u = touch()
        u.down(200f, 400f, 0, plan(x = 200f, y = 400f))
        assertEquals(listOf(LineEvent.StageChanged(PullStage.RING, GestureSlot.UP_SHORT, Region.UP, Haptic.TICK)), stages(u.move(200f, 400f - 125f, 10)))
    }
}
