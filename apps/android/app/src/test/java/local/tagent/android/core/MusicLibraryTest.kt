package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.text.Collator
import java.util.Locale

// T-Music's library ("The library" in docs/design/android-music.md): the filter, albums and artists, sorting and search, Chinese, Japanese and Korean titles
// included (written with \u escapes: the app's folder holds no CJK text; these are user content the player must handle).
class MusicLibraryTest {
    private val collator = Collator.getInstance(Locale.CHINA)
    private val order: TextOrder = { a, b -> collator.compare(a, b) }

    private fun song(
        id: Long, title: String, artist: String = "Artist", album: String = "Album", albumId: Long = 1, duration: Long = 200_000, track: Int = 0,
        added: Long = id, music: Boolean = true, path: String = "Music/$id.mp3",
    ) = Song(id, title, artist, album, albumId, 1, duration, track, 0, path, 1000 + id, added, "audio/mpeg", music)

    // Han characters: a (ah), bei (north), zhong (middle); "ni hao", "qing tian" (a song title), "Zhou Jielun" (a singer); kana "sakura"; Hangul "sarang".
    private val a = "\u963f"
    private val bei = "\u5317"
    private val zhong = "\u4e2d"
    private val niHao = "\u4f60\u597d"
    private val qingTian = "\u6674\u5929"
    private val zhouJielun = "\u5468\u6770\u4f26"
    private val sakura = "\u3055\u304f\u3089"
    private val sarang = "\uc0ac\ub791"

    @Test
    fun shortAudioAndWhatIsNotMusicStayOut() {
        assertTrue(MusicLibrary.visible(song(1, "Song"), showShort = false))
        assertFalse("a recording of 12 s", MusicLibrary.visible(song(2, "Memo", duration = 12_000), showShort = false))
        assertTrue("shown with Show short audio", MusicLibrary.visible(song(2, "Memo", duration = 12_000), showShort = true))
        assertTrue("exactly the minimum", MusicLibrary.visible(song(3, "Jingle", duration = MusicLibrary.MIN_DURATION_MS), showShort = false))
        assertTrue("an unknown length is listed", MusicLibrary.visible(song(4, "New", duration = 0), showShort = false))
        assertFalse("a ringtone is never music", MusicLibrary.visible(song(5, "Ring", music = false), showShort = true))
        assertEquals(listOf(1L), MusicLibrary.filter(listOf(song(1, "Song"), song(2, "Memo", duration = 5_000)), showShort = false).map { it.id })
    }

    @Test
    fun tagsAndPathsAreCleaned() {
        assertEquals("", MusicLibrary.cleanTag("<unknown>"))
        assertEquals("", MusicLibrary.cleanTag("  "))
        assertEquals(zhouJielun, MusicLibrary.cleanTag(" $zhouJielun "))
        assertEquals("01 Intro", MusicLibrary.cleanTitle(null, "01 Intro.mp3"))
        assertEquals(qingTian, MusicLibrary.cleanTitle(qingTian, "x.mp3"))
        assertEquals("Music/A/b.mp3", MusicLibrary.relativeFromData("/storage/emulated/0/Music/A/b.mp3"))
        assertEquals("Music/b.flac", MusicLibrary.relativeFromData("/storage/1234-ABCD/Music/b.flac"))
        assertEquals("Music/c.mp3", MusicLibrary.relativeFromData("/sdcard/Music/c.mp3"))
        val s = song(1, "x", path = "Music/Album/01 x.mp3")
        assertEquals("Music/Album", s.folder)
        assertEquals("01 x.mp3", s.fileName)
    }

    @Test
    fun chineseTitlesSortByTheirReading() {
        val songs = listOf(song(1, zhong), song(2, a), song(3, bei), song(4, "Banana"), song(5, "apple"))
        val titles = MusicLibrary.sortSongs(songs, SongSort.TITLE, order).map { it.title }
        // The Chinese collator orders Han characters by their pinyin: a, bei, zhong.
        assertTrue(titles.indexOf(a) < titles.indexOf(bei))
        assertTrue(titles.indexOf(bei) < titles.indexOf(zhong))
        assertTrue("case does not split the Latin titles", titles.indexOf("apple") < titles.indexOf("Banana"))
    }

    @Test
    fun theThreeSorts() {
        val songs = listOf(
            song(1, "B", artist = "Zed", added = 10),
            song(2, "A", artist = "", added = 30),
            song(3, "C", artist = "Amy", album = "Two", added = 20, track = 2),
            song(4, "D", artist = "Amy", album = "One", added = 20, track = 1),
        )
        assertEquals(listOf("A", "B", "C", "D"), MusicLibrary.sortSongs(songs, SongSort.TITLE, order).map { it.title })
        assertEquals("newest first, ties by title", listOf("A", "C", "D", "B"), MusicLibrary.sortSongs(songs, SongSort.DATE_ADDED, order).map { it.title })
        assertEquals("by artist, album, track; no artist last", listOf("D", "C", "B", "A"), MusicLibrary.sortSongs(songs, SongSort.ARTIST, order).map { it.title })
    }

    @Test
    fun albumsAndArtistsAreGroupedFromTheSongs() {
        val songs = listOf(
            song(1, "Two", album = "First", albumId = 7, track = 2, artist = zhouJielun),
            song(2, "One", album = "First", albumId = 7, track = 1, artist = zhouJielun),
            song(3, "Solo", album = "Alpha", albumId = 8, artist = "amy"),
            song(4, "Other", album = "Alpha", albumId = 8, artist = "Amy"),
            song(5, "Lost", album = "", albumId = 9, artist = ""),
        )
        val albums = MusicLibrary.albums(songs, order)
        assertEquals(listOf("", "Alpha", "First"), albums.map { it.title })
        assertEquals("songs by track", listOf("One", "Two"), albums.last().songs.map { it.title })
        assertEquals(zhouJielun, albums.last().artist)
        assertEquals(2L, albums.last().coverSong.id)
        val artists = MusicLibrary.artists(songs, order)
        assertEquals("names that differ only in case are one artist; unknown last", 3, artists.size)
        assertEquals("", artists.last().name)
        assertEquals(2, artists.first { it.name.equals("amy", ignoreCase = true) }.songs.size)
        assertEquals(1, artists.first { it.name == zhouJielun }.albumCount)
    }

    @Test
    fun searchFindsTitlesArtistsAndAlbumsInOneList() {
        val songs = listOf(
            song(1, qingTian, artist = zhouJielun, album = "Ye Hui Mei"),
            song(2, "Hello $niHao", artist = "Band"),
            song(3, "Morning", artist = "$zhouJielun Live"),
            song(4, sakura, artist = "Ikimono"),
            song(5, "Love", artist = "IU", album = "$sarang Album"),
            song(6, "Café Song", artist = "Paris"),
            song(7, "\uff21\uff22\uff23", artist = "Wide"),
        )
        assertEquals("a part of a Chinese title", listOf(1L), MusicLibrary.search(songs, "\u6674", order).map { it.id })
        assertEquals("an artist matches every song of theirs, titles first", listOf(1L, 3L), MusicLibrary.search(songs, zhouJielun, order).map { it.id }.sorted())
        assertEquals(listOf(2L), MusicLibrary.search(songs, niHao, order).map { it.id })
        assertEquals("kana", listOf(4L), MusicLibrary.search(songs, "\u304f\u3089", order).map { it.id })
        assertEquals("an album in Hangul", listOf(5L), MusicLibrary.search(songs, sarang, order).map { it.id })
        assertEquals("case-insensitive", listOf(3L), MusicLibrary.search(songs, "MORNING", order).map { it.id })
        assertEquals("accents do not matter", listOf(6L), MusicLibrary.search(songs, "cafe", order).map { it.id })
        assertEquals("full-width letters fold", listOf(7L), MusicLibrary.search(songs, "abc", order).map { it.id })
        assertEquals("every word must match somewhere", listOf(1L), MusicLibrary.search(songs, "ye $qingTian", order).map { it.id })
        assertEquals(emptyList<Long>(), MusicLibrary.search(songs, "   ", order).map { it.id })
        val ranked = MusicLibrary.search(listOf(song(1, "Blue", artist = "Love"), song(2, "Love song"), song(3, "My love")), "love", order).map { it.id }
        assertEquals("a title that starts with the query, then one that contains it, then the artist", listOf(2L, 3L, 1L), ranked)
    }

    @Test
    fun timesAreFormatted() {
        assertEquals("0:00", MusicLibrary.formatTime(0))
        assertEquals("3:07", MusicLibrary.formatTime(187_400))
        assertEquals("1:02:03", MusicLibrary.formatTime(3_723_000))
        assertEquals("0:00", MusicLibrary.formatTime(-5))
    }
}
