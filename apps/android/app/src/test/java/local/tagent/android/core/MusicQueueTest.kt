package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

// T-Music's queue ("Playback" and "The queue's state" in docs/design/android-music.md): shuffle without repeats, the repeat modes, Play next, Add to queue,
// remove, reorder, a missing song skipped, and the saved state.
class MusicQueueTest {
    private fun queue(size: Int, start: Int = 0, shuffle: Boolean = false, seed: Int = 1): MusicQueue {
        val q = MusicQueue(Random(seed))
        q.set((1..size).map { it.toLong() * 10 }, start, shuffle)
        return q
    }

    /** The songs played from the current one until the queue ends (at most [limit]). */
    private fun playThrough(q: MusicQueue, limit: Int = 100): List<Long> {
        val heard = arrayListOf(q.currentId!!)
        while (heard.size < limit && q.advance()) heard.add(q.currentId!!)
        return heard
    }

    @Test
    fun inOrderTheQueueEndsAfterTheLastSong() {
        val q = queue(4, start = 1)
        assertEquals(listOf(20L, 30L, 40L), playThrough(q))
        assertEquals(-1, q.next(auto = true))
        assertEquals(2, q.previous())
    }

    @Test
    fun shufflePlaysEverySongOnceUntilTheQueueEnds() {
        for (seed in 1..20) {
            val q = queue(12, start = 5, shuffle = true, seed = seed)
            val heard = playThrough(q)
            assertEquals("the start plays first", 60L, heard.first())
            assertEquals("no song twice and none left out", (1..12).map { it * 10L }.toSet(), heard.toSet())
            assertEquals(12, heard.size)
        }
    }

    @Test
    fun turningShuffleOnKeepsTheCurrentSongFirst() {
        val q = queue(8, start = 3)
        q.advance()
        q.setShuffle(true)
        assertEquals(0, q.position())
        assertEquals(q.current, q.playOrder()[0])
        assertEquals(8, playThrough(q).toSet().size)
        q.setShuffle(false)
        assertEquals("off: the list order again", (0 until 8).toList(), q.playOrder())
    }

    @Test
    fun repeatModes() {
        val all = queue(3, start = 2)
        all.repeat = RepeatMode.ALL
        assertEquals("all wraps to the first", 0, all.next(auto = true))
        assertEquals(1, all.previous())
        val first = queue(3, start = 0)
        first.repeat = RepeatMode.ALL
        assertEquals("previous at the start wraps to the last", 2, first.previous())
        val one = queue(3, start = 1)
        one.repeat = RepeatMode.ONE
        assertEquals("the end of the song plays it again", 1, one.next(auto = true))
        assertEquals("a press of Next moves on", 2, one.next(auto = false))
        val lastOne = queue(3, start = 2)
        lastOne.repeat = RepeatMode.ONE
        assertEquals("Next at the end with repeat one stops, as with repeat off", -1, lastOne.next(auto = false))
        val off = queue(3, start = 0)
        assertEquals(-1, off.previous())
    }

    @Test
    fun playNextGoesRightAfterTheCurrentSongWithShuffleToo() {
        val q = queue(5, start = 1)
        val at = q.playNext(listOf(99L))
        assertEquals(2, at)
        assertEquals(listOf(10L, 20L, 99L, 30L, 40L, 50L), q.items)
        assertEquals(99L, q.items[q.next(auto = false)])
        val s = queue(6, start = 2, shuffle = true, seed = 7)
        s.advance()
        s.playNext(listOf(77L, 88L))
        assertEquals(77L, s.items[s.next(auto = false)])
        s.advance()
        assertEquals(88L, s.items[s.next(auto = false)])
        assertEquals(8, s.size)
        assertTrue(MusicQueue.isPermutation(s.order, s.size))
        // What was not heard yet still plays once each: the songs after the current one in the play order are all different.
        val rest = s.upNext().map { s.items[it] }
        assertEquals(rest.size, rest.toSet().size)
        assertEquals(8 - s.position() - 1, rest.size)
    }

    @Test
    fun addGoesToTheEndAndAnEmptyQueueStarts() {
        val q = queue(3, start = 0, shuffle = true, seed = 3)
        q.add(listOf(70L, 80L))
        assertEquals(listOf(70L, 80L), q.playOrder().takeLast(2).map { q.items[it] })
        assertTrue(MusicQueue.isPermutation(q.order, 5))
        val empty = MusicQueue(Random(1))
        empty.add(listOf(5L, 6L))
        assertEquals(5L, empty.currentId)
        val empty2 = MusicQueue(Random(1))
        empty2.playNext(listOf(9L))
        assertEquals(9L, empty2.currentId)
    }

    @Test
    fun removingSongs() {
        val q = queue(5, start = 2)
        assertFalse(q.remove(0))
        assertEquals("the current song keeps playing", 30L, q.currentId)
        assertTrue(q.remove(q.current))
        assertEquals("the next takes its place", 40L, q.currentId)
        q.remove(q.items.indexOf(50L))
        assertTrue(q.remove(q.current))
        assertEquals("the last removed: the one before", 20L, q.currentId)
        q.remove(0)
        assertTrue(q.isEmpty)
        assertEquals(-1, q.current)
        val s = queue(6, start = 0, shuffle = true, seed = 5)
        val upNext = s.upNext().map { s.items[it] }
        s.remove(s.items.indexOf(upNext[1]))
        assertEquals("the rest of the shuffle order stays", upNext.filterIndexed { i, _ -> i != 1 }, s.upNext().map { s.items[it] })
        assertTrue(MusicQueue.isPermutation(s.order, 5))
    }

    @Test
    fun reorderingUpNext() {
        val q = queue(5, start = 1)
        q.move(4, 2)
        assertEquals(listOf(10L, 20L, 50L, 30L, 40L), q.items)
        assertEquals(20L, q.currentId)
        q.move(1, 3)
        assertEquals("the current song can move too", listOf(10L, 50L, 30L, 20L, 40L), q.items)
        assertEquals(20L, q.currentId)
        val s = queue(5, start = 0, shuffle = true, seed = 9)
        val list = s.items.toList()
        val before = s.playOrder().map { s.items[it] }
        s.move(4, 1)
        assertEquals("shuffle on: the list stays", list, s.items)
        val after = s.playOrder().map { s.items[it] }
        assertEquals(before[4], after[1])
        s.setShuffle(false)
        assertEquals(list, s.items)
    }

    @Test
    fun aMissingSongIsSkipped() {
        val q = queue(4, start = 1)
        assertEquals(1, q.skipMissing(1))
        assertEquals("the next song plays", 30L, q.currentId)
        assertEquals(3, q.size)
        val last = queue(3, start = 2)
        assertEquals("the last song gone with repeat off: nothing to play", -1, last.skipMissing(2))
        val wrap = queue(3, start = 2)
        wrap.repeat = RepeatMode.ALL
        assertEquals(0, wrap.skipMissing(2))
        assertEquals(10L, wrap.currentId)
        val one = queue(3, start = 0)
        one.repeat = RepeatMode.ONE
        one.skipMissing(0)
        assertEquals("never the same song again under repeat one", 20L, one.currentId)
        val single = queue(1)
        assertEquals(-1, single.skipMissing(0))
        assertTrue(single.isEmpty)
    }

    @Test
    fun theSavedStateRoundTrips() {
        val q = queue(6, start = 2, shuffle = true, seed = 4)
        q.repeat = RepeatMode.ALL
        val saved = MusicStateFile.of(q, 61_500)
        val back = MusicStateFile.decode(MusicStateFile.encode(saved))
        assertEquals(saved, back)
        val restored = MusicQueue(Random(0))
        restored.restore(back.ids, back.current, back.order, back.shuffle, back.repeat)
        assertEquals(q.playOrder(), restored.playOrder())
        assertEquals(q.currentId, restored.currentId)
        assertEquals(RepeatMode.ALL, restored.repeat)
    }

    @Test
    fun aDamagedStateFileStartsEmpty() {
        for (text in listOf(null, "", "{", "[]", "{\"v\":2,\"ids\":[1]}", "{\"v\":1}", "{\"v\":1,\"ids\":[\"a\"]}", "{\"v\":1,\"ids\":[1.5]}", "{\"v\":1,\"ids\":[-3]}")) {
            assertEquals(text ?: "null", emptyList<Long>(), MusicStateFile.decode(text).ids)
        }
        val badOrder = MusicStateFile.decode("{\"v\":1,\"ids\":[1,2,3],\"current\":9,\"order\":[0,0,1],\"repeat\":\"x\"}")
        assertEquals(listOf(1L, 2L, 3L), badOrder.ids)
        assertEquals("an index out of range is clamped", 2, badOrder.current)
        assertEquals("an order that is no permutation is dropped", null, badOrder.order)
        assertEquals(RepeatMode.OFF, badOrder.repeat)
    }

    @Test
    fun songsThatAreGoneLeaveTheRestoredQueue() {
        val state = MusicSavedState(listOf(1, 2, 3, 4), current = 1, positionMs = 5000, shuffle = true, order = intArrayOf(2, 1, 3, 0), repeat = RepeatMode.OFF)
        val kept = MusicStateFile.against(state) { it != 3L }
        assertEquals(listOf(1L, 2L, 4L), kept.ids)
        assertEquals("the current song is still there, at its place", 1, kept.current)
        assertEquals(5000L, kept.positionMs)
        assertEquals(listOf(1, 2, 0), kept.order!!.toList())
        val currentGone = MusicStateFile.against(state) { it != 2L }
        assertEquals("the next in the play order, from its start", 4L, currentGone.ids[currentGone.current])
        assertEquals(0L, currentGone.positionMs)
        assertEquals(emptyList<Long>(), MusicStateFile.against(state) { false }.ids)
        assertEquals(state, MusicStateFile.against(state) { true })
    }

    @Test
    fun theSavedStateSaysWhetherMusicWasOnAndWhen() {
        val q = MusicQueue().apply { set(listOf(1L, 2L), 1) }
        val saved = MusicStateFile.of(q, 5_000, playing = true, savedAtMs = 1_800_000_000_123, privateOutput = true)
        assertEquals(saved, MusicStateFile.decode(MusicStateFile.encode(saved)))
        // An older file has neither field: not playing.
        val old = MusicStateFile.decode("{\"v\":1,\"ids\":[1,2],\"current\":1,\"position_ms\":5000}")
        assertFalse(old.playing)
        assertEquals(0L, old.savedAtMs)
        assertFalse(old.privateOutput)
        assertTrue(MusicStateFile.against(saved) { it != 1L }.privateOutput)
        // Songs that left the phone do not change the mark; an empty queue is never playing.
        assertTrue(MusicStateFile.against(saved) { it != 1L }.playing)
        assertFalse(MusicStateFile.of(MusicQueue(), 0, playing = true, savedAtMs = 1).playing)
    }

    @Test
    fun musicResumesOnlyWhenItWasOnAShortWhileAgoSinceThePhoneStarted() {
        val now = 1_800_000_000_000
        val hour = 3_600_000L
        fun state(age: Long, playing: Boolean = true) =
            MusicStateFile.of(MusicQueue().apply { set(listOf(1L), 0) }, 0, playing, now - age)
        assertTrue(MusicResumeRule.shouldResume(state(0), now, hour, false))
        assertTrue(MusicResumeRule.shouldResume(state(MusicResumeRule.MAX_AGE_MS), now, hour, false))
        assertFalse(MusicResumeRule.shouldResume(state(MusicResumeRule.MAX_AGE_MS + 1), now, hour, false))
        assertFalse(MusicResumeRule.shouldResume(state(1_000, playing = false), now, hour, false))
        // Saved before the phone's last start, or in the future.
        assertFalse(MusicResumeRule.shouldResume(state(120_000), now, 60_000, false))
        assertFalse(MusicResumeRule.shouldResume(state(-1), now, hour, false))
        assertFalse(MusicResumeRule.shouldResume(MusicSavedState.EMPTY.copy(playing = true, savedAtMs = now), now, hour, false))
    }

    @Test
    fun musicThatWasInHeadphonesNeverStartsOnTheSpeaker() {
        val now = 1_800_000_000_000
        val q = MusicQueue().apply { set(listOf(1L), 0) }
        val headphones = MusicStateFile.of(q, 0, true, now, privateOutput = true)
        val speaker = MusicStateFile.of(q, 0, true, now)
        assertFalse(MusicResumeRule.shouldResume(headphones, now, 60_000, false))
        assertTrue(MusicResumeRule.shouldResume(headphones, now, 60_000, true))
        assertTrue(MusicResumeRule.shouldResume(speaker, now, 60_000, false))
        assertTrue(MusicResumeRule.shouldResume(speaker, now, 60_000, true))
    }
}
