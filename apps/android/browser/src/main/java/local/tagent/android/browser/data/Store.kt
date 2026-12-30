package local.tagent.android.browser.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import local.tagent.android.browser.core.Bookmark
import local.tagent.android.browser.core.SiteAnswer
import local.tagent.android.browser.core.SiteKind
import local.tagent.android.browser.core.TOMBSTONE_MS

data class Visit(val id: Long, val url: String, val title: String, val time: Long)

/** [state] is "running", "done", "failed" or "interrupted". [uri] is the MediaStore entry of a finished file. */
data class DownloadRow(val id: Long, val name: String, val host: String, val mime: String, val size: Long, val uri: String, val state: String, val time: Long)

data class SiteRow(val origin: String, val kind: SiteKind, val answer: SiteAnswer)

private const val MAX_HISTORY = 20_000

/** Everything the app keeps, but the settings (Settings.kt) and the open tabs (session.json). None of it leaves the phone. */
class Store(context: Context, name: String = "browser.db") : SQLiteOpenHelper(context, name, null, 2) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, title TEXT NOT NULL, time INTEGER NOT NULL)")
        db.execSQL("CREATE INDEX history_time ON history (time)")
        db.execSQL("CREATE INDEX history_url ON history (url)")
        db.execSQL("CREATE TABLE bookmarks (id TEXT PRIMARY KEY, folder INTEGER NOT NULL, parentId TEXT NOT NULL, position REAL NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, addedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deleted INTEGER NOT NULL, dirty INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE downloads (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, host TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, uri TEXT NOT NULL, state TEXT NOT NULL, time INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE sites (origin TEXT NOT NULL, kind TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY (origin, kind))")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Version 2: what changed here since T-Agent last had it (BookmarkSync.kt). Every earlier bookmark is new to it.
        if (oldVersion < 2) db.execSQL("ALTER TABLE bookmarks ADD COLUMN dirty INTEGER NOT NULL DEFAULT 1")
    }

    private fun <T> query(sql: String, vararg args: String, row: (Cursor) -> T): List<T> =
        readableDatabase.rawQuery(sql, args).use { cursor -> buildList { while (cursor.moveToNext()) add(row(cursor)) } }

    // History. A reload or a title change of the page just visited updates the newest entry instead of adding one.
    fun visit(url: String, title: String, time: Long = System.currentTimeMillis()) {
        val last = query("SELECT id, url, title, time FROM history ORDER BY id DESC LIMIT 1") { visitOf(it) }.firstOrNull()
        val values = ContentValues().apply { put("url", url); put("title", title); put("time", time) }
        if (last != null && last.url == url && time - last.time < 60_000) writableDatabase.update("history", values, "id = ?", arrayOf(last.id.toString()))
        else writableDatabase.insert("history", null, values)
        writableDatabase.execSQL("DELETE FROM history WHERE id <= (SELECT MAX(id) FROM history) - $MAX_HISTORY")
    }

    fun setTitle(url: String, title: String) {
        writableDatabase.execSQL("UPDATE history SET title = ? WHERE id = (SELECT MAX(id) FROM history WHERE url = ?)", arrayOf(title, url))
    }

    private fun visitOf(c: Cursor) = Visit(c.getLong(0), c.getString(1), c.getString(2), c.getLong(3))

    fun history(search: String = "", limit: Int = 200): List<Visit> {
        val like = "%" + search.trim().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        return query("SELECT id, url, title, time FROM history WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' ORDER BY time DESC, id DESC LIMIT $limit", like, like) { visitOf(it) }
    }

    fun removeVisit(id: Long) { writableDatabase.delete("history", "id = ?", arrayOf(id.toString())) }

    fun clearHistory() { writableDatabase.delete("history", null, null) }

    // Bookmarks.
    fun bookmarks(): List<Bookmark> {
        writableDatabase.delete("bookmarks", "deleted = 1 AND updatedAt < ?", arrayOf((System.currentTimeMillis() - TOMBSTONE_MS).toString()))
        return query("SELECT id, folder, parentId, position, title, url, addedAt, updatedAt, deleted, dirty FROM bookmarks") {
            Bookmark(it.getString(0), it.getInt(1) == 1, it.getString(2), it.getDouble(3), it.getString(4), it.getString(5), it.getLong(6), it.getLong(7), it.getInt(8) == 1, it.getInt(9) == 1)
        }
    }

    fun save(b: Bookmark) {
        val values = ContentValues().apply {
            put("id", b.id); put("folder", if (b.folder) 1 else 0); put("parentId", b.parentId); put("position", b.position); put("title", b.title)
            put("url", b.url); put("addedAt", b.addedAt); put("updatedAt", b.updatedAt); put("deleted", if (b.deleted) 1 else 0); put("dirty", if (b.dirty) 1 else 0)
        }
        writableDatabase.insertWithOnConflict("bookmarks", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    // Downloads.
    fun addDownload(name: String, host: String, mime: String): Long = writableDatabase.insert("downloads", null, ContentValues().apply {
        put("name", name); put("host", host); put("mime", mime); put("size", 0L); put("uri", ""); put("state", "running"); put("time", System.currentTimeMillis())
    })

    fun updateDownload(id: Long, state: String, size: Long = 0, uri: String = "", name: String? = null) {
        val values = ContentValues().apply { put("state", state); put("size", size); put("uri", uri); if (name != null) put("name", name) }
        writableDatabase.update("downloads", values, "id = ?", arrayOf(id.toString()))
    }

    /** A download that was running when the app ended cannot go on. */
    fun interruptRunning() { writableDatabase.execSQL("UPDATE downloads SET state = 'interrupted' WHERE state = 'running'") }

    fun downloads(): List<DownloadRow> = query("SELECT id, name, host, mime, size, uri, state, time FROM downloads ORDER BY id DESC LIMIT 1000") {
        DownloadRow(it.getLong(0), it.getString(1), it.getString(2), it.getString(3), it.getLong(4), it.getString(5), it.getString(6), it.getLong(7))
    }

    fun removeDownload(id: Long) { writableDatabase.delete("downloads", "id = ?", arrayOf(id.toString())) }

    fun clearDownloads() { writableDatabase.delete("downloads", "state != 'running'", null) }

    // What sites may use.
    fun siteAnswer(origin: String, kind: SiteKind): SiteAnswer? =
        query("SELECT answer FROM sites WHERE origin = ? AND kind = ?", origin, kind.id) { c -> SiteAnswer.entries.firstOrNull { it.id == c.getString(0) } }.firstOrNull()

    fun setSiteAnswer(origin: String, kind: SiteKind, answer: SiteAnswer) {
        val values = ContentValues().apply { put("origin", origin); put("kind", kind.id); put("answer", answer.id) }
        writableDatabase.insertWithOnConflict("sites", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun siteRows(): List<SiteRow> = query("SELECT origin, kind, answer FROM sites ORDER BY origin, kind") { c ->
        SiteRow(c.getString(0), SiteKind.entries.first { it.id == c.getString(1) }, SiteAnswer.entries.first { it.id == c.getString(2) })
    }

    fun removeSite(origin: String, kind: SiteKind) { writableDatabase.delete("sites", "origin = ? AND kind = ?", arrayOf(origin, kind.id)) }

    fun clearSites() { writableDatabase.delete("sites", null, null) }
}
