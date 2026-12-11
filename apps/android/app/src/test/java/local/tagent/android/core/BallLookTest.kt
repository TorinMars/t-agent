package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class BallLookTest {
    private val vpnOn = BallVpn.ON

    @Test
    fun aPartsLookFollowsItsLevel() {
        assertEquals(PartLook.WORKING, PartLook.of(StatusLevel.WORKING))
        assertEquals(PartLook.TRYING, PartLook.of(StatusLevel.TRYING))
        assertEquals(PartLook.NEEDS_YOU, PartLook.of(StatusLevel.NEEDS_YOU))
    }

    @Test
    fun everyPartTakesItsOwnLookFromTheStatus() {
        // A part that is not on is off; one that is on is working, trying or needs you; no part's look depends on another's.
        val status = BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "x", SkipAdsState.WORKING)
        val parts = EdgeParts.of(status, BallPart.values().toSet())!!
        assertEquals(PartLook.NEEDS_YOU, parts.look(BallPart.VPN))
        assertEquals(PartLook.TRYING, parts.look(BallPart.NOTIFICATIONS))
        assertEquals(PartLook.WORKING, parts.look(BallPart.SKIP_ADS))
        val flags = listOf(false, true)
        var cases = 0
        for (notifications in flags) for (needsSignIn in flags) for (mainOnly in flags) for (connection in NotifyConnection.values()) {
            for (vpn in BallVpn.values()) for (problem in listOf(null, "The core stopped")) for (skip in SkipAdsState.values()) {
                val s = BallStatus.of(notifications, needsSignIn, mainOnly, connection, vpn, problem, skip)
                val all = EdgeParts.of(s, BallPart.values().toSet())!!
                for (part in BallPart.values()) {
                    val expected = s?.parts?.firstOrNull { it.part == part }?.let { PartLook.of(it.level) } ?: PartLook.OFF
                    assertEquals("$part $notifications $needsSignIn $mainOnly $connection $vpn $problem $skip", expected, all.look(part))
                }
                cases++
            }
        }
        assertEquals(2 * 2 * 2 * 6 * 4 * 2 * 3, cases)
        // The cases by name: working is the light one (no green anywhere), a failure in one part leaves the others as they are.
        val running = EdgeParts.of(BallStatus.of(true, false, false, NotifyConnection.CONNECTED, vpnOn, null, SkipAdsState.WORKING), BallPart.values().toSet())!!
        assertEquals(BallPart.values().associateWith { PartLook.WORKING }, running.looks)
        val skipNeedsYou = EdgeParts.of(BallStatus.of(true, false, false, NotifyConnection.CONNECTED, vpnOn, null, SkipAdsState.SERVICE_OFF), BallPart.values().toSet())!!
        assertEquals(PartLook.WORKING, skipNeedsYou.look(BallPart.VPN))
        assertEquals(PartLook.WORKING, skipNeedsYou.look(BallPart.NOTIFICATIONS))
        assertEquals(PartLook.NEEDS_YOU, skipNeedsYou.look(BallPart.SKIP_ADS))
    }

    @Test
    fun nothingOnIsThreeOffPartsAndNothingShownIsThePlainLook() {
        val off = EdgeParts.of(null, BallPart.values().toSet())!!
        assertEquals(BallPart.values().toList(), off.shown)
        assertTrue(BallPart.values().all { off.look(it) == PartLook.OFF })
        assertNull("all three hidden: the plain look", EdgeParts.of(null, emptySet()))
        assertNull(EdgeParts.of(BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null, SkipAdsState.SERVICE_OFF), emptySet()))
    }

    @Test
    fun aHiddenPartIsAbsentAndTheOthersKeepTheirLooks() {
        val status = BallStatus.of(true, false, false, NotifyConnection.CONNECTING, BallVpn.ON, null, SkipAdsState.SERVICE_OFF)
        val noVpn = EdgeParts.of(status, setOf(BallPart.NOTIFICATIONS, BallPart.SKIP_ADS))!!
        assertEquals(listOf(BallPart.NOTIFICATIONS, BallPart.SKIP_ADS), noVpn.shown)
        assertEquals(PartLook.TRYING, noVpn.look(BallPart.NOTIFICATIONS))
        assertEquals(PartLook.NEEDS_YOU, noVpn.look(BallPart.SKIP_ADS))
        assertEquals(listOf(BallPart.SKIP_ADS), EdgeParts.of(status, setOf(BallPart.SKIP_ADS))!!.shown)
        assertEquals(listOf(BallPart.VPN), EdgeParts.only(BallPart.VPN, PartLook.TRYING).shown)
        assertEquals(BallPart.values().toList(), EdgeParts.all(PartLook.OFF).shown)
    }

    @Test
    fun theRingIsThreeBandedArcsWithEightDegreeGaps() {
        assertEquals(15.25f, BallLook.ringOuter, 0.001f)
        // The VPN is the top 120 degrees (12 o'clock is -90), skipping ads the bottom 120, the notifications the two sides: each trimmed 4 degrees at both ends.
        val vpn = BallLook.arcs(BallPart.VPN).single()
        assertEquals(-146f, vpn.startDeg, 0.001f)
        assertEquals(112f, vpn.sweepDeg, 0.001f)
        val skip = BallLook.arcs(BallPart.SKIP_ADS).single()
        assertEquals(34f, skip.startDeg, 0.001f)
        assertEquals(112f, skip.sweepDeg, 0.001f)
        val sides = BallLook.arcs(BallPart.NOTIFICATIONS)
        assertEquals(listOf(-26f, 154f), sides.map { it.startDeg })
        assertEquals(listOf(52f, 52f), sides.map { it.sweepDeg })
        // The six arcs, taken round the ring, leave exactly the gap between each and the next, and never overlap.
        val all = BallPart.values().flatMap { BallLook.arcs(it) }.sortedBy { (it.startDeg + 360f) % 360f }
        assertEquals(4, all.size)
        for ((i, arc) in all.withIndex()) {
            val next = all[(i + 1) % all.size]
            val end = arc.startDeg + arc.sweepDeg
            val gap = (((next.startDeg - end) % 360f) + 360f) % 360f
            assertEquals("gap after the arc at ${arc.startDeg}", BallLook.ARC_GAP_DEG, gap, 0.001f)
        }
        assertEquals("the arcs and the gaps make the whole ring", 360f, all.sumOf { it.sweepDeg.toDouble() }.toFloat() + 4 * BallLook.ARC_GAP_DEG, 0.001f)
        // 8 degrees at the middle radius of the band is about 2 dp.
        assertEquals(2f, Math.toRadians(BallLook.ARC_GAP_DEG.toDouble()).toFloat() * BallLook.arcRadius(PartLook.WORKING), 0.15f)
    }

    @Test
    fun theArcsAreWiderForNeedsYouAndAThinLineWhenOff() {
        assertEquals(2f, BallLook.arcWidth(PartLook.WORKING))
        assertEquals(2f, BallLook.arcWidth(PartLook.TRYING))
        assertEquals(2.5f, BallLook.arcWidth(PartLook.NEEDS_YOU))
        assertEquals(0.75f, BallLook.arcWidth(PartLook.OFF))
        // Every arc starts at the same outer edge and grows inward; the off line sits on the middle of the 2 dp band.
        for (look in listOf(PartLook.WORKING, PartLook.TRYING, PartLook.NEEDS_YOU)) {
            assertEquals("$look outer edge", BallLook.ringOuter, BallLook.arcRadius(look) + BallLook.arcWidth(look) / 2f, 0.001f)
        }
        assertEquals(14.25f, BallLook.arcRadius(PartLook.OFF), 0.001f)
        assertEquals(14.25f, BallLook.arcRadius(PartLook.WORKING), 0.001f)
        assertEquals(14f, BallLook.arcRadius(PartLook.NEEDS_YOU), 0.001f)
        assertEquals(0.55f, BallLook.arcAlpha(PartLook.OFF))
        for (look in listOf(PartLook.WORKING, PartLook.TRYING, PartLook.NEEDS_YOU)) assertEquals(1f, BallLook.arcAlpha(look))
        // Inside the disc, never past the plain ring's outer edge.
        for (look in PartLook.values()) {
            assertTrue(BallLook.arcRadius(look) - BallLook.arcWidth(look) / 2f > 0f)
            assertTrue(BallLook.arcRadius(look) + BallLook.arcWidth(look) / 2f <= BallLook.ringOuter + 0.001f)
        }
        assertEquals("the plain ring: 1.25 dp", 1.25f, BallLook.RING_DP)
        assertEquals(14.625f, BallLook.ringRadius, 0.001f)
    }

    @Test
    fun nothingIsCutInTheWindowOrAtEitherScreenEdge() {
        // BallView: a 32 dp ball in a 48 dp window, 4 dp in from an edge at rest, 1.1 times larger while it is moved. The drawing is round and centred,
        // so the left, right, top and bottom are the same: nothing reaches past the window or the screen's edge.
        val halfWindow = 48f / 2f
        val toScreenEdge = 32f / 2f + 4f
        for (moving in listOf(false, true)) for (scale in listOf(1f, 1.1f)) {
            val reach = BallLook.reach(scale, moving)
            assertTrue("inside the window: $reach at $scale moving=$moving", reach <= halfWindow)
            assertTrue("not cut at a screen edge: $reach at $scale moving=$moving", reach <= toScreenEdge)
        }
        assertEquals(18.7f, BallLook.reach(1.1f, true), 0.001f)
    }

    @Test
    fun theWheelBadgeTheStatusDotAndTheFormsAreGone() {
        for (name in listOf("BallBadge", "BallDot", "DotColor", "BallForm", "BallForms", "Capsule", "WheelModel", "Detents", "SwipeLane", "BallTool",
            "PointerTrail", "MouseTarget", "TerminalBox", "PageFrame", "CopyGate", "BallScript", "MousePhase")) {
            try {
                Class.forName("local.tagent.android.core.$name")
                fail("$name is still there")
            } catch (_: ClassNotFoundException) {
            }
        }
    }

    // ---- The line ("Look" in docs/design/android-floating-ball.md) ----

    private val d = 2.75f
    private val phone = Area(0f, 66f, 1080f, 2250f)

    @Test
    fun theLineIsFourDpWideFortyTallTwoDpInAndTheBoxIsSixteenBySixtyFour() {
        assertEquals(4f, LineLook.WIDTH_DP)
        assertEquals(40f, LineLook.HEIGHT_DP)
        assertEquals(2f, LineLook.INSET_DP)
        assertEquals(1f, LineLook.OUTLINE_DP)
        assertEquals(16f, LineLook.BOX_WIDTH_DP)
        assertEquals(64f, LineLook.BOX_HEIGHT_DP)
        assertEquals(0.85f, LineLook.FILL_ALPHA)
        assertEquals(0xE3E8F0, LineLook.LIGHT_RGB)
        assertEquals(0x1C2229, LineLook.OUTLINE_RGB)
        assertEquals("the end is a full round: half the width", 2f * d, LineLook.radiusPx(d), 0f)
    }

    @Test
    fun theBoxIsAtTheEdgeAndCentredOnTheLine() {
        val cy = 1200f
        val left = LineLook.box(EdgeDock.LEFT, cy, phone, d)
        assertEquals(0f, left.left, 0f)
        assertEquals(16f * d, left.width, 0.001f)
        assertEquals(64f * d, left.height, 0.001f)
        assertEquals("centred on the ball's height", cy, (left.top + left.bottom) / 2f, 0.001f)
        val right = LineLook.box(EdgeDock.RIGHT, cy, phone, d)
        assertEquals(1080f, right.right, 0f)
        assertEquals(1080f - 16f * d, right.left, 0.001f)
        assertEquals(left.top, right.top, 0f)
        // The bar in it: 2 dp from the screen's edge, 4 dp wide, 40 dp tall, on the same centre.
        val barL = LineLook.bar(EdgeDock.LEFT, cy, left, d)
        assertEquals(2f * d, barL.left, 0.001f)
        assertEquals(6f * d, barL.right, 0.001f)
        assertEquals(40f * d, barL.height, 0.001f)
        assertEquals(cy, left.top + (barL.top + barL.bottom) / 2f, 0.001f)
        val barR = LineLook.bar(EdgeDock.RIGHT, cy, right, d)
        assertEquals("2 dp from the right edge", right.width - 2f * d, barR.right, 0.001f)
        assertEquals(4f * d, barR.width, 0.001f)
        assertEquals(barL.top, barR.top, 0f)
    }

    @Test
    fun theBoxAndTheBarStayInsideTheAreaAndTheOutlineInsideTheBox() {
        // From the top of the area to the bottom, and with the ball lifted above a keyboard (any centre the ball can have).
        for (cy in listOf(66f + 20f * d, 600f, 1200f, 2250f - 20f * d)) {
            for (dock in listOf(EdgeDock.LEFT, EdgeDock.RIGHT)) {
                val box = LineLook.box(dock, cy, phone, d)
                assertTrue("$dock at $cy: box inside the area", box.top >= phone.top - 0.001f && box.bottom <= phone.bottom + 0.001f)
                val bar = LineLook.bar(dock, cy, box, d)
                val out = LineLook.OUTLINE_DP * d
                assertTrue("$dock at $cy: the bar and its outline inside the box",
                    bar.left - out >= 0f && bar.right + out <= box.width && bar.top - out >= 0f && bar.bottom + out <= box.height)
                // On the ball's centre, but for the 1 dp the outline needs inside the box when the ball is at the very top or bottom of the area.
                assertEquals("$dock at $cy: the bar is on the ball's centre", cy, box.top + (bar.top + bar.bottom) / 2f, out + 0.001f)
            }
        }
    }

    @Test
    fun aBoxThatDoesNotFitStaysInsideTheAreaAndTheBarKeepsToTheBall() {
        // A ball at the very top (centre 20 dp from the area's top): the 64 dp box would reach 12 dp above the area, so it starts at the area's top.
        val cy = 66f + 20f * d
        val box = LineLook.box(EdgeDock.LEFT, cy, phone, d)
        assertEquals(66f, box.top, 0f)
        val bar = LineLook.bar(EdgeDock.LEFT, cy, box, d)
        assertEquals("1 dp off the centre: its outline needs the room", cy, box.top + (bar.top + bar.bottom) / 2f, 1f * d + 0.001f)
        assertEquals(1f * d, bar.top, 0.001f)
        // With the keyboard up the ball's centre may be 16 dp from the top: the bar then sits at the box's top, 5 dp off the ball's centre at most.
        val low = 66f + 16f * d
        val lowBox = LineLook.box(EdgeDock.RIGHT, low, phone, d)
        val lowBar = LineLook.bar(EdgeDock.RIGHT, low, lowBox, d)
        assertEquals(1f * d, lowBar.top, 0.001f)
        assertEquals(5f * d, Math.abs(low - (lowBox.top + (lowBar.top + lowBar.bottom) / 2f)), 0.001f)
    }

    @Test
    fun theLineHasTheLightFillAndAStateTakesOverOpaque() {
        assertEquals(0.85f, LineLook.fillAlpha(PartLook.WORKING))
        assertEquals(1f, LineLook.fillAlpha(PartLook.TRYING))
        assertEquals(1f, LineLook.fillAlpha(PartLook.NEEDS_YOU))
        assertEquals("an off segment has no fill: its tint is drawn apart", 0f, LineLook.fillAlpha(PartLook.OFF))
        assertEquals(12f, LineLook.SEGMENT_DP)
        assertEquals(2f, LineLook.GAP_DP)
        assertEquals("three segments and two gaps are the bar", LineLook.HEIGHT_DP, 3 * LineLook.SEGMENT_DP + 2 * LineLook.GAP_DP)
        assertEquals(0.55f, LineLook.OFF_TINT_ALPHA)
        assertEquals(1f, LineLook.OFF_LINE_DP)
        assertEquals(0.65f, LineLook.OFF_LINE_ALPHA)
    }

    @Test
    fun theSegmentsAreTwelveDpWithTwoDpGapsCentredOnTheBarWhateverIsShown() {
        val cy = 1200f
        val box = LineLook.box(EdgeDock.LEFT, cy, phone, d)
        val bar = LineLook.bar(EdgeDock.LEFT, cy, box, d)
        val centre = (bar.top + bar.bottom) / 2f
        for (count in 1..3) {
            val segments = LineLook.segments(count, bar, d)
            assertEquals(count, segments.size)
            for (segment in segments) {
                assertEquals("12 dp tall", 12f * d, segment.height, 0.001f)
                assertEquals("as wide as the bar", bar.left, segment.left, 0f)
                assertEquals(bar.right, segment.right, 0f)
            }
            for ((a, b) in segments.zipWithNext()) assertEquals("a 2 dp gap", 2f * d, b.top - a.bottom, 0.001f)
            assertEquals("the block is centred on the bar", centre, (segments.first().top + segments.last().bottom) / 2f, 0.001f)
            assertEquals("the block is ${12 * count + 2 * (count - 1)} dp", (12f * count + 2f * (count - 1)) * d, segments.last().bottom - segments.first().top, 0.001f)
        }
        // Three parts fill the bar exactly.
        val three = LineLook.segments(3, bar, d)
        assertEquals(bar.top, three.first().top, 0.001f)
        assertEquals(bar.bottom, three.last().bottom, 0.001f)
        // With one part hidden the others keep their place's size, not the bar's: 26 dp, 7 dp in from each end of the bar's 40.
        val two = LineLook.segments(2, bar, d)
        assertEquals(bar.top + 7f * d, two.first().top, 0.001f)
        assertEquals(bar.bottom - 7f * d, two.last().bottom, 0.001f)
        // A segment with its outline stays inside the box: the bar did, and the segments are inside the bar.
        for (segment in LineLook.segments(3, bar, d)) assertTrue(segment.top - d >= 0f && segment.bottom + d <= box.height)
    }

    @Test
    fun noSegmentsWithoutAShownPartAndNotMoreThanThree() {
        val bar = Area(5f, 10f, 16f, 120f)
        for (count in listOf(0, 4)) {
            try {
                LineLook.segments(count, bar, d)
                fail("$count segments")
            } catch (_: IllegalArgumentException) {
            }
        }
    }

    @Test
    fun theSystemIsAskedToKeepOnlyTheBoxOutOfItsBackGesture() {
        val box = LineLook.box(EdgeDock.LEFT, 1200f, phone, d)
        // At rest the window is the box: all of it.
        assertEquals(Area(0f, 0f, box.width, box.height), LineLook.exclusion(box, box))
        // While the ball is out, its 48 dp window (centred 20 dp from the edge, 4 dp past it) holds a part of the box: that part, in the window's coordinates.
        val window = Area(-4f * d, 1200f - 24f * d, 44f * d, 1200f + 24f * d)
        val part = LineLook.exclusion(box, window)!!
        assertEquals(4f * d, part.left, 0.001f)
        assertEquals(20f * d, part.right, 0.001f)
        assertEquals(0f, part.top, 0.001f)
        assertEquals(48f * d, part.bottom, 0.001f)
        assertNull("a window away from the box", LineLook.exclusion(box, Area(300f, 300f, 400f, 400f)))
        assertNull("touching only", LineLook.exclusion(box, Area(box.right, box.top, box.right + 50f, box.bottom)))
        // What is asked is far under the 200 dp the system allows along one edge.
        assertTrue(box.height / d <= LineLook.EXCLUSION_LIMIT_DP)
        assertEquals(200f, LineLook.EXCLUSION_LIMIT_DP)
    }

    @Test
    fun aLineNeedsAnEdge() {
        try {
            LineLook.box(EdgeDock.NONE, 100f, phone, d)
            fail("no line without an edge")
        } catch (_: IllegalArgumentException) {
        }
    }
}
