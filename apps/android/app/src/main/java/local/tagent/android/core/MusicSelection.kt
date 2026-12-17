package local.tagent.android.core

// The rows ticked in a song list of T-Music ("Selecting songs" in docs/design/android-music.md). Pure: the screens keep one MusicSelection per list and ask
// it what a tap, a long press, "Select all" and a change of the list do; the batch actions then take the ticked entries in the order the list shows them,
// never in the order of the taps.

/** A row of a song list that can be ticked: [song] is null when the entry is not on this phone (a playlist imported from another phone); [index] is its place in the list. */
data class Picked(val song: Song?, val index: Int)

/** The ticked rows, by their keys. An empty selection is no selection: the mode ends when the last row is unticked. */
data class MusicSelection(val keys: Set<String> = emptySet()) {
    val active: Boolean get() = keys.isNotEmpty()
    val size: Int get() = keys.size

    operator fun contains(key: String): Boolean = key in keys

    /** A long press: the mode starts with this row ticked (a long press while selecting toggles it, as a tap does). */
    fun start(key: String): MusicSelection = if (active) toggle(key) else MusicSelection(linkedSetOf(key))

    fun toggle(key: String): MusicSelection = MusicSelection(if (key in keys) keys - key else keys + key)

    /** "Select all": every row of the list shown ([all], the keys of the rows that can be ticked). */
    fun selectAll(all: List<String>): MusicSelection = MusicSelection(all.toCollection(LinkedHashSet()))

    fun allSelected(all: List<String>): Boolean = all.isNotEmpty() && all.all { it in keys }

    /** The list changed: rows that are no longer in it ([present]) drop out. */
    fun retain(present: Collection<String>): MusicSelection {
        val here = present.toHashSet()
        val kept = keys.filter { it in here }
        return if (kept.size == keys.size) this else MusicSelection(kept.toCollection(LinkedHashSet()))
    }

    /** The ticked items of [items] in the list's order. */
    fun <T> inOrder(items: List<T>, keyOf: (T) -> String): List<T> = items.filter { keyOf(it) in keys }

    /** For the saved state of a screen. */
    fun toList(): ArrayList<String> = ArrayList(keys)

    companion object {
        fun of(saved: List<String>?): MusicSelection = MusicSelection(saved.orEmpty().toCollection(LinkedHashSet()))
    }
}

/** What a batch action can use of the ticked entries: the songs on this phone in the list's order, and how many entries are not on this phone. */
class PickedSongs(val songs: List<Song>, val missing: Int) {
    companion object {
        fun of(picked: List<Picked>) = PickedSongs(picked.mapNotNull { it.song }, picked.count { it.song == null })
    }
}
