package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LensLookTest {
    private val delta = 0.0005f

    /** The outline's samples of the reference picture: px from the edge at s px from the lens centre, 3 px = 1 dp (the owner's phone screenshot, measured 2026-12-13). */
    private val measured = listOf(0 to 72.8, 50 to 69.6, 90 to 61.1, 130 to 48.9, 170 to 35.6, 210 to 24.5, 250 to 15.9, 290 to 9.6, 330 to 5.4, 370 to 2.7, 410 to 1.2)

    private val back = LensMark.Chevron
    private val home = LensMark.Icon(7)
    private val recents = LensMark.Icon(9)

    private fun xs(points: FloatArray) = List(points.size / 2) { points[it * 2] }
    private fun ys(points: FloatArray) = List(points.size / 2) { points[it * 2 + 1] }

    // ---- The shape ----

    @Test
    fun theDepthFollowsTheMeasuredOutlineWithinHalfADpAtThreePixelsADp() {
        // The fit of the picture's outline by one bell is within 0.5 dp (1.5 px); the largest difference is 1.13 px, at s = 90 px.
        var worst = 0.0
        for ((px, expected) in measured) {
            val got = LensLook.depth(px / 3f, LensLook.PEAK_DP, LensLook.SIGMA_DP) * 3.0
            assertEquals("depth at s = $px px", expected, got, 1.5)
            worst = maxOf(worst, Math.abs(expected - got))
        }
        assertTrue("worst difference $worst px", worst < 1.2)
        assertEquals("the peak, 72.8 px", 72.8, LensLook.PEAK_DP * 3.0, 0.15)
    }

    @Test
    fun theBellHasTheMeasuredHeights() {
        val half = LensLook.PEAK_DP / 2f
        // The width at half the depth: about 111 dp (113 from the exact bell; the picture's own fit is 111); at 0.4 dp deep about 275 dp.
        val s = Math.sqrt(2.0 * Math.log(2.0)) * LensLook.SIGMA_DP
        assertEquals(half, LensLook.depth(s.toFloat(), LensLook.PEAK_DP), 0.001f)
        assertEquals(111.0, 2 * s, 2.5)
        val t = LensLook.SIGMA_DP * Math.sqrt(2.0 * Math.log(LensLook.PEAK_DP / 0.4))
        assertEquals(275.0, 2 * t, 2.0)
        assertEquals("symmetric", LensLook.depth(-37f, 24.3f), LensLook.depth(37f, 24.3f), delta)
        assertEquals("the sampled span ends where the lens is about 0.2 dp deep", 0.2, LensLook.depth(LensLook.SPAN_DP, LensLook.PEAK_DP).toDouble(), 0.05)
    }

    @Test
    fun theOutlineIsSymmetricAndCutAtTheEdge() {
        val p = LensLook.profile(LensSide.RIGHT, 400f, 500f, 24.3f)
        // 2 edge points and 76 samples every 4 dp from 150 dp above the centre to 150 below.
        assertEquals((2 + 76) * 2, p.size)
        assertEquals(400f, p[0], delta)
        assertEquals(350f, p[1], delta)
        assertEquals(400f, p[p.size - 2], delta)
        assertEquals(650f, p[p.size - 1], delta)
        val x = xs(p)
        val y = ys(p)
        for (i in 1 until y.size - 1) {
            assertTrue("every sample is inside the edge", x[i] <= 400f && x[i] >= 400f - 24.3f - delta)
            assertEquals("a point and the one opposite it", x[i], x[y.size - 1 - i], 0.0005f)
            assertEquals(y[i] - 500f, -(y[y.size - 1 - i] - 500f), 0.0005f)
        }
        for (i in 2 until y.size - 1) assertEquals("every 4 dp", 4f, y[i] - y[i - 1], 0.0005f)
        // The deepest points are the two nearest the centre, 2 dp off it (the samples are at 4 dp steps from 150 dp above: 2 dp either side of the centre).
        val deepest = x.drop(1).dropLast(1).min()
        assertEquals(400f - LensLook.depth(2f, 24.3f), deepest, delta)
        assertEquals(500f - 2f, y[x.indexOf(deepest)], delta)
    }

    @Test
    fun theLeftEdgeIsTheMirrorOfTheRight() {
        val right = LensLook.profile(LensSide.RIGHT, 411f, 321f, 30f, 48f)
        val left = LensLook.profile(LensSide.LEFT, 0f, 321f, 30f, 48f)
        assertEquals(left.size, right.size)
        for (i in 0 until left.size / 2) {
            assertEquals("y", left[i * 2 + 1], right[i * 2 + 1], delta)
            assertEquals("x mirrored about the middle of the screen", 411f - left[i * 2], right[i * 2], 0.001f)
        }
        // The left lens reaches to the right, the right lens to the left.
        assertTrue(xs(left).all { it >= 0f })
        assertTrue(xs(right).all { it <= 411f })
    }

    @Test
    fun aLensNearTheTopOrTheBottomIsCutAtTheScreen() {
        // The centre 20 dp from the top of the screen: the upper 130 dp of the bell is off the screen.
        val top = LensLook.profile(LensSide.LEFT, 0f, 20f, 24.3f, top = 0f, bottom = 800f)
        assertEquals(0f, top[1], delta)
        assertEquals(0f, top[0], delta)
        assertTrue("nothing above the top", ys(top).all { it >= 0f })
        assertEquals("the cut keeps the lens's depth at the cut: depth(-20)", LensLook.depth(-20f, 24.3f), top[2], 0.0005f)
        assertEquals("the lens still reaches its full depth near its centre", LensLook.depth(2f, 24.3f), xs(top).max(), delta)
        assertEquals(170f, top[top.size - 1], delta)
        // And at the bottom.
        val bottom = LensLook.profile(LensSide.RIGHT, 400f, 790f, 24.3f, top = 0f, bottom = 800f)
        assertEquals(800f, bottom[bottom.size - 1], delta)
        assertEquals(640f, bottom[1], delta)
        assertTrue(ys(bottom).all { it <= 800f })
        assertEquals(LensLook.depth(10f, 24.3f), 400f - bottom[bottom.size - 4], 0.0005f)
        // A cut at a place between two samples is exact, and still every sample after it is on the 4 dp grid.
        val odd = LensLook.profile(LensSide.LEFT, 0f, 100f, 24.3f, top = 13f)
        assertEquals(13f, odd[1], delta)
        assertEquals(13f, odd[3], delta)
        assertEquals("the next sample is on the grid", 14f, odd[5], delta)
        assertTrue(ys(odd).drop(1).dropLast(1).zipWithNext().all { (a, b) -> b - a > 0f })
        // Out of range, or no depth: nothing.
        assertEquals(0, LensLook.profile(LensSide.LEFT, 0f, 500f, 24.3f, top = 0f, bottom = 100f).size)
        assertEquals(0, LensLook.profile(LensSide.LEFT, 0f, 500f, 0f).size)
        assertEquals(0, LensLook.profile(LensSide.LEFT, 0f, 500f, -3f).size)
    }

    // ---- The chevron ----

    /** The ink box of a chevron: the points and half the stroke around them (round caps and joins reach half a stroke past each point). */
    private class Ink(val points: FloatArray, scale: Float) {
        val r = LensLook.CHEVRON_STROKE_DP * scale / 2f
        val minX = xs(points).min() - r
        val maxX = xs(points).max() + r
        val minY = ys(points).min() - r
        val maxY = ys(points).max() + r
        private fun xs(p: FloatArray) = List(p.size / 2) { p[it * 2] }
        private fun ys(p: FloatArray) = List(p.size / 2) { p[it * 2 + 1] }
    }

    @Test
    fun theChevronsBoxAndTipAreTheMeasuredOnesAtTheLeftAndRightEdges() {
        // The left edge: the tip points to the right.
        val left = Ink(LensLook.chevron(LensSide.LEFT, 0f, 300f, LensLook.PEAK_DP), 1f)
        assertEquals("the tip, 15.3 dp from the edge", 15.3f, left.maxX, 0.1f)
        assertEquals("the open ends, 9.7 dp from the edge", 9.7f, left.minX, 0.1f)
        assertEquals("13 dp tall", 13f, left.maxY - left.minY, 0.1f)
        assertEquals("centred on the lens", 300f, (left.maxY + left.minY) / 2f, 0.01f)
        assertEquals("the box is centred 12.5 dp from the edge", 12.5f, (left.maxX + left.minX) / 2f, 0.1f)
        // The right edge: mirrored, the tip points to the left.
        val right = Ink(LensLook.chevron(LensSide.RIGHT, 411f, 300f, LensLook.PEAK_DP), 1f)
        assertEquals(411f - 15.3f, right.minX, 0.1f)
        assertEquals(411f - 9.7f, right.maxX, 0.1f)
        assertEquals(13f, right.maxY - right.minY, 0.1f)
        val p = LensLook.chevron(LensSide.RIGHT, 411f, 300f, LensLook.PEAK_DP)
        assertTrue("the tip is the middle point, further from the edge than the ends", p[2] < p[0] && p[2] < p[4] && p[3] == 300f)
        assertEquals("the ends above and below, level", p[0], p[4], delta)
        assertEquals(300f - 5.4f, p[1], 0.01f)
        assertEquals(300f + 5.4f, p[5], 0.01f)
    }

    @Test
    fun theChevronKeepsItsPlaceInProportionAtAnotherDepthAndShrinksAboutItsCentre() {
        val deep = LensLook.chevron(LensSide.LEFT, 0f, 100f, 30f)
        assertEquals("the centre of the box moves with the depth", 30f * 12.5f / 24.3f, (deep[2] + deep[0]) / 2f, 0.001f)
        val early = LensLook.chevron(LensSide.LEFT, 0f, 100f, 12f, scale = 0.7f)
        val full = LensLook.chevron(LensSide.LEFT, 0f, 100f, 12f)
        val centre = 12f * 12.5f / 24.3f
        assertEquals("the centre stays", centre, (early[2] + early[0]) / 2f, 0.001f)
        assertEquals("70% of the height", 0.7f * (full[5] - full[1]), early[5] - early[1], 0.001f)
        assertEquals("70% of the width", 0.7f * (full[2] - full[0]), early[2] - early[0], 0.001f)
    }

    @Test
    fun anUpOrDownChevronPointsUpOrDown() {
        val up = LensLook.chevron(LensSide.LEFT, 0f, 200f, LensLook.PEAK_DP, LensWay.UP)
        val down = LensLook.chevron(LensSide.LEFT, 0f, 200f, LensLook.PEAK_DP, LensWay.DOWN)
        // Points are the end on one side, the tip, the end on the other side.
        assertTrue("up: the tip is the highest point", up[3] < up[1] && up[3] < up[5])
        assertTrue("down: the tip is the lowest point", down[3] > down[1] && down[3] > down[5])
        assertEquals(up[2], down[2], delta)
        assertEquals("the same size, turned a quarter", 5.4f, up[4] - up[2], 0.01f)
        assertEquals(12.5f, up[2], 0.01f)
        assertEquals(200f, (up[3] + up[1]) / 2f, 0.01f)
        // The same at the right edge: x is the mirror, the direction is the same.
        val right = LensLook.chevron(LensSide.RIGHT, 400f, 200f, LensLook.PEAK_DP, LensWay.UP)
        assertEquals(400f - 12.5f, right[2], 0.01f)
        assertTrue(right[3] < right[1])
    }

    // ---- The stages ----

    @Test
    fun theStageFollowsTheDistanceAndTheThresholdsGiven() {
        val at = { d: Float -> LensLook.stageOf(LensPull(d)) }
        assertNull(at(0f))
        assertNull(at(9.9f))
        assertEquals(LensStage.EARLY, at(10f))
        assertEquals(LensStage.EARLY, at(23.9f))
        assertEquals(LensStage.ARMED, at(24f))
        assertEquals(LensStage.ARMED, at(71.9f))
        assertEquals(LensStage.LONG, at(72f))
        assertEquals(LensStage.LONG, at(300f))
        // Another long distance; no long stage at all.
        assertEquals(LensStage.ARMED, LensLook.stageOf(LensPull(100f, longDp = 140f)))
        assertEquals(LensStage.LONG, LensLook.stageOf(LensPull(140f, longDp = 140f)))
        assertEquals(LensStage.ARMED, LensLook.stageOf(LensPull(500f, longDp = null)))
    }

    @Test
    fun theDepthGrowsFromNothingAt10DpToTheMeasuredDepthAt24DpAndThirtyAtTheLongDistance() {
        val d = { x: Float, long: Float? -> LensLook.depthAt(LensPull(x, longDp = long)) }
        assertEquals(0f, d(0f, 72f), delta)
        assertEquals("nothing at the early distance itself", 0f, d(10f, 72f), delta)
        assertEquals(24.3f, d(24f, 72f), delta)
        assertEquals(30f, d(72f, 72f), delta)
        assertEquals("it stays at 30 past the long distance (up to the pull-out)", 30f, d(120f, 72f), delta)
        assertEquals(30f, d(400f, 72f), delta)
        // Between: growing, eased out (more than the straight line at the middle of each leg), never past the next stage's depth.
        var last = 0f
        var x = 10.5f
        while (x <= 90f) {
            val now = d(x, 72f)
            assertTrue("grows with the pull at $x", now >= last)
            assertTrue(now <= 30f + delta)
            last = now
            x += 0.5f
        }
        assertTrue("early leg is eased out", d(17f, 72f) > 24.3f / 2f)
        assertTrue("but not there yet", d(17f, 72f) < 24.3f)
        assertTrue("long leg is eased out", d(48f, 72f) > (24.3f + 30f) / 2f)
        assertTrue(d(48f, 72f) < 30f)
        assertEquals("the early frame of the prototype, 12 dp deep, is a pull of about 14 dp", 12f, d(14f, 72f), 0.7f)
        // Another long distance moves the second leg; thresholds are the caller's.
        assertEquals(30f, d(140f, 140f), delta)
        assertTrue(d(100f, 140f) in 24.3f..30f)
        assertEquals("no long stage: the armed depth stays", 24.3f, d(300f, null), delta)
        assertEquals(24.3f, LensLook.depthAt(LensPull(30f, earlyDp = 12f, armedDp = 30f)), delta)
        // A long distance not past the armed one: nothing to grow into, the deeper lens at once.
        assertEquals(30f, LensLook.depthAt(LensPull(40f, longDp = 24f)), delta)
    }

    @Test
    fun noLensBeforeTheEarlyDistance() {
        assertNull(LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(9f), back, home))
        assertNull(LensLook.spec(LensSide.RIGHT, 500f, LensWay.UP, LensPull(0f), back, home))
    }

    @Test
    fun theEarlyStageIsTheShallowLensWithAGreyArrowTurnedToTheWay() {
        val sideways = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(14f), back, home)!!
        assertEquals(LensMark.Chevron, sideways.mark)
        assertEquals(0xFFBDBDBD.toInt(), sideways.markColour)
        assertEquals(0.7f, sideways.markScale, delta)
        assertEquals(LensWay.SIDEWAYS, sideways.markWay)
        assertEquals(500f, sideways.centreY, delta)
        assertEquals(LensLook.SIGMA_DP, sideways.sigmaDp, delta)
        assertTrue(sideways.depthDp in 1f..24.3f)
        assertTrue(!sideways.ghost && sideways.ringProgress == 0f)
        // Whatever the slot is, the early arrow is the grey chevron.
        val other = LensLook.spec(LensSide.LEFT, 500f, LensWay.DOWN, LensPull(14f), recents, home)!!
        assertEquals(LensMark.Chevron, other.mark)
        assertEquals(LensWay.DOWN, other.markWay)
    }

    @Test
    fun theArmedStageIsTheFullLensWithTheSlotsMark() {
        val backLens = LensLook.spec(LensSide.RIGHT, 500f, LensWay.SIDEWAYS, LensPull(24f), back, home)!!
        assertEquals(24.3f, backLens.depthDp, delta)
        assertEquals(LensMark.Chevron, backLens.mark)
        assertEquals(0xFFFFFFFF.toInt(), backLens.markColour)
        assertEquals(1f, backLens.markScale, delta)
        assertEquals(LensSide.RIGHT, backLens.side)
        // A slot other than Back shows its icon in white instead of the chevron.
        val icon = LensLook.spec(LensSide.LEFT, 500f, LensWay.UP, LensPull(40f), recents, home)!!
        assertEquals(recents, icon.mark)
        assertEquals(0xFFFFFFFF.toInt(), icon.markColour)
        assertEquals(LensWay.SIDEWAYS, icon.markWay)
    }

    @Test
    fun theLongStageIsDeeperAndCarriesTheLongActionsIconInWhite() {
        val long = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(80f), back, home)!!
        assertEquals(30f, long.depthDp, delta)
        assertEquals(home, long.mark)
        assertEquals(0xFFFFFFFF.toInt(), long.markColour)
        assertEquals(LensLook.SIGMA_DP, long.sigmaDp, delta)
        assertEquals("the lens is the same height", 48f, long.sigmaDp, delta)
        // With no long stage the pull past 72 dp is still armed.
        val none = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(90f, longDp = null), back, home)!!
        assertEquals(back, none.mark)
        assertEquals(24.3f, none.depthDp, delta)
    }

    @Test
    fun theTouchRulesMayGiveTheirOwnStageAndTheDepthStillFollowsTheDistance() {
        // Going back through the arming distance with hysteresis: still armed at 20 dp, with the lens a little shallower than the full one.
        val held = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(20f), back, home, stage = LensStage.ARMED)!!
        assertEquals(back, held.mark)
        assertEquals(LensLook.depthAt(LensPull(20f)), held.depthDp, delta)
        assertTrue(held.depthDp < 24.3f)
    }

    @Test
    fun anUpOrDownPullPutsTheLensSixtyDpAheadOfTheFinger() {
        assertEquals(60f, LensLook.AHEAD_DP, delta)
        val up = LensLook.spec(LensSide.LEFT, 800f, LensWay.UP, LensPull(40f), recents, home)!!
        val down = LensLook.spec(LensSide.LEFT, 800f, LensWay.DOWN, LensPull(40f), recents, home)!!
        val side = LensLook.spec(LensSide.LEFT, 800f, LensWay.SIDEWAYS, LensPull(40f), recents, home)!!
        assertEquals("up is ahead of the finger, higher on the screen", 740f, up.centreY, delta)
        assertEquals(860f, down.centreY, delta)
        assertEquals("a sideways pull: at the finger's height", 800f, side.centreY, delta)
        assertEquals(740f, LensLook.centreYFor(LensWay.UP, 800f), delta)
        // The same lens whatever the way: only the place differs.
        assertEquals(side.depthDp, up.depthDp, delta)
        assertEquals(side.mark, down.mark)
    }

    @Test
    fun theHoldRingAndTheGhostAreCopiesOfAFrame() {
        val lens = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(100f), back, home)!!
        assertEquals(0f, lens.ringProgress, delta)
        assertEquals(0.4f, lens.withRing(0.4f).ringProgress, delta)
        assertEquals(1f, lens.withRing(3f).ringProgress, delta)
        assertEquals(0f, lens.withRing(-1f).ringProgress, delta)
        assertEquals("the rest of the frame is kept", lens.copy(ringProgress = 0.4f), lens.withRing(0.4f))
        val ghost = LensLook.spec(LensSide.LEFT, 500f, LensWay.SIDEWAYS, LensPull(14f), back, home)!!.withRing(0.5f).asGhost()
        assertTrue(ghost.ghost)
        assertEquals("a ghost has no ring", 0f, ghost.ringProgress, delta)
        assertEquals(LensMark.Chevron, ghost.mark)
        assertEquals(LensLook.middleX(LensSide.LEFT, 0f, 30f), 15f, delta)
        assertEquals(400f - 12.15f, LensLook.middleX(LensSide.RIGHT, 400f, 24.3f), 0.001f)
    }
}
