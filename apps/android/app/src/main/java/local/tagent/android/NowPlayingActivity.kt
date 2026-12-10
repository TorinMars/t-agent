package local.tagent.android

import android.annotation.SuppressLint
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.PopupMenu
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.floatingactionbutton.FloatingActionButton
import com.google.android.material.slider.Slider
import local.tagent.android.core.LrcParser
import local.tagent.android.core.LyricLine
import local.tagent.android.core.Lyrics
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.RepeatMode
import local.tagent.android.core.Song

/**
 * Now playing ("The screens" and "Lyrics" in docs/design/android-music.md): the cover or the lyrics (a toggle that is remembered), title, artist and album,
 * the favourite heart, the seek bar with the elapsed and total time, previous, play / pause, next, shuffle and repeat (off, all, one), and "Up next" (the
 * queue: drag to reorder, swipe or the menu to remove, a tap jumps). Timed lyrics follow the playback with the current line in the primary colour; a tap on a
 * line seeks to it; scrolling by hand stops the following for a few seconds.
 */
class NowPlayingActivity : MusicScreen() {
    private lateinit var toolbar: MaterialToolbar
    private lateinit var cover: ImageView
    private lateinit var lyricsList: RecyclerView
    private lateinit var plain: View
    private lateinit var noLyrics: TextView
    private lateinit var seek: Slider
    private lateinit var play: FloatingActionButton
    private val lyricsAdapter = LyricsAdapter { line -> playback?.seekTo(line.timeMs) }
    private var lyricsOf: Long? = null
    private var lyrics: Lyrics = Lyrics.None
    private var dragging = false
    private var handScrolledAt = 0L
    private var queueSheet: BottomSheetDialog? = null
    private var queueAdapter: MusicAdapter? = null
    private val main = Handler(Looper.getMainLooper())

    override val tickMs: Long = 250

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_now_playing)
        applyInsets(findViewById(R.id.music_root))
        toolbar = findViewById(R.id.toolbar)
        toolbar.setNavigationOnClickListener { finish() }
        toolbar.inflateMenu(R.menu.music_now_playing)
        toolbar.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                R.id.music_queue -> showQueue()
                R.id.music_lyrics -> {
                    settings.showLyrics = !settings.showLyrics
                    showStage()
                }
                R.id.now_more -> playback?.currentSong?.let { MusicSongMenu.show(this, findViewById(R.id.now_more), it) }
                else -> return@setOnMenuItemClickListener false
            }
            true
        }
        cover = findViewById(R.id.now_cover)
        cover.clipToOutline = true
        lyricsList = findViewById(R.id.now_lyrics)
        lyricsList.layoutManager = LinearLayoutManager(this)
        lyricsList.adapter = lyricsAdapter
        lyricsList.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrollStateChanged(recyclerView: RecyclerView, newState: Int) {
                if (newState == RecyclerView.SCROLL_STATE_DRAGGING) handScrolledAt = SystemClock.elapsedRealtime()
            }
        })
        plain = findViewById(R.id.now_plain)
        noLyrics = findViewById(R.id.now_no_lyrics)
        // The cover stays square in the space it has (portrait, landscape, a tablet).
        val stage = findViewById<View>(R.id.now_stage)
        stage.addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
            val side = minOf(view.width - view.paddingLeft - view.paddingRight, view.height - view.paddingTop - view.paddingBottom).coerceAtLeast(0)
            val params = cover.layoutParams
            if (params.width != side) {
                params.width = side
                params.height = side
                cover.post { cover.layoutParams = params }
            }
        }
        seek = findViewById(R.id.now_seek)
        seek.setLabelFormatter { value -> MusicLibrary.formatTime((value / 1000f * (playback?.durationMs ?: 0)).toLong()) }
        seek.addOnSliderTouchListener(object : Slider.OnSliderTouchListener {
            override fun onStartTrackingTouch(slider: Slider) {
                dragging = true
            }

            override fun onStopTrackingTouch(slider: Slider) {
                dragging = false
                val current = playback ?: return
                current.seekTo((slider.value / 1000f * current.durationMs).toLong())
            }
        })
        seek.addOnChangeListener { _, value, fromUser ->
            if (fromUser) findViewById<TextView>(R.id.now_elapsed).text = MusicLibrary.formatTime((value / 1000f * (playback?.durationMs ?: 0)).toLong())
        }
        play = findViewById(R.id.now_play)
        play.setOnClickListener { playback?.toggle() }
        findViewById<ImageButton>(R.id.now_previous).setOnClickListener { playback?.previous() }
        findViewById<ImageButton>(R.id.now_next).setOnClickListener { playback?.next() }
        findViewById<ImageButton>(R.id.now_shuffle).setOnClickListener { playback?.let { it.setShuffle(!it.queue.shuffle) } }
        findViewById<ImageButton>(R.id.now_repeat).setOnClickListener { playback?.cycleRepeat() }
        findViewById<ImageButton>(R.id.now_favourite).setOnClickListener {
            val song = playback?.currentSong ?: return@setOnClickListener
            val on = MusicPlaylists.isFavourite(MusicPlaylistStore.book(this), song)
            MusicPlaylistStore.change(this) { MusicPlaylists.setFavourite(it, song, !on) }
        }
        showStage()
        render()
    }

    override fun onPlaybackChanged() {
        render()
        renderQueue()
    }

    override fun onPlaylistsChanged() = renderFavourite()

    override fun onProgress() = renderProgress()

    // ---- The song ----

    private fun render() {
        val current = playback
        val song = current?.currentSong
        val enabled = song != null
        findViewById<TextView>(R.id.now_title).text = song?.title ?: getString(R.string.music_nothing_playing)
        findViewById<TextView>(R.id.now_subtitle).text = song?.let {
            listOf(it.artist.ifEmpty { getString(R.string.music_unknown_artist) }, it.album).filter { part -> part.isNotEmpty() }.joinToString(" · ")
        }.orEmpty()
        MusicArt.show(cover, song, resources.getDimensionPixelSize(R.dimen.music_big_cover))
        for (id in listOf(R.id.now_previous, R.id.now_next, R.id.now_shuffle, R.id.now_repeat, R.id.now_favourite)) findViewById<View>(id).isEnabled = enabled
        play.isEnabled = enabled
        seek.isEnabled = enabled
        val playing = current?.wantsToPlay == true
        play.setImageResource(if (playing) R.drawable.ic_music_pause else R.drawable.ic_music_play)
        play.contentDescription = getString(if (playing) R.string.music_pause else R.string.music_play)
        play.tooltipText = play.contentDescription
        val shuffle = findViewById<ImageButton>(R.id.now_shuffle)
        val shuffleOn = current?.queue?.shuffle == true
        shuffle.setColorFilter(getColor(if (shuffleOn) R.color.primary else R.color.on_surface_medium))
        shuffle.contentDescription = getString(if (shuffleOn) R.string.music_shuffle_on else R.string.music_shuffle_off)
        shuffle.tooltipText = shuffle.contentDescription
        val repeat = findViewById<ImageButton>(R.id.now_repeat)
        val mode = current?.queue?.repeat ?: RepeatMode.OFF
        repeat.setImageResource(if (mode == RepeatMode.ONE) R.drawable.ic_music_repeat_one else R.drawable.ic_music_repeat)
        repeat.setColorFilter(getColor(if (mode == RepeatMode.OFF) R.color.on_surface_medium else R.color.primary))
        repeat.contentDescription = getString(
            when (mode) {
                RepeatMode.OFF -> R.string.music_repeat_off
                RepeatMode.ALL -> R.string.music_repeat_all
                RepeatMode.ONE -> R.string.music_repeat_one
            },
        )
        repeat.tooltipText = repeat.contentDescription
        renderFavourite()
        renderProgress()
        if (settings.showLyrics && song?.id != lyricsOf) loadLyrics(song)
    }

    private fun renderFavourite() {
        val song = playback?.currentSong
        val on = song != null && MusicPlaylists.isFavourite(MusicPlaylistStore.book(this), song)
        val heart = findViewById<ImageButton>(R.id.now_favourite)
        heart.setImageResource(if (on) R.drawable.ic_music_heart_filled else R.drawable.ic_music_heart)
        heart.setColorFilter(getColor(if (on) R.color.primary else R.color.on_surface_medium))
        heart.contentDescription = getString(if (on) R.string.music_unfavourite else R.string.music_favourite)
        heart.tooltipText = heart.contentDescription
    }

    private fun renderProgress() {
        val current = playback ?: return
        val duration = current.durationMs
        val position = current.positionMs.coerceAtMost(if (duration > 0) duration else Long.MAX_VALUE)
        if (!dragging) {
            seek.value = if (duration > 0) (position * 1000f / duration).coerceIn(0f, 1000f) else 0f
            findViewById<TextView>(R.id.now_elapsed).text = MusicLibrary.formatTime(position)
        }
        findViewById<TextView>(R.id.now_total).text = MusicLibrary.formatTime(duration)
        val timed = lyrics as? Lyrics.Timed ?: return
        if (lyricsList.visibility != View.VISIBLE) return
        val line = LrcParser.lineAt(timed.lines, position)
        if (lyricsAdapter.current != line) {
            lyricsAdapter.setCurrent(line)
            if (line >= 0 && SystemClock.elapsedRealtime() - handScrolledAt > 3000) {
                (lyricsList.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(line, lyricsList.height / 3)
            }
        }
    }

    // ---- The cover or the lyrics ----

    private fun showStage() {
        val showLyrics = settings.showLyrics
        val item = toolbar.menu.findItem(R.id.music_lyrics)
        item?.setIcon(if (showLyrics) R.drawable.ic_music_cover else R.drawable.ic_music_lyrics)
        item?.title = getString(if (showLyrics) R.string.music_show_cover else R.string.music_show_lyrics)
        cover.visibility = if (showLyrics) View.GONE else View.VISIBLE
        if (!showLyrics) {
            lyricsList.visibility = View.GONE
            plain.visibility = View.GONE
            noLyrics.visibility = View.GONE
            return
        }
        val song = playback?.currentSong
        if (song?.id != lyricsOf) loadLyrics(song) else showLyrics()
    }

    private fun loadLyrics(song: Song?) {
        lyricsOf = song?.id
        lyrics = Lyrics.None
        if (song == null) return showLyrics()
        noLyrics.text = getString(R.string.music_lyrics_looking)
        noLyrics.visibility = View.VISIBLE
        lyricsList.visibility = View.GONE
        plain.visibility = View.GONE
        val app = applicationContext
        Live.background {
            val found = LyricsFinder.find(app, song)
            main.post {
                if (isDestroyed || lyricsOf != song.id) return@post
                lyrics = found
                showLyrics()
            }
        }
    }

    private fun showLyrics() {
        if (!settings.showLyrics) return
        when (val shown = lyrics) {
            is Lyrics.Timed -> {
                lyricsAdapter.submit(shown.lines)
                lyricsList.visibility = View.VISIBLE
                plain.visibility = View.GONE
                noLyrics.visibility = View.GONE
                renderProgress()
            }
            is Lyrics.Plain -> {
                findViewById<TextView>(R.id.now_plain_text).text = shown.text
                plain.visibility = View.VISIBLE
                lyricsList.visibility = View.GONE
                noLyrics.visibility = View.GONE
            }
            Lyrics.None -> {
                noLyrics.text = getString(R.string.music_no_lyrics)
                noLyrics.visibility = View.VISIBLE
                lyricsList.visibility = View.GONE
                plain.visibility = View.GONE
            }
        }
    }

    /** The lines of timed lyrics; the current one in the primary colour. */
    private class LyricsAdapter(private val tapped: (LyricLine) -> Unit) : RecyclerView.Adapter<LyricsAdapter.Holder>() {
        private var lines: List<LyricLine> = emptyList()
        var current = -1
            private set

        @SuppressLint("NotifyDataSetChanged")
        fun submit(list: List<LyricLine>) {
            lines = list
            current = -1
            notifyDataSetChanged()
        }

        fun setCurrent(index: Int) {
            val old = current
            current = index
            if (old >= 0) notifyItemChanged(old)
            if (index >= 0) notifyItemChanged(index)
        }

        override fun getItemCount() = lines.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            Holder(LayoutInflater.from(parent.context).inflate(R.layout.item_lyric, parent, false) as TextView)

        override fun onBindViewHolder(holder: Holder, position: Int) {
            val line = lines[position]
            holder.text.text = line.text.ifEmpty { "♪" }
            holder.text.setTextColor(holder.text.context.getColor(if (position == current) R.color.primary else R.color.on_surface_medium))
            holder.text.setOnClickListener { tapped(line) }
        }

        class Holder(val text: TextView) : RecyclerView.ViewHolder(text)
    }

    // ---- Up next ----

    private fun showQueue() {
        if (playback?.hasQueue != true) return
        val sheet = BottomSheetDialog(this)
        val view = LayoutInflater.from(this).inflate(R.layout.view_music_queue, null)
        val list = view.findViewById<RecyclerView>(R.id.music_queue_list)
        val adapter = MusicAdapter(onClick = { _, position -> queueRow(position)?.let { playback?.jumpTo(it) } }, onMore = ::queueMenu)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = adapter
        MusicDrag.attach(list, adapter, moved = { from, to ->
            val current = playback ?: return@attach
            val base = current.queue.position()
            current.move(base + from, base + to)
        }, onSwiped = { position -> queueRow(position)?.let { playback?.remove(it) } ?: renderQueue() })
        sheet.setContentView(view)
        sheet.setOnDismissListener {
            queueSheet = null
            queueAdapter = null
        }
        queueSheet = sheet
        queueAdapter = adapter
        renderQueue()
        sheet.show()
    }

    /** The index in the queue's list of a row of the sheet (row 0 is the song playing, then the play order). */
    private fun queueRow(position: Int): Int? {
        val current = playback ?: return null
        val order = current.queue.playOrder()
        val at = current.queue.position() + position
        return order.getOrNull(at)
    }

    private fun renderQueue() {
        val adapter = queueAdapter ?: return
        val current = playback ?: return
        val queue = current.queue
        if (queue.isEmpty) {
            queueSheet?.dismiss()
            return
        }
        val rows = ArrayList<MusicRow>()
        val nowId = queue.currentId
        rows.add(rowFor(current, nowId, queue.current, isCurrent = true))
        for (index in queue.upNext()) rows.add(rowFor(current, queue.items[index], index, isCurrent = false))
        queueSheet?.findViewById<TextView>(R.id.music_queue_title)?.text =
            resources.getQuantityString(R.plurals.music_up_next, rows.size - 1, rows.size - 1)
        adapter.submit(rows)
    }

    private fun rowFor(playing: MusicPlayback, id: Long?, index: Int, isCurrent: Boolean): MusicRow {
        val song = id?.let { playing.song(it) }
        return MusicRow(
            "queue:$index", song?.title ?: getString(R.string.music_a_song),
            song?.artist?.ifEmpty { getString(R.string.music_unknown_artist) }.orEmpty(),
            cover = song, current = isCurrent, draggable = !isCurrent, more = true, payload = index,
        )
    }

    private fun queueMenu(row: MusicRow, position: Int, anchor: View) {
        val index = row.payload as? Int ?: return
        val menu = PopupMenu(this, anchor)
        if (!row.current) menu.menu.add(0, 1, 0, R.string.music_play_now)
        menu.menu.add(0, 2, 1, R.string.music_remove_from_queue)
        menu.setOnMenuItemClickListener {
            if (it.itemId == 1) playback?.jumpTo(index) else playback?.remove(index)
            true
        }
        menu.show()
    }
}
