package local.tagent.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.AtomicFile
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.PlaylistBook
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Where T-Music keeps playlists and favourites ("Playlists and favourites" in docs/design/android-music.md): `files/music/playlists.json` in the app's private
 * storage, written whole and atomically (AtomicFile: a new file, then a rename) on a background thread after each change. Per device on purpose ("One
 * experience on every device and engine" in AGENTS.md): the playlists name files that exist only on this phone, so they are not synced to the engine; Export
 * and Import in the player's settings carry them to another phone. The app has no backup (allowBackup="false", data extraction rules exclude every
 * domain), so an uninstall loses them unless they were exported. A damaged file is kept beside as `playlists.json.bad` and the store starts empty.
 */
object MusicPlaylistStore {
    private val writer = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val listeners = LinkedHashSet<() -> Unit>()

    @Volatile
    private var loaded: PlaylistBook? = null

    private fun file(context: Context) = File(File(context.applicationContext.filesDir, "music"), "playlists.json")

    /** The book, read from the file the first time (a small file: read on the calling thread). */
    @Synchronized
    fun book(context: Context): PlaylistBook {
        loaded?.let { return it }
        val target = file(context)
        val book = try {
            if (target.isFile) MusicPlaylists.decode(AtomicFile(target).readFully().toString(Charsets.UTF_8)) else PlaylistBook.EMPTY
        } catch (e: Exception) {
            target.copyTo(File(target.parentFile, "playlists.json.bad"), overwrite = true)
            PlaylistBook.EMPTY
        }
        loaded = book
        return book
    }

    /** Applies a change, tells the screens and writes the file. */
    @Synchronized
    fun change(context: Context, update: (PlaylistBook) -> PlaylistBook) {
        val before = book(context)
        val after = update(before)
        if (after == before) return
        loaded = after
        val app = context.applicationContext
        writer.execute { write(app, after) }
        main.post { for (listener in listeners.toList()) listener() }
    }

    fun newId(): String = UUID.randomUUID().toString().replace("-", "").take(16)

    fun listen(listener: () -> Unit) {
        listeners.add(listener)
    }

    fun unlisten(listener: () -> Unit) {
        listeners.remove(listener)
    }

    private fun write(context: Context, book: PlaylistBook) {
        val target = file(context)
        target.parentFile?.mkdirs()
        val atomic = AtomicFile(target)
        val out = atomic.startWrite()
        try {
            out.write(MusicPlaylists.encode(book).toByteArray(Charsets.UTF_8))
            atomic.finishWrite(out)
        } catch (e: Exception) {
            atomic.failWrite(out)
        }
    }
}
