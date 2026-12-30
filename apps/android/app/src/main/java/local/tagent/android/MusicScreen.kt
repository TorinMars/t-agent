package local.tagent.android

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.google.android.material.snackbar.Snackbar
import com.google.common.util.concurrent.ListenableFuture
import local.tagent.android.core.EngineStore
import local.tagent.android.core.LockPolicy
import local.tagent.android.core.MusicSettings

/**
 * The app lock for T-Music's screens ("Entry points" in docs/design/android-music.md). T-Music has its own launcher icon, so its screens can open without the
 * main screen's lock cover: while "Lock the app" is on they ask for the phone's lock as that cover does, at the first music screen of the process and after
 * five minutes away from all of them. Opened from App settings (behind the main screen's lock) they do not ask again. The notification's and the lock
 * screen's controls are Android's own and always work.
 */
object MusicLock {
    private var started = 0
    private var awayAtMs: Long? = null
    private var unlocked = false

    /** The person is past a lock already (App settings opens the music screen). */
    fun markUnlocked() {
        unlocked = true
        awayAtMs = null
    }

    fun needed(context: Context): Boolean = !unlocked && EngineStore(PrefsStore(context)).lockEnabled && AppLock.isAvailable(context)

    fun screenStarted(context: Context) {
        val away = awayAtMs
        if (started == 0 && unlocked && away != null && LockPolicy.locksOnReturn(EngineStore(PrefsStore(context)).lockEnabled, away, System.currentTimeMillis())) {
            unlocked = false
        }
        started++
    }

    fun screenStopped() {
        started = (started - 1).coerceAtLeast(0)
        if (started == 0) awayAtMs = System.currentTimeMillis()
    }
}

/**
 * A screen of T-Music: the dark MD2 theme with the system bars as padding, the connection to the playback service while the screen is shown (a
 * MediaController binds it; the playback itself is reached in-process through [MusicService.playback]), the library watch while shown, the mini player at
 * the bottom while a queue exists, and the app lock.
 */
abstract class MusicScreen : AppCompatActivity() {
    protected val settings by lazy { MusicSettings(PrefsStore(this, MusicSettings.PREFS)) }

    /** The playback, once connected; null before and while the service is not running. */
    protected var playback: MusicPlayback? = null
        private set

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private val watch by lazy { MusicLibrarySource.Watch(applicationContext) }
    private val main = Handler(Looper.getMainLooper())
    private var lockView: View? = null
    private var authenticating = false
    private var mini: View? = null

    private val playbackListener: () -> Unit = {
        updateMini()
        onPlaybackChanged()
        scheduleTick()
    }
    private val libraryListener: () -> Unit = {
        MusicArt.forgetMissing()
        onLibraryChanged()
    }
    private val playlistsListener: () -> Unit = { onPlaylistsChanged() }
    private val tick = object : Runnable {
        override fun run() {
            onProgress()
            updateMiniProgress()
            scheduleTick()
        }
    }

    // ---- Hooks ----

    /** The queue, the song or the play state changed (also once after connecting). */
    protected open fun onPlaybackChanged() {}

    /** MediaStore changed and the library was read again. */
    protected open fun onLibraryChanged() {}

    protected open fun onPlaylistsChanged() {}

    /** About twice a second while playing and shown: the progress. */
    protected open fun onProgress() {}

    /** How often [onProgress] runs while playing. */
    protected open val tickMs: Long = 500

    // ---- Life cycle ----

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (lockView != null) moveTaskToBack(true) else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })
    }

    /** Pads [root] with the system bars and the display cutout, as App settings does. */
    protected fun applyInsets(root: View) {
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    override fun onStart() {
        super.onStart()
        MusicLock.screenStarted(this)
        if (MusicLock.needed(this)) showLock() else hideLock()
        connect()
        MusicResume.check(this)
        watch.start()
        MusicLibrarySource.listen(libraryListener)
        MusicPlaylistStore.listen(playlistsListener)
        updateMini()
    }

    override fun onResume() {
        super.onResume()
        if (lockView != null && !authenticating) authenticate()
    }

    override fun onStop() {
        main.removeCallbacks(tick)
        disconnect()
        watch.stop()
        MusicLibrarySource.unlisten(libraryListener)
        MusicPlaylistStore.unlisten(playlistsListener)
        MusicLock.screenStopped()
        super.onStop()
    }

    private fun connect() {
        if (controllerFuture != null) return
        val token = SessionToken(this, ComponentName(this, MusicService::class.java))
        val future = MediaController.Builder(this, token).buildAsync()
        controllerFuture = future
        future.addListener({
            if (controllerFuture !== future || isDestroyed) return@addListener
            val current = MusicService.playback ?: return@addListener
            playback = current
            current.listen(playbackListener)
            playbackListener()
        }, ContextCompat.getMainExecutor(this))
    }

    private fun disconnect() {
        playback?.unlisten(playbackListener)
        playback = null
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
    }

    /** Runs [action] with the playback, connecting first when the screen is not connected yet. */
    fun withPlayback(action: (MusicPlayback) -> Unit) {
        playback?.let { return action(it) }
        val future = controllerFuture ?: run {
            connect()
            controllerFuture
        } ?: return
        future.addListener({ MusicService.playback?.let(action) }, ContextCompat.getMainExecutor(this))
    }

    private fun scheduleTick() {
        main.removeCallbacks(tick)
        val current = playback ?: return
        if (current.isPlaying && !isFinishing) main.postDelayed(tick, tickMs)
    }

    /**
     * A line at the bottom of the screen above the mini player (MD2 snackbar), with Undo when [undo] is given: a recoverable action runs at once and says
     * so ("Deleting and undo" in docs/design/deleting-and-undo.md), never asks first.
     */
    fun say(text: CharSequence, undo: (() -> Unit)? = null) {
        val root = findViewById<View>(R.id.music_root) ?: return
        val snack = Snackbar.make(root, text, if (undo != null) Snackbar.LENGTH_LONG else Snackbar.LENGTH_SHORT)
        if (undo != null) snack.setAction(R.string.music_undo) { undo() }
        findViewById<View>(R.id.music_mini_slot)?.let { snack.setAnchorView(it) }
        snack.show()
    }

    // ---- The mini player ----

    /** Puts the mini player (view_mini_player) into [slot]: shown while a queue exists, a tap opens Now playing. */
    protected fun attachMiniPlayer(slot: ViewGroup) {
        val view = LayoutInflater.from(this).inflate(R.layout.view_mini_player, slot, false)
        slot.addView(view)
        mini = view
        view.findViewById<ImageView>(R.id.mini_cover).clipToOutline = true
        view.setOnClickListener { startActivity(Intent(this, NowPlayingActivity::class.java)) }
        view.findViewById<ImageButton>(R.id.mini_play).setOnClickListener { playback?.toggle() }
        view.findViewById<ImageButton>(R.id.mini_next).setOnClickListener { playback?.next() }
        updateMini()
    }

    private fun updateMini() {
        val view = mini ?: return
        val current = playback
        val song = current?.currentSong
        if (current == null || !current.hasQueue || song == null) {
            view.visibility = View.GONE
            return
        }
        view.visibility = View.VISIBLE
        view.findViewById<TextView>(R.id.mini_title).text = song.title
        view.findViewById<TextView>(R.id.mini_artist).text = song.artist.ifEmpty { getString(R.string.music_unknown_artist) }
        MusicArt.show(view.findViewById(R.id.mini_cover), song, resources.getDimensionPixelSize(R.dimen.music_mini_cover))
        val play = view.findViewById<ImageButton>(R.id.mini_play)
        val playing = current.wantsToPlay
        play.setImageResource(if (playing) R.drawable.ic_music_pause else R.drawable.ic_music_play)
        play.contentDescription = getString(if (playing) R.string.music_pause else R.string.music_play)
        play.tooltipText = play.contentDescription
        view.findViewById<View>(R.id.mini_next).isEnabled = current.player.hasNextMediaItem()
        updateMiniProgress()
    }

    private fun updateMiniProgress() {
        val view = mini ?: return
        val current = playback ?: return
        val bar = view.findViewById<LinearProgressIndicator>(R.id.mini_progress)
        val duration = current.durationMs
        bar.progress = if (duration > 0) (current.positionMs * 1000 / duration).toInt().coerceIn(0, 1000) else 0
    }

    // ---- The app lock ----

    private fun showLock() {
        if (lockView != null) return
        val content = findViewById<FrameLayout>(android.R.id.content)
        val view = LayoutInflater.from(this).inflate(R.layout.view_lock, content, false)
        view.findViewById<View>(R.id.lock_unlock).setOnClickListener { authenticate() }
        view.findViewById<View>(R.id.lock_unlock).visibility = View.INVISIBLE
        content.addView(view)
        lockView = view
    }

    private fun hideLock() {
        lockView?.let { (it.parent as? ViewGroup)?.removeView(it) }
        lockView = null
    }

    private fun authenticate() {
        if (authenticating || lockView == null) return
        authenticating = true
        lockView?.findViewById<View>(R.id.lock_unlock)?.visibility = View.INVISIBLE
        AppLock.authenticate(this, getString(R.string.music_lock_title), getString(R.string.lock_prompt_subtitle)) { result ->
            authenticating = false
            when (result) {
                AppLock.Result.SUCCESS, AppLock.Result.UNAVAILABLE -> {
                    MusicLock.markUnlocked()
                    hideLock()
                }
                AppLock.Result.FAILED -> lockView?.findViewById<View>(R.id.lock_unlock)?.visibility = View.VISIBLE
            }
        }
    }
}
