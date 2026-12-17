package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

// The ticked rows of a song list ("Selecting songs" in docs/design/android-music.md): the mode starts and ends with the ticks, "Select all", rows that leave
// the list drop out, and the batch takes the songs in the list's order, not the order of the taps.
class MusicSelectionTest {
    private fun song(id: Long) = Song(id, "Song $id", "Artist", "Album", 1, 1, 200_000, 0, 0, "Music/$id.mp3", 1000 + id, 0, "audio/mpeg")

    private val all = listOf("a", "b", "c", "d")

    @Test
    fun aLongPressStartsTheModeAndTheLastUntickEndsIt() {
        var selection = MusicSelection()
        assertFalse(selection.active)
        selection = selection.start("b")
        assertTrue(selection.active)
        assertEquals(setOf("b"), selection.keys)
        selection = selection.toggle("c")
        assertEquals(2, selection.size)
        selection = selection.start("c")
        assertEquals("a long press while selecting toggles", setOf("b"), selection.keys)
        selection = selection.toggle("b")
        assertFalse("no ticks, no mode", selection.active)
    }

    @Test
    fun selectAllTicksEveryRowShown() {
        val selection = MusicSelection().start("a").selectAll(all)
        assertEquals(all, selection.keys.toList())
        assertTrue(selection.allSelected(all))
        assertFalse(selection.toggle("a").allSelected(all))
        assertFalse("an empty list is never all selected", MusicSelection().allSelected(emptyList()))
    }

    @Test
    fun rowsThatLeaveTheListDropOut() {
        val selection = MusicSelection().selectAll(all)
        val shorter = selection.retain(listOf("a", "c", "z"))
        assertEquals(setOf("a", "c"), shorter.keys)
        assertSame("nothing left the list: the same selection", selection, selection.retain(all))
        assertFalse("all of them left: the mode ends", selection.retain(listOf("z")).active)
    }

    @Test
    fun theBatchFollowsTheListNotTheTaps() {
        val rows = listOf(Picked(song(10), 0), Picked(null, 1), Picked(song(30), 2), Picked(song(40), 3))
        val keys = listOf("k0", "k1", "k2", "k3")
        val selection = MusicSelection().start("k3").toggle("k1").toggle("k0")
        val picked = selection.inOrder(rows.indices.toList()) { keys[it] }.map { rows[it] }
        assertEquals(listOf(0, 1, 3), picked.map { it.index })
        val songs = PickedSongs.of(picked)
        assertEquals(listOf(10L, 40L), songs.songs.map { it.id })
        assertEquals("the entry that is not on this phone is counted", 1, songs.missing)
    }

    @Test
    fun theSelectionSurvivesASavedState() {
        val selection = MusicSelection().start("a").toggle("c")
        assertEquals(selection, MusicSelection.of(selection.toList()))
        assertEquals(MusicSelection(), MusicSelection.of(null))
    }
}
