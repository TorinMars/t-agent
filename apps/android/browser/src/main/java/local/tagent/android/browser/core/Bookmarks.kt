package local.tagent.android.browser.core

import java.util.UUID

// Bookmarks with the records of main/bookmarks.js of the desktop app (docs/design/browser-app-data.md), so that phase 2 can sync them:
// a stable id, addedAt and updatedAt in milliseconds, a position among the siblings (a new place takes the number in the middle), and a
// deleted record kept as a tombstone. The two top folders "bar" and "other" are fixed and not stored.

const val BAR = "bar"
const val OTHER = "other"
private const val STEP = 1024.0
private const val MAX_TITLE = 512
private const val MAX_URL = 8192
const val MAX_RECORDS = 200_000

fun isRoot(id: String) = id == BAR || id == OTHER

data class Bookmark(
    val id: String,
    val folder: Boolean,
    var parentId: String,
    var position: Double,
    var title: String,
    var url: String,
    val addedAt: Long,
    var updatedAt: Long,
    var deleted: Boolean = false,
    /** Changed here and not yet known to T-Agent (BookmarkSync.kt). */
    var dirty: Boolean = false,
)

/** How long a deletion is kept, here and on the engine. */
const val TOMBSTONE_MS = 180L * 24 * 60 * 60 * 1000

private fun cleanTitle(value: String) = value.replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(MAX_TITLE)
private fun bookmarkable(value: String) = value.trim().takeIf { it.length <= MAX_URL && isWebUrl(it) }

/** The tree in memory; [save] writes one changed record to the database. */
class Bookmarks(
    loaded: List<Bookmark>,
    private val save: (Bookmark) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val newId: () -> String = { "bk_" + UUID.randomUUID() },
) {
    private val records = LinkedHashMap<String, Bookmark>().apply { loaded.filterNot { expired(it) }.forEach { put(it.id, it) } }

    /** Told after a change made here, not after one that came from T-Agent. */
    var onLocalChange: () -> Unit = {}

    private fun expired(record: Bookmark) = record.deleted && now() - record.updatedAt > TOMBSTONE_MS

    /** Every record, deletions included, in the order to send them: folders after the folders that hold them, then the bookmarks. */
    fun export(onlyChanged: Boolean): List<Bookmark> {
        fun depth(record: Bookmark): Int {
            var n = 0
            var current = records[record.parentId]
            while (current != null && n < 1000) { n++; current = records[current.parentId] }
            return n
        }
        val wanted = records.values.filter { !expired(it) && (!onlyChanged || it.dirty) }
        val (folders, marks) = wanted.partition { it.folder }
        return (folders.sortedBy { depth(it) } + marks).map { it.copy() }
    }

    /**
     * Takes the engine's whole set. The newer `updatedAt` wins and on a tie the engine's record wins, so an edit made here since the set was asked for
     * (its `updatedAt` is larger) stays, still marked as changed. A record that is not in [remote] is left alone. Then the desktop's rules of the tree.
     * Answers whether what the person sees changed.
     */
    fun applyRemote(remote: List<Bookmark>): Boolean {
        val before = records.mapValues { it.value.copy() }
        for (incoming in remote) {
            if (isRoot(incoming.id) || expired(incoming)) continue
            val local = records[incoming.id]
            if (local == null && records.size >= MAX_RECORDS) continue
            if (local == null || incoming.updatedAt >= local.updatedAt) records[incoming.id] = incoming.copy(dirty = false)
        }
        repairTree()
        var changed = false
        for ((id, record) in records) {
            val old = before[id]
            if (old == record) continue
            save(record)
            if (old == null) changed = changed || !record.deleted
            else if (old.deleted != record.deleted || (!record.deleted && old.copy(dirty = record.dirty, updatedAt = record.updatedAt) != record)) changed = true
        }
        return changed
    }

    // As the desktop's merge: a circle of folders loses the member with the smallest id to "Other bookmarks", and so does a record whose folder is gone.
    // Neither is an edit: no new updatedAt and nothing to send.
    private fun repairTree() {
        for (start in records.values.toList()) {
            if (start.deleted || !start.folder) continue
            val seen = mutableListOf<Bookmark>()
            var current: Bookmark? = start
            while (current != null && seen.none { it.id == current!!.id }) { seen.add(current); current = records[current.parentId] }
            val stop = current ?: continue
            val circle = seen.drop(seen.indexOfFirst { it.id == stop.id })
            circle.minBy { it.id }.parentId = OTHER
        }
        for (record in records.values) if (!record.deleted && !isFolder(record.parentId)) record.parentId = OTHER
    }

    fun get(id: String): Bookmark? = records[id]?.takeIf { !it.deleted }

    private fun live() = records.values.filter { !it.deleted }

    fun children(parentId: String): List<Bookmark> = live().filter { it.parentId == parentId }.sortedWith(compareBy<Bookmark> { it.position }.thenBy { it.id })

    /** The number of bookmarks (not folders) below a folder, at any depth. */
    fun countBelow(parentId: String): Int {
        val index = live().groupBy { it.parentId }
        fun count(id: String, depth: Int): Int = if (depth > 100) 0 else (index[id] ?: emptyList()).sumOf { if (it.folder) count(it.id, depth + 1) else 1 }
        return count(parentId, 0)
    }

    fun forUrl(url: String): Bookmark? = live().firstOrNull { !it.folder && it.url == url }

    fun recent(limit: Int): List<Bookmark> = live().filter { !it.folder }.sortedByDescending { it.addedAt }.take(limit)

    fun search(text: String, limit: Int): List<Bookmark> {
        val query = text.trim().lowercase()
        if (query.isEmpty()) return emptyList()
        return live().asSequence().filter { !it.folder && (it.title.lowercase().contains(query) || it.url.lowercase().contains(query)) }.take(limit).toList()
    }

    /** The folders in tree order with their depth, the two top folders first. */
    fun folders(): List<Pair<String, Int>> {
        val out = mutableListOf<Pair<String, Int>>()
        fun walk(id: String, depth: Int) {
            out.add(id to depth)
            if (depth < 100) children(id).filter { it.folder }.forEach { walk(it.id, depth + 1) }
        }
        walk(BAR, 0)
        walk(OTHER, 0)
        return out
    }

    private fun isFolder(id: String) = isRoot(id) || get(id)?.folder == true

    private fun within(id: String, ancestor: String): Boolean {
        var current: String? = id
        var depth = 0
        while (current != null && depth++ < 1000) {
            if (current == ancestor) return true
            current = records[current]?.parentId
        }
        return false
    }

    private fun endPosition(parentId: String) = (children(parentId).lastOrNull()?.position ?: 0.0) + STEP

    private fun insert(record: Bookmark): Bookmark {
        record.dirty = true
        records[record.id] = record
        save(record)
        onLocalChange()
        return record
    }

    private fun touch(record: Bookmark) {
        record.updatedAt = maxOf(now(), record.updatedAt + 1)
        record.dirty = true
        save(record)
        onLocalChange()
    }

    fun add(title: String, url: String, parentId: String = BAR): Bookmark? {
        val clean = bookmarkable(url) ?: return null
        if (!isFolder(parentId) || records.size >= MAX_RECORDS) return null
        val stamp = now()
        return insert(Bookmark(newId(), false, parentId, endPosition(parentId), cleanTitle(title).ifEmpty { clean }, clean, stamp, stamp))
    }

    fun addFolder(title: String, parentId: String = BAR): Bookmark? {
        if (!isFolder(parentId) || records.size >= MAX_RECORDS) return null
        val stamp = now()
        return insert(Bookmark(newId(), true, parentId, endPosition(parentId), cleanTitle(title).ifEmpty { "New folder" }, "", stamp, stamp))
    }

    /** Changes name, address and folder; false when the address cannot be bookmarked or the folder would go into itself. */
    fun update(id: String, title: String, url: String, parentId: String): Boolean {
        val record = get(id) ?: return false
        val address = if (record.folder) "" else bookmarkable(url) ?: return false
        if (parentId != record.parentId && (!isFolder(parentId) || within(parentId, id))) return false
        val name = cleanTitle(title).ifEmpty { if (record.folder) record.title else address }
        if (name == record.title && address == record.url && parentId == record.parentId) return true
        if (parentId != record.parentId) {
            record.position = endPosition(parentId)
            record.parentId = parentId
        }
        record.title = name
        record.url = address
        touch(record)
        return true
    }

    /** Deletes a record and everything below it; the ids are what [restore] needs. */
    fun delete(id: String): List<String> {
        val record = get(id) ?: return emptyList()
        val below = if (record.folder) children(id).flatMap { delete(it.id) } else emptyList()
        record.deleted = true
        touch(record)
        return below + id
    }

    fun restore(ids: List<String>) {
        for (id in ids.asReversed()) {
            val record = records[id] ?: continue
            record.deleted = false
            touch(record)
        }
    }
}
