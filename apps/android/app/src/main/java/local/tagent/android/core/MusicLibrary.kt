package local.tagent.android.core

import java.text.Normalizer

// The music on this phone as T-Music shows it ("The library" in docs/design/android-music.md): songs as MediaStore lists them, the filter that leaves out what
// is not music, albums and artists grouped from the songs, search and sorting. Pure: MusicLibrarySource.kt reads MediaStore and hands the rows to this file.

/** One song of the phone's library. [path] is the file's place under its storage volume, such as `Music/Album/01 Song.mp3` (no volume prefix). */
data class Song(
    /** The MediaStore id (`_ID`). */
    val id: Long,
    val title: String,
    /** The artist, or "" when the file names none (MediaStore's `<unknown>`). */
    val artist: String,
    val album: String,
    val albumId: Long,
    val artistId: Long,
    /** The length in milliseconds; 0 when MediaStore does not know it. */
    val durationMs: Long,
    /** The track number on its disc (MediaStore's TRACK modulo 1000), 0 when unknown. */
    val track: Int,
    /** The disc number (MediaStore's TRACK divided by 1000), 0 when unknown. */
    val disc: Int,
    val path: String,
    /** The file's size in bytes. */
    val size: Long,
    /** When MediaStore added the file, in seconds since 1970. */
    val dateAdded: Long,
    val mime: String,
    /** MediaStore's IS_MUSIC: false for ringtones, notification sounds, alarms, podcasts and recordings it recognises. */
    val isMusic: Boolean = true,
) {
    /** The folder of the file, such as `Music/Album` ("" at the top of the volume). */
    val folder: String get() = path.substringBeforeLast('/', "")

    /** The file name, such as `01 Song.mp3`. */
    val fileName: String get() = path.substringAfterLast('/')
}

data class Album(val id: Long, val title: String, val artist: String, val songs: List<Song>) {
    /** A song of the album whose cover stands for it (the first by disc and track). */
    val coverSong: Song get() = songs.first()
}

data class Artist(val name: String, val songs: List<Song>) {
    val albumCount: Int get() = songs.map { it.albumId }.distinct().size
}

enum class SongSort { TITLE, DATE_ADDED, ARTIST }

/** A comparison of two texts for people (a Collator of the phone's language on the phone, so Chinese titles sort by their reading). */
typealias TextOrder = (String, String) -> Int

object MusicLibrary {
    /** Shorter files are left out unless the person turns on "Show short audio": recordings, notification sounds and jingles otherwise fill the list. */
    const val MIN_DURATION_MS = 30_000L

    /** MediaStore's word for a missing artist or album. */
    private const val UNKNOWN = "<unknown>"

    /** The artist or album as the library keeps it: MediaStore's `<unknown>` and blanks become "". */
    fun cleanTag(value: String?): String {
        val text = value?.trim().orEmpty()
        return if (text.equals(UNKNOWN, ignoreCase = true)) "" else text
    }

    /** The title, else the file name without its extension (a file without a title tag). */
    fun cleanTitle(title: String?, fileName: String): String {
        val text = title?.trim().orEmpty()
        if (text.isNotEmpty()) return text
        val base = fileName.substringBeforeLast('.', fileName)
        return base.ifEmpty { fileName }
    }

    /**
     * The place of a file under its volume from an absolute path (MediaStore's DATA before Android 10): `/storage/emulated/0/Music/a.mp3` and
     * `/storage/1234-ABCD/Music/a.mp3` become `Music/a.mp3`; a path of another shape is kept without its leading slash.
     */
    fun relativeFromData(data: String): String {
        val emulated = Regex("^/storage/emulated/\\d+/(.*)$").find(data)
        if (emulated != null) return emulated.groupValues[1]
        val volume = Regex("^/storage/[^/]+/(.*)$").find(data)
        if (volume != null) return volume.groupValues[1]
        val sdcard = Regex("^/(?:sdcard|mnt/sdcard)/(.*)$").find(data)
        if (sdcard != null) return sdcard.groupValues[1]
        return data.trimStart('/')
    }

    /** Whether a song is listed: music only (IS_MUSIC), and at least [MIN_DURATION_MS] long unless [showShort]. An unknown length (0) is listed. */
    fun visible(song: Song, showShort: Boolean): Boolean {
        if (!song.isMusic) return false
        if (showShort || song.durationMs <= 0) return true
        return song.durationMs >= MIN_DURATION_MS
    }

    fun filter(songs: List<Song>, showShort: Boolean): List<Song> = songs.filter { visible(it, showShort) }

    /** The albums, by title (then artist); the songs of each by disc, track, then title. An album's artist is the one most of its songs have. */
    fun albums(songs: List<Song>, order: TextOrder): List<Album> = songs.groupBy { it.albumId }.map { (id, list) ->
        val sorted = list.sortedWith(Comparator<Song> { a, b -> a.disc.compareTo(b.disc) }
            .thenBy { if (it.track == 0) Int.MAX_VALUE else it.track }
            .then { a, b -> order(a.title, b.title) })
        val artist = list.groupingBy { it.artist }.eachCount().filterKeys { it.isNotEmpty() }.maxByOrNull { it.value }?.key.orEmpty()
        Album(id, list.first().album, artist, sorted)
    }.sortedWith { a, b -> order(a.title, b.title).takeIf { it != 0 } ?: order(a.artist, b.artist).takeIf { it != 0 } ?: a.id.compareTo(b.id) }

    /** The artists, by name; songs without an artist are under "" (shown as "Unknown artist"), last. The songs of each by album, then track. */
    fun artists(songs: List<Song>, order: TextOrder): List<Artist> {
        val groups = LinkedHashMap<String, MutableList<Song>>()
        val names = HashMap<String, String>()
        for (song in songs) {
            val key = song.artist.lowercase()
            names.putIfAbsent(key, song.artist)
            groups.getOrPut(key) { ArrayList() }.add(song)
        }
        return groups.map { (key, list) -> Artist(names.getValue(key), sortSongs(list, SongSort.ARTIST, order)) }
            .sortedWith { a, b ->
                when {
                    a.name.isEmpty() != b.name.isEmpty() -> if (a.name.isEmpty()) 1 else -1
                    else -> order(a.name, b.name)
                }
            }
    }

    /** Songs in the chosen order: by title; by date added, newest first; by artist, then album, disc, track and title. Ties keep the MediaStore id order. */
    fun sortSongs(songs: List<Song>, sort: SongSort, order: TextOrder): List<Song> {
        val byId = Comparator<Song> { a, b -> a.id.compareTo(b.id) }
        val comparator: Comparator<Song> = when (sort) {
            SongSort.TITLE -> Comparator<Song> { a, b -> order(a.title, b.title) }.then { a, b -> order(a.artist, b.artist) }.then(byId)
            SongSort.DATE_ADDED -> Comparator<Song> { a, b -> b.dateAdded.compareTo(a.dateAdded) }.then { a, b -> order(a.title, b.title) }.then(byId)
            SongSort.ARTIST -> Comparator<Song> { a, b ->
                when {
                    a.artist.isEmpty() != b.artist.isEmpty() -> if (a.artist.isEmpty()) 1 else -1
                    else -> order(a.artist, b.artist)
                }
            }
                .then { a, b -> order(a.album, b.album) }
                .then { a, b -> a.disc.compareTo(b.disc) }
                .then { a, b -> a.track.compareTo(b.track) }
                .then { a, b -> order(a.title, b.title) }
                .then(byId)
        }
        return songs.sortedWith(comparator)
    }

    // ---- Search ----

    /**
     * Text made comparable for search: compatibility forms folded (full-width letters and digits become plain ones), lower case, and the accents of Latin
     * letters dropped (so "cafe" finds "Cafe" with an accent). Chinese, Japanese and Korean text is kept as it is, so a part of a title finds it.
     */
    fun searchKey(text: String): String {
        val folded = Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase()
        val decomposed = Normalizer.normalize(folded, Normalizer.Form.NFD)
        val out = StringBuilder(decomposed.length)
        for (ch in decomposed) if (ch !in '̀'..'ͯ') out.append(ch)
        return Normalizer.normalize(out, Normalizer.Form.NFC)
    }

    /**
     * The songs whose title, artist or album contain every word of [query] (case-insensitive; words split at spaces): titles that match first, then artists,
     * then albums; a title that starts with the query before one that only contains it. A blank query finds nothing.
     */
    fun search(songs: List<Song>, query: String, order: TextOrder): List<Song> {
        val words = searchKey(query).split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        val whole = words.joinToString(" ")
        val ranked = ArrayList<Pair<Int, Song>>()
        for (song in songs) {
            val title = searchKey(song.title)
            val artist = searchKey(song.artist)
            val album = searchKey(song.album)
            val all = "$title\n$artist\n$album"
            if (!words.all { all.contains(it) }) continue
            val rank = when {
                title.startsWith(whole) -> 0
                words.all { title.contains(it) } -> 1
                words.all { artist.contains(it) } -> 2
                words.all { album.contains(it) } -> 3
                else -> 4
            }
            ranked.add(rank to song)
        }
        return ranked.sortedWith(Comparator<Pair<Int, Song>> { a, b -> a.first.compareTo(b.first) }.then { a, b -> order(a.second.title, b.second.title) })
            .map { it.second }
    }

    /** Minutes and seconds of a length, such as `3:07`, or `1:02:03` from an hour on. */
    fun formatTime(ms: Long): String {
        val total = (if (ms < 0) 0 else ms) / 1000
        val hours = total / 3600
        val minutes = (total % 3600) / 60
        val seconds = total % 60
        return if (hours > 0) String.format(java.util.Locale.ROOT, "%d:%02d:%02d", hours, minutes, seconds) else String.format(java.util.Locale.ROOT, "%d:%02d", minutes, seconds)
    }
}
