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
    fun theFileIsNamedAsTheSystemNamesScreenshots() {
        assertEquals("Screenshot_20261210-090502_T-Agent.png", ShotRules.fileName(LocalDateTime.of(2026, 12, 10, 9, 5, 2)))
        assertEquals("Pictures/Screenshots", ShotRules.FOLDER)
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

    @Test
    fun theHoverFollowsTheCursorAcrossSiblingsAndFallsBackToTheContainer() {
        val dialog = node(100, 800, 980, 1200, null, node(150, 850, 500, 900, "OK"))
        val snapshot = NodeSnapshot(listOf(dialog, root), 0)
        assertEquals(label, snapshot.hover(50f, 140f))
        assertEquals("the next sibling", icon, snapshot.hover(340f, 140f))
        assertEquals("empty space in the row: the row", row, snapshot.hover(700f, 150f))
        assertEquals("the top window first", "OK", snapshot.hover(200f, 870f)?.text)
        assertEquals("the dialog's empty space: the dialog", dialog, snapshot.hover(900f, 1100f))
        assertNull(NodeSnapshot(listOf(root), 0).hover(2000f, 10f))
        assertFalse(snapshot.stale(NodeSnapshot.REFRESH_MS - 1))
        assertTrue(snapshot.stale(NodeSnapshot.REFRESH_MS))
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
