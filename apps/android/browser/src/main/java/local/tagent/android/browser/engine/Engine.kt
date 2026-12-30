package local.tagent.android.browser.engine

import android.view.View
import android.webkit.ValueCallback
import android.content.Intent
import android.net.Uri
import local.tagent.android.browser.core.SiteKind

// The browser core talks to pages through these two interfaces only, so that another engine can stand behind them
// ("Engine choice" in docs/design/android-app.md). Input and screenshots for agent sessions come with phase 3.

/** What an engine asks of the app. All calls are on the main thread. */
interface TabHost {
    /** Address, title, loading state or history changed. */
    fun changed(tab: EngineTab)
    fun pageStarted(tab: EngineTab, url: String)
    fun visited(tab: EngineTab, url: String)
    fun titled(tab: EngineTab, url: String, title: String)
    fun progress(tab: EngineTab, percent: Int)
    fun findResult(tab: EngineTab, current: Int, total: Int)
    /** The page scrolled from [before] to [now], in pixels. */
    fun scrolled(tab: EngineTab, before: Int, now: Int)
    /** A page wants a new tab for a link; the returned tab receives it, or null to refuse. */
    fun newTab(opener: EngineTab): EngineTab?
    fun close(tab: EngineTab)
    /** An address that is not a web page (tel:, mailto:, intent:). */
    fun otherApp(tab: EngineTab, address: String, gesture: Boolean)
    fun download(tab: EngineTab, url: String, userAgent: String, disposition: String?, mime: String?, length: Long)
    fun sitePermission(tab: EngineTab, origin: String, kinds: List<SiteKind>, answer: (Boolean) -> Unit)
    fun chooseFile(intent: Intent, result: ValueCallback<Array<Uri>>): Boolean
    fun certificateProblem(tab: EngineTab, url: String, answer: (Boolean) -> Unit)
    fun signIn(tab: EngineTab, host: String, answer: (String?, String?) -> Unit)
    fun fullscreen(view: View?, leave: () -> Unit)
    /** The page's process ended; the tab is unusable and must be made again. */
    fun gone(tab: EngineTab)
}

interface EngineTab {
    val view: View
    val private: Boolean
    val url: String
    val title: String
    val loading: Boolean
    val canGoBack: Boolean
    val canGoForward: Boolean
    /** The height of the whole document, in pixels of the view. */
    val contentHeight: Int
    /** Asks whether the point (in pixels of the view) is in a part of the page that scrolls, or takes touches, by itself. */
    fun scrollsInside(x: Float, y: Float, answer: (Boolean) -> Unit)
    var desktop: Boolean
    fun load(url: String)
    fun reload()
    fun stop()
    fun back()
    fun forward()
    fun find(text: String)
    fun findNext(forward: Boolean)
    fun clearFind()
    fun evaluate(script: String, result: (String) -> Unit)
    /** A tab that is not shown runs no page timers of its own. */
    fun setShown(shown: Boolean)
    /** The back and forward history, kept while the page is unloaded. */
    fun saveState(): Any?
    fun restoreState(state: Any?): Boolean
    fun destroy()
}

interface Engine {
    val privateSupported: Boolean
    fun newTab(private: Boolean, host: TabHost): EngineTab
    /** Called when the last private tab is closed: its cookies and storage go. */
    fun endPrivate()
    fun clearData(cookies: Boolean, cache: Boolean)
    /** The cookies the engine would send for an address, for the app's own download. */
    fun cookies(url: String, private: Boolean): String?
    fun addCookie(url: String, cookie: String, private: Boolean)
}
