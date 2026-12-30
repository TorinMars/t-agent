package local.tagent.android

import android.app.PendingIntent
import android.app.TaskStackBuilder
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.ContentDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.amr.AmrExtractor
import androidx.media3.extractor.flac.FlacExtractor
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.mp3.Mp3Extractor
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.ogg.OggExtractor
import androidx.media3.extractor.text.SubtitleParser
import androidx.media3.extractor.ts.AdtsExtractor
import androidx.media3.extractor.wav.WavExtractor
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import com.google.common.util.concurrent.SettableFuture
import local.tagent.android.core.Notices
import local.tagent.android.core.Song
import java.io.IOException
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * T-Music's playback service ("Playback" in docs/design/android-music.md): a Media3 MediaSessionService with an audio-only ExoPlayer and one media session.
 * The library makes it a foreground service of the type mediaPlayback while it plays, posts the system's media notification (cover, title, previous,
 * play / pause, next, the seek bar; the lock screen shows the same controls), takes the media buttons of wired and Bluetooth headsets, asks for audio focus
 * (a call pauses and playback comes back after it; a navigation prompt ducks, as Android does it), and pauses when headphones are unplugged.
 *
 * Nothing runs while nothing plays: the service exists while a music screen is shown (its controller binds it) or while it plays; the library keeps it in
 * the foreground for up to ten minutes after a pause (DEFAULT_FOREGROUND_SERVICE_TIMEOUT_MS), and a minute after that, still paused, it saves the queue and
 * stops itself. The player reads only `content://` addresses of MediaStore (ContentDataSource): T-Music never uses the network.
 */
@OptIn(UnstableApi::class)
class MusicService : MediaSessionService() {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    companion object {
        /** The playback while the service runs (the screens are in the same process). */
        @Volatile
        var playback: MusicPlayback? = null
            private set

        const val CHANNEL_ID = "music"

        /** The start of [MusicResume]: play again what was on when the process ended. */
        const val ACTION_RESUME = "local.tagent.android.MUSIC_RESUME"

        /** With [ACTION_RESUME]: started with startForegroundService, so a notification must show at once. */
        const val EXTRA_FOREGROUND = "foreground"

        /**
         * The place and the time are written before something that ends the process without a callback (the install of an update). Called on a
         * background thread; waits for the write, at most two seconds.
         */
        fun saveBeforeInstall() {
            val written = CountDownLatch(1)
            Handler(Looper.getMainLooper()).post {
                val current = playback
                if (current == null) written.countDown() else current.save { written.countDown() }
            }
            written.await(2, TimeUnit.SECONDS)
        }

        /** A paused player stops the service this long after the pause: the library's foreground time after a pause, and a minute more. */
        val IDLE_STOP_MS = MediaSessionService.DEFAULT_FOREGROUND_SERVICE_TIMEOUT_MS + 60_000
    }

    private var session: MediaSession? = null
    private val main = Handler(Looper.getMainLooper())
    private val stopWhenIdle = Runnable {
        val current = playback ?: return@Runnable
        if (!current.player.isPlaying) {
            current.save()
            pauseAllPlayersAndStopSelf()
        }
    }

    override fun onCreate() {
        super.onCreate()
        val player = buildPlayer(this)
        val made = MusicPlayback(this, player)
        made.onPlayingChanged = { playing ->
            main.removeCallbacks(stopWhenIdle)
            if (!playing) main.postDelayed(stopWhenIdle, IDLE_STOP_MS)
        }
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this)
                .setNotificationId(Notices.ID_MUSIC)
                .setChannelId(CHANNEL_ID)
                .setChannelName(R.string.music_channel)
                .build()
                .also { it.setSmallIcon(R.drawable.ic_stat_music) },
        )
        session = MediaSession.Builder(this, player)
            .setId("t-music")
            .setSessionActivity(sessionActivity())
            .setBitmapLoader(MusicArtLoader(this))
            .setCallback(SessionCallback())
            .build()
        playback = made
        made.restore()
        main.postDelayed(stopWhenIdle, IDLE_STOP_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_RESUME) resumeAfterRestart(intent.getBooleanExtra(EXTRA_FOREGROUND, false), startId)
        return super.onStartCommand(intent, flags, startId)
    }

    /**
     * Without a screen (after an update) the service is foreground before anything is read, as Android requires, with the media notification's own id, so
     * the real one takes its place; when nothing is resumed it goes away again.
     */
    private fun resumeAfterRestart(foreground: Boolean, startId: Int) {
        MusicResume.started()
        val current = playback ?: return
        val made = session ?: return
        if (foreground && !current.wantsToPlay && !showStarting()) return stopSelf(startId)
        // The library shows the notification only for a session it knows; no controller may have connected yet.
        addSession(made)
        current.resumeAfterRestart { resumed ->
            if (!resumed && foreground && !current.wantsToPlay) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf(startId)
            }
        }
    }

    private fun showStarting(): Boolean = try {
        NotificationManagerCompat.from(this).createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW).setName(getString(R.string.music_channel)).build(),
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_music)
            .setContentTitle(getString(R.string.music_app_name))
            .setContentIntent(sessionActivity())
            .setSilent(true)
            .build()
        ServiceCompat.startForeground(
            this, Notices.ID_MUSIC, notification,
            if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0,
        )
        true
    } catch (e: Exception) {
        false
    }

    // Two places without a timer where the saved position gets newer while music plays.
    override fun onTaskRemoved(rootIntent: Intent?) {
        playback?.save()
        super.onTaskRemoved(rootIntent)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        playback?.save()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    override fun onDestroy() {
        main.removeCallbacks(stopWhenIdle)
        playback?.release()
        playback = null
        session?.run {
            player.release()
            release()
        }
        session = null
        super.onDestroy()
    }

    /** A tap on the notification or the lock screen's player opens Now playing in T-Music's own task, with the music screen under it. */
    private fun sessionActivity(): PendingIntent = TaskStackBuilder.create(this)
        .addNextIntent(Intent(this, MusicActivity::class.java))
        .addNextIntent(Intent(this, NowPlayingActivity::class.java))
        .getPendingIntent(0, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)!!

    /**
     * What other apps may do through the session: the system's controls, the notification and T-Music's own screens may do everything; another app (a
     * watch, a car, an app with notification access) may play, pause, seek and skip, but never replace the queue with addresses of its own.
     */
    private inner class SessionCallback : MediaSession.Callback {
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
            if (controller.packageName == packageName || session.isMediaNotificationController(controller) || controller.isTrusted) {
                return MediaSession.ConnectionResult.AcceptedResultBuilder(session).build()
            }
            val commands = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                .remove(Player.COMMAND_SET_MEDIA_ITEM)
                .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session).setAvailablePlayerCommands(commands).build()
        }

        /** Play with nothing in the player (a headset button after the queue was emptied): the saved queue, at its place. */
        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            val current = playback ?: return Futures.immediateFailedFuture(UnsupportedOperationException())
            val future = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
            Live.background {
                val state = current.readSaved()
                main.post {
                    val items = current.itemsOf(state)
                    if (items.isEmpty()) future.setException(UnsupportedOperationException()) else
                        future.set(MediaSession.MediaItemsWithStartPosition(items, state.current.coerceIn(0, items.size - 1), state.positionMs))
                }
            }
            return future
        }
    }
}

/**
 * The player: audio renderers only (no video, text or metadata renderers), the extractors of audio files only (MP3, MP4 / M4A, FLAC, Ogg, WAV, AAC, AMR,
 * Matroska / WebM audio), and a data source that opens `content://` addresses and nothing else. Gapless where the files say how (MP3 encoder delay and
 * padding in the LAME / Xing header, iTunes gapless data in MP4), as ExoPlayer does it.
 */
@OptIn(UnstableApi::class)
private fun buildPlayer(context: Context): ExoPlayer {
    val renderers = RenderersFactory { handler, _, audioListener, _, _ ->
        arrayOf(MediaCodecAudioRenderer(context, MediaCodecSelector.DEFAULT, handler, audioListener))
    }
    val extractors = ExtractorsFactory {
        arrayOf(
            Mp3Extractor(), Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED), FlacExtractor(), OggExtractor(), WavExtractor(), AdtsExtractor(),
            AmrExtractor(), MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED),
        )
    }
    val sources = ProgressiveMediaSource.Factory({ ContentDataSource(context) }, extractors)
    val attributes = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
    return ExoPlayer.Builder(context, renderers, sources)
        .setAudioAttributes(attributes, /* handleAudioFocus= */ true)
        .setHandleAudioBecomingNoisy(true)
        .setWakeMode(C.WAKE_MODE_LOCAL)
        .build()
}

/**
 * Covers for the notification and the lock screen: an address `t-music-art://song/<id>?album=<album>` that only this loader understands, read from the phone
 * (MusicArt). Any other address is refused, so the session never fetches anything from the network.
 */
@OptIn(UnstableApi::class)
class MusicArtLoader(context: Context) : BitmapLoader {
    companion object {
        private const val SCHEME = "t-music-art"
        private const val SIZE = 512

        fun uri(song: Song): Uri = Uri.Builder().scheme(SCHEME).authority("song").appendPath(song.id.toString())
            .appendQueryParameter("album", song.albumId.toString()).build()
    }

    private val app = context.applicationContext
    private val pool = MoreExecutors.listeningDecorator(Executors.newSingleThreadExecutor())

    override fun supportsMimeType(mimeType: String): Boolean = Util.isBitmapFactorySupportedMimeType(mimeType)

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = pool.submit(Callable {
        BitmapFactory.decodeByteArray(data, 0, data.size) ?: throw IOException("Not a picture")
    })

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
        val id = uri.lastPathSegment?.toLongOrNull()
        if (uri.scheme != SCHEME || id == null) return Futures.immediateFailedFuture(IOException("Not a T-Music cover"))
        val album = uri.getQueryParameter("album")?.toLongOrNull() ?: -1
        return pool.submit(Callable { MusicArt.load(app, id, album, SIZE) ?: throw IOException("No cover") })
    }
}
