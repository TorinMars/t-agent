package local.tagent.android

import android.os.Bundle
import android.view.MenuItem
import android.view.View
import android.view.inputmethod.InputMethodManager
import androidx.activity.OnBackPressedCallback
import com.google.android.material.appbar.MaterialToolbar
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.MusicSelection
import local.tagent.android.core.Picked
import local.tagent.android.core.PickedSongs

/**
 * Selecting songs in a song list ("Selecting songs" in docs/design/android-music.md), for the Songs tab, the search results, an album, an artist, a
 * playlist and the favourites. A long press on a song starts it; the contextual bar ([bar], MD2) lies over the top app bar with a close button, the count
 * and the actions; a tap ticks or unticks a row and never plays it; Back or the close button ends it. The ticks are a pure [MusicSelection]; this class
 * connects it to the rows ([MusicAdapter]), the bar and the actions, which reuse the screens' own paths: the playback's Play next and Add to queue, the
 * playlist store's one-change batch calls (with Undo).
 *
 * [removal] is set in a playlist and in the favourites: it takes the entries at the given places out of the list in one change and answers its Undo
 * (null when nothing was removed).
 */
class MusicBatch(
    private val screen: MusicScreen,
    private val adapter: MusicAdapter,
    private val bar: MaterialToolbar,
    private val removal: ((Set<Int>) -> (() -> Unit)?)? = null,
) {
    private var selection = MusicSelection()

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = exit()
    }

    /** True while songs are being selected. */
    val active: Boolean get() = selection.active

    init {
        // Added after the screen's own callback, so it is asked first.
        screen.onBackPressedDispatcher.addCallback(screen, back)
        bar.setNavigationOnClickListener { exit() }
        bar.inflateMenu(R.menu.music_selection)
        bar.menu.findItem(R.id.music_sel_remove).isVisible = removal != null
        bar.setOnMenuItemClickListener(::onAction)
        adapter.onSelect = { row -> change(selection.start(row.key)) }
    }

    /** The rows that can be ticked, in the list's order. */
    private fun pickable() = adapter.rows.filter { it.pick != null }

    private fun picked(): List<Picked> = selection.inOrder(pickable()) { it.key }.mapNotNull { it.pick }

    /** The rows were drawn again: ticks of rows that left the list drop out, and the mode ends when none is left. */
    fun sync() {
        change(selection.retain(pickable().map { it.key }))
    }

    /** Ends the selection and clears the ticks. */
    fun exit() = change(MusicSelection())

    private fun change(next: MusicSelection) {
        val wasActive = selection.active
        selection = next
        adapter.setSelection(if (next.active) next.keys else null)
        back.isEnabled = next.active
        bar.visibility = if (next.active) View.VISIBLE else View.GONE
        if (next.active) {
            bar.title = screen.resources.getQuantityString(R.plurals.music_selected, next.size, next.size)
            bar.menu.findItem(R.id.music_sel_select_all).isEnabled = !next.allSelected(pickable().map { it.key })
            if (!wasActive) hideKeyboard()
        }
    }

    private fun hideKeyboard() {
        val view = screen.currentFocus ?: return
        view.clearFocus()
        (screen.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.hideSoftInputFromWindow(view.windowToken, 0)
    }

    fun save(out: Bundle) {
        if (selection.active) out.putStringArrayList(STATE, selection.toList())
    }

    /** After the screen came back from a saved state: the ticks come back and are checked against the rows once they are drawn ([sync]). */
    fun restore(state: Bundle?) {
        val saved = state?.getStringArrayList(STATE) ?: return
        change(MusicSelection.of(saved))
    }

    // ---- The actions ----

    private fun onAction(item: MenuItem): Boolean {
        when (item.itemId) {
            R.id.music_sel_select_all -> change(selection.selectAll(pickable().map { it.key }))
            R.id.music_sel_add_to_playlist -> withSongs { songs, missing -> MusicSongMenu.addBatchToPlaylist(screen, songs.songs, missing) { exit() } }
            R.id.music_sel_play_next -> withSongs { songs, missing ->
                screen.withPlayback {
                    it.playNext(songs.songs)
                    screen.say(text(R.plurals.music_batch_play_next, songs.songs.size, missing))
                }
                exit()
            }
            R.id.music_sel_add_to_queue -> withSongs { songs, missing ->
                screen.withPlayback {
                    it.addToQueue(songs.songs)
                    screen.say(text(R.plurals.music_batch_to_queue, songs.songs.size, missing))
                }
                exit()
            }
            R.id.music_sel_favourite -> withSongs { songs, missing -> addFavourites(songs, missing) }
            R.id.music_sel_remove -> removeFromList()
            else -> return false
        }
        return true
    }

    /** Runs [action] with the songs of the ticked entries that are on this phone; says so when none is. */
    private fun withSongs(action: (PickedSongs, Int) -> Unit) {
        val songs = PickedSongs.of(picked())
        if (songs.songs.isEmpty()) {
            screen.say(screen.getString(R.string.music_batch_none_here))
            return
        }
        action(songs, songs.missing)
    }

    private fun text(plural: Int, count: Int, missing: Int): String {
        val head = screen.resources.getQuantityString(plural, count, count)
        return if (missing > 0) head + SEPARATOR + screen.resources.getQuantityString(R.plurals.music_batch_not_on_phone, missing, missing) else head
    }

    private fun addFavourites(songs: PickedSongs, missing: Int) {
        var result: MusicPlaylists.BatchFavourites? = null
        MusicPlaylistStore.change(screen) { book -> MusicPlaylists.addFavourites(book, songs.songs).also { result = it }.book }
        val outcome = result ?: return
        val app = screen.applicationContext
        val undo: (() -> Unit)? = if (outcome.added.isEmpty()) null else ({
            MusicPlaylistStore.change(app) { MusicPlaylists.undoAddFavourites(it, outcome.added) }
        })
        screen.say(addedText(screen, outcome.added.size, outcome.alreadyThere, missing, screen.getString(R.string.music_favourites), R.plurals.music_batch_already_favourites), undo)
        exit()
    }

    private fun removeFromList() {
        val remove = removal ?: return
        val places = picked().map { it.index }.toSet()
        val undo = remove(places)
        exit()
        if (undo != null) screen.say(screen.resources.getQuantityString(R.plurals.music_batch_removed, places.size, places.size), undo)
    }

    companion object {
        private const val STATE = "local.tagent.android.music.SELECTION"
        private const val SEPARATOR = " · "

        /** "Added 3 songs to Mix · 1 already in the playlist · 2 not on this phone": what a batch add did, with the parts that are zero left out. */
        fun addedText(screen: MusicScreen, added: Int, already: Int, missing: Int, name: String, alreadyText: Int = R.plurals.music_batch_already): String {
            val resources = screen.resources
            val head = if (added > 0) resources.getQuantityString(R.plurals.music_batch_added_to, added, added, name) else screen.getString(R.string.music_batch_nothing_added, name)
            return listOfNotNull(
                head,
                if (already > 0) resources.getQuantityString(alreadyText, already, already) else null,
                if (missing > 0) resources.getQuantityString(R.plurals.music_batch_not_on_phone, missing, missing) else null,
            ).joinToString(SEPARATOR)
        }
    }
}
