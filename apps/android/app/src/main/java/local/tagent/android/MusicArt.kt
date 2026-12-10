package local.tagent.android

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.util.Size
import android.widget.ImageView
import local.tagent.android.core.Song
import java.util.concurrent.Executors

/**
 * Covers of T-Music ("The screens" in docs/design/android-music.md): the picture in the song's file through MediaStore's thumbnail (Android 10 and later),
 * else the album's cover (`content://media/external/audio/albumart/<album>`), decoded at the size shown, cached in memory. Read on two background threads;
 * a song without a cover shows the note on the surface colour.
 */
object MusicArt {
    private val pool = Executors.newFixedThreadPool(2)
    private val main = Handler(Looper.getMainLooper())
    private val none = HashSet<String>()
    private val cache = object : LruCache<String, Bitmap>(16 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }

    private fun key(song: Song, px: Int) = "${song.id}/$px"

    /** Shows the cover of [song] in [view] at [px] pixels, with the placeholder until it is read; a view reused for another song in the meantime is left alone. */
    fun show(view: ImageView, song: Song?, px: Int) {
        view.tag = song?.id
        if (song == null) {
            placeholder(view)
            return
        }
        val key = key(song, px)
        cache.get(key)?.let {
            picture(view, it)
            return
        }
        placeholder(view)
        synchronized(none) { if (key in none) return }
        val app = view.context.applicationContext
        pool.execute {
            val bitmap = load(app, song, px)
            main.post { if (view.tag == song.id && bitmap != null) picture(view, bitmap) }
        }
    }

    private fun picture(view: ImageView, bitmap: Bitmap) {
        view.scaleType = ImageView.ScaleType.CENTER_CROP
        view.setPadding(0, 0, 0, 0)
        view.setImageBitmap(bitmap)
    }

    /** The note in the middle of the cover's place, a third of its size, on the surface colour of an empty cover. */
    private fun placeholder(view: ImageView) {
        view.scaleType = ImageView.ScaleType.FIT_CENTER
        val pad = (view.layoutParams?.width?.takeIf { it > 0 } ?: view.width) / 3
        view.setPadding(pad, pad, pad, pad)
        view.setImageResource(R.drawable.ic_music_note)
    }

    /** The cover at [px] pixels on the calling thread (a background thread), or null when the song has none. */
    fun load(context: Context, song: Song, px: Int): Bitmap? = load(context, song.id, song.albumId, px)

    fun load(context: Context, songId: Long, albumId: Long, px: Int): Bitmap? {
        val key = "$songId/$px"
        cache.get(key)?.let { return it }
        synchronized(none) { if (key in none) return null }
        val bitmap = try {
            if (Build.VERSION.SDK_INT >= 29) {
                context.contentResolver.loadThumbnail(MusicLibrarySource.songUri(songId), Size(px, px), null)
            } else {
                albumArt(context, albumId, px)
            }
        } catch (e: Exception) {
            null
        }
        if (bitmap == null) synchronized(none) { none.add(key) } else cache.put(key, bitmap)
        return bitmap
    }

    private fun albumArt(context: Context, albumId: Long, px: Int): Bitmap? {
        val uri: Uri = ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) } ?: return null
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= px && bounds.outHeight / (sample * 2) >= px) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
    }

    /** Forgets covers that were missing (the library changed: a file may have got one). */
    fun forgetMissing() = synchronized(none) { none.clear() }
}
