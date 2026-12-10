package local.tagent.android.core

import kotlin.random.Random

// The queue of T-Music ("Playback" and "The queue's state" in docs/design/android-music.md): the songs in their list order, the order they play in while
// shuffle is on, the current song, shuffle and repeat. Pure: MusicPlayback.kt mirrors it into the player (the list as its media items, [order] as its
// shuffle order), so the two always agree, and the next and previous rules here are the player's own (Media3's Timeline navigation).

enum class RepeatMode { OFF, ALL, ONE }

class MusicQueue(private val random: Random = Random.Default) {
    /** Song ids in list order. A song may be in the queue more than once (a playlist may hold it twice). */
    private val list = ArrayList<Long>()

    /** The play order while shuffle is on: a permutation of the list's indices. Kept up to date while shuffle is off too, so turning it on is cheap. */
    private var shuffled = IntArray(0)

    /** The index of the current song in [items], or -1 for an empty queue. */
    var current: Int = -1
        private set

    var shuffle: Boolean = false
        private set

    var repeat: RepeatMode = RepeatMode.OFF

    val items: List<Long> get() = list
    val size: Int get() = list.size
    val isEmpty: Boolean get() = list.isEmpty()
    val currentId: Long? get() = if (current in list.indices) list[current] else null

    /** The shuffle order as the player takes it (indices into [items]). */
    val order: IntArray get() = shuffled.copyOf()

    /** The indices of [items] in the order they play: the shuffle order while shuffle is on, else the list order. */
    fun playOrder(): List<Int> = if (shuffle) shuffled.toList() else list.indices.toList()

    /** The place of the current song in [playOrder], or -1. */
    fun position(): Int = if (current < 0) -1 else playOrder().indexOf(current)

    /** What plays after the current song, as "Up next" shows it: indices into [items]. */
    fun upNext(): List<Int> {
        val play = playOrder()
        val at = play.indexOf(current)
        return if (at < 0) play else play.subList(at + 1, play.size)
    }

    /** A new queue: [ids], starting at [start]. With shuffle on, the start plays first and the rest in a new random order. */
    fun set(ids: List<Long>, start: Int, shuffleOn: Boolean = shuffle) {
        list.clear()
        list.addAll(ids)
        current = if (ids.isEmpty()) -1 else start.coerceIn(0, ids.size - 1)
        shuffle = shuffleOn
        reshuffle()
    }

    /** Restores a saved queue: the order must be a permutation of the indices, else a new one is made. */
    fun restore(ids: List<Long>, currentIndex: Int, savedOrder: IntArray?, shuffleOn: Boolean, repeatMode: RepeatMode) {
        list.clear()
        list.addAll(ids)
        current = if (ids.isEmpty()) -1 else currentIndex.coerceIn(0, ids.size - 1)
        shuffle = shuffleOn
        repeat = repeatMode
        if (savedOrder != null && isPermutation(savedOrder, ids.size)) shuffled = savedOrder.copyOf() else reshuffle()
    }

    /** Turns shuffle on (a new order with the current song first, so nothing already heard comes back before the rest) or off (the list order). */
    fun setShuffle(on: Boolean) {
        if (on == shuffle) return
        shuffle = on
        if (on) reshuffle()
    }

    private fun reshuffle() {
        val rest = list.indices.filter { it != current }.toMutableList()
        rest.shuffle(random)
        shuffled = (if (current >= 0) listOf(current) + rest else rest).toIntArray()
    }

    /** Jumps to the song at [index] of [items]. */
    fun jump(index: Int) {
        if (index in list.indices) current = index
    }

    /**
     * The song after the current one, or -1 when the queue ends. [auto] is the end of a song: then repeat one plays the same song again; a press of Next with
     * repeat one moves on as with repeat off (the player's rule).
     */
    fun next(auto: Boolean): Int {
        if (current < 0) return -1
        if (auto && repeat == RepeatMode.ONE) return current
        val play = playOrder()
        val at = play.indexOf(current)
        return when {
            at + 1 < play.size -> play[at + 1]
            repeat == RepeatMode.ALL -> play[0]
            else -> -1
        }
    }

    /** The song before the current one; at the start the last with repeat all, else -1 (the player then starts the current song again). */
    fun previous(): Int {
        if (current < 0) return -1
        val play = playOrder()
        val at = play.indexOf(current)
        return when {
            at > 0 -> play[at - 1]
            repeat == RepeatMode.ALL -> play[play.size - 1]
            else -> -1
        }
    }

    /** Moves to the next song like the end of the current one does; false when the queue ended. */
    fun advance(): Boolean {
        val next = next(auto = true)
        if (next < 0) return false
        current = next
        return true
    }

    /** Puts [ids] right after the current song, in the list and in the play order, so they play next with shuffle on too. Answers where they went in [items]. */
    fun playNext(ids: List<Long>): Int {
        if (ids.isEmpty()) return list.size
        if (current < 0) {
            set(ids, 0)
            return 0
        }
        val at = current + 1
        insertAt(at, ids, afterInPlayOrder = current)
        return at
    }

    /** Adds [ids] at the end of the list, and at the end of the play order. Answers where they went in [items]. */
    fun add(ids: List<Long>): Int {
        if (ids.isEmpty()) return list.size
        if (current < 0) {
            set(ids, 0)
            return 0
        }
        val at = list.size
        insertAt(at, ids, afterInPlayOrder = null)
        return at
    }

    private fun insertAt(at: Int, ids: List<Long>, afterInPlayOrder: Int?) {
        list.addAll(at, ids)
        if (current >= at) current += ids.size
        val moved = shuffled.map { if (it >= at) it + ids.size else it }.toMutableList()
        val added = ids.indices.map { at + it }
        if (afterInPlayOrder == null) {
            moved.addAll(added)
        } else {
            val anchor = if (afterInPlayOrder >= at) afterInPlayOrder + ids.size else afterInPlayOrder
            moved.addAll(moved.indexOf(anchor) + 1, added)
        }
        shuffled = moved.toIntArray()
    }

    /**
     * Removes the song at [index] of [items]. When it was the current song, the next in the play order becomes current (the one before it when it was the
     * last; nothing when the queue is empty). Answers whether the current song changed.
     */
    fun remove(index: Int): Boolean {
        if (index !in list.indices) return false
        val wasCurrent = index == current
        var successor = -1
        if (wasCurrent) {
            val play = playOrder()
            val at = play.indexOf(index)
            successor = when {
                at + 1 < play.size -> play[at + 1]
                at > 0 -> play[at - 1]
                else -> -1
            }
        }
        list.removeAt(index)
        shuffled = shuffled.filter { it != index }.map { if (it > index) it - 1 else it }.toIntArray()
        current = when {
            list.isEmpty() -> -1
            wasCurrent -> if (successor > index) successor - 1 else successor
            current > index -> current - 1
            else -> current
        }
        return wasCurrent
    }

    /**
     * Moves a song within the play order, as "Up next" shows it: [from] and [to] are places in [playOrder]. With shuffle off the list itself moves; with shuffle
     * on only the shuffle order does, and the list order stays for when shuffle is turned off.
     */
    fun move(from: Int, to: Int) {
        val count = list.size
        if (from !in 0 until count || to !in 0 until count || from == to) return
        if (shuffle) {
            val play = shuffled.toMutableList()
            play.add(to, play.removeAt(from))
            shuffled = play.toIntArray()
            return
        }
        val id = list.removeAt(from)
        list.add(to, id)
        // Indices between the two places shift by one; the shuffle order follows the songs it names.
        val map = IntArray(count) { it }
        if (from < to) {
            for (i in from + 1..to) map[i] = i - 1
        } else {
            for (i in to until from) map[i] = i + 1
        }
        map[from] = to
        current = if (current >= 0) map[current] else current
        shuffled = shuffled.map { map[it] }.toIntArray()
    }

    /**
     * Skips a song whose file is gone: it leaves the queue, and the song after it (by the play order, never the same song again under repeat one) becomes
     * current. Answers the new current index, or -1 when nothing is left to play (also when it was the last song and repeat is off).
     */
    fun skipMissing(index: Int): Int {
        if (index !in list.indices) return current
        val play = playOrder()
        val at = play.indexOf(index)
        val endOfQueue = at == play.size - 1 && repeat != RepeatMode.ALL
        val wasCurrent = index == current
        remove(index)
        if (list.isEmpty()) return -1
        if (wasCurrent && endOfQueue) return -1
        if (wasCurrent && at == play.size - 1) current = playOrder()[0]
        return current
    }

    companion object {
        fun isPermutation(order: IntArray, size: Int): Boolean {
            if (order.size != size) return false
            val seen = BooleanArray(size)
            for (value in order) {
                if (value !in 0 until size || seen[value]) return false
                seen[value] = true
            }
            return true
        }
    }
}
