package local.tagent.android

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.Song
import java.util.concurrent.Executors

/** The permission T-Music needs to list the phone's music: READ_MEDIA_AUDIO on Android 13 and later, READ_EXTERNAL_STORAGE before ("Permissions" in docs/design/android-music.md). */
object MusicPermission {
    val name: String
        get() = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE

    fun granted(context: Context): Boolean = ContextCompat.checkSelfPermission(context, name) == PackageManager.PERMISSION_GRANTED
}

/**
 * The phone's songs from MediaStore ("The library" in docs/design/android-music.md), kept in memory for the process: read when a music screen opens and again
 * when MediaStore changes while one is shown ([watch], a content observer registered only then). No periodic scan, and nothing runs while no screen is shown
 * and nothing plays. Every song is kept here; the screens apply the filter of short audio (MusicLibrary.filter).
 */
object MusicLibrarySource {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    /** The songs of the last read, or null before the first. */
    @Volatile
    var songs: List<Song>? = null
        private set

    private val byId = HashMap<Long, Song>()
    private val listeners = LinkedHashSet<() -> Unit>()

    fun songUri(id: Long): Uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)

    @Synchronized
    fun song(id: Long): Song? = byId[id]

    /** Called on the main thread after each read. */
    fun listen(listener: () -> Unit) {
        listeners.add(listener)
    }

    fun unlisten(listener: () -> Unit) {
        listeners.remove(listener)
    }

    /** Reads the library on a background thread; [done] runs on the main thread. */
    fun refresh(context: Context, done: (() -> Unit)? = null) {
        val app = context.applicationContext
        worker.execute {
            readNow(app)
            main.post {
                for (listener in listeners.toList()) listener()
                done?.invoke()
            }
        }
    }

    /** Reads the library on the calling thread (a background thread: the service's restore). */
    fun readNow(context: Context): List<Song> {
        val read = if (MusicPermission.granted(context)) query(context) else emptyList()
        synchronized(this) {
            songs = read
            byId.clear()
            for (song in read) byId[song.id] = song
        }
        return read
    }

    /** The songs once read, else a read now (on the calling thread, which must not be the main thread). */
    fun songsBlocking(context: Context): List<Song> = songs ?: readNow(context)

    private fun query(context: Context): List<Song> {
        val modern = Build.VERSION.SDK_INT >= 29
        val uri = if (modern) MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL) else MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val columns = arrayListOf(
            MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST, MediaStore.Audio.Media.ALBUM,
            MediaStore.Audio.Media.ALBUM_ID, MediaStore.Audio.Media.ARTIST_ID, MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.TRACK,
            MediaStore.Audio.Media.SIZE, MediaStore.Audio.Media.DATE_ADDED, MediaStore.Audio.Media.MIME_TYPE, MediaStore.Audio.Media.IS_MUSIC,
            MediaStore.Audio.Media.DISPLAY_NAME,
        )
        if (modern) columns.add(MediaStore.Audio.Media.RELATIVE_PATH) else columns.add(@Suppress("DEPRECATION") MediaStore.Audio.Media.DATA)
        val out = ArrayList<Song>()
        try {
            context.contentResolver.query(uri, columns.toTypedArray(), null, null, null)?.use { cursor ->
                val id = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val title = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
                val artist = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST)
                val album = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM)
                val albumId = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID)
                val artistId = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST_ID)
                val duration = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
                val track = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TRACK)
                val size = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
                val added = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_ADDED)
                val mime = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.MIME_TYPE)
                val music = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.IS_MUSIC)
                val name = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                val place = cursor.getColumnIndexOrThrow(columns.last())
                while (cursor.moveToNext()) {
                    val fileName = cursor.getString(name).orEmpty()
                    val path = if (modern) cursor.getString(place).orEmpty().trimEnd('/').let { if (it.isEmpty()) fileName else "$it/$fileName" }
                    else MusicLibrary.relativeFromData(cursor.getString(place).orEmpty())
                    val trackNumber = if (cursor.isNull(track)) 0 else cursor.getInt(track)
                    out.add(
                        Song(
                            id = cursor.getLong(id),
                            title = MusicLibrary.cleanTitle(cursor.getString(title), path.substringAfterLast('/')),
                            artist = MusicLibrary.cleanTag(cursor.getString(artist)),
                            album = MusicLibrary.cleanTag(cursor.getString(album)),
                            albumId = cursor.getLong(albumId),
                            artistId = cursor.getLong(artistId),
                            durationMs = if (cursor.isNull(duration)) 0 else cursor.getLong(duration),
                            track = trackNumber % 1000,
                            disc = trackNumber / 1000,
                            path = path,
                            size = if (cursor.isNull(size)) 0 else cursor.getLong(size),
                            dateAdded = if (cursor.isNull(added)) 0 else cursor.getLong(added),
                            mime = cursor.getString(mime).orEmpty(),
                            isMusic = !cursor.isNull(music) && cursor.getInt(music) != 0,
                        ),
                    )
                }
            }
        } catch (e: SecurityException) {
            return emptyList()
        } catch (e: IllegalArgumentException) {
            return emptyList()
        }
        return out
    }

    /**
     * A content observer of the audio files, for a screen that is shown: a change reads the library again after a second (MediaStore sends a burst while a
     * folder is copied). [stop] it when the screen leaves.
     */
    class Watch(private val context: Context) {
        private val observer = object : ContentObserver(main) {
            override fun onChange(selfChange: Boolean) {
                main.removeCallbacks(read)
                main.postDelayed(read, 1000)
            }
        }
        private val read = Runnable { refresh(context) }
        private var on = false

        fun start() {
            if (on || !MusicPermission.granted(context)) return
            context.contentResolver.registerContentObserver(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, true, observer)
            on = true
        }

        fun stop() {
            main.removeCallbacks(read)
            if (!on) return
            context.contentResolver.unregisterContentObserver(observer)
            on = false
        }
    }
}
