package local.tagent.android

import android.content.Intent
import android.text.InputType
import android.text.format.DateFormat
import android.text.format.Formatter
import android.view.Menu
import android.view.View
import android.widget.PopupMenu
import android.widget.Toast
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.Song
import java.util.Date

/**
 * A song's menu ("The screens" in docs/design/android-music.md), from its more button or a long press: Play next, Add to queue, Add to playlist..., Favourite,
 * Go to album, Go to artist, Details, and in a playlist "Remove from this playlist". Nothing deletes a file.
 */
object MusicSongMenu {
    private const val PLAY_NEXT = 1
    private const val ADD_TO_QUEUE = 2
    private const val ADD_TO_PLAYLIST = 3
    private const val FAVOURITE = 4
    private const val ALBUM = 5
    private const val ARTIST = 6
    private const val DETAILS = 7
    private const val REMOVE = 8

    fun show(screen: MusicScreen, anchor: View, song: Song, removeFromList: (() -> Unit)? = null) {
        val menu = PopupMenu(screen, anchor)
        val favourite = MusicPlaylists.isFavourite(MusicPlaylistStore.book(screen), song)
        menu.menu.add(Menu.NONE, PLAY_NEXT, 0, R.string.music_play_next)
        menu.menu.add(Menu.NONE, ADD_TO_QUEUE, 1, R.string.music_add_to_queue)
        menu.menu.add(Menu.NONE, ADD_TO_PLAYLIST, 2, R.string.music_add_to_playlist)
        menu.menu.add(Menu.NONE, FAVOURITE, 3, if (favourite) R.string.music_unfavourite else R.string.music_favourite)
        menu.menu.add(Menu.NONE, ALBUM, 4, R.string.music_go_to_album)
        menu.menu.add(Menu.NONE, ARTIST, 5, R.string.music_go_to_artist)
        menu.menu.add(Menu.NONE, DETAILS, 6, R.string.music_details)
        if (removeFromList != null) menu.menu.add(Menu.NONE, REMOVE, 7, R.string.music_remove_from_playlist)
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                PLAY_NEXT -> screen.withPlayback {
                    it.playNext(listOf(song))
                    Toast.makeText(screen, R.string.music_will_play_next, Toast.LENGTH_SHORT).show()
                }
                ADD_TO_QUEUE -> screen.withPlayback {
                    it.addToQueue(listOf(song))
                    Toast.makeText(screen, R.string.music_added_to_queue, Toast.LENGTH_SHORT).show()
                }
                ADD_TO_PLAYLIST -> addToPlaylist(screen, listOf(song))
                FAVOURITE -> MusicPlaylistStore.change(screen) { MusicPlaylists.setFavourite(it, song, !favourite) }
                ALBUM -> screen.startActivity(MusicSongsActivity.album(screen, song.albumId))
                ARTIST -> screen.startActivity(MusicSongsActivity.artist(screen, song.artist))
                DETAILS -> details(screen, song)
                REMOVE -> removeFromList?.invoke()
            }
            true
        }
        menu.show()
    }

    /** "Add to playlist": the playlists, with "New playlist" first. */
    fun addToPlaylist(screen: MusicScreen, songs: List<Song>) {
        val book = MusicPlaylistStore.book(screen)
        val names = listOf(screen.getString(R.string.music_new_playlist)) + book.playlists.map { it.name }
        MaterialAlertDialogBuilder(screen)
            .setTitle(R.string.music_add_to_playlist_title)
            .setItems(names.toTypedArray()) { _, which ->
                if (which == 0) {
                    newPlaylist(screen) { id -> addTo(screen, id, songs) }
                } else {
                    addTo(screen, book.playlists[which - 1].id, songs)
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun addTo(screen: MusicScreen, id: String, songs: List<Song>) {
        MusicPlaylistStore.change(screen) { MusicPlaylists.add(it, id, songs) }
        val name = MusicPlaylistStore.book(screen).playlists.firstOrNull { it.id == id }?.name.orEmpty()
        Toast.makeText(screen, screen.getString(R.string.music_added_to, name), Toast.LENGTH_SHORT).show()
    }

    /** The dialog that names a new playlist; [made] gets its id. */
    fun newPlaylist(screen: MusicScreen, made: (String) -> Unit = {}) {
        askPlaylistName(screen) { value ->
            val id = MusicPlaylistStore.newId()
            MusicPlaylistStore.change(screen) { MusicPlaylists.create(it, value, id) }
            made(id)
        }
    }

    /** The dialog that asks for a new playlist's name; [named] gets what was typed once it passed the check, and the dialog closes. */
    private fun askPlaylistName(screen: MusicScreen, named: (String) -> Unit) {
        TextDialog.show(
            screen, R.string.music_new_playlist, R.string.music_playlist_name, "", R.string.music_create,
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            check = { if (MusicPlaylists.cleanName(it) == null) screen.getString(R.string.music_playlist_name_needed) else null },
        ) { value, finish ->
            finish(null)
            named(value)
        }
    }

    /**
     * "Add to playlist" for the songs ticked in a list ("Selecting songs" in docs/design/android-music.md): the same picker as one song's, with New playlist
     * first (it asks for a name, then makes the playlist and adds the songs in one change). [missing] is how many ticked entries are not on this phone and
     * were left out. [added] runs once the songs are in, so the screen can end its selection; Cancel leaves the selection as it is.
     */
    fun addBatchToPlaylist(screen: MusicScreen, songs: List<Song>, missing: Int, added: () -> Unit) {
        val book = MusicPlaylistStore.book(screen)
        val names = listOf(screen.getString(R.string.music_new_playlist)) + book.playlists.map { it.name }
        MaterialAlertDialogBuilder(screen)
            .setTitle(R.string.music_add_to_playlist_title)
            .setItems(names.toTypedArray()) { _, which ->
                if (which == 0) {
                    askPlaylistName(screen) { name -> addBatch(screen, MusicPlaylistStore.newId(), name, songs, missing, added) }
                } else {
                    addBatch(screen, book.playlists[which - 1].id, null, songs, missing, added)
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    /** One change of the playlists: the songs go in (and the playlist is made first when [newName] is given), so one write and never half a batch. */
    private fun addBatch(screen: MusicScreen, id: String, newName: String?, songs: List<Song>, missing: Int, added: () -> Unit) {
        var result: MusicPlaylists.BatchAdd? = null
        MusicPlaylistStore.change(screen) { book ->
            val base = if (newName != null) MusicPlaylists.create(book, newName, id) else book
            MusicPlaylists.addSongs(base, id, songs).also { result = it }.book
        }
        val outcome = result ?: return
        val name = MusicPlaylistStore.book(screen).playlists.firstOrNull { it.id == id }?.name ?: newName.orEmpty()
        val app = screen.applicationContext
        val undo: (() -> Unit)? = if (outcome.added.isEmpty()) null else ({
            MusicPlaylistStore.change(app) { MusicPlaylists.undoAddSongs(it, id, outcome.added, dropIfEmpty = newName != null) }
        })
        screen.say(MusicBatch.addedText(screen, outcome.added.size, outcome.alreadyThere, missing, name), undo)
        added()
    }

    fun renamePlaylist(screen: MusicScreen, id: String) {
        val current = MusicPlaylistStore.book(screen).playlists.firstOrNull { it.id == id } ?: return
        TextDialog.show(
            screen, R.string.music_rename_playlist, R.string.music_playlist_name, current.name, R.string.music_rename,
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            check = { if (MusicPlaylists.cleanName(it) == null) screen.getString(R.string.music_playlist_name_needed) else null },
        ) { value, finish ->
            MusicPlaylistStore.change(screen) { MusicPlaylists.rename(it, id, value) }
            finish(null)
        }
    }

    /** The destructive confirmation of the one dialog pattern: Cancel first, Delete in the error colour. */
    fun deletePlaylist(screen: MusicScreen, id: String, deleted: () -> Unit = {}) {
        val current = MusicPlaylistStore.book(screen).playlists.firstOrNull { it.id == id } ?: return
        val dialog = MaterialAlertDialogBuilder(screen)
            .setTitle(screen.getString(R.string.music_delete_playlist_title, current.name))
            .setMessage(R.string.music_delete_playlist_message)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.music_delete) { _, _ ->
                MusicPlaylistStore.change(screen) { MusicPlaylists.delete(it, id) }
                deleted()
            }
            .create()
        dialog.setOnShowListener { dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE).setTextColor(screen.getColor(R.color.error)) }
        dialog.show()
    }

    /** Details: the file's place, format, size, length and an average bit rate (from the size and the length; no file is read). */
    private fun details(screen: MusicScreen, song: Song) {
        val lines = ArrayList<String>()
        lines.add(screen.getString(R.string.music_detail_title, song.title))
        lines.add(screen.getString(R.string.music_detail_artist, song.artist.ifEmpty { screen.getString(R.string.music_unknown_artist) }))
        lines.add(screen.getString(R.string.music_detail_album, song.album.ifEmpty { screen.getString(R.string.music_unknown_album) }))
        if (song.track > 0) lines.add(screen.getString(R.string.music_detail_track, song.track.toString()))
        lines.add(screen.getString(R.string.music_detail_length, MusicLibrary.formatTime(song.durationMs)))
        lines.add(screen.getString(R.string.music_detail_format, song.mime.ifEmpty { "?" }))
        lines.add(screen.getString(R.string.music_detail_size, Formatter.formatFileSize(screen, song.size)))
        if (song.durationMs > 0 && song.size > 0) {
            lines.add(screen.getString(R.string.music_detail_bitrate, (song.size * 8 / song.durationMs).toString()))
        }
        lines.add(screen.getString(R.string.music_detail_path, song.path))
        if (song.dateAdded > 0) lines.add(screen.getString(R.string.music_detail_added, DateFormat.getDateFormat(screen).format(Date(song.dateAdded * 1000))))
        MaterialAlertDialogBuilder(screen)
            .setTitle(R.string.music_details)
            .setMessage(lines.joinToString("\n"))
            .setPositiveButton(R.string.ok, null)
            .show()
    }

    /** Opens Android's page of the app (a refused permission is changed there). */
    fun openAppPage(screen: MusicScreen) {
        try {
            screen.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + screen.packageName)))
        } catch (e: Exception) {
            Toast.makeText(screen, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }
}
