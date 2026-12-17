package local.tagent.android

import android.annotation.SuppressLint
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.RecyclerView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import local.tagent.android.core.Picked
import local.tagent.android.core.Song

/**
 * One row of a T-Music list (MD2 list: a 48 dp cover or a 24 dp icon, a title, a second line, a trailing text and a more button; a drag handle in lists the
 * person can reorder). [payload] is what a tap acts on (a song with its place, an album, an artist, a playlist). [pick] is set on the rows of songs that can
 * be ticked ("Selecting songs" in docs/design/android-music.md): the song (null when it is not on this phone) and its place in the list.
 */
data class MusicRow(
    val key: String,
    val title: String,
    val subtitle: String = "",
    val trailing: String = "",
    /** The song whose cover the row shows; null with [icon] shows the icon instead. */
    val cover: Song? = null,
    val icon: Int = 0,
    val current: Boolean = false,
    val missing: Boolean = false,
    val draggable: Boolean = false,
    val more: Boolean = false,
    val payload: Any? = null,
    val pick: Picked? = null,
)

class MusicAdapter(
    private val onClick: (MusicRow, Int) -> Unit,
    private val onMore: ((MusicRow, Int, View) -> Unit)? = null,
) : RecyclerView.Adapter<MusicAdapter.Holder>() {
    var rows: MutableList<MusicRow> = ArrayList()
        private set

    /** Set by [MusicDrag]: a touch on a row's handle starts dragging it. */
    var startDrag: ((RecyclerView.ViewHolder) -> Unit)? = null

    /** The keys of the ticked rows while songs are being selected; null when they are not (rows show their drag handle and more button, not a checkbox). */
    var selected: Set<String>? = null
        private set

    /** A long press on a row that can be ticked, and a tap on one while selecting. */
    var onSelect: ((MusicRow) -> Unit)? = null

    /** Starts, changes or ends the selection: rows whose tick changed are drawn again, all of them when the mode starts or ends. */
    @SuppressLint("NotifyDataSetChanged")
    fun setSelection(keys: Set<String>?) {
        val old = selected
        selected = keys
        if ((old == null) != (keys == null)) {
            notifyDataSetChanged()
        } else if (old != null && keys != null) {
            rows.forEachIndexed { index, row -> if ((row.key in old) != (row.key in keys)) notifyItemChanged(index) }
        }
    }

    @SuppressLint("NotifyDataSetChanged")
    fun submit(list: List<MusicRow>) {
        rows = list.toMutableList()
        notifyDataSetChanged()
    }

    fun moveRow(from: Int, to: Int) {
        rows.add(to, rows.removeAt(from))
        notifyItemMoved(from, to)
    }

    override fun getItemCount() = rows.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(LayoutInflater.from(parent.context).inflate(R.layout.item_music, parent, false))

    @SuppressLint("ClickableViewAccessibility")
    override fun onBindViewHolder(holder: Holder, position: Int) {
        val row = rows[position]
        val context = holder.itemView.context
        holder.title.text = row.title
        holder.title.setTextColor(ContextCompat.getColor(context, if (row.current) R.color.primary else if (row.missing) R.color.on_surface_disabled else R.color.on_surface))
        holder.subtitle.text = row.subtitle
        holder.subtitle.visibility = if (row.subtitle.isEmpty()) View.GONE else View.VISIBLE
        holder.trailing.text = row.trailing
        holder.trailing.visibility = if (row.trailing.isEmpty()) View.GONE else View.VISIBLE
        if (row.cover != null || row.icon == 0) {
            holder.cover.visibility = View.VISIBLE
            holder.icon.visibility = View.GONE
            MusicArt.show(holder.cover, row.cover, context.resources.getDimensionPixelSize(R.dimen.music_row_cover))
        } else {
            holder.cover.visibility = View.GONE
            holder.icon.visibility = View.VISIBLE
            holder.icon.setImageResource(row.icon)
        }
        val selecting = selected != null
        val ticked = selecting && row.key in selected.orEmpty()
        val checkable = selecting && row.pick != null
        holder.check.visibility = if (checkable) View.VISIBLE else View.GONE
        holder.check.setImageResource(if (ticked) R.drawable.ic_music_check_on else R.drawable.ic_music_check_off)
        holder.itemView.isActivated = ticked
        holder.checkable = checkable
        holder.checked = ticked
        ViewCompat.setStateDescription(holder.itemView, if (!checkable) null else context.getString(if (ticked) R.string.music_row_selected else R.string.music_row_not_selected))
        // While selecting, the row's other controls give way to the checkbox: no drag handle, no more button.
        val showMore = row.more && onMore != null && !selecting
        holder.more.visibility = if (showMore) View.VISIBLE else View.GONE
        holder.more.setOnClickListener { onMore?.invoke(row, holder.adapterPosition, it) }
        (holder.trailing.layoutParams as ViewGroup.MarginLayoutParams).marginEnd = if (showMore) 0 else (12 * context.resources.displayMetrics.density).toInt()
        holder.drag.visibility = if (row.draggable && !selecting) View.VISIBLE else View.GONE
        holder.drag.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) startDrag?.invoke(holder)
            false
        }
        holder.itemView.setOnClickListener {
            val at = holder.adapterPosition
            if (at < 0) return@setOnClickListener
            // While selecting, a tap ticks or unticks the row and never plays it.
            if (selected != null) rows[at].takeIf { it.pick != null }?.let { onSelect?.invoke(it) } else onClick(rows[at], at)
        }
        holder.itemView.setOnLongClickListener { view ->
            val at = holder.adapterPosition
            if (at < 0) return@setOnLongClickListener false
            val current = rows[at]
            if (current.pick != null && onSelect != null) {
                onSelect?.invoke(current)
                true
            } else if (selected == null && current.more && onMore != null) {
                onMore.invoke(current, at, view)
                true
            } else {
                false
            }
        }
    }

    class Holder(view: View) : RecyclerView.ViewHolder(view) {
        /** What the row says to TalkBack while songs are selected (set by the bind). */
        var checkable = false
        var checked = false

        init {
            ViewCompat.setAccessibilityDelegate(view, object : AccessibilityDelegateCompat() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    if (checkable) {
                        info.isCheckable = true
                        info.isChecked = checked
                    }
                }
            })
        }

        val check: ImageView = view.findViewById(R.id.music_check)
        val cover: ImageView = view.findViewById<ImageView>(R.id.music_cover).also { it.clipToOutline = true }
        val icon: ImageView = view.findViewById(R.id.music_icon)
        val title: TextView = view.findViewById(R.id.music_title)
        val subtitle: TextView = view.findViewById(R.id.music_subtitle)
        val trailing: TextView = view.findViewById(R.id.music_trailing)
        val more: ImageButton = view.findViewById(R.id.music_more)
        val drag: ImageView = view.findViewById(R.id.music_drag)
    }
}

/**
 * Reordering by drag (the handle at the start of a row) and, where [onSwiped] is given, removing by a swipe. [moved] gets the row's place before and after
 * the drag once it is dropped; rows that cannot move (no handle) stay where they are.
 */
object MusicDrag {
    fun attach(list: RecyclerView, adapter: MusicAdapter, moved: (from: Int, to: Int) -> Unit, onSwiped: ((Int) -> Unit)? = null) {
        var start = -1
        val helper = ItemTouchHelper(object : ItemTouchHelper.Callback() {
            override fun getMovementFlags(recyclerView: RecyclerView, viewHolder: RecyclerView.ViewHolder): Int {
                val row = adapter.rows.getOrNull(viewHolder.adapterPosition) ?: return 0
                if (!row.draggable) return 0
                val swipe = if (onSwiped != null) ItemTouchHelper.START or ItemTouchHelper.END else 0
                return makeMovementFlags(ItemTouchHelper.UP or ItemTouchHelper.DOWN, swipe)
            }

            override fun isLongPressDragEnabled() = false

            override fun onMove(recyclerView: RecyclerView, viewHolder: RecyclerView.ViewHolder, target: RecyclerView.ViewHolder): Boolean {
                val from = viewHolder.adapterPosition
                val to = target.adapterPosition
                if (from < 0 || to < 0 || adapter.rows.getOrNull(to)?.draggable != true) return false
                if (start < 0) start = from
                adapter.moveRow(from, to)
                return true
            }

            override fun onSwiped(viewHolder: RecyclerView.ViewHolder, direction: Int) {
                val at = viewHolder.adapterPosition
                if (at >= 0) onSwiped?.invoke(at)
            }

            override fun clearView(recyclerView: RecyclerView, viewHolder: RecyclerView.ViewHolder) {
                super.clearView(recyclerView, viewHolder)
                val end = viewHolder.adapterPosition
                if (start >= 0 && end >= 0 && start != end) moved(start, end)
                start = -1
            }
        })
        helper.attachToRecyclerView(list)
        adapter.startDrag = { helper.startDrag(it) }
    }
}
