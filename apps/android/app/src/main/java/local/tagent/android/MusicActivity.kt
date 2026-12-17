package local.tagent.android

import android.app.ActivityManager
import android.os.Bundle
import android.view.View
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.widget.SearchView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.tabs.TabLayout
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.Picked
import local.tagent.android.core.Song
import local.tagent.android.core.SongSort
import local.tagent.android.core.TextOrder
import java.text.Collator

/**
 * T-Music's main screen ("The screens" in docs/design/android-music.md): tabs Songs, Albums, Artists and Playlists (Favourites first), a search over titles,
 * artists and albums in one list, the sort of the Songs tab, the player's settings, and the mini player. Opened by the T-Music launcher icon (its own task,
 * its own card in Recents), the "Music" shortcut of the main icon, the floating ball, the notification, and App settings › Music.
 */
class MusicActivity : MusicScreen() {
    private enum class Tab { SONGS, ALBUMS, ARTISTS, PLAYLISTS }

    private lateinit var toolbar: MaterialToolbar
    private lateinit var tabs: TabLayout
    private lateinit var list: RecyclerView
    private lateinit var empty: View
    private lateinit var adapter: MusicAdapter
    private lateinit var batch: MusicBatch
    private var tab = Tab.SONGS
    private var query = ""
    private var searchView: SearchView? = null
    private val order: TextOrder by lazy {
        val collator = Collator.getInstance()
        val compare: TextOrder = { a, b -> collator.compare(a, b) }
        compare
    }

    private val askPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) MusicLibrarySource.refresh(this) else render()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_music)
        applyInsets(findViewById(R.id.music_root))
        toolbar = findViewById(R.id.toolbar)
        tabs = findViewById(R.id.music_tabs)
        list = findViewById(R.id.music_list)
        empty = findViewById(R.id.music_empty)
        if (isTaskRoot) {
            // Opened as T-Music (its icon, the shortcut, the ball, the notification): the top of its own task, named and drawn as T-Music in Recents.
            toolbar.navigationIcon = null
            @Suppress("DEPRECATION")
            setTaskDescription(ActivityManager.TaskDescription(getString(R.string.music_app_name)))
        } else {
            toolbar.setNavigationOnClickListener { finish() }
        }
        tab = savedInstanceState?.getString("tab")?.let { name -> Tab.entries.firstOrNull { it.name == name } } ?: Tab.SONGS
        for ((index, title) in listOf(R.string.music_tab_songs, R.string.music_tab_albums, R.string.music_tab_artists, R.string.music_tab_playlists).withIndex()) {
            tabs.addTab(tabs.newTab().setText(title), index == tab.ordinal)
        }
        tabs.addOnTabSelectedListener(object : TabLayout.OnTabSelectedListener {
            override fun onTabSelected(selected: TabLayout.Tab) {
                tab = Tab.entries[selected.position]
                toolbar.menu.findItem(R.id.music_sort)?.isVisible = tab == Tab.SONGS
                render()
                list.scrollToPosition(0)
            }

            override fun onTabUnselected(selected: TabLayout.Tab) {}
            override fun onTabReselected(selected: TabLayout.Tab) = list.smoothScrollToPosition(0)
        })
        adapter = MusicAdapter(onClick = ::open, onMore = ::more)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = adapter
        (list.itemAnimator as? androidx.recyclerview.widget.SimpleItemAnimator)?.supportsChangeAnimations = false
        batch = MusicBatch(this, adapter, findViewById(R.id.selection_toolbar))
        batch.restore(savedInstanceState)
        setUpMenu()
        attachMiniPlayer(findViewById(R.id.music_mini_slot))
        findViewById<MaterialButton>(R.id.music_empty_action).setOnClickListener { allowAccess() }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("tab", tab.name)
        batch.save(outState)
    }

    override fun onStart() {
        super.onStart()
        if (MusicPermission.granted(this)) {
            MusicLibrarySource.refresh(this)
        } else if (!settings.permissionAsked) {
            settings.permissionAsked = true
            explainThenAsk()
        }
        render()
    }

    override fun onLibraryChanged() = render()
    override fun onPlaylistsChanged() = render()

    /** The current song is shown in the primary colour in the lists. */
    private var shownCurrent: Long? = null
    override fun onPlaybackChanged() {
        val current = playback?.currentSong?.id
        if (current != shownCurrent) {
            shownCurrent = current
            render()
        }
    }

    // ---- The permission ----

    /** One plain sentence, then Android's own dialog. */
    private fun explainThenAsk() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.music_permission_title)
            .setMessage(R.string.music_permission_text)
            .setNegativeButton(R.string.music_not_now, null)
            .setPositiveButton(R.string.music_continue) { _, _ -> askPermission.launch(MusicPermission.name) }
            .show()
    }

    /** "Allow access to music": Android's dialog while it may still ask, else the app's page in Android's settings. */
    private fun allowAccess() {
        if (MusicPermission.granted(this)) {
            MusicLibrarySource.refresh(this)
        } else if (shouldShowRequestPermissionRationale(MusicPermission.name) || !settings.permissionAsked) {
            settings.permissionAsked = true
            askPermission.launch(MusicPermission.name)
        } else {
            MusicSongMenu.openAppPage(this)
        }
    }

    // ---- The toolbar ----

    private fun setUpMenu() {
        toolbar.inflateMenu(R.menu.music)
        toolbar.menu.findItem(R.id.music_sort)?.isVisible = tab == Tab.SONGS
        val search = toolbar.menu.findItem(R.id.music_search)
        val view = search.actionView as SearchView
        searchView = view
        view.queryHint = getString(R.string.music_search_hint)
        view.maxWidth = Int.MAX_VALUE
        view.setOnQueryTextListener(object : SearchView.OnQueryTextListener {
            override fun onQueryTextSubmit(text: String): Boolean {
                view.clearFocus()
                return true
            }

            override fun onQueryTextChange(text: String): Boolean {
                query = text
                render()
                return true
            }
        })
        search.setOnActionExpandListener(object : android.view.MenuItem.OnActionExpandListener {
            override fun onMenuItemActionExpand(item: android.view.MenuItem): Boolean {
                tabs.visibility = View.GONE
                return true
            }

            override fun onMenuItemActionCollapse(item: android.view.MenuItem): Boolean {
                query = ""
                tabs.visibility = View.VISIBLE
                render()
                return true
            }
        })
        toolbar.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                R.id.music_sort -> chooseSort()
                R.id.music_settings -> startActivity(android.content.Intent(this, MusicSettingsActivity::class.java))
                else -> return@setOnMenuItemClickListener false
            }
            true
        }
    }

    private fun chooseSort() {
        val sorts = SongSort.entries
        val names = sorts.map {
            getString(
                when (it) {
                    SongSort.TITLE -> R.string.music_sort_title
                    SongSort.DATE_ADDED -> R.string.music_sort_added
                    SongSort.ARTIST -> R.string.music_sort_artist
                },
            )
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.music_sort)
            .setSingleChoiceItems(names.toTypedArray(), sorts.indexOf(settings.sort)) { dialog, which ->
                settings.sort = sorts[which]
                dialog.dismiss()
                render()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    // ---- The list ----

    private fun visibleSongs(): List<Song> = MusicLibrary.filter(MusicLibrarySource.songs.orEmpty(), settings.showShort)

    private fun render() {
        if (!::adapter.isInitialized) return
        if (!MusicPermission.granted(this)) {
            showEmpty(getString(R.string.music_empty_permission), getString(R.string.music_allow_access))
            batch.exit()
            return
        }
        val loaded = MusicLibrarySource.songs
        if (loaded == null) {
            showEmpty(getString(R.string.music_loading), null)
            return
        }
        val songs = visibleSongs()
        val current = playback?.currentSong?.id
        if (query.isNotBlank()) {
            val found = MusicLibrary.search(songs, query, order)
            if (found.isEmpty()) {
                batch.exit()
                return showEmpty(getString(R.string.music_no_results, query.trim()), null)
            }
            return showRows(found.mapIndexed { index, song -> songRow(song, index, found, current) })
        }
        if (songs.isEmpty() && tab != Tab.PLAYLISTS) {
            batch.exit()
            return showEmpty(getString(R.string.music_empty_library), null)
        }
        val rows = when (tab) {
            Tab.SONGS -> {
                val sorted = MusicLibrary.sortSongs(songs, settings.sort, order)
                listOf(
                    MusicRow(
                        "shuffle", getString(R.string.music_shuffle_all), resources.getQuantityString(R.plurals.music_songs, sorted.size, sorted.size),
                        icon = R.drawable.ic_music_shuffle, payload = ShuffleAll(sorted),
                    ),
                ) + sorted.mapIndexed { index, song -> songRow(song, index, sorted, current) }
            }
            Tab.ALBUMS -> MusicLibrary.albums(songs, order).map { album ->
                MusicRow(
                    "album:${album.id}", album.title.ifEmpty { getString(R.string.music_unknown_album) },
                    listOf(album.artist.ifEmpty { getString(R.string.music_unknown_artist) }, resources.getQuantityString(R.plurals.music_songs, album.songs.size, album.songs.size))
                        .joinToString(" · "),
                    cover = album.coverSong, payload = album,
                )
            }
            Tab.ARTISTS -> MusicLibrary.artists(songs, order).map { artist ->
                MusicRow(
                    "artist:${artist.name}", artist.name.ifEmpty { getString(R.string.music_unknown_artist) },
                    listOf(
                        resources.getQuantityString(R.plurals.music_albums, artist.albumCount, artist.albumCount),
                        resources.getQuantityString(R.plurals.music_songs, artist.songs.size, artist.songs.size),
                    ).joinToString(" · "),
                    icon = R.drawable.ic_music_artist, payload = artist,
                )
            }
            Tab.PLAYLISTS -> {
                val book = MusicPlaylistStore.book(this)
                listOf(
                    MusicRow(
                        "favourites", getString(R.string.music_favourites), resources.getQuantityString(R.plurals.music_songs, book.favourites.size, book.favourites.size),
                        icon = R.drawable.ic_music_heart, payload = FAVOURITES,
                    ),
                ) + book.playlists.map { playlist ->
                    MusicRow(
                        "playlist:${playlist.id}", playlist.name, resources.getQuantityString(R.plurals.music_songs, playlist.songs.size, playlist.songs.size),
                        icon = R.drawable.ic_music_playlist, more = true, payload = playlist,
                    )
                } + MusicRow("new", getString(R.string.music_new_playlist), icon = R.drawable.ic_music_add, payload = NEW_PLAYLIST)
            }
        }
        showRows(rows)
    }

    private fun songRow(song: Song, index: Int, all: List<Song>, current: Long?) = MusicRow(
        "song:${song.id}", song.title,
        listOf(song.artist.ifEmpty { getString(R.string.music_unknown_artist) }, song.album).filter { it.isNotEmpty() }.joinToString(" · "),
        trailing = if (song.durationMs > 0) MusicLibrary.formatTime(song.durationMs) else "",
        cover = song, current = song.id == current, more = true, payload = SongAt(all, index), pick = Picked(song, index),
    )

    private fun showRows(rows: List<MusicRow>) {
        empty.visibility = View.GONE
        list.visibility = View.VISIBLE
        adapter.submit(rows)
        batch.sync()
    }

    private fun showEmpty(text: String, action: String?) {
        list.visibility = View.GONE
        empty.visibility = View.VISIBLE
        empty.findViewById<TextView>(R.id.music_empty_text).text = text
        val button = empty.findViewById<MaterialButton>(R.id.music_empty_action)
        button.visibility = if (action == null) View.GONE else View.VISIBLE
        if (action != null) button.text = action
    }

    private class SongAt(val songs: List<Song>, val index: Int)
    private class ShuffleAll(val songs: List<Song>)

    private fun open(row: MusicRow, position: Int) {
        when (val payload = row.payload) {
            is SongAt -> withPlayback { it.play(payload.songs, payload.index) }
            is ShuffleAll -> withPlayback { it.play(payload.songs, (payload.songs.indices).random(), shuffle = true) }
            is local.tagent.android.core.Album -> startActivity(MusicSongsActivity.album(this, payload.id))
            is local.tagent.android.core.Artist -> startActivity(MusicSongsActivity.artist(this, payload.name))
            is local.tagent.android.core.Playlist -> startActivity(MusicSongsActivity.playlist(this, payload.id))
            FAVOURITES -> startActivity(MusicSongsActivity.favourites(this))
            NEW_PLAYLIST -> MusicSongMenu.newPlaylist(this)
        }
    }

    private fun more(row: MusicRow, position: Int, anchor: View) {
        when (val payload = row.payload) {
            is SongAt -> MusicSongMenu.show(this, anchor, payload.songs[payload.index])
            is local.tagent.android.core.Playlist -> playlistMenu(anchor, payload.id)
        }
    }

    private fun playlistMenu(anchor: View, id: String) {
        val menu = android.widget.PopupMenu(this, anchor)
        menu.menu.add(0, 1, 0, R.string.music_rename)
        menu.menu.add(0, 2, 1, R.string.music_delete)
        menu.setOnMenuItemClickListener {
            if (it.itemId == 1) MusicSongMenu.renamePlaylist(this, id) else MusicSongMenu.deletePlaylist(this, id)
            true
        }
        menu.show()
    }

    companion object {
        private const val FAVOURITES = "favourites"
        private const val NEW_PLAYLIST = "new"
    }
}
