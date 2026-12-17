package local.tagent.android

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.Picked
import local.tagent.android.core.Song
import java.text.Collator

/**
 * The songs of an album, an artist, a playlist or the favourites ("The screens" and "Playlists and favourites" in docs/design/android-music.md): Play and
 * Shuffle, the songs, and for a playlist or the favourites reordering by drag, "Remove from this playlist", Rename and Delete. Songs of a playlist that are
 * not on this phone (yet) are listed dimmed, so a playlist imported from another phone shows what is missing.
 */
class MusicSongsActivity : MusicScreen() {
    companion object {
        private const val EXTRA_KIND = "local.tagent.android.music.KIND"
        private const val EXTRA_KEY = "local.tagent.android.music.KEY"
        private const val ALBUM = "album"
        private const val ARTIST = "artist"
        private const val PLAYLIST = "playlist"
        private const val FAVOURITES = "favourites"

        fun album(context: Context, id: Long) = Intent(context, MusicSongsActivity::class.java).putExtra(EXTRA_KIND, ALBUM).putExtra(EXTRA_KEY, id.toString())
        fun artist(context: Context, name: String) = Intent(context, MusicSongsActivity::class.java).putExtra(EXTRA_KIND, ARTIST).putExtra(EXTRA_KEY, name)
        fun playlist(context: Context, id: String) = Intent(context, MusicSongsActivity::class.java).putExtra(EXTRA_KIND, PLAYLIST).putExtra(EXTRA_KEY, id)
        fun favourites(context: Context) = Intent(context, MusicSongsActivity::class.java).putExtra(EXTRA_KIND, FAVOURITES)
    }

    private lateinit var toolbar: MaterialToolbar
    private lateinit var list: RecyclerView
    private lateinit var adapter: MusicAdapter
    private lateinit var batch: MusicBatch
    private lateinit var kind: String
    private var key = ""

    /** The songs shown that are on the phone, in the list's order (what Play and Shuffle play). */
    private var playable: List<Song> = emptyList()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_music_songs)
        applyInsets(findViewById(R.id.music_root))
        kind = intent.getStringExtra(EXTRA_KIND) ?: ALBUM
        key = intent.getStringExtra(EXTRA_KEY).orEmpty()
        toolbar = findViewById(R.id.toolbar)
        toolbar.setNavigationOnClickListener { finish() }
        list = findViewById(R.id.music_list)
        adapter = MusicAdapter(onClick = ::open, onMore = ::more)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = adapter
        if (editable) MusicDrag.attach(list, adapter, ::moved)
        (list.itemAnimator as? androidx.recyclerview.widget.SimpleItemAnimator)?.supportsChangeAnimations = false
        batch = MusicBatch(this, adapter, findViewById(R.id.selection_toolbar), if (editable) ::removeMany else null)
        batch.restore(savedInstanceState)
        if (kind == PLAYLIST) {
            toolbar.inflateMenu(R.menu.music_playlist)
            toolbar.setOnMenuItemClickListener { item ->
                when (item.itemId) {
                    R.id.music_rename -> MusicSongMenu.renamePlaylist(this, key)
                    R.id.music_delete -> MusicSongMenu.deletePlaylist(this, key) { finish() }
                    else -> return@setOnMenuItemClickListener false
                }
                true
            }
        }
        findViewById<MaterialButton>(R.id.music_play).setOnClickListener { if (playable.isNotEmpty()) withPlayback { it.play(playable, 0, shuffle = false) } }
        findViewById<MaterialButton>(R.id.music_shuffle).setOnClickListener {
            if (playable.isNotEmpty()) withPlayback { it.play(playable, playable.indices.random(), shuffle = true) }
        }
        attachMiniPlayer(findViewById(R.id.music_mini_slot))
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        batch.save(outState)
    }

    private val editable get() = kind == PLAYLIST || kind == FAVOURITES

    override fun onStart() {
        super.onStart()
        if (MusicPermission.granted(this) && MusicLibrarySource.songs == null) MusicLibrarySource.refresh(this)
        render()
    }

    override fun onLibraryChanged() {
        // Songs found again under a new id or path are written back, so the next lookup is the quick one.
        if (editable) MusicPlaylistStore.change(this) { MusicPlaylists.refresh(it, MusicPlaylists.Index(MusicLibrarySource.songs.orEmpty())) }
        render()
    }

    override fun onPlaylistsChanged() = render()

    private var shownCurrent: Long? = null
    override fun onPlaybackChanged() {
        val current = playback?.currentSong?.id
        if (current != shownCurrent) {
            shownCurrent = current
            render()
        }
    }

    private class Entry(val song: Song?, val index: Int, val title: String)

    private fun render() {
        val library = MusicLibrarySource.songs.orEmpty()
        val collator = Collator.getInstance()
        val order = { a: String, b: String -> collator.compare(a, b) }
        val entries: List<Entry>
        val title: String
        when (kind) {
            ALBUM -> {
                val id = key.toLongOrNull()
                val album = MusicLibrary.albums(library.filter { it.albumId == id }, order).firstOrNull()
                title = album?.title?.ifEmpty { getString(R.string.music_unknown_album) } ?: getString(R.string.music_unknown_album)
                entries = album?.songs.orEmpty().mapIndexed { i, song -> Entry(song, i, song.title) }
            }
            ARTIST -> {
                title = key.ifEmpty { getString(R.string.music_unknown_artist) }
                entries = MusicLibrary.sortSongs(library.filter { it.artist.equals(key, ignoreCase = true) }, local.tagent.android.core.SongSort.ARTIST, order)
                    .mapIndexed { i, song -> Entry(song, i, song.title) }
            }
            else -> {
                val book = MusicPlaylistStore.book(this)
                val refs = if (kind == FAVOURITES) book.favourites else book.playlists.firstOrNull { it.id == key }?.songs
                if (refs == null) {
                    finish()
                    return
                }
                title = if (kind == FAVOURITES) getString(R.string.music_favourites) else book.playlists.first { it.id == key }.name
                val index = MusicPlaylists.Index(library)
                entries = refs.mapIndexed { i, ref -> Entry(MusicPlaylists.resolve(ref, index), i, ref.title.ifEmpty { ref.fileName }) }
            }
        }
        playable = entries.mapNotNull { it.song }
        toolbar.title = title
        val missing = entries.count { it.song == null }
        toolbar.subtitle = resources.getQuantityString(R.plurals.music_songs, playable.size, playable.size)
        val note = findViewById<TextView>(R.id.music_note)
        note.visibility = if (missing > 0) View.VISIBLE else View.GONE
        note.text = resources.getQuantityString(R.plurals.music_missing, missing, missing)
        findViewById<View>(R.id.music_actions).visibility = if (playable.isEmpty()) View.GONE else View.VISIBLE
        val empty = findViewById<TextView>(R.id.music_empty_text)
        empty.visibility = if (entries.isEmpty()) View.VISIBLE else View.GONE
        empty.text = getString(if (kind == FAVOURITES) R.string.music_favourites_empty else R.string.music_playlist_empty)
        val current = playback?.currentSong?.id
        adapter.submit(entries.map { entry ->
            val song = entry.song
            if (song == null) {
                MusicRow("missing:${entry.index}", entry.title, getString(R.string.music_not_on_phone), missing = true, draggable = editable, more = editable, payload = entry,
                    pick = Picked(null, entry.index),
                )
            } else {
                MusicRow(
                    "song:${entry.index}:${song.id}", song.title,
                    listOf(song.artist.ifEmpty { getString(R.string.music_unknown_artist) }, if (kind == ALBUM) "" else song.album).filter { it.isNotEmpty() }.joinToString(" · "),
                    trailing = if (song.durationMs > 0) MusicLibrary.formatTime(song.durationMs) else "",
                    cover = song, current = song.id == current, draggable = editable, more = true, payload = entry, pick = Picked(song, entry.index),
                )
            }
        })
        batch.sync()
    }

    private fun open(row: MusicRow, position: Int) {
        val entry = row.payload as? Entry ?: return
        val song = entry.song ?: return
        withPlayback { it.play(playable, playable.indexOf(song).coerceAtLeast(0)) }
    }

    private fun more(row: MusicRow, position: Int, anchor: View) {
        val entry = row.payload as? Entry ?: return
        val remove: (() -> Unit)? = if (editable) ({ removeAt(entry.index) }) else null
        val song = entry.song
        if (song == null) {
            val menu = android.widget.PopupMenu(this, anchor)
            menu.menu.add(0, 1, 0, R.string.music_remove_from_playlist)
            menu.setOnMenuItemClickListener {
                removeAt(entry.index)
                true
            }
            menu.show()
        } else {
            MusicSongMenu.show(this, anchor, song, remove)
        }
    }

    private fun removeAt(index: Int) {
        MusicPlaylistStore.change(this) { if (kind == FAVOURITES) MusicPlaylists.removeFavourite(it, index) else MusicPlaylists.remove(it, key, index) }
    }

    /** "Remove from this list" for the ticked entries: one change, and its Undo puts them back where they were. */
    private fun removeMany(indices: Set<Int>): (() -> Unit)? {
        var removed: List<IndexedValue<local.tagent.android.core.SongRef>> = emptyList()
        MusicPlaylistStore.change(this) { book ->
            val result = if (kind == FAVOURITES) MusicPlaylists.removeFavourites(book, indices) else MusicPlaylists.removeSongs(book, key, indices)
            removed = result.removed
            result.book
        }
        if (removed.isEmpty()) return null
        val app = applicationContext
        val list = key
        val taken = removed
        return {
            MusicPlaylistStore.change(app) { if (kind == FAVOURITES) MusicPlaylists.restoreFavourites(it, taken) else MusicPlaylists.restoreSongs(it, list, taken) }
        }
    }

    private fun moved(from: Int, to: Int) {
        MusicPlaylistStore.change(this) { if (kind == FAVOURITES) MusicPlaylists.moveFavourite(it, from, to) else MusicPlaylists.move(it, key, from, to) }
    }
}
