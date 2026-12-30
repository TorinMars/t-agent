package local.tagent.android.browser

import local.tagent.android.browser.core.ABOUT_BLANK
import local.tagent.android.browser.core.Bookmarks
import local.tagent.android.browser.core.TabInfo
import local.tagent.android.browser.core.TabList
import local.tagent.android.browser.data.Store
import local.tagent.android.browser.engine.Engine
import local.tagent.android.browser.engine.EngineTab
import local.tagent.android.browser.engine.TabHost
import java.io.File

private const val MAX_LOADED = 6

/**
 * The open tabs: which of them have a page loaded, and session.json. A tab keeps its address, title and history when its page is unloaded
 * (more than [MAX_LOADED] loaded, or the system short of memory) and loads again when it is shown.
 */
class Browser(private val engine: Engine, private val host: TabHost, store: Store, private val session: File, private val attach: (EngineTab) -> Unit) {
    val list = TabList()
    val bookmarks = Bookmarks(store.bookmarks(), store::save)
    private val pages = LinkedHashMap<Long, EngineTab>(16, 0.75f, true) // access order: the eldest is unloaded first
    private val states = HashMap<Long, Any>()

    init {
        if (session.exists()) list.restore(session.readText())
        if (list.tabs.isEmpty()) list.add()
    }

    val privateSupported get() = engine.privateSupported
    val current: TabInfo get() = list.current!!

    fun pageOf(id: Long): EngineTab? = pages[id]
    fun idOf(page: EngineTab): Long? = pages.entries.firstOrNull { it.value === page }?.key
    val currentPage: EngineTab? get() = pages[list.currentId]

    /** The page of the current tab, loaded now when it was not. Null for an empty tab that never loaded anything. */
    fun show(): EngineTab? {
        val tab = current
        var page = pages[tab.id]
        if (page == null && tab.url != ABOUT_BLANK) {
            page = create(tab)
            if (!page.restoreState(states.remove(tab.id))) page.load(tab.url)
        }
        pages.forEach { (id, other) -> other.setShown(id == tab.id) }
        trim(MAX_LOADED)
        return pages[tab.id]
    }

    private fun create(tab: TabInfo): EngineTab {
        val page = engine.newTab(tab.private, host)
        page.desktop = tab.desktop
        pages[tab.id] = page
        attach(page)
        return page
    }

    /** Loads an address in the current tab. */
    fun load(url: String) {
        val tab = current
        tab.url = url
        val page = pages[tab.id] ?: create(tab)
        page.setShown(true)
        page.load(url)
        pages.forEach { (id, other) -> if (id != tab.id) other.setShown(false) }
        trim(MAX_LOADED)
    }

    fun newTab(url: String = ABOUT_BLANK, private: Boolean = false, external: Boolean = false, select: Boolean = true): TabInfo {
        val tab = list.add(url, private, external = external, select = select)
        if (select) show()
        save()
        return tab
    }

    /** A tab for a page that asked for one; its page exists at once so that the engine can fill it. */
    fun childTab(opener: EngineTab): EngineTab? {
        val from = idOf(opener) ?: return null
        val tab = list.add(ABOUT_BLANK, list.find(from)!!.private, openerId = from)
        val page = create(tab)
        pages.forEach { (id, other) -> other.setShown(id == tab.id) }
        return page
    }

    fun select(id: Long) {
        if (list.select(id)) show()
        save()
    }

    fun close(id: Long) {
        val closing = list.find(id) ?: return
        unload(id, keep = false)
        list.close(id)
        states.remove(id)
        if (closing.private && list.tabs.none { it.private }) engine.endPrivate()
        if (list.tabs.isEmpty()) list.add()
        show()
        save()
    }

    fun reopen(tab: TabInfo) {
        if (list.reopen(tab) != null) show()
        save()
    }

    fun setDesktop(value: Boolean) {
        current.desktop = value
        currentPage?.let { it.desktop = value; it.reload() }
        save()
    }

    /** Copies what the page knows into the tab. */
    fun sync(page: EngineTab) {
        val tab = idOf(page)?.let { list.find(it) } ?: return
        if (page.url != ABOUT_BLANK) tab.url = page.url
        if (page.title.isNotEmpty() || !page.loading) tab.title = page.title
    }

    private fun unload(id: Long, keep: Boolean) {
        val page = pages.remove(id) ?: return
        if (keep) page.saveState()?.let { states[id] = it }
        page.destroy()
    }

    /** Unloads pages that are not shown until at most [keep] are loaded. A private page stays: reloading it would lose what was typed. */
    fun trim(keep: Int) {
        val spare = pages.keys.toList().filter { it != list.currentId && list.find(it)?.private != true }
        for (id in spare.take((pages.size - keep).coerceAtLeast(0))) unload(id, keep = true)
    }

    /** The page's process ended: forget the page, keep the tab. */
    fun drop(page: EngineTab) {
        val id = idOf(page) ?: return
        unload(id, keep = false)
    }

    fun save() {
        val temp = File(session.path + ".tmp")
        temp.writeText(list.toJson())
        temp.renameTo(session)
    }

    fun destroy() {
        pages.keys.toList().forEach { unload(it, keep = false) }
        engine.endPrivate()
    }

    fun clearData(cookies: Boolean, cache: Boolean) = engine.clearData(cookies, cache)
    fun cookies(url: String, private: Boolean) = engine.cookies(url, private)
}
