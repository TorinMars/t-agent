package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Test

class CursorDragTest {
    @Test
    fun theJitterOfATapIsNotADrag() {
        val drag = CursorDrag(swipes = true)
        assertEquals(0, drag.move(23f, 4f))
        assertEquals(0, drag.move(-20f, -10f))
        assertEquals(CursorDrag.Way.NONE, drag.way)
    }

    @Test
    fun everyFurtherStepMovesOneCharacterBothWays() {
        val drag = CursorDrag(swipes = true)
        assertEquals(0, drag.move(24f, 0f))
        assertEquals(CursorDrag.Way.SIDE, drag.way)
        assertEquals(0, drag.move(33f, 0f))
        assertEquals(1, drag.move(34f, 0f))
        assertEquals(3, drag.move(66f, 40f))
        assertEquals(-4, drag.move(24f, 0f))
        assertEquals(-4, drag.move(-20f, 0f))
    }

    @Test
    fun oneFastMoveCountsWhatIsBeyondTheStart() {
        assertEquals(-2, CursorDrag(swipes = false).move(-45f, 0f))
    }

    @Test
    fun theFirstDirectionStaysForTheTouch() {
        val drag = CursorDrag(swipes = true)
        assertEquals(0, drag.move(5f, 20f))
        assertEquals(CursorDrag.Way.UP, drag.way)
        assertEquals(0, drag.move(80f, 0f))
        drag.down()
        drag.move(30f, 10f)
        assertEquals(0, drag.move(30f, 60f))
        assertEquals(CursorDrag.Way.SIDE, drag.way)
    }

    @Test
    fun aKeyWithoutASwipeSymbolOnlyGoesSideways() {
        val drag = CursorDrag(swipes = false)
        drag.move(5f, 40f)
        assertEquals(CursorDrag.Way.NONE, drag.way)
        drag.move(50f, 40f)
        assertEquals(CursorDrag.Way.SIDE, drag.way)
    }
}
