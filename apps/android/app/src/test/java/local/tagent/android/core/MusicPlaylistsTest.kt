package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

// Playlists and favourites ("Playlists and favourites" in docs/design/android-music.md): the changes, finding songs again after a rescan or a move, the
// store's file, Export and Import (a bad file refused whole), and the merge that loses nothing.
class MusicPlaylistsTest {
    private val qingTian = "\u6674\u5929"

    private fun song(id: Long, title: String = "Song $id", path: String = "Music/$id.mp3", size: Long = 1000 + id, artist: String = "Artist", duration: Long = 200_000) =
        Song(id, title, artist, "Album", 1, 1, duration, 0, 0, path, size, 0, "audio/mpeg")

    private var next = 0
    private fun newId() = "p${++next}"

    @Test
    fun createRenameDeleteAndTheirSongs() {
        var book = MusicPlaylists.create(PlaylistBook.EMPTY, "  Road\ntrip  ", "a")
        assertEquals("Road trip", book.playlists.single().name)
        assertEquals("a blank name makes nothing", book, MusicPlaylists.create(book, "   ", "b"))
        book = MusicPlaylists.create(book, qingTian, "b")
        book = MusicPlaylists.rename(book, "a", "Drive")
        assertEquals(listOf("Drive", qingTian), book.playlists.map { it.name })
        assertEquals(book, MusicPlaylists.rename(book, "a", ""))
        assertEquals(100, MusicPlaylists.cleanName("x".repeat(300))!!.length)
        book = MusicPlaylists.add(book, "a", listOf(song(1), song(2), song(3)))
        book = MusicPlaylists.add(book, "a", listOf(song(2)))
        assertEquals("a song already in it is not added twice", listOf(1L, 2L, 3L), book.playlists[0].songs.map { it.id })
        book = MusicPlaylists.add(book, "a", listOf(song(2)), allowRepeats = true)
        assertEquals(listOf(1L, 2L, 3L, 2L), book.playlists[0].songs.map { it.id })
        book = MusicPlaylists.remove(book, "a", 3)
        book = MusicPlaylists.move(book, "a", 2, 0)
        assertEquals(listOf(3L, 1L, 2L), book.playlists[0].songs.map { it.id })
        assertEquals("a move out of range changes nothing", book, MusicPlaylists.move(book, "a", 0, 9))
        book = MusicPlaylists.delete(book, "a")
        assertEquals(listOf("b"), book.playlists.map { it.id })
    }

    @Test
    fun favourites() {
        var book = PlaylistBook.EMPTY
        book = MusicPlaylists.setFavourite(book, song(1), true)
        book = MusicPlaylists.setFavourite(book, song(2), true)
        assertEquals("the newest favourite on top", listOf(2L, 1L), book.favourites.map { it.id })
        assertTrue(MusicPlaylists.isFavourite(book, song(1)))
        assertTrue("the same file under a new id", MusicPlaylists.isFavourite(book, song(99, path = "Music/1.mp3", size = 1001)))
        book = MusicPlaylists.setFavourite(book, song(1), true)
        assertEquals(listOf(1L, 2L), book.favourites.map { it.id })
        book = MusicPlaylists.moveFavourite(book, 0, 1)
        assertEquals(listOf(2L, 1L), book.favourites.map { it.id })
        book = MusicPlaylists.setFavourite(book, song(2), false)
        assertFalse(MusicPlaylists.isFavourite(book, song(2)))
        book = MusicPlaylists.removeFavourite(book, 0)
        assertTrue(book.favourites.isEmpty())
    }

    @Test
    fun songsAreFoundAgainAfterARescanOrAMove() {
        val ref = SongRef(5, "Music/A/song.mp3", 4000, "Song", "Artist", 200_000)
        val same = song(5, path = "Music/A/song.mp3", size = 4000)
        assertEquals(5L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(same)))?.id)
        val newId = song(42, path = "Music/A/song.mp3", size = 4000)
        assertEquals("a rescan gave it a new id", 42L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(song(5, path = "Music/B/other.mp3", size = 9), newId)))?.id)
        val moved = song(5, path = "Music/Moved/song.mp3", size = 4000)
        assertEquals("moved through MediaStore, same id", 5L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(moved)))?.id)
        val retagged = song(77, path = "Music/A/song.mp3", size = 4100)
        assertEquals("tags edited: the size changed", 77L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(retagged)))?.id)
        val newPhone = song(3, path = "Download/Music/song.mp3", size = 4000)
        assertEquals("another folder: the file name and size", 3L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(newPhone)))?.id)
        val copy = song(8, title = "song", path = "Other/x.flac", size = 99_000, artist = "ARTIST", duration = 201_500)
        assertEquals("another copy: the title and artist, the length within 2 s", 8L, MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(copy)))?.id)
        assertNull(MusicPlaylists.resolve(ref, MusicPlaylists.Index(listOf(copy.copy(durationMs = 260_000)))))
        assertNull(MusicPlaylists.resolve(ref, MusicPlaylists.Index(emptyList())))
        val book = PlaylistBook(listOf(ref), listOf(Playlist("a", "A", listOf(ref, SongRef(-1, "gone.mp3", 1)))))
        val refreshed = MusicPlaylists.refresh(book, MusicPlaylists.Index(listOf(newId)))
        assertEquals(42L, refreshed.favourites.single().id)
        assertEquals("a song not found stays, to be found later", listOf(42L, -1L), refreshed.playlists[0].songs.map { it.id })
    }

    @Test
    fun theStoreFileRoundTrips() {
        var book = MusicPlaylists.create(PlaylistBook.EMPTY, qingTian, "a")
        book = MusicPlaylists.add(book, "a", listOf(song(1, title = qingTian), song(2)))
        book = MusicPlaylists.setFavourite(book, song(3), true)
        assertEquals(book, MusicPlaylists.decode(MusicPlaylists.encode(book)))
    }

    @Test
    fun exportAndImportRoundTripWithoutTheIdsOfAnotherPhone() {
        var book = MusicPlaylists.create(PlaylistBook.EMPTY, "Mix", "a")
        book = MusicPlaylists.add(book, "a", listOf(song(1), song(2, title = qingTian)))
        book = MusicPlaylists.setFavourite(book, song(2, title = qingTian), true)
        val text = MusicPlaylists.exportText(book, 1_765_000_000_000)
        assertTrue(text.contains("\"format\": \"t-music-playlists\""))
        val imported = MusicPlaylists.importText(text)
        assertEquals(listOf("Mix"), imported.playlists.map { it.name })
        assertEquals(listOf("Music/1.mp3", "Music/2.mp3"), imported.playlists[0].songs.map { it.path })
        assertEquals(qingTian, imported.favourites.single().title)
        assertTrue("ids from another phone are not trusted", imported.playlists[0].songs.all { it.id == -1L })
        val index = MusicPlaylists.Index(listOf(song(11, path = "Music/1.mp3", size = 1001), song(12, title = qingTian, path = "Music/2.mp3", size = 1002)))
        assertEquals(listOf(11L, 12L), MusicPlaylists.refresh(imported, index).playlists[0].songs.map { it.id })
    }

    @Test
    fun aBadImportIsRefusedWhole() {
        val good = """{"format":"t-music-playlists","version":1,"favourites":[],"playlists":[{"name":"A","songs":[{"path":"Music/a.mp3","size":5}]}]}"""
        assertEquals(1, MusicPlaylists.importText(good).playlists.size)
        val bad = listOf(
            "not json",
            "[]",
            """{"format":"something-else","version":1,"playlists":[]}""",
            """{"format":"t-music-playlists","version":2,"playlists":[]}""",
            """{"format":"t-music-playlists","playlists":[]}""",
            """{"format":"t-music-playlists","version":1}""",
            """{"format":"t-music-playlists","version":1,"playlists":{}}""",
            """{"format":"t-music-playlists","version":1,"playlists":[{"name":"","songs":[]}]}""",
            // One good playlist and one with a song without a size: nothing is taken.
            """{"format":"t-music-playlists","version":1,"playlists":[{"name":"A","songs":[]},{"name":"B","songs":[{"path":"x.mp3"}]}]}""",
            """{"format":"t-music-playlists","version":1,"favourites":[{"path":"","size":1}]}""",
            """{"format":"t-music-playlists","version":1,"favourites":[{"path":"a.mp3","size":1.5}]}""",
        )
        for (text in bad) {
            try {
                MusicPlaylists.importText(text)
                fail("accepted: $text")
            } catch (e: PlaylistImportException) {
                assertTrue(e.message!!.isNotBlank())
            }
        }
        fun problem(text: String): PlaylistImportException = try {
            MusicPlaylists.importText(text)
            throw AssertionError("accepted: $text")
        } catch (e: PlaylistImportException) {
            e
        }
        assertEquals(ImportProblem.NOT_JSON, problem("not json").problem)
        assertEquals(ImportProblem.NOT_PLAYLISTS, problem("[]").problem)
        val newer = problem("""{"format":"t-music-playlists","version":2,"playlists":[]}""")
        assertEquals(ImportProblem.NEWER, newer.problem)
        assertEquals(2, newer.number)
        val noSize = problem("""{"format":"t-music-playlists","version":1,"playlists":[{"name":"A","songs":[]},{"name":"B","songs":[{"path":"x.mp3"}]}]}""")
        assertEquals(ImportProblem.SONG_NO_SIZE, noSize.problem)
        assertEquals(1, noSize.number)
        assertEquals("B", noSize.playlist)
        assertFalse(noSize.inFavourites)
        val badPath = problem("""{"format":"t-music-playlists","version":1,"favourites":[{"path":"","size":1}]}""")
        assertEquals(ImportProblem.SONG_BAD_PATH, badPath.problem)
        assertTrue(badPath.inFavourites)
        assertEquals(ImportProblem.PLAYLIST_NO_NAME, problem("""{"format":"t-music-playlists","version":1,"playlists":[{"name":"","songs":[]}]}""").problem)
    }

    @Test
    fun importMergesWithoutLosingAnything() {
        val mine = PlaylistBook(
            listOf(SongRef(1, "Music/1.mp3", 1001)),
            listOf(Playlist("a", "Mix", listOf(SongRef(1, "Music/1.mp3", 1001))), Playlist("b", "Mine", emptyList())),
        )
        val theirs = PlaylistBook(
            listOf(SongRef(-1, "Music/1.mp3", 1001), SongRef(-1, "Music/2.mp3", 1002)),
            listOf(Playlist("x", "mix", listOf(SongRef(-1, "Music/1.mp3", 1001), SongRef(-1, "Music/3.mp3", 1003))), Playlist("y", "New", listOf(SongRef(-1, "Music/4.mp3", 1004)))),
        )
        val merged = MusicPlaylists.merge(mine, theirs, ::newId)
        assertEquals(listOf("Music/1.mp3", "Music/2.mp3"), merged.favourites.map { it.path })
        assertEquals(listOf("Mix", "Mine", "New"), merged.playlists.map { it.name })
        assertEquals("the same name: the songs it lacks are added", listOf("Music/1.mp3", "Music/3.mp3"), merged.playlists[0].songs.map { it.path })
        assertEquals("a new playlist gets a new id", "p1", merged.playlists[2].id)
        assertEquals("importing twice adds nothing", merged.copy(playlists = merged.playlists), MusicPlaylists.merge(merged, theirs.copy(playlists = theirs.playlists.take(1)), ::newId))
    }

    // ---- Batches ("Selecting songs" in docs/design/android-music.md) ----

    private fun bookWith(vararg ids: Long): PlaylistBook =
        MusicPlaylists.add(MusicPlaylists.create(PlaylistBook.EMPTY, "Mix", "a"), "a", ids.map { song(it) })

    @Test
    fun batchAddKeepsTheOrderOfTheListAndSkipsWhatIsThere() {
        val book = bookWith(2, 5)
        val result = MusicPlaylists.addSongs(book, "a", listOf(song(9), song(2), song(1), song(9), song(7)))
        assertEquals("the order given, after what was there", listOf(2L, 5L, 9L, 1L, 7L), result.book.playlists[0].songs.map { it.id })
        assertEquals(listOf(9L, 1L, 7L), result.added.map { it.id })
        assertEquals("one song already there and one that came twice", 2, result.alreadyThere)
        val again = MusicPlaylists.addSongs(result.book, "a", listOf(song(1), song(9)))
        assertTrue(again.added.isEmpty())
        assertEquals(2, again.alreadyThere)
        assertEquals("nothing to add: the same book", result.book, again.book)
        val missing = MusicPlaylists.addSongs(book, "nope", listOf(song(1)))
        assertEquals(book, missing.book)
        assertTrue(missing.added.isEmpty())
    }

    @Test
    fun batchAddStopsAtTheLimit() {
        var book = MusicPlaylists.create(PlaylistBook.EMPTY, "Big", "a")
        book = book.copy(playlists = listOf(book.playlists[0].copy(songs = (1..MusicPlaylists.MAX_SONGS - 1).map { SongRef(it.toLong(), "p$it", 1) })))
        val result = MusicPlaylists.addSongs(book, "a", listOf(song(900_001), song(900_002)))
        assertEquals(listOf(900_001L), result.added.map { it.id })
        assertEquals(MusicPlaylists.MAX_SONGS, result.book.playlists[0].songs.size)
    }

    @Test
    fun undoOfABatchAddTakesOutOnlyWhatItAdded() {
        val book = bookWith(2, 5)
        val result = MusicPlaylists.addSongs(book, "a", listOf(song(9), song(2), song(1)))
        assertEquals("back to the start", book, MusicPlaylists.undoAddSongs(result.book, "a", result.added))
        val later = MusicPlaylists.add(result.book, "a", listOf(song(40)))
        assertEquals("a song put in since stays", listOf(2L, 5L, 40L), MusicPlaylists.undoAddSongs(later, "a", result.added).playlists[0].songs.map { it.id })
        val made = MusicPlaylists.addSongs(MusicPlaylists.create(PlaylistBook.EMPTY, "New", "n"), "n", listOf(song(1), song(2)))
        assertTrue("a playlist made for the batch goes with it", MusicPlaylists.undoAddSongs(made.book, "n", made.added, dropIfEmpty = true).playlists.isEmpty())
        assertEquals(1, MusicPlaylists.undoAddSongs(made.book, "n", made.added).playlists.size)
        val kept = MusicPlaylists.add(made.book, "n", listOf(song(3)))
        assertEquals("not empty: the playlist stays", listOf(3L), MusicPlaylists.undoAddSongs(kept, "n", made.added, dropIfEmpty = true).playlists[0].songs.map { it.id })
    }

    @Test
    fun theBatchFileStaysValid() {
        val result = MusicPlaylists.addSongs(bookWith(1), "a", listOf(song(2, title = qingTian), song(3)))
        val round = MusicPlaylists.decode(MusicPlaylists.encode(result.book))
        assertEquals(result.book, round)
        // An exported file does not trust ids, but keeps paths, sizes and the order.
        val imported = MusicPlaylists.importText(MusicPlaylists.exportText(result.book, 0))
        assertEquals(result.book.playlists[0].songs.map { it.path }, imported.playlists[0].songs.map { it.path })
    }

    @Test
    fun batchFavouritesGoToTheTopInListOrder() {
        var book = MusicPlaylists.setFavourite(PlaylistBook.EMPTY, song(5), true)
        val result = MusicPlaylists.addFavourites(book, listOf(song(1), song(5), song(2), song(99, path = "Music/5.mp3", size = 1005)))
        assertEquals(listOf(1L, 2L, 5L), result.book.favourites.map { it.id })
        assertEquals(listOf(1L, 2L), result.added.map { it.id })
        assertEquals("the favourite itself and the same file under another id", 2, result.alreadyThere)
        book = MusicPlaylists.undoAddFavourites(result.book, result.added)
        assertEquals(listOf(5L), book.favourites.map { it.id })
        assertEquals(book, MusicPlaylists.addFavourites(book, listOf(song(5))).book)
    }

    @Test
    fun batchRemovalAndItsUndo() {
        val book = bookWith(1, 2, 3, 4, 5)
        val gone = MusicPlaylists.removeSongs(book, "a", setOf(0, 2, 4))
        assertEquals(listOf(2L, 4L), gone.book.playlists[0].songs.map { it.id })
        assertEquals(listOf(0, 2, 4), gone.removed.map { it.index })
        assertEquals("every song back at its place", book, MusicPlaylists.restoreSongs(gone.book, "a", gone.removed))
        val moved = MusicPlaylists.add(gone.book, "a", listOf(song(8)))
        assertEquals(listOf(1L, 2L, 3L, 4L, 5L, 8L), MusicPlaylists.restoreSongs(moved, "a", gone.removed).playlists[0].songs.map { it.id })
        assertEquals("nothing at those places: nothing changes", book, MusicPlaylists.removeSongs(book, "a", setOf(9)).book)
        var withFavourites = book
        for (id in listOf(1L, 2L, 3L)) withFavourites = MusicPlaylists.setFavourite(withFavourites, song(id), true)
        val off = MusicPlaylists.removeFavourites(withFavourites, setOf(0, 1))
        assertEquals(listOf(1L), off.book.favourites.map { it.id })
        assertEquals(withFavourites, MusicPlaylists.restoreFavourites(off.book, off.removed))
    }
}
