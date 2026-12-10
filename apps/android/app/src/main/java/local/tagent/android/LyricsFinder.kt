package local.tagent.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.util.LruCache
import local.tagent.android.core.ByteSource
import local.tagent.android.core.EmbeddedLyrics
import local.tagent.android.core.LrcParser
import local.tagent.android.core.Lyrics
import local.tagent.android.core.LyricsText
import local.tagent.android.core.Song
import java.io.FileInputStream
import java.nio.ByteBuffer

/**
 * Finds a song's lyrics on the phone ("Lyrics" in docs/design/android-music.md), never on the network. First a `.lrc` file with the song's name in the same
 * folder, read through a folder the person granted in the player's settings (Android 11 and later give READ_MEDIA_AUDIO no access to .lrc files, which are
 * not audio, so the folder picker's persisted read grant is the way; MANAGE_EXTERNAL_STORAGE is never asked for); then the lyrics inside the file itself
 * (EmbeddedLyrics). Runs on a background thread; the answer of each song is kept for the process.
 */
object LyricsFinder {
    private val cache = LruCache<Long, Lyrics>(64)

    fun forget() = cache.evictAll()

    /** The lyrics of [song] (blocking: call it on a background thread). */
    fun find(context: Context, song: Song): Lyrics {
        cache.get(song.id)?.let { return it }
        val lyrics = lrc(context, song) ?: embedded(context, song)
        cache.put(song.id, lyrics)
        return lyrics
    }

    /** The folders the person granted for .lrc files: the tree addresses with a persisted read permission. */
    fun grantedFolders(context: Context): List<Uri> = context.contentResolver.persistedUriPermissions
        .filter { it.isReadPermission && DocumentsContract.isTreeUri(it.uri) }
        .map { it.uri }

    /** Keeps the read grant of a folder the person picked (ACTION_OPEN_DOCUMENT_TREE). */
    fun keepFolder(context: Context, tree: Uri) {
        context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        forget()
    }

    fun releaseFolder(context: Context, tree: Uri) {
        try {
            context.contentResolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (e: SecurityException) {
            // Already gone.
        }
        forget()
    }

    /** A folder's name for the settings row: the path of its document id (`primary:Music` is "Music"; the top of a volume is "Phone storage"). */
    fun folderLabel(tree: Uri): String {
        val id = try {
            DocumentsContract.getTreeDocumentId(tree)
        } catch (e: IllegalArgumentException) {
            return tree.toString()
        }
        val path = id.substringAfter(':', id)
        return path.ifEmpty { id.substringBefore(':') }
    }

    private fun lrc(context: Context, song: Song): Lyrics? {
        val folder = song.folder
        for (tree in grantedFolders(context)) {
            val treeId = try {
                DocumentsContract.getTreeDocumentId(tree)
            } catch (e: IllegalArgumentException) {
                continue
            }
            // The external storage provider names documents `<volume>:<path>`; other providers are not used for lyrics.
            if (!treeId.contains(':')) continue
            val volume = treeId.substringBefore(':')
            val treePath = treeId.substringAfter(':').trim('/')
            if (treePath.isNotEmpty() && !(folder.equals(treePath, ignoreCase = true) || folder.startsWith("$treePath/", ignoreCase = true))) continue
            val folderId = if (folder.isEmpty()) "$volume:" else "$volume:$folder"
            val exact = DocumentsContract.buildDocumentUriUsingTree(tree, "$folderId/${LyricsText.lrcName(song.fileName)}".replace(":/", ":"))
            read(context, exact)?.let { return parse(it) }
            // Another case of the name (Song.LRC): the folder's listing.
            val name = childNamed(context, tree, folderId) { LyricsText.isLrcFor(song.fileName, it) } ?: continue
            read(context, name)?.let { return parse(it) }
        }
        return null
    }

    private fun parse(bytes: ByteArray): Lyrics = LrcParser.parse(LyricsText.decode(bytes))

    private fun read(context: Context, uri: Uri): ByteArray? = try {
        context.contentResolver.openInputStream(uri)?.use { input ->
            val bytes = input.readBytes()
            if (bytes.size > LyricsText.MAX_BYTES) bytes.copyOf(LyricsText.MAX_BYTES) else bytes
        }
    } catch (e: Exception) {
        null
    }

    private fun childNamed(context: Context, tree: Uri, folderId: String, matches: (String) -> Boolean): Uri? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folderId)
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        return try {
            context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    val name = cursor.getString(1) ?: continue
                    if (matches(name)) return DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0))
                }
                null
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun embedded(context: Context, song: Song): Lyrics = try {
        context.contentResolver.openFileDescriptor(MusicLibrarySource.songUri(song.id), "r")?.use { descriptor ->
            FileInputStream(descriptor.fileDescriptor).channel.use { channel -> EmbeddedLyrics.read(ChannelSource(descriptor, channel)) }
        } ?: Lyrics.None
    } catch (e: Exception) {
        Lyrics.None
    }

    /** The song's file as a [ByteSource]: positioned reads of its file descriptor. */
    private class ChannelSource(descriptor: ParcelFileDescriptor, private val channel: java.nio.channels.FileChannel) : ByteSource {
        override val size: Long = descriptor.statSize.takeIf { it >= 0 } ?: channel.size()
        override fun read(position: Long, buffer: ByteArray, offset: Int, length: Int): Int = channel.read(ByteBuffer.wrap(buffer, offset, length), position)
    }
}
