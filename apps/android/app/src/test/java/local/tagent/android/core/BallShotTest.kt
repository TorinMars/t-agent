package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime

class BallShotTest {
    private val screen = Area(0f, 0f, 1080f, 2400f)

    // ---- The rectangle ----

    @Test
    fun theRegionIsNormalisedAndItsSizeDecidesWhatTheLiftIs() {
        assertEquals(Area(100f, 200f, 400f, 600f), RegionRules.normalize(400f, 600f, 100f, 200f))
        assertEquals(RegionKind.IN_PLACE, RegionRules.kind(Area(100f, 100f, 110f, 120f), 32f))
        assertEquals("a thin drag is nothing", RegionKind.TOO_SMALL, RegionRules.kind(Area(100f, 100f, 400f, 120f), 32f))
        assertEquals(RegionKind.TOO_SMALL, RegionRules.kind(Area(100f, 100f, 120f, 400f), 32f))
        assertEquals(RegionKind.REGION, RegionRules.kind(Area(100f, 100f, 132f, 132f), 32f))
    }

    @Test
    fun theDefaultSquareStaysOnTheScreenAndTheCropOnThePicture() {
        assertEquals(Area(400f, 400f, 600f, 600f), RegionRules.squareAround(500f, 500f, 200f, screen))
        assertEquals(Area(0f, 2200f, 200f, 2400f), RegionRules.squareAround(10f, 2399f, 200f, screen))
        assertEquals(listOf(10, 20, 91, 81), RegionRules.crop(Area(10.4f, 20.6f, 100.2f, 100.5f), 1080, 2400)!!.toList())
        assertEquals(listOf(1000, 2300, 80, 100), RegionRules.crop(Area(1000f, 2300f, 2000f, 3000f), 1080, 2400)!!.toList())
        assertNull(RegionRules.crop(Area(2000f, 0f, 2100f, 10f), 1080, 2400))
    }

    // ---- The element under the cursor ----

    private fun node(l: Int, t: Int, r: Int, b: Int, text: String? = null, vararg children: UiNode) = UiNode(Area(l.toFloat(), t.toFloat(), r.toFloat(), b.toFloat()), text, children.toList())

    private val label = node(20, 120, 300, 160, "Inbox")
    private val icon = node(320, 120, 360, 160)
    private val row = node(0, 100, 1080, 200, null, label, icon)
    private val big = node(0, 300, 1080, 1000, "A long description of the list")
    private val inner = node(100, 400, 200, 500)
    private val list = node(0, 300, 1080, 1000, null, big, node(50, 350, 600, 900, null, inner))
    private val root = node(0, 0, 1080, 2400, null, row, list)

    @Test
    fun theSmallestElementWithTextIsChosenElseTheSmallest() {
        assertEquals(label, NodePick.chain(root, 50f, 140f).last())
        assertEquals(listOf(root, row, label), NodePick.chain(root, 50f, 140f))
        assertEquals("no text there: the smallest", icon, NodePick.chain(root, 340f, 140f).last())
        assertEquals("text preferred over a smaller element without text", big, NodePick.chain(root, 150f, 450f).last())
        assertEquals(root, NodePick.chain(root, 500f, 2000f).last())
        assertTrue("outside the window", NodePick.chain(root, 2000f, 10f).isEmpty())
    }

    @Test
    fun expandWalksUpToBiggerElements() {
        val chain = listOf(root, list, big)
        assertEquals("the list has the same bounds as the text: skipped", 0, NodePick.expand(chain, 2))
        assertNull("the window's root is the top", NodePick.expand(chain, 0))
        assertEquals(1, NodePick.expand(listOf(root, row, label), 2))
        assertNull(NodePick.expand(emptyList(), 0))
    }

    @Test
    fun theTextOfARegionIsInReadingOrderAndMostlyInside() {
        val a = node(500, 100, 700, 140, "world")
        val b = node(100, 105, 400, 145, "hello")
        val c = node(100, 300, 400, 340, "second line")
        val half = node(0, 380, 200, 410, "half out") // exactly half inside the region below
        val hidden = node(900, 900, 1000, 1000, "outside")
        val tree = node(0, 0, 1080, 2400, null, a, b, c, half, hidden, node(100, 300, 400, 340, "second line"))
        assertEquals("hello\nworld\nsecond line\nhalf out", NodePick.textIn(listOf(tree), Area(50f, 50f, 800f, 400f)))
        assertEquals("less than half inside is left out", "hello\nworld\nsecond line", NodePick.textIn(listOf(tree), Area(50f, 50f, 800f, 399f)))
        assertEquals("", NodePick.textIn(listOf(tree), Area(1000f, 2000f, 1080f, 2400f)))
        assertEquals("Inbox", NodePick.textOf(row))
    }

    // ---- The file, the black check, the bars ----

    @Test
    fun theFileIsNamedAsTheSystemNamesScreenshotsInAnAlbumOfItsOwn() {
        assertEquals("Screenshot_20261210-090502_T-Agent.png", ShotRules.fileName(LocalDateTime.of(2026, 12, 10, 9, 5, 2)))
        assertEquals("the album T-Agent, apart from the system's screenshots", "Pictures/T-Agent", ShotRules.FOLDER)
    }

    @Test
    fun aBlackPictureIsASecureWindow() {
        assertTrue(ShotRules.allBlack(IntArray(16) { 0xFF000000.toInt() }))
        assertTrue(ShotRules.allBlack(IntArray(16) { 0xFF050505.toInt() }))
        assertFalse(ShotRules.allBlack(IntArray(16) { if (it == 7) 0xFF202020.toInt() else 0xFF000000.toInt() }))
        assertFalse("an empty sample is not black", ShotRules.allBlack(IntArray(0)))
    }

    @Test
    fun theActionBarGoesBelowThenAboveThenInside() {
        assertEquals(100f to 520f, BarPlace.place(Area(100f, 300f, 500f, 500f), 400f, 120f, screen, 20f))
        assertEquals("no room below", 100f to 2060f, BarPlace.place(Area(100f, 2200f, 500f, 2390f), 400f, 120f, screen, 20f))
        assertEquals("kept on the screen sideways", 680f to 520f, BarPlace.place(Area(900f, 300f, 1080f, 500f), 400f, 120f, screen, 20f))
        assertEquals("no room above or below: inside at the bottom", 0f to 2260f, BarPlace.place(Area(0f, 0f, 1080f, 2400f), 400f, 120f, screen, 20f))
    }

    // ---- Send to T-Agent ----

    @Test
    fun thePictureIsHandedOverOnceByItsId() {
        val handoff = ShotHandoff()
        val id = "0123456789abcdef0123456789abcdef"
        assertNull("not an id", handoff.offer("content://media/1", "nope", 0))
        assertEquals(id, handoff.offer("content://media/1", id, 1000))
        assertEquals(id, handoff.waiting(2000))
        assertNull("another id gets nothing", handoff.take("ffffffffffffffffffffffffffffffff", 2000))
        assertEquals("content://media/1", handoff.take(id, 2000))
        assertNull("once", handoff.take(id, 2001))
        handoff.offer("content://media/2", id, 0)
        assertNull("expired", handoff.take(id, ShotHandoff.WINDOW_MS + 1))
        assertNull(handoff.waiting(ShotHandoff.WINDOW_MS + 2))
    }

    // ---- Hover, lock, card, compact bar ----


    private fun hover(roots: List<UiNode>, x: Float, y: Float) = WindowChoice.choose(roots, x, y, screen).lastOrNull()

    @Test
    fun theHoverFollowsTheCursorAcrossSiblingsAndFallsBackToTheContainer() {
        val dialog = node(100, 800, 980, 1200, null, node(150, 850, 500, 900, "OK"))
        val windows = listOf(dialog, root)
        assertEquals(label, hover(windows, 50f, 140f))
        assertEquals("the next sibling", icon, hover(windows, 340f, 140f))
        assertEquals("empty space in the row: the row", row, hover(windows, 700f, 150f))
        assertEquals("the top window first", "OK", hover(windows, 200f, 870f)?.text)
        assertEquals("the dialog's empty space: the dialog, which covers what is below", dialog, hover(windows, 900f, 1100f))
        assertNull(hover(listOf(root), 2000f, 10f))
        assertNull("no windows", hover(emptyList(), 10f, 10f))
    }

    @Test
    fun aWindowWithNothingAtThePointGivesWayToTheWindowBelow() {
        // A full-screen system layer above the app (a transparent window, a scrim) with a node elsewhere only: the app's element wins.
        val layer = node(0, 0, 1080, 2400, null, node(500, 2300, 580, 2380))
        assertEquals("the layer is skipped", label, hover(listOf(layer, root), 50f, 140f))
        // An empty window (a root without children) above the app is skipped too, whatever its size.
        val bare = node(0, 0, 600, 600)
        assertEquals(label, hover(listOf(bare, root), 50f, 140f))
        // With nothing below either, the layer's root is the answer (the container under the cursor).
        assertEquals(layer, hover(listOf(layer), 50f, 140f))
        // A root with no area is never chosen; nor a window that does not contain the point.
        val flat = node(0, 0, 1080, 0, null)
        assertEquals(label, hover(listOf(flat, node(2000, 0, 2100, 100), root), 50f, 140f))
        assertTrue(WindowChoice.choose(listOf(flat), 10f, 0f, screen).isEmpty())
        // The topmost window with an element wins over the one below.
        val popup = node(0, 100, 400, 200, null, node(10, 110, 390, 190, "Menu item"))
        assertEquals("Menu item", hover(listOf(popup, root), 50f, 140f)?.text)
    }

    @Test
    fun theProbeIsAPointOrARegion() {
        val box = Area(100f, 100f, 200f, 200f)
        assertTrue(Probe.touches(box, Probe.point(100f, 100f)))
        assertFalse("the right and bottom edges are outside, as UiNode.contains", Probe.touches(box, Probe.point(200f, 150f)))
        assertTrue(Probe.touches(box, Area(190f, 190f, 300f, 300f)))
        assertFalse("touching edges do not overlap", Probe.touches(box, Area(200f, 100f, 300f, 200f)))
        assertFalse("empty bounds never", Probe.touches(Area(100f, 100f, 100f, 200f), Probe.point(100f, 150f)))
        assertTrue(Probe.isPoint(Probe.point(5f, 5f)))
        assertFalse(Probe.isPoint(box))
    }

    // ---- The press: the wait and the upgrade ----

    @Test
    fun aReadyElementIsLockedAtThePress() {
        val press = PressPick(1000L, listOf(root, row, label))
        assertEquals(PressPick.Shown.ELEMENT, press.shown)
        assertEquals(label, press.chain.last())
        assertFalse("no square after the wait", press.tick(1000L + PressPick.WAIT_MS))
        assertEquals(PickOutcome.FOUND, press.outcome(NodeRead(chain = press.chain)))
        // The second read carries the element whole: it replaces the chain in place.
        val whole = listOf(row, label)
        assertTrue(press.answer(whole, 1100L))
        assertEquals(whole, press.chain)
        assertEquals(0L, press.answeredAfter)
        // A later empty answer (the screen changed) does not take the element away.
        assertFalse(press.answer(emptyList(), 1200L))
        assertEquals(PressPick.Shown.ELEMENT, press.shown)
    }

    @Test
    fun withoutAnElementThePressWaitsThenShowsTheSquareThenUpgrades() {
        val press = PressPick(1000L, null)
        assertEquals("waiting: the pressed ball and cursor only", PressPick.Shown.NOTHING, press.shown)
        assertFalse(press.tick(1000L + PressPick.WAIT_MS - 1))
        assertEquals(PressPick.Shown.NOTHING, press.shown)
        assertTrue("the wait ran out: the square", press.tick(1000L + PressPick.WAIT_MS))
        assertEquals(PressPick.Shown.SQUARE, press.shown)
        assertEquals(PressPick.WAIT_MS, press.waited)
        assertEquals(PickOutcome.NOT_READY, press.outcome(null))
        assertFalse("the square shows once", press.tick(5000L))
        // The element comes 900 ms after the press: it takes the square's place.
        assertTrue(press.answer(listOf(root, row, label), 1900L))
        assertEquals(PressPick.Shown.ELEMENT, press.shown)
        assertEquals(900L, press.answeredAfter)
        assertEquals(PickOutcome.FOUND_LATE, press.outcome(NodeRead(chain = press.chain)))
    }

    @Test
    fun anAnswerInTimeLocksTheElementAndNothingThereIsTheSquareAtOnce() {
        val inTime = PressPick(0L, emptyList())
        assertTrue(inTime.answer(listOf(root, row), 120L))
        assertEquals(PressPick.Shown.ELEMENT, inTime.shown)
        assertFalse(inTime.tick(PressPick.WAIT_MS))
        assertEquals(PickOutcome.FOUND, inTime.outcome(NodeRead()))
        val nothing = PressPick(0L, null)
        assertTrue("nothing there: the square without waiting", nothing.answer(emptyList(), 50L))
        assertEquals(PressPick.Shown.SQUARE, nothing.shown)
        assertNull(nothing.waited)
        assertEquals(PickOutcome.NOTHING, nothing.outcome(NodeRead()))
        assertEquals(PickOutcome.FAILED, nothing.outcome(NodeRead(error = "IllegalStateException")))
        assertEquals(PickOutcome.NOT_ALLOWED, nothing.outcome(NodeRead(denied = true)))
    }

    @Test
    fun aLiftWhileItWaitsOpensTheSquareThatTheElementStillUpgrades() {
        val press = PressPick(1000L, null)
        assertTrue(press.lift(1120L))
        assertEquals(PressPick.Shown.SQUARE, press.shown)
        assertEquals(120L, press.waited)
        assertEquals(PickOutcome.NOT_READY, press.outcome(null))
        assertEquals("The read was not ready at the press (120 ms)", PickReport.of(press, null, LocalDateTime.of(2026, 12, 10, 9, 0), 34).words())
        assertFalse("a second lift changes nothing", press.lift(1300L))
        assertTrue(press.answer(listOf(root, row, label), 1500L))
        assertEquals(PickOutcome.FOUND_LATE, press.outcome(NodeRead(chain = press.chain)))
        val shown = PressPick(0L, listOf(root, row))
        assertFalse("an element shown stays", shown.lift(10L))
    }

    @Test
    fun aRegionOrACancelStopsTheUpgrade() {
        val region = PressPick(0L, null)
        region.startRegion()
        assertFalse(region.tick(PressPick.WAIT_MS))
        assertFalse(region.answer(listOf(root, row), 400L))
        assertEquals(PressPick.Shown.NOTHING, region.shown)
        val cancelled = PressPick(0L, null)
        assertTrue(cancelled.tick(PressPick.WAIT_MS))
        cancelled.cancel()
        assertFalse(cancelled.answer(listOf(root, row), 400L))
        assertEquals(PressPick.Shown.SQUARE, cancelled.shown)
    }

    @Test
    fun lastSelectionSaysWhatHappenedInNumbersWithoutTheScreensText() {
        val time = LocalDateTime.of(2026, 12, 10, 15, 30, 12)
        val found = PressPick(0L, null)
        found.answer(listOf(root, row, label), 42L)
        val read = NodeRead(chain = found.chain, listed = 5, asked = 2, empty = 1, nodes = 184, failed = 0, ms = 42L, app = "com.example.chat")
        val report = PickReport.of(found, read, time, 34)
        assertEquals("Element found", report.words())
        assertEquals("Element found\n15:30:12 · com.example.chat · 2 windows asked, 184 nodes read in 42 ms", report.summary())
        val text = report.text()
        assertTrue(text.contains("When: 2026-12-10 15:30:12"))
        assertTrue(text.contains("Windows: 5 listed, 2 asked, 1 without content"))
        assertTrue(text.contains("Element: 280 x 40 px, with text"))
        assertTrue(text.contains("Android API: 34"))
        assertFalse("never the screen's text", text.contains("Inbox"))
        assertFalse(report.summary().contains("Inbox"))

        val late = PressPick(0L, null)
        late.tick(PressPick.WAIT_MS)
        assertEquals("The read was not ready at the press (300 ms)", PickReport.of(late, null, time, 30).words())
        assertEquals("The read was not ready at the press (300 ms)\n15:30:12 · unknown app · the read was still running", PickReport.of(late, null, time, 30).summary())
        late.answer(listOf(root, icon), 1240L)
        assertEquals("Element found 1240 ms after the press (the square showed first)", PickReport.of(late, NodeRead(chain = late.chain, asked = 1, nodes = 1, ms = 1200L), time, 30).words())
        assertEquals(
            "1 window asked, 1 node read in 1200 ms",
            PickReport.of(late, NodeRead(chain = late.chain, asked = 1, nodes = 1, ms = 1200L), time, 30).cost(),
        )

        val none = PressPick(0L, null)
        none.answer(emptyList(), 10L)
        assertEquals("No element at the cursor", PickReport.of(none, NodeRead(asked = 1, nodes = 3, failed = 2), time, 33).words())
        assertEquals("1 window asked, 3 nodes read in 0 ms, 2 node calls failed", PickReport.of(none, NodeRead(asked = 1, nodes = 3, failed = 2), time, 33).cost())
        assertEquals("Reading failed: DeadObjectException", PickReport.of(none, NodeRead(error = "DeadObjectException"), time, 33).words())
        assertEquals("Not allowed: window content", PickReport.of(none, NodeRead(denied = true), time, 33).words())
        assertTrue(PickReport.of(none, NodeRead(denied = true), time, 33).text().contains("Result: Not allowed: window content"))
    }

    @Test
    fun theLockTellsTextFromImage() {
        assertEquals(NodeKind.TEXT, NodeKind.of(label))
        assertEquals("text inside counts", NodeKind.TEXT, NodeKind.of(row))
        assertEquals(NodeKind.IMAGE, NodeKind.of(icon))
        assertEquals(NodeKind.IMAGE, NodeKind.of(null))
    }

    @Test
    fun theCardShowsTheActionsOfItsKind() {
        val text = CardModel.of(label, canExpand = true, canSend = false)
        assertEquals(NodeKind.TEXT, text.kind)
        assertEquals("Inbox", text.text)
        assertEquals(listOf(CardAction.COPY, CardAction.SHARE, CardAction.SCREENSHOT, CardAction.EXPAND, CardAction.CLOSE), text.actions)
        assertEquals("the compact bar after Copy", listOf(CardAction.SHARE, CardAction.SCREENSHOT), text.afterAction(CardAction.COPY))
        val image = CardModel.of(icon, canExpand = false, canSend = false)
        assertEquals(NodeKind.IMAGE, image.kind)
        assertEquals("", image.text)
        assertEquals(listOf(CardAction.SHARE, CardAction.SCREENSHOT, CardAction.CLOSE), image.actions)
        assertEquals(listOf(CardAction.SHARE, CardAction.SCREENSHOT, CardAction.CLOSE), CardModel.of(null, false, false).actions)
        assertTrue(CardAction.SEND in CardModel.of(label, false, canSend = true).actions)
    }

    @Test
    fun theCardKeepsOffTheBallsHome() {
        val home = Area(1000f, 500f, 1080f, 580f)
        assertEquals("below, aligned left", 100f to 520f, BarPlace.place(Area(100f, 300f, 500f, 500f), 400f, 120f, screen, 20f, home))
        assertEquals("below would cover the ball: the screen's left", 0f to 520f, BarPlace.place(Area(900f, 300f, 1080f, 500f), 400f, 120f, screen, 20f, Area(800f, 500f, 1080f, 700f)))
        val wide = Area(0f, 500f, 1080f, 700f)
        assertEquals("below and its sides cover it: above", 100f to 160f, BarPlace.place(Area(100f, 300f, 500f, 480f), 400f, 120f, screen, 20f, wide))
    }

    @Test
    fun theCompactBarCountsDownUnlessHeld() {
        var c = Countdown()
        assertEquals(5, c.left)
        repeat(3) { c = c.tick() }
        assertEquals(2, c.left)
        c = c.hold().tick().tick()
        assertEquals("held: no count", 2, c.left)
        c = c.release()
        assertEquals("let go: from the start", Countdown.SECONDS, c.left)
        repeat(5) { c = c.tick() }
        assertTrue(c.done)
        assertEquals(0, c.tick().left)
    }
}
