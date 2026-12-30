package local.tagent.android.browser.core

import org.json.JSONArray
import org.json.JSONObject

/** What is kept of one tab while it has no page loaded, and in session.json. */
data class TabInfo(
    val id: Long,
    var url: String = ABOUT_BLANK,
    var title: String = "",
    val private: Boolean = false,
    var desktop: Boolean = false,
    /** The tab that opened this one by a link; Back on its first page closes it and returns there. */
    var openerId: Long? = null,
    /** A tab made for a link from another app: Back on its first page closes it and leaves the browser. */
    var external: Boolean = false,
)

private const val MAX_CLOSED = 20

/** The order of the tabs, the current one and the recently closed ones. Private tabs are never remembered. */
class TabList {
    private val list = mutableListOf<TabInfo>()
    val tabs: List<TabInfo> get() = list
    var currentId = 0L
        private set
    private var nextId = 1L
    private val closed = ArrayDeque<TabInfo>()

    val current: TabInfo? get() = list.firstOrNull { it.id == currentId }
    val recentlyClosed: List<TabInfo> get() = closed.toList()

    fun find(id: Long) = list.firstOrNull { it.id == id }

    fun add(url: String = ABOUT_BLANK, private: Boolean = false, openerId: Long? = null, external: Boolean = false, select: Boolean = true): TabInfo {
        val tab = TabInfo(nextId++, url, private = private, openerId = openerId, external = external)
        val opener = list.indexOfFirst { it.id == openerId }
        if (opener >= 0) list.add(opener + 1, tab) else list.add(tab)
        if (select || current == null) currentId = tab.id
        return tab
    }

    fun select(id: Long): Boolean {
        if (find(id) == null) return false
        currentId = id
        return true
    }

    /** Closes a tab. The next current tab is its opener, else its right or left neighbour of the same kind, else any tab. */
    fun close(id: Long) {
        val index = list.indexOfFirst { it.id == id }
        if (index < 0) return
        val tab = list.removeAt(index)
        if (!tab.private && tab.url != ABOUT_BLANK) {
            closed.addFirst(tab.copy())
            while (closed.size > MAX_CLOSED) closed.removeLast()
        }
        if (currentId != id) return
        val opener = tab.openerId?.let { find(it) }
        val same = list.drop(index).firstOrNull { it.private == tab.private } ?: list.take(index).lastOrNull { it.private == tab.private }
        currentId = (opener ?: same ?: list.getOrNull(index) ?: list.lastOrNull())?.id ?: 0
    }

    fun reopen(tab: TabInfo): TabInfo? {
        if (!closed.remove(tab)) return null
        return add(tab.url).also { it.title = tab.title; it.desktop = tab.desktop }
    }

    fun forgetClosed() = closed.clear()

    fun toJson(): String {
        val out = JSONArray()
        var index = -1
        for (tab in list.filter { !it.private }) {
            if (tab.id == currentId) index = out.length()
            out.put(JSONObject().put("url", tab.url).put("title", tab.title).put("desktop", tab.desktop))
        }
        return JSONObject().put("tabs", out).put("current", index).toString()
    }

    /** Fills an empty list from [toJson]; a damaged or foreign entry is left out. */
    fun restore(text: String) {
        if (list.isNotEmpty()) return
        val root = runCatching { JSONObject(text) }.getOrNull() ?: return
        val items = root.optJSONArray("tabs") ?: return
        val index = root.optInt("current", -1)
        var selected = 0L
        for (n in 0 until items.length()) {
            val item = items.optJSONObject(n) ?: continue
            val url = item.optString("url")
            if (url != ABOUT_BLANK && !isWebUrl(url)) continue
            val tab = add(url, select = false)
            tab.title = item.optString("title")
            tab.desktop = item.optBoolean("desktop")
            if (n == index) selected = tab.id
        }
        currentId = if (selected != 0L) selected else list.lastOrNull()?.id ?: 0
    }
}
