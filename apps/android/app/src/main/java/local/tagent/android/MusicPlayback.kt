package local.tagent.android

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.AtomicFile
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder
import local.tagent.android.core.MusicQueue
import local.tagent.android.core.MusicSavedState
import local.tagent.android.core.MusicStateFile
import local.tagent.android.core.RepeatMode
import local.tagent.android.core.Song
import java.io.File
import java.util.concurrent.Executors

/**
 * T-Music's playback ("Playback" and "The queue's state" in docs/design/android-music.md): the queue (core/MusicQueue.kt) mirrored into the player, so the
 * player's media items are the queue's list and its shuffle order is the queue's order, and the person's actions on the screens. Lives in MusicService; the
 * screens reach it through [MusicService.playback] once they are connected (one process). Everything runs on the main thread except the file and the
 * library reads.
 *
 * The state is saved when playback starts or stops, on a change of song or of the queue, and when the service stops; never on a timer. It is restored when
 * the service starts, without preparing the player, so nothing plays and no notification shows until the person presses play, unless the app restarted while
 * music was on ([resumeAfterRestart]).
 */
@OptIn(UnstableApi::class)
class MusicPlayback(private val context: Context, val player: ExoPlayer) : Player.Listener {
    val queue = MusicQueue()

    private val known = HashMap<Long, Song>()
    private val listeners = LinkedHashSet<() -> Unit>()
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val stateFile = MusicResume.stateFile(context)

    /** A resume asked for before the saved queue was in the player. */
    private var resumeAsked: ((Boolean) -> Unit)? = null

    /** The person acted before the saved queue was read: the saved one is not put back over theirs. */
    private var userActed = false
    private var restored = false

    /** The service's idle timer: told when playing starts and stops. */
    var onPlayingChanged: ((Boolean) -> Unit)? = null

    private val audio = context.getSystemService(AudioManager::class.java)

    /** Headphones plugged in while music plays are written down. Unplugging pauses (the player's own rule), and that pause saves. */
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
            if (wantsToPlay) save()
        }
    }

    init {
        player.addListener(this)
        audio?.registerAudioDeviceCallback(devices, main)
    }

    fun listen(listener: () -> Unit) {
        listeners.add(listener)
    }

    fun unlisten(listener: () -> Unit) {
        listeners.remove(listener)
    }

    private fun changed() {
        for (listener in listeners.toList()) listener()
    }

    // ---- What the screens read ----

    fun song(id: Long): Song? = known[id] ?: MusicLibrarySource.song(id)

    val currentSong: Song? get() = queue.currentId?.let(::song)

    val hasQueue: Boolean get() = !queue.isEmpty

    val isPlaying: Boolean get() = player.isPlaying

    /** Whether play was asked for (it may be buffering, or waiting for audio focus). */
    val wantsToPlay: Boolean get() = player.playWhenReady && player.playbackState != Player.STATE_ENDED && player.playbackState != Player.STATE_IDLE

    val positionMs: Long get() = player.currentPosition.coerceAtLeast(0)

    val durationMs: Long
        get() {
            val duration = player.duration
            return if (duration > 0) duration else currentSong?.durationMs ?: 0
        }

    // ---- The person's actions ----

    /** A new queue: [songs] from [start], playing. [shuffle] null keeps the shuffle setting. */
    fun play(songs: List<Song>, start: Int, shuffle: Boolean? = null) {
        if (songs.isEmpty()) return
        userActed = true
        remember(songs)
        queue.set(songs.map { it.id }, start, shuffle ?: queue.shuffle)
        player.setMediaItems(songs.map(::item), queue.current, 0)
        syncModes()
        player.prepare()
        player.play()
        saveAndTell()
    }

    /** Puts the songs right after the current one (with shuffle on too); an empty queue starts with them. */
    fun playNext(songs: List<Song>) {
        if (songs.isEmpty()) return
        if (queue.isEmpty) return play(songs, 0)
        userActed = true
        remember(songs)
        val at = queue.playNext(songs.map { it.id })
        player.addMediaItems(at, songs.map(::item))
        syncModes()
        saveAndTell()
    }

    /** Adds the songs at the end of the queue; an empty queue gets them without playing. */
    fun addToQueue(songs: List<Song>) {
        if (songs.isEmpty()) return
        userActed = true
        remember(songs)
        if (queue.isEmpty) {
            queue.set(songs.map { it.id }, 0)
            player.setMediaItems(songs.map(::item), 0, 0)
        } else {
            val at = queue.add(songs.map { it.id })
            player.addMediaItems(at, songs.map(::item))
        }
        syncModes()
        saveAndTell()
    }

    /** Removes the song at [index] of the queue's list. */
    fun remove(index: Int) {
        if (index !in queue.items.indices) return
        userActed = true
        queue.remove(index)
        player.removeMediaItem(index)
        afterRemove()
        saveAndTell()
    }

    /** Moves a song of "Up next": places in the play order. */
    fun move(from: Int, to: Int) {
        userActed = true
        val listBefore = queue.items.toList()
        queue.move(from, to)
        if (queue.items != listBefore) player.moveMediaItem(from, to)
        syncModes()
        saveAndTell()
    }

    fun jumpTo(index: Int) {
        if (index !in queue.items.indices) return
        userActed = true
        queue.jump(index)
        player.seekToDefaultPosition(index)
        resume()
    }

    fun toggle() {
        if (player.isPlaying || player.playWhenReady && player.playbackState == Player.STATE_BUFFERING) player.pause() else resume()
    }

    /** Plays: prepares a restored queue, starts an ended one from its first song (the player's rule for a play button). */
    fun resume() {
        if (queue.isEmpty) return
        userActed = true
        Util.handlePlayButtonAction(player)
    }

    fun next() {
        if (player.hasNextMediaItem()) player.seekToNextMediaItem()
    }

    fun previous() = player.seekToPrevious()

    fun seekTo(ms: Long) {
        if (queue.isEmpty) return
        player.seekTo(ms.coerceAtLeast(0))
        if (!player.isPlaying) save()
    }

    fun setShuffle(on: Boolean) {
        userActed = true
        queue.setShuffle(on)
        syncModes()
        saveAndTell()
    }

    /** Off, all, one, off. */
    fun cycleRepeat() {
        userActed = true
        queue.repeat = when (queue.repeat) {
            RepeatMode.OFF -> RepeatMode.ALL
            RepeatMode.ALL -> RepeatMode.ONE
            RepeatMode.ONE -> RepeatMode.OFF
        }
        syncModes()
        saveAndTell()
    }

    // ---- The player ----

    private fun remember(songs: List<Song>) {
        for (song in songs) known[song.id] = song
    }

    private fun item(song: Song): MediaItem = MediaItem.Builder()
        .setMediaId(song.id.toString())
        .setUri(MusicLibrarySource.songUri(song.id))
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(song.title)
                .setArtist(song.artist.ifEmpty { context.getString(R.string.music_unknown_artist) })
                .setAlbumTitle(song.album.ifEmpty { null })
                .setArtworkUri(MusicArtLoader.uri(song))
                .setDurationMs(song.durationMs.takeIf { it > 0 })
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .setIsPlayable(true)
                .setIsBrowsable(false)
                .build(),
        )
        .build()

    /** The player's shuffle order, shuffle mode and repeat mode from the queue. */
    private fun syncModes() {
        player.setShuffleOrder(DefaultShuffleOrder(queue.order, System.nanoTime()))
        if (player.shuffleModeEnabled != queue.shuffle) player.shuffleModeEnabled = queue.shuffle
        val repeat = when (queue.repeat) {
            RepeatMode.OFF -> Player.REPEAT_MODE_OFF
            RepeatMode.ALL -> Player.REPEAT_MODE_ALL
            RepeatMode.ONE -> Player.REPEAT_MODE_ONE
        }
        if (player.repeatMode != repeat) player.repeatMode = repeat
    }

    private fun afterRemove() {
        syncModes()
        if (queue.isEmpty) {
            player.stop()
            player.clearMediaItems()
        } else if (player.currentMediaItemIndex != queue.current) {
            player.seekToDefaultPosition(queue.current)
        }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        val index = player.currentMediaItemIndex
        if (index in queue.items.indices && index != queue.current) queue.jump(index)
        saveAndTell()
    }

    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
        if (reason != Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) return
        // Another controller (playback resumption, a connected app) changed the items: the queue follows the player, so the two agree again.
        val ids = (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId.toLongOrNull() ?: -1L }
        if (ids == queue.items) return
        queue.restore(ids, player.currentMediaItemIndex, null, player.shuffleModeEnabled, queue.repeat)
        syncModes()
        changed()
    }

    override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
        if (shuffleModeEnabled != queue.shuffle) {
            queue.setShuffle(shuffleModeEnabled)
            player.setShuffleOrder(DefaultShuffleOrder(queue.order, System.nanoTime()))
        }
        saveAndTell()
    }

    override fun onRepeatModeChanged(repeatMode: Int) {
        queue.repeat = when (repeatMode) {
            Player.REPEAT_MODE_ALL -> RepeatMode.ALL
            Player.REPEAT_MODE_ONE -> RepeatMode.ONE
            else -> RepeatMode.OFF
        }
        saveAndTell()
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        save()
        onPlayingChanged?.invoke(isPlaying)
        changed()
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) save()
        changed()
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (playWhenReady) MusicResume.drop()
        save()
        changed()
    }

    /**
     * A song that cannot be played (its file is gone, or the phone cannot decode it) is skipped: it leaves the queue, the next one plays, and one line says so.
     * Each failed song leaves the queue, so a queue of missing files ends instead of looping.
     */
    override fun onPlayerError(error: PlaybackException) {
        val index = player.currentMediaItemIndex
        if (index !in queue.items.indices) return
        val song = song(queue.items[index])
        val gone = error.errorCode == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND || error.errorCode == PlaybackException.ERROR_CODE_IO_NO_PERMISSION
        val title = song?.title ?: context.getString(R.string.music_a_song)
        val text = context.getString(if (gone) R.string.music_skipped_gone else R.string.music_skipped_unplayable, title)
        val wanted = player.playWhenReady
        val next = queue.skipMissing(index)
        player.removeMediaItem(index)
        syncModes()
        if (queue.isEmpty || next < 0) {
            player.stop()
            if (queue.isEmpty) player.clearMediaItems()
        } else {
            player.seekToDefaultPosition(next)
            player.prepare()
            player.playWhenReady = wanted
        }
        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
        saveAndTell()
    }

    // ---- The saved state ----

    private fun saveAndTell() {
        save()
        changed()
    }

    /**
     * Writes the queue's state (on a background thread, then [after] there). Before the saved state was read, nothing is written over it unless the person
     * acted. While a resume is still pending, its mark and its time are kept, so that another end of the process does not lose it.
     */
    fun save(after: (() -> Unit)? = null) {
        if (!restored && !userActed || io.isShutdown) {
            after?.invoke()
            return
        }
        if (userActed) MusicResume.drop()
        val pending = MusicResume.pending(context)
        val state = MusicStateFile.of(
            queue,
            if (queue.isEmpty) 0 else player.currentPosition,
            playing = pending != null || wantsToPlay,
            savedAtMs = pending?.savedAtMs ?: System.currentTimeMillis(),
            privateOutput = pending?.privateOutput ?: MusicResume.privateOutput(context),
        )
        val text = MusicStateFile.encode(state)
        io.execute {
            write(text)
            after?.invoke()
        }
    }

    private fun write(text: String) {
        stateFile.parentFile?.mkdirs()
        val atomic = AtomicFile(stateFile)
        val out = try {
            atomic.startWrite()
        } catch (e: Exception) {
            return
        }
        try {
            out.write(text.toByteArray(Charsets.UTF_8))
            atomic.finishWrite(out)
        } catch (e: Exception) {
            atomic.failWrite(out)
        }
    }

    /** The saved state against the songs on the phone now (blocking: a background thread). */
    fun readSaved(): MusicSavedState {
        // What the process before left is read before anything here writes the file.
        MusicResume.pending(context)
        MusicLibrarySource.songsBlocking(context)
        val text = try {
            if (stateFile.isFile) AtomicFile(stateFile).readFully().toString(Charsets.UTF_8) else null
        } catch (e: Exception) {
            null
        }
        return MusicStateFile.against(MusicStateFile.decode(text)) { MusicLibrarySource.song(it) != null }
    }

    /** Media items of a saved state (for the session's playback resumption). */
    fun itemsOf(state: MusicSavedState): List<MediaItem> = state.ids.mapNotNull { id -> song(id)?.let(::item) }

    /** Reads the saved queue and puts it into the player at its place, without preparing it. */
    fun restore() {
        io.execute {
            val state = readSaved()
            main.post {
                putBack(state)
                resumeAsked?.let(::tryResume)
                resumeAsked = null
            }
        }
    }

    private fun putBack(state: MusicSavedState) {
        restored = true
        if (userActed) return
        val songs = state.ids.mapNotNull(::song)
        if (songs.size != state.ids.size) return
        remember(songs)
        queue.restore(state.ids, state.current, state.order, state.shuffle, state.repeat)
        if (!queue.isEmpty) player.setMediaItems(songs.map(::item), queue.current, state.positionMs)
        syncModes()
        changed()
    }

    /**
     * Music was on when the process before ended: plays again at the saved place, once. [done] says whether it did; it did not when the resume is too old
     * or already used, or the song that played is gone.
     */
    fun resumeAfterRestart(done: (Boolean) -> Unit) {
        if (restored) tryResume(done) else resumeAsked = done
    }

    private fun tryResume(done: (Boolean) -> Unit) {
        val before = MusicResume.pending(context)
        MusicResume.drop()
        val same = before != null && !userActed && queue.currentId == before.ids[before.current]
        if (same) resume() else save()
        done(same)
    }

    /** The service stops: the state is saved once more. */
    fun release() {
        save()
        audio?.unregisterAudioDeviceCallback(devices)
        player.removeListener(this)
        listeners.clear()
        io.shutdown()
    }
}
