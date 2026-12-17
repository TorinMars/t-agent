package local.tagent.android.core

// Playlists and favourites of T-Music ("Playlists and favourites" in docs/design/android-music.md). Kept on this phone only, in the app's private storage
// (MusicPlaylistStore.kt writes `files/music/playlists.json` atomically), per device on purpose: they name files that exist only on this phone ("One
// experience on every device and engine" in AGENTS.md allows what is tied to the device). Export and Import in the player's settings carry them to a new
// phone or across an uninstall. A song is named by its MediaStore id and by its path plus size, so a rescan that gives it a new id, or a library moved to
// another folder, still finds it ([resolve]). Pure.

/** A song as a playlist names it. [title], [artist] and [durationMs] help to find it on another phone; [id] is -1 when it was never found here. */
data class SongRef(
    val id: Long,
    val path: String,
    val size: Long,
    val title: String = "",
    val artist: String = "",
    val durationMs: Long = 0,
) {
    val fileName: String get() = path.substringAfterLast('/')

    companion object {
        fun of(song: Song) = SongRef(song.id, song.path, song.size, song.title, song.artist, song.durationMs)
    }
}

data class Playlist(val id: String, val name: String, val songs: List<SongRef>)

/** Everything the store holds: the favourites (a playlist of their own, shown first) and the person's playlists in their order. */
data class PlaylistBook(val favourites: List<SongRef>, val playlists: List<Playlist>) {
    companion object {
        val EMPTY = PlaylistBook(emptyList(), emptyList())
    }
}

/** Why an export file is refused; the Android side has the words (`music_import_*`). */
enum class ImportProblem {
    TOO_LARGE, NOT_JSON, NOT_PLAYLISTS, NO_VERSION, NEWER, EMPTY, LISTS_NOT_LIST, TOO_MANY_PLAYLISTS, PLAYLIST_NOT_OBJECT, PLAYLIST_NO_NAME,
    SONGS_NOT_LIST, TOO_MANY_SONGS, SONG_NOT_OBJECT, SONG_NO_PATH, SONG_BAD_PATH, SONG_NO_SIZE,
}

/**
 * A refused file: the [problem], its [number] (the file's version, a limit, or the 1-based place of the playlist or song) and the list it is in
 * ([playlist]: a playlist's name; null with [inFavourites] for the favourites).
 */
class PlaylistImportException(val problem: ImportProblem, val number: Int = 0, val playlist: String? = null, val inFavourites: Boolean = false) :
    Exception(problem.name)

object MusicPlaylists {
    const val FILE_FORMAT = "t-music-playlists"
    const val FILE_VERSION = 1
    const val MAX_NAME = 100
    const val MAX_PLAYLISTS = 1000
    const val MAX_SONGS = 20_000

    /** A name as it is kept: spaces at the ends trimmed, line breaks made spaces, at most [MAX_NAME] characters; null when nothing is left. */
    fun cleanName(name: String): String? {
        val text = name.replace(Regex("[\\r\\n\\t]+"), " ").trim()
        if (text.isEmpty()) return null
        return if (text.length > MAX_NAME) text.substring(0, MAX_NAME).trim() else text
    }

    // ---- Changes (each answers the new book) ----

    fun create(book: PlaylistBook, name: String, id: String): PlaylistBook {
        val clean = cleanName(name) ?: return book
        if (book.playlists.size >= MAX_PLAYLISTS) return book
        return book.copy(playlists = book.playlists + Playlist(id, clean, emptyList()))
    }

    fun rename(book: PlaylistBook, id: String, name: String): PlaylistBook {
        val clean = cleanName(name) ?: return book
        return book.copy(playlists = book.playlists.map { if (it.id == id) it.copy(name = clean) else it })
    }

    fun delete(book: PlaylistBook, id: String): PlaylistBook = book.copy(playlists = book.playlists.filter { it.id != id })

    /** Adds songs at the end of a playlist; songs already in it are added again only when [allowRepeats] (a playlist may hold a song twice on purpose). */
    fun add(book: PlaylistBook, id: String, songs: List<Song>, allowRepeats: Boolean = false): PlaylistBook =
        book.copy(playlists = book.playlists.map { list ->
            if (list.id != id) return@map list
            val have = list.songs.map { it.id }.toHashSet()
            val added = songs.filter { allowRepeats || it.id !in have }.map { SongRef.of(it) }
            list.copy(songs = (list.songs + added).take(MAX_SONGS))
        })

    // ---- Batches: the songs ticked in a list ("Selecting songs" in docs/design/android-music.md). One change of the book, so one write. ----

    /** What a batch add did: the [book] after it, the [added] references (in the order shown, as they were appended) and how many songs were [alreadyThere]. */
    class BatchAdd(val book: PlaylistBook, val added: List<SongRef>, val alreadyThere: Int)

    /**
     * Adds [songs] at the end of a playlist, in the order given, by the same rule as [add] without repeats: a song already in the playlist (by id) is skipped
     * and counted in [BatchAdd.alreadyThere], and so is a song that comes twice in [songs]. The playlist holds at most [MAX_SONGS]; songs past that are not added.
     * A playlist that does not exist adds nothing.
     */
    fun addSongs(book: PlaylistBook, id: String, songs: List<Song>): BatchAdd {
        val list = book.playlists.firstOrNull { it.id == id } ?: return BatchAdd(book, emptyList(), 0)
        val have = list.songs.map { it.id }.toHashSet()
        var already = 0
        val fresh = ArrayList<SongRef>()
        for (song in songs) {
            if (have.add(song.id)) fresh.add(SongRef.of(song)) else already++
        }
        val added = fresh.take((MAX_SONGS - list.songs.size).coerceAtLeast(0))
        if (added.isEmpty()) return BatchAdd(book, added, already)
        return BatchAdd(book.copy(playlists = book.playlists.map { if (it.id == id) it.copy(songs = it.songs + added) else it }), added, already)
    }

    /**
     * Undo of [addSongs]: takes the [added] references out of the playlist again (the last copy of each), and the playlist too when it was made for this batch
     * ([dropIfEmpty]) and is empty now. Songs that were put in since, or moved, stay.
     */
    fun undoAddSongs(book: PlaylistBook, id: String, added: List<SongRef>, dropIfEmpty: Boolean = false): PlaylistBook {
        val updated = book.copy(playlists = book.playlists.map { if (it.id == id) it.copy(songs = withoutRefs(it.songs, added, fromEnd = true)) else it })
        return if (dropIfEmpty && updated.playlists.firstOrNull { it.id == id }?.songs?.isEmpty() == true) delete(updated, id) else updated
    }

    /** What a batch add to the favourites did: the [added] references (the songs that were not favourites yet, in the order shown) and the count already there. */
    class BatchFavourites(val book: PlaylistBook, val added: List<SongRef>, val alreadyThere: Int)

    /** Makes the songs favourites; those that are already favourites stay where they are, the new ones go to the top in the order shown. */
    fun addFavourites(book: PlaylistBook, songs: List<Song>): BatchFavourites {
        val fresh = ArrayList<SongRef>()
        var already = 0
        for (song in songs) {
            if (isFavourite(book, song) || fresh.any { matches(it, song) }) already++ else fresh.add(SongRef.of(song))
        }
        val added = fresh.take(MAX_SONGS)
        if (added.isEmpty()) return BatchFavourites(book, added, already)
        return BatchFavourites(book.copy(favourites = (added + book.favourites).take(MAX_SONGS)), added, already)
    }

    /** Undo of [addFavourites]. */
    fun undoAddFavourites(book: PlaylistBook, added: List<SongRef>): PlaylistBook =
        book.copy(favourites = withoutRefs(book.favourites, added, fromEnd = false))

    /** A batch removal: the [book] after it and what went, each reference with the place it had ([restoreSongs] and [restoreFavourites] put them back). */
    class BatchRemoval(val book: PlaylistBook, val removed: List<IndexedValue<SongRef>>)

    /** Takes the songs at [indices] out of a playlist in one change. */
    fun removeSongs(book: PlaylistBook, id: String, indices: Set<Int>): BatchRemoval {
        val list = book.playlists.firstOrNull { it.id == id } ?: return BatchRemoval(book, emptyList())
        val (kept, removed) = splitAt(list.songs, indices)
        if (removed.isEmpty()) return BatchRemoval(book, removed)
        return BatchRemoval(book.copy(playlists = book.playlists.map { if (it.id == id) it.copy(songs = kept) else it }), removed)
    }

    /** Puts what [removeSongs] took back at the places it had. */
    fun restoreSongs(book: PlaylistBook, id: String, removed: List<IndexedValue<SongRef>>): PlaylistBook =
        book.copy(playlists = book.playlists.map { if (it.id == id) it.copy(songs = reinsert(it.songs, removed).take(MAX_SONGS)) else it })

    /** Takes the favourites at [indices] out in one change. */
    fun removeFavourites(book: PlaylistBook, indices: Set<Int>): BatchRemoval {
        val (kept, removed) = splitAt(book.favourites, indices)
        return if (removed.isEmpty()) BatchRemoval(book, removed) else BatchRemoval(book.copy(favourites = kept), removed)
    }

    /** Puts what [removeFavourites] took back at the places it had. */
    fun restoreFavourites(book: PlaylistBook, removed: List<IndexedValue<SongRef>>): PlaylistBook =
        book.copy(favourites = reinsert(book.favourites, removed).take(MAX_SONGS))

    private fun splitAt(songs: List<SongRef>, indices: Set<Int>): Pair<List<SongRef>, List<IndexedValue<SongRef>>> {
        val removed = songs.withIndex().filter { it.index in indices }
        return songs.filterIndexed { i, _ -> i !in indices } to removed
    }

    /** [removed] in ascending order of place goes back: each at its old place, or at the end when the list is shorter now. */
    private fun reinsert(songs: List<SongRef>, removed: List<IndexedValue<SongRef>>): List<SongRef> {
        val out = songs.toMutableList()
        for (item in removed.sortedBy { it.index }) out.add(item.index.coerceAtMost(out.size), item.value)
        return out
    }

    /** [songs] without one copy of each of [refs] (the last copies when [fromEnd], else the first). */
    private fun withoutRefs(songs: List<SongRef>, refs: List<SongRef>, fromEnd: Boolean): List<SongRef> {
        val pending = refs.toMutableList()
        val walk = if (fromEnd) songs.asReversed() else songs
        val kept = walk.filter { ref ->
            val at = pending.indexOf(ref)
            if (at >= 0) pending.removeAt(at)
            at < 0
        }
        return if (fromEnd) kept.asReversed() else kept
    }

    fun remove(book: PlaylistBook, id: String, index: Int): PlaylistBook = book.copy(playlists = book.playlists.map { list ->
        if (list.id != id || index !in list.songs.indices) list else list.copy(songs = list.songs.filterIndexed { i, _ -> i != index })
    })

    fun move(book: PlaylistBook, id: String, from: Int, to: Int): PlaylistBook = book.copy(playlists = book.playlists.map { list ->
        if (list.id != id || from !in list.songs.indices || to !in list.songs.indices) return@map list
        val songs = list.songs.toMutableList()
        songs.add(to, songs.removeAt(from))
        list.copy(songs = songs)
    })

    fun isFavourite(book: PlaylistBook, song: Song): Boolean = book.favourites.any { matches(it, song) }

    /** Turns a song's favourite on or off; a new favourite goes to the top. */
    fun setFavourite(book: PlaylistBook, song: Song, on: Boolean): PlaylistBook {
        val without = book.favourites.filter { !matches(it, song) }
        return book.copy(favourites = if (on) (listOf(SongRef.of(song)) + without).take(MAX_SONGS) else without)
    }

    fun removeFavourite(book: PlaylistBook, index: Int): PlaylistBook =
        if (index !in book.favourites.indices) book else book.copy(favourites = book.favourites.filterIndexed { i, _ -> i != index })

    fun moveFavourite(book: PlaylistBook, from: Int, to: Int): PlaylistBook {
        if (from !in book.favourites.indices || to !in book.favourites.indices) return book
        val songs = book.favourites.toMutableList()
        songs.add(to, songs.removeAt(from))
        return book.copy(favourites = songs)
    }

    private fun matches(ref: SongRef, song: Song): Boolean = ref.id == song.id || (ref.path == song.path && ref.size == song.size)

    // ---- Finding the songs again ----

    /** The songs of the phone, indexed for [resolve]. */
    class Index(songs: List<Song>) {
        val byId: Map<Long, Song> = songs.associateBy { it.id }
        val byPath: Map<String, List<Song>> = songs.groupBy { it.path.lowercase() }
        val byNameAndSize: Map<String, List<Song>> = songs.groupBy { it.fileName.lowercase() + "\n" + it.size }
        val byTitleArtist: Map<String, List<Song>> = songs.groupBy { MusicLibrary.searchKey(it.title) + "\n" + MusicLibrary.searchKey(it.artist) }
    }

    /**
     * The song a reference names, in this order: the same id with the same path or size (the usual case); the same path and size (a rescan gave it a new
     * id); the same id (the file was moved through MediaStore and keeps its id); the same path (the tags were edited, the size changed); the same file name
     * and size anywhere (the library moved to another folder or phone); the same title and artist with a length within 2 seconds (another copy of the song).
     * Null when none is found: the reference stays in the playlist and is shown as missing.
     */
    fun resolve(ref: SongRef, index: Index): Song? {
        val path = ref.path.lowercase()
        index.byId[ref.id]?.let { if (it.path.equals(ref.path, ignoreCase = true) || it.size == ref.size) return it }
        index.byPath[path]?.firstOrNull { it.size == ref.size }?.let { return it }
        index.byId[ref.id]?.let { return it }
        index.byPath[path]?.firstOrNull()?.let { return it }
        if (ref.path.isNotEmpty()) index.byNameAndSize[ref.fileName.lowercase() + "\n" + ref.size]?.firstOrNull()?.let { return it }
        if (ref.title.isNotEmpty()) {
            val key = MusicLibrary.searchKey(ref.title) + "\n" + MusicLibrary.searchKey(ref.artist)
            index.byTitleArtist[key]?.firstOrNull { ref.durationMs <= 0 || Math.abs(it.durationMs - ref.durationMs) <= 2000 }?.let { return it }
        }
        return null
    }

    /** The book with every reference that is found updated to the song's id, path and size now (so the next lookup is the quick one). */
    fun refresh(book: PlaylistBook, index: Index): PlaylistBook {
        fun fix(ref: SongRef): SongRef = resolve(ref, index)?.let { SongRef.of(it) } ?: ref
        val favourites = book.favourites.map(::fix)
        val playlists = book.playlists.map { list -> list.copy(songs = list.songs.map(::fix)) }
        val fixed = PlaylistBook(favourites, playlists)
        return if (fixed == book) book else fixed
    }

    // ---- The file in the app's storage ----

    fun encode(book: PlaylistBook): String = Json.write(bookMap(book, exported = null))

    /** The book of the store's file; a damaged file throws [JsonException] or [PlaylistImportException] (the store keeps it aside and starts empty). */
    fun decode(text: String): PlaylistBook = parseBook(text, format = null)

    // ---- Export and Import ----

    /** The export file: one JSON file with the favourites and every playlist (pretty-printed, so a person can read it). */
    fun exportText(book: PlaylistBook, exportedAtMs: Long): String = Json.writePretty(bookMap(book, exported = exportedAtMs))

    /**
     * The book of an export file, checked whole before anything is used: a file of another kind, a later version, a malformed entry or too many entries is
     * refused with the reason, and nothing of it is taken.
     */
    fun importText(text: String): PlaylistBook {
        if (text.length > 32 * 1024 * 1024) throw PlaylistImportException(ImportProblem.TOO_LARGE)
        return parseBook(text, format = FILE_FORMAT)
    }

    /**
     * An imported book merged into the one on the phone, losing nothing: favourites are joined (the phone's first); a playlist with the same name gets the
     * imported songs it lacks at its end; other playlists are added with new ids from [newId].
     */
    fun merge(book: PlaylistBook, imported: PlaylistBook, newId: () -> String): PlaylistBook {
        fun key(ref: SongRef) = ref.path.lowercase() + "\n" + ref.size
        val favouriteKeys = book.favourites.map(::key).toHashSet()
        val favourites = book.favourites + imported.favourites.filter { favouriteKeys.add(key(it)) }
        val playlists = book.playlists.toMutableList()
        for (list in imported.playlists) {
            val at = playlists.indexOfFirst { it.name.equals(list.name, ignoreCase = true) }
            if (at >= 0) {
                val have = playlists[at].songs.map(::key).toHashSet()
                playlists[at] = playlists[at].copy(songs = (playlists[at].songs + list.songs.filter { have.add(key(it)) }).take(MAX_SONGS))
            } else if (playlists.size < MAX_PLAYLISTS) {
                playlists.add(Playlist(newId(), list.name, list.songs))
            }
        }
        return PlaylistBook(favourites.take(MAX_SONGS), playlists)
    }

    private fun bookMap(book: PlaylistBook, exported: Long?): Map<String, Any?> {
        val map = linkedMapOf<String, Any?>("format" to FILE_FORMAT, "version" to FILE_VERSION)
        if (exported != null) map["exported_at"] = exported
        map["favourites"] = book.favourites.map(::refMap)
        map["playlists"] = book.playlists.map { linkedMapOf("id" to it.id, "name" to it.name, "songs" to it.songs.map(::refMap)) }
        return map
    }

    private fun refMap(ref: SongRef): Map<String, Any?> = linkedMapOf(
        "id" to ref.id, "path" to ref.path, "size" to ref.size, "title" to ref.title, "artist" to ref.artist, "duration_ms" to ref.durationMs,
    )

    private fun parseBook(text: String, format: String?): PlaylistBook {
        val root = try {
            Json.parse(text)
        } catch (e: JsonException) {
            throw PlaylistImportException(ImportProblem.NOT_JSON)
        } as? Map<*, *> ?: throw PlaylistImportException(ImportProblem.NOT_PLAYLISTS)
        if (root["format"] != FILE_FORMAT) throw PlaylistImportException(ImportProblem.NOT_PLAYLISTS)
        val version = (root["version"] as? Double)?.toInt() ?: throw PlaylistImportException(ImportProblem.NO_VERSION)
        if (version > FILE_VERSION) throw PlaylistImportException(ImportProblem.NEWER, version)
        if (format != null && root["favourites"] == null && root["playlists"] == null) throw PlaylistImportException(ImportProblem.EMPTY)
        // An exported file may come from another phone, where MediaStore ids name other songs: imported songs are found by path, size, title and artist.
        val keepIds = format == null
        val favourites = refs(root["favourites"], null, keepIds)
        val rawLists = root["playlists"] ?: emptyList<Any?>()
        val lists = rawLists as? List<*> ?: throw PlaylistImportException(ImportProblem.LISTS_NOT_LIST)
        if (lists.size > MAX_PLAYLISTS) throw PlaylistImportException(ImportProblem.TOO_MANY_PLAYLISTS, MAX_PLAYLISTS)
        val playlists = lists.mapIndexed { index, item ->
            val map = item as? Map<*, *> ?: throw PlaylistImportException(ImportProblem.PLAYLIST_NOT_OBJECT, index + 1)
            val name = (map["name"] as? String)?.let(::cleanName) ?: throw PlaylistImportException(ImportProblem.PLAYLIST_NO_NAME, index + 1)
            val id = (map["id"] as? String)?.takeIf { it.isNotBlank() && it.length <= 64 } ?: "p${index + 1}"
            Playlist(id, name, refs(map["songs"], name, keepIds))
        }
        return PlaylistBook(favourites, playlists)
    }

    /** The songs of a list: [owner] is the playlist's name, null for the favourites. */
    private fun refs(value: Any?, owner: String?, keepIds: Boolean): List<SongRef> {
        fun refuse(problem: ImportProblem, number: Int = 0) = PlaylistImportException(problem, number, owner, inFavourites = owner == null)
        if (value == null) return emptyList()
        val list = value as? List<*> ?: throw refuse(ImportProblem.SONGS_NOT_LIST)
        if (list.size > MAX_SONGS) throw refuse(ImportProblem.TOO_MANY_SONGS, MAX_SONGS)
        return list.mapIndexed { index, item ->
            val map = item as? Map<*, *> ?: throw refuse(ImportProblem.SONG_NOT_OBJECT, index + 1)
            val path = map["path"] as? String ?: throw refuse(ImportProblem.SONG_NO_PATH, index + 1)
            if (path.isEmpty() || path.length > 4096) throw refuse(ImportProblem.SONG_BAD_PATH, index + 1)
            val size = number(map["size"]) ?: throw refuse(ImportProblem.SONG_NO_SIZE, index + 1)
            SongRef(
                id = if (keepIds) number(map["id"]) ?: -1 else -1,
                path = path,
                size = size,
                title = (map["title"] as? String).orEmpty().take(500),
                artist = (map["artist"] as? String).orEmpty().take(500),
                durationMs = number(map["duration_ms"]) ?: 0,
            )
        }
    }

    private fun number(value: Any?): Long? = (value as? Double)?.takeIf { it == Math.floor(it) && it >= -1 && it < 9.0e15 }?.toLong()
}
