package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules of the bubble at the floating line (ClipBubble.kt). */
class ClipBubbleTest {
    private val all = BubbleConditions(
        serviceRunning = true, lineShown = true, appOn = true, phoneShares = true, switchOn = true, screenInteractive = true, locked = false,
        entryKind = "text", ownEntry = false,
    )

    @Test
    fun showsOnlyWhenEverythingHolds() {
        assertTrue(ClipBubble.shows(all))
        assertTrue(ClipBubble.shows(all.copy(entryKind = "image")))
        assertFalse(ClipBubble.shows(all.copy(serviceRunning = false)))
        assertFalse(ClipBubble.shows(all.copy(lineShown = false)))
        assertFalse(ClipBubble.shows(all.copy(appOn = false)))
        assertFalse(ClipBubble.shows(all.copy(phoneShares = false)))
        assertFalse(ClipBubble.shows(all.copy(switchOn = false)))
        assertFalse(ClipBubble.shows(all.copy(screenInteractive = false)))
        assertFalse(ClipBubble.shows(all.copy(locked = true)))
        assertFalse(ClipBubble.shows(all.copy(ownEntry = true)))
        assertFalse(ClipBubble.shows(all.copy(entryKind = "file")))
    }

    @Test
    fun previewIsOneLine() {
        assertEquals("a b c d", ClipBubble.preview("  a\n\tb \r\n c   d \n"))
        assertEquals("", ClipBubble.preview(" \n "))
        assertEquals("x".repeat(60), ClipBubble.preview("x".repeat(60)))
        assertEquals("x".repeat(60) + "\u2026", ClipBubble.preview("x".repeat(61)))
        assertEquals("x".repeat(60) + "\u2026", ClipBubble.preview("x".repeat(100_000)))
        // A long run of white space does not count as characters.
        assertEquals("a b", ClipBubble.preview("a" + " ".repeat(5000) + "b"))
    }

    @Test
    fun previewDoesNotSplitACharacter() {
        val chinese = "\u4f60".repeat(70)
        assertEquals("\u4f60".repeat(60) + "\u2026", ClipBubble.preview(chinese))
        // A character outside the basic plane is one character: 60 of them stay whole.
        val rare = "\uD840\uDC00"
        assertEquals(rare.repeat(60) + "\u2026", ClipBubble.preview(rare.repeat(61)))
        assertEquals("x" + rare.repeat(59) + "\u2026", ClipBubble.preview("x" + rare.repeat(80)))
        // A letter with a combining mark that would be cut in two is left out whole.
        assertEquals("x".repeat(59) + "\u2026", ClipBubble.preview("x".repeat(59) + "e\u0301" + "tail"))
    }

    @Test
    fun theTimeWaitsWhileAFingerIsOnIt() {
        val started = BubbleClock().release(1000)
        assertEquals(6000, ClipBubble.SHOW_MS)
        assertEquals(1000, ClipBubble.FEEDBACK_MS)
        assertEquals(4000, started.remaining(3000))
        val held = started.hold(3000)
        assertEquals(4000, held.remaining(60_000))
        val again = held.release(60_000)
        assertEquals(1000, again.remaining(63_000))
        assertEquals(0, again.remaining(70_000))
        assertEquals(again, again.release(62_000))
    }

    @Test
    fun aSidewaysMoveRemovesIt() {
        assertEquals(24f, ClipBubble.SWIPE_DP)
        assertTrue(ClipBubble.swiped(24f, 0f, 24f))
        assertTrue(ClipBubble.swiped(-30f, 10f, 24f))
        assertFalse(ClipBubble.swiped(23f, 0f, 24f))
        assertFalse(ClipBubble.swiped(30f, 40f, 24f))
    }

    @Test
    fun aTapPastesOnlyIntoAFieldThatTakesIt() {
        assertEquals(BubbleOutcome.PASTED, ClipBubble.outcome(fieldFound = true, pasteAccepted = true))
        assertEquals(BubbleOutcome.COPIED, ClipBubble.outcome(fieldFound = true, pasteAccepted = false))
        assertEquals(BubbleOutcome.COPIED, ClipBubble.outcome(fieldFound = false, pasteAccepted = false))
    }

    private val area = Area(0f, 100f, 1000f, 2000f)

    @Test
    fun itSitsBesideTheLineOnTheScreenSide() {
        val left = ClipBubble.place(LineEdge.LEFT, Area(0f, 900f, 40f, 1100f), 1000f, 300f, 80f, area, null, 2f)
        assertEquals(BubblePlace(48f, 960f), left)
        val right = ClipBubble.place(LineEdge.RIGHT, Area(960f, 900f, 1000f, 1100f), 1000f, 300f, 80f, area, null, 2f)
        assertEquals(BubblePlace(652f, 960f), right)
    }

    @Test
    fun itStaysInTheAreaAndAboveTheKeyboard() {
        val box = Area(0f, 1900f, 40f, 2000f)
        assertEquals(1920f, ClipBubble.place(LineEdge.LEFT, box, 1990f, 300f, 80f, area, null, 1f).y)
        assertEquals(1112f, ClipBubble.place(LineEdge.LEFT, box, 1990f, 300f, 80f, area, 1200f, 1f).y)
        assertEquals(100f, ClipBubble.place(LineEdge.LEFT, Area(0f, 0f, 40f, 100f), 20f, 300f, 80f, area, null, 1f).y)
        assertEquals(700f, ClipBubble.place(LineEdge.LEFT, Area(800f, 0f, 900f, 100f), 500f, 300f, 80f, area, null, 1f).x)
    }
}
