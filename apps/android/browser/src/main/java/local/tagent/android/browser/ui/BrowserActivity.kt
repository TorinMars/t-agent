package local.tagent.android.browser.ui

import android.Manifest
import android.annotation.TargetApi
import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.browser.Browser
import local.tagent.android.browser.Downloader
import local.tagent.android.browser.R
import local.tagent.android.browser.core.ABOUT_BLANK
import local.tagent.android.browser.core.BookmarkSync
import local.tagent.android.browser.core.SiteAnswer
import local.tagent.android.browser.core.SiteKind
import local.tagent.android.browser.core.SiteStep
import local.tagent.android.browser.core.Suggestion
import local.tagent.android.browser.core.BarSituation
import local.tagent.android.browser.core.addressFor
import local.tagent.android.browser.core.barsCanHide
import local.tagent.android.browser.core.barsLocked
import local.tagent.android.browser.core.reachedTop
import local.tagent.android.browser.core.displayParts
import local.tagent.android.browser.core.externalLink
import local.tagent.android.browser.core.hostOf
import local.tagent.android.browser.core.isWebUrl
import local.tagent.android.browser.core.siteStep
import local.tagent.android.browser.core.suggest
import local.tagent.android.browser.core.tileText
import local.tagent.android.browser.data.EngineTransport
import local.tagent.android.browser.data.Settings
import local.tagent.android.browser.data.Store
import local.tagent.android.browser.engine.EngineTab
import local.tagent.android.browser.engine.TabHost
import local.tagent.android.browser.engine.WebViewEngine
import java.io.File
import java.util.concurrent.Executors

private const val SYNC_AFTER_CHANGE_MS = 4_000L
private const val SYNC_EVERY_MS = 5 * 60_000L

/** The one window of the browser: the address bar, the page of the current tab, the bottom bar, and the screens that come over them. */
@TargetApi(29) // Below Android 10 the activity stays disabled (BrowserComponent).
class BrowserActivity : AppCompatActivity(), TabHost {
    lateinit var store: Store
    lateinit var settings: Settings
    lateinit var browser: Browser
    lateinit var downloader: Downloader
    lateinit var sync: BookmarkSync
    private val handler = Handler(Looper.getMainLooper())
    private val syncThread = Executors.newSingleThreadExecutor()
    private val syncNow = Runnable { sync.sync() }
    private val syncEvery = object : Runnable {
        override fun run() {
            sync.sync()
            handler.postDelayed(this, SYNC_EVERY_MS)
        }
    }

    private lateinit var root: FrameLayout
    private lateinit var topBar: LinearLayout
    private lateinit var bottomBar: LinearLayout
    lateinit var bars: BarLayout
        private set
    private lateinit var content: FrameLayout
    private lateinit var pages: FrameLayout
    private lateinit var startPage: ScrollView
    private lateinit var suggestions: LinearLayout
    private lateinit var screens: FrameLayout
    private lateinit var fullscreenBox: FrameLayout
    lateinit var address: EditText
        private set
    private lateinit var lockIcon: ImageView
    private lateinit var reloadButton: ImageView
    private lateinit var tabsButton: TextView
    private lateinit var backButton: ImageView
    private lateinit var forwardButton: ImageView
    private lateinit var starButton: ImageView
    private lateinit var progress: ProgressBar
    private lateinit var findBar: LinearLayout
    private lateinit var findField: EditText
    private lateinit var findCount: TextView

    private val stack = mutableListOf<Screen>()
    private var editing = false
    private var keyboardShown = false
    /** The tab, address and loading state the bars last saw: a new page or another tab shows them. */
    private var barsSaw = Triple(0L, "", false)
    private var leaveFullscreen: (() -> Unit)? = null
    private var fileResult: ValueCallback<Array<Uri>>? = null
    private var permissionResult: ((Boolean) -> Unit)? = null
    var foundText = ""
        private set

    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        val many = data?.clipData?.let { clip -> Array(clip.itemCount) { clip.getItemAt(it).uri } }
        fileResult?.onReceiveValue(if (result.resultCode == RESULT_OK) many ?: WebChromeClient.FileChooserParams.parseResult(result.resultCode, data) else null)
        fileResult = null
    }
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        // Location is enough with the rough one.
        val ok = granted.values.any { it } && (granted.keys.any { it.contains("LOCATION") } || granted.values.all { it })
        permissionResult?.invoke(ok)
        permissionResult = null
    }
    private val roleRequest = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { refreshScreen() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = Store(this)
        store.interruptRunning()
        settings = Settings(this)
        downloader = Downloader(applicationContext, store)
        build()
        browser = Browser(WebViewEngine(this), this, store, File(filesDir, "browser_session.json")) { page ->
            pages.addView(page.view, 0, FrameLayout.LayoutParams(MATCH, MATCH))
        }
        sync = BookmarkSync(
            browser.bookmarks, settings, EngineTransport(applicationContext),
            worker = { job -> if (!syncThread.isShutdown) syncThread.execute(job) },
            main = { job -> runOnUiThread { if (!isDestroyed) job() } },
            changed = { bookmarks ->
                if (bookmarks) render()
                refreshScreen()
            },
        )
        // A few seconds after a change here, so that a series of changes is sent once.
        browser.bookmarks.onLocalChange = {
            handler.removeCallbacks(syncNow)
            handler.postDelayed(syncNow, SYNC_AFTER_CHANGE_MS)
        }
        browser.show()
        if (state == null) open(intent)
        render()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        open(intent)
    }

    /** A link from another app opens in a tab of its own; anything that is not a web address is ignored. */
    private fun open(intent: Intent?) {
        if (intent?.action != Intent.ACTION_VIEW || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val link = externalLink(intent.dataString) ?: return
        clearScreens()
        endEditing()
        val tab = browser.current
        if (tab.url == ABOUT_BLANK && !tab.private && browser.currentPage == null) {
            tab.external = true
            browser.load(link)
        } else {
            browser.newTab(external = true)
            browser.load(link)
        }
        browser.save()
        render()
    }

    // Bookmarks sync when the browser comes to the front and every few minutes while it is there; never in the background.
    override fun onResume() {
        super.onResume()
        handler.removeCallbacks(syncEvery)
        handler.post(syncEvery)
    }

    override fun onPause() {
        handler.removeCallbacks(syncEvery)
        super.onPause()
    }

    override fun onStop() {
        browser.save()
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacks(syncNow)
        handler.removeCallbacks(syncEvery)
        syncThread.shutdown()
        browser.save()
        browser.destroy()
        store.close()
        super.onDestroy()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && level != ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) browser.trim(1)
    }

    // ---- The window.

    private fun build() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        root = FrameLayout(this).apply { setBackgroundColor(color(R.color.browser_surface)) }
        val main = column().apply { setBackgroundColor(color(R.color.browser_background)) }

        lockIcon = ImageView(this).apply { setPadding(dp(12), 0, dp(8), 0) }
        address = EditText(this).apply {
            id = R.id.browser_address
            hint = getString(R.string.browser_address_hint)
            background = null
            textSize = 14f
            setSingleLine()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            setSelectAllOnFocus(true)
            setPadding(0, 0, dp(12), 0)
            setOnFocusChangeListener { _, focused -> if (focused) startEditing() else endEditing() }
            setOnEditorActionListener { _, action, event ->
                if (action == EditorInfo.IME_ACTION_GO || event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN) {
                    go(text.toString())
                    true
                } else false
            }
            addTextChangedListener(watch { if (editing) showSuggestions(it) })
        }
        val pill = row(lockIcon).apply {
            background = rounded(color(R.color.browser_surface_raised), dp(20))
            addView(address, LinearLayout.LayoutParams(0, MATCH, 1f))
        }
        reloadButton = iconButton(R.drawable.browser_ic_reload, getString(R.string.browser_reload)) {
            browser.currentPage?.let { page -> if (page.loading) page.stop() else page.reload() }
        }
        tabsButton = text("1", 12f).apply {
            gravity = Gravity.CENTER
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            background = rounded(0, dp(4), dp(2), color(R.color.browser_on_surface))
        }
        val tabsBox = FrameLayout(this).apply {
            id = R.id.browser_tabs_button
            setBackgroundResource(ripple(true))
            contentDescription = getString(R.string.browser_tabs)
            addView(tabsButton, FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER))
            setOnClickListener { showTabs() }
        }
        val menuButton = iconButton(R.drawable.browser_ic_more, getString(R.string.browser_menu)) { showMenu() }.apply { id = R.id.browser_menu_button }
        topBar = row().apply {
            setPadding(dp(8), dp(8), dp(4), dp(8))
            setBackgroundColor(color(R.color.browser_surface))
            addView(pill, LinearLayout.LayoutParams(0, dp(40), 1f).margins(right = dp(4)))
            addView(reloadButton)
            addView(tabsBox, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(menuButton)
        }

        findField = EditText(this).apply {
            id = R.id.browser_find_field
            hint = getString(R.string.browser_find_hint)
            background = null
            textSize = 14f
            setSingleLine()
            imeOptions = EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            setOnEditorActionListener { _, _, _ -> browser.currentPage?.findNext(true); true }
            addTextChangedListener(watch { foundText = it; browser.currentPage?.find(it) })
        }
        findCount = text("", 12f, R.color.browser_on_surface_medium).apply { id = R.id.browser_find_count }
        findBar = row().apply {
            visibility = View.GONE
            setPadding(dp(16), dp(8), dp(4), dp(8))
            setBackgroundColor(color(R.color.browser_surface))
            addView(findField, LinearLayout.LayoutParams(0, dp(48), 1f))
            addView(findCount)
            addView(iconButton(R.drawable.browser_ic_up, getString(R.string.browser_previous)) { browser.currentPage?.findNext(false) })
            addView(iconButton(R.drawable.browser_ic_down, getString(R.string.browser_next)) { browser.currentPage?.findNext(true) })
            addView(iconButton(R.drawable.browser_ic_close, getString(R.string.browser_close)) { endFind() })
        }

        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            visibility = View.INVISIBLE
        }
        pages = FrameLayout(this)
        startPage = ScrollView(this).apply { isFillViewport = true }
        suggestions = column().apply {
            visibility = View.GONE
            setBackgroundColor(color(R.color.browser_background))
            isClickable = true
        }
        content = FrameLayout(this).apply {
            addView(pages, MATCH, MATCH)
            addView(startPage, MATCH, MATCH)
            addView(suggestions, MATCH, MATCH)
        }

        backButton = iconButton(R.drawable.browser_ic_back, getString(R.string.browser_back)) { browser.currentPage?.back() }
        forwardButton = iconButton(R.drawable.browser_ic_forward, getString(R.string.browser_forward)) { browser.currentPage?.forward() }
        starButton = iconButton(R.drawable.browser_ic_star, getString(R.string.browser_bookmark_page)) { bookmarkCurrent() }.apply { id = R.id.browser_star_button }
        bottomBar = row().apply { setBackgroundColor(color(R.color.browser_surface)) }
        listOf<View>(backButton, forwardButton, starButton,
            iconButton(R.drawable.browser_ic_history, getString(R.string.browser_history)) { showHistory() },
            iconButton(R.drawable.browser_ic_add, getString(R.string.browser_new_tab)) { newTab() },
        ).forEach { bottomBar.addView(it, LinearLayout.LayoutParams(0, dp(48), 1f)) }

        val top = column(topBar, findBar).apply {
            addView(progress, LinearLayout.LayoutParams(MATCH, dp(2)))
            setBackgroundColor(color(R.color.browser_background))
        }
        bars = BarLayout(this, content, top, bottomBar, barPage)
        main.addView(bars, LinearLayout.LayoutParams(MATCH, 0, 1f))
        screens = FrameLayout(this)
        fullscreenBox = FrameLayout(this).apply { visibility = View.GONE; setBackgroundColor(0xFF000000.toInt()) }

        val inside = FrameLayout(this).apply {
            addView(main, MATCH, MATCH)
            addView(screens, MATCH, MATCH)
        }
        root.addView(inside, MATCH, MATCH)
        root.addView(fullscreenBox, MATCH, MATCH)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            inside.setPadding(system.left, system.top, system.right, maxOf(system.bottom, keyboard))
            bottomBar.visibility = if (keyboard > 0) View.GONE else View.VISIBLE
            keyboardShown = keyboard > 0
            if (keyboardShown) bars.show(false)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
    }

    // ---- The bars that hide.

    private val barPage = object : BarLayout.Page {
        private fun situation(): BarSituation {
            val page = browser.currentPage
            return BarSituation(
                webPage = page != null && startPage.visibility != View.VISIBLE && suggestions.visibility != View.VISIBLE,
                contentHeight = page?.contentHeight ?: 0,
                fullHeight = bars.height,
                barsHeight = bars.barsHeight,
                finding = findBar.visibility == View.VISIBLE,
                editingAddress = editing,
                keyboard = keyboardShown,
                touchExploration = getSystemService(AccessibilityManager::class.java).isTouchExplorationEnabled,
            )
        }

        override fun canHide() = barsCanHide(situation())
        override fun locked() = barsLocked(situation())
        override fun scrollsInside(x: Float, y: Float, answer: (Boolean) -> Unit) {
            browser.currentPage?.scrollsInside(x, y, answer)
        }
    }

    /** A dialog, a sheet (the menu, a permission question, a warning) or another window takes the focus: the bars come back. */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) bars.show()
    }

    override fun scrolled(tab: EngineTab, before: Int, now: Int) {
        if (isCurrent(tab) && reachedTop(before, now)) bars.show()
    }

    private fun watch(changed: (String) -> Unit) = object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
        override fun afterTextChanged(s: Editable) = changed(s.toString())
    }

    /** Draws the bars and the start page for the current tab. */
    fun render() {
        val tab = browser.current
        val page = browser.currentPage
        val surface = color(if (tab.private) R.color.browser_private_surface else R.color.browser_surface)
        topBar.setBackgroundColor(surface)
        bottomBar.setBackgroundColor(surface)
        root.setBackgroundColor(surface)
        if (!editing) {
            val (host, rest) = if (tab.url == ABOUT_BLANK) "" to "" else displayParts(tab.url)
            address.setText(host + rest)
            val secure = tab.url.startsWith("https:", true)
            val web = isWebUrl(tab.url)
            lockIcon.setImageResource(if (!web) R.drawable.browser_ic_search else if (secure) R.drawable.browser_ic_lock else R.drawable.browser_ic_globe)
            lockIcon.contentDescription = if (!web) null else getString(if (secure) R.string.browser_secure else R.string.browser_not_secure)
            lockIcon.setColorFilter(color(if (web && !secure) R.color.browser_error else R.color.browser_on_surface_medium))
        }
        val count = browser.list.tabs.size
        tabsButton.text = if (count > 99) "99" else count.toString()
        val loading = page?.loading == true
        reloadButton.setImageResource(if (loading) R.drawable.browser_ic_close else R.drawable.browser_ic_reload)
        reloadButton.contentDescription = getString(if (loading) R.string.browser_stop else R.string.browser_reload)
        reloadButton.isEnabled = page != null
        backButton.isEnabled = page?.canGoBack == true
        forwardButton.isEnabled = page?.canGoForward == true
        val marked = browser.bookmarks.forUrl(tab.url) != null
        starButton.setImageResource(if (marked) R.drawable.browser_ic_star_filled else R.drawable.browser_ic_star)
        starButton.isEnabled = isWebUrl(tab.url)
        if (!loading) progress.visibility = View.INVISIBLE
        val (seenTab, seenUrl, seenLoading) = barsSaw
        if (seenTab != tab.id || seenUrl != tab.url || loading && !seenLoading) bars.show()
        barsSaw = Triple(tab.id, tab.url, loading)
        val blank = tab.url == ABOUT_BLANK && (page == null || page.url == ABOUT_BLANK && !page.canGoBack)
        startPage.visibility = if (blank) View.VISIBLE else View.GONE
        if (blank) fillStartPage()
    }

    private fun fillStartPage() {
        val tab = browser.current
        startPage.removeAllViews()
        startPage.setBackgroundColor(color(if (tab.private) R.color.browser_private_background else R.color.browser_background))
        val box = column()
        if (tab.private) {
            box.gravity = Gravity.CENTER
            box.setPadding(dp(32), dp(32), dp(32), dp(32))
            box.addView(ImageView(this).apply { setImageResource(R.drawable.browser_ic_private) }, LinearLayout.LayoutParams(dp(24), dp(24)))
            box.addView(text(getString(R.string.browser_private_title), 20f), LinearLayout.LayoutParams(WRAP, WRAP).margins(top = dp(16), bottom = dp(16)))
            box.addView(text(getString(R.string.browser_private_text), 14f, R.color.browser_on_surface_medium, 0).apply { gravity = Gravity.CENTER })
            box.addView(link(getString(R.string.browser_close_private), R.color.browser_primary) { browser.close(tab.id); render() })
        } else {
            val bar = browser.bookmarks.children(local.tagent.android.browser.core.BAR).filter { !it.folder }.take(12)
            if (bar.isNotEmpty()) box.addView(header(getString(R.string.browser_bookmarks_bar)))
            bar.forEach { mark -> box.addView(pageRow(tileText(mark.title, mark.url), mark.title, hostOf(mark.url)) { load(mark.url) }) }
            val closed = browser.list.recentlyClosed.take(5)
            if (closed.isNotEmpty()) box.addView(header(getString(R.string.browser_recently_closed)))
            closed.forEach { old -> box.addView(pageRow(tileText(old.title, old.url), old.title.ifEmpty { hostOf(old.url) }, hostOf(old.url)) { browser.reopen(old); render() }) }
            if (browser.privateSupported) box.addView(link(getString(R.string.browser_new_private_tab), R.color.browser_on_surface_medium) { newTab(private = true) },
                LinearLayout.LayoutParams(WRAP, dp(48)).apply { gravity = Gravity.CENTER_HORIZONTAL })
        }
        startPage.addView(box, MATCH, if (tab.private) MATCH else WRAP)
    }

    private fun header(value: String) = text(value.uppercase(), 11f, R.color.browser_on_surface_medium).apply {
        letterSpacing = 0.1f
        typeface = android.graphics.Typeface.DEFAULT_BOLD
        setPadding(dp(16), dp(16), dp(16), dp(4))
    }

    private fun link(value: String, tint: Int, action: () -> Unit) = text(value, 14f, tint).apply {
        gravity = Gravity.CENTER
        minHeight = dp(48)
        setPadding(dp(16), 0, dp(16), 0)
        setBackgroundResource(ripple(false))
        setOnClickListener { action() }
    }

    private fun pageRow(letters: String, title: String, subtitle: String, action: () -> Unit): View {
        val box = FrameLayout(this).apply { addView(tile(letters)) }
        return row(box).apply {
            minimumHeight = dp(48)
            setPadding(dp(16), dp(4), dp(16), dp(4))
            setBackgroundResource(ripple(false))
            box.layoutParams = LinearLayout.LayoutParams(dp(28), dp(28)).margins(right = dp(12))
            addView(column(text(title), text(subtitle, 12f, R.color.browser_on_surface_medium)), LinearLayout.LayoutParams(0, WRAP, 1f))
            setOnClickListener { action() }
        }
    }

    // ---- The address bar.

    private fun startEditing() {
        editing = true
        bars.show()
        val tab = browser.current
        address.setText(if (tab.url == ABOUT_BLANK) "" else tab.url)
        address.selectAll()
    }

    private fun endEditing() {
        if (!editing) return
        editing = false
        suggestions.visibility = View.GONE
        address.clearFocus()
        hideKeyboard()
        render()
    }

    private fun showSuggestions(text: String) {
        suggestions.removeAllViews()
        if (text.isBlank() || text == browser.current.url) {
            suggestions.visibility = View.GONE
            return
        }
        val marks = browser.bookmarks.search(text, 12).map { Suggestion(it.url, it.title, true) }
        val visits = store.history(text, 40).map { Suggestion(it.url, it.title, false) }
        for (found in suggest(text, marks, visits)) {
            val (host, rest) = displayParts(found.url)
            suggestions.addView(pageRow(tileText(found.title, found.url), found.title.ifEmpty { host }, host + rest) { load(found.url) })
        }
        suggestions.visibility = View.VISIBLE
    }

    fun go(input: String) {
        val target = addressFor(input, settings.searchTemplate) ?: return
        load(target.url)
    }

    /** Loads an address in the current tab and returns to the page. */
    fun load(url: String) {
        clearScreens()
        endEditing()
        browser.load(url)
        browser.save()
        render()
    }

    fun hideKeyboard() {
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(root.windowToken, 0)
    }

    fun newTab(private: Boolean = false) {
        clearScreens()
        endEditing()
        endFind()
        browser.newTab(private = private)
        render()
    }

    private fun bookmarkCurrent() {
        val tab = browser.current
        if (!isWebUrl(tab.url)) return
        val known = browser.bookmarks.forUrl(tab.url)
        if (known != null) return showEditBookmark(known.id)
        val added = browser.bookmarks.add(tab.title, tab.url) ?: return message(getString(R.string.browser_bad_address))
        render()
        message(getString(R.string.browser_bookmark_added), getString(R.string.browser_edit)) { showEditBookmark(added.id) }
    }

    fun message(text: String, action: String? = null, run: () -> Unit = {}) {
        val bar = Snackbar.make(content, text, Snackbar.LENGTH_LONG)
        if (action != null) bar.setAction(action) { run() }
        bar.show()
    }

    // ---- Screens over the page.

    fun pushScreen(screen: Screen) {
        endEditing()
        endFind()
        hideKeyboard()
        stack.add(screen)
        screens.addView(screen.view, MATCH, MATCH)
    }

    fun popScreen() {
        val screen = stack.removeLastOrNull() ?: return
        hideKeyboard()
        screens.removeView(screen.view)
        stack.lastOrNull()?.refresh()
        render()
    }

    fun clearScreens() {
        stack.clear()
        screens.removeAllViews()
    }

    fun refreshScreen() {
        stack.lastOrNull()?.refresh()
    }

    private fun back() {
        val page = browser.currentPage
        when {
            leaveFullscreen != null -> { leaveFullscreen?.invoke(); fullscreen(null) {} }
            stack.isNotEmpty() -> popScreen()
            editing -> endEditing()
            findBar.visibility == View.VISIBLE -> endFind()
            page?.canGoBack == true -> page.back()
            browser.current.openerId != null || browser.current.external -> {
                val leave = browser.current.external
                browser.close(browser.current.id)
                render()
                if (leave) moveTaskToBack(true)
            }
            else -> moveTaskToBack(true)
        }
    }

    // ---- The menu.

    private fun showMenu() {
        endEditing()
        val sheet = BottomSheetDialog(this)
        val box = column().apply {
            setBackgroundColor(color(R.color.browser_surface_raised))
            setPadding(0, dp(8), 0, dp(8))
        }
        box.addView(View(this).apply { background = rounded(color(R.color.browser_on_surface_disabled), dp(2)) },
            LinearLayout.LayoutParams(dp(32), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL; bottomMargin = dp(8) })
        fun item(icon: Int, label: Int, end: View? = null, action: () -> Unit) {
            val image = ImageView(this).apply { setImageResource(icon); setColorFilter(color(R.color.browser_on_surface_medium)) }
            val line = row(image).apply {
                minimumHeight = dp(48)
                setPadding(dp(16), 0, dp(16), 0)
                setBackgroundResource(ripple(false))
                image.layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).margins(right = dp(24))
                addView(text(getString(label)), LinearLayout.LayoutParams(0, WRAP, 1f))
                if (end != null) addView(end)
                setOnClickListener { sheet.dismiss(); action() }
            }
            box.addView(line, MATCH, WRAP)
        }
        item(R.drawable.browser_ic_add, R.string.browser_new_tab) { newTab() }
        if (browser.privateSupported) item(R.drawable.browser_ic_private, R.string.browser_new_private_tab) { newTab(private = true) }
        item(R.drawable.browser_ic_star, R.string.browser_bookmarks) { showBookmarks() }
        item(R.drawable.browser_ic_history, R.string.browser_history) { showHistory() }
        item(R.drawable.browser_ic_download, R.string.browser_downloads) { showDownloads() }
        if (browser.currentPage != null) {
            item(R.drawable.browser_ic_search, R.string.browser_find_in_page) { startFind() }
            val on = browser.current.desktop
            val switch = SwitchMaterial(this).apply { isChecked = on; isClickable = false; isFocusable = false }
            item(R.drawable.browser_ic_desktop, R.string.browser_desktop_site, switch) { browser.setDesktop(!on); render() }
        }
        item(R.drawable.browser_ic_settings, R.string.browser_settings) { showSettings() }
        sheet.setContentView(ScrollView(this).apply { addView(box) })
        sheet.behavior.skipCollapsed = true
        sheet.behavior.state = com.google.android.material.bottomsheet.BottomSheetBehavior.STATE_EXPANDED
        sheet.show()
    }

    fun startFind() {
        clearScreens()
        bars.show()
        topBar.visibility = View.GONE
        findBar.visibility = View.VISIBLE
        findField.setText("")
        findCount.text = ""
        findField.requestFocus()
        getSystemService(InputMethodManager::class.java).showSoftInput(findField, 0)
    }

    private fun endFind() {
        if (findBar.visibility != View.VISIBLE) return
        browser.currentPage?.clearFind()
        findBar.visibility = View.GONE
        topBar.visibility = View.VISIBLE
        hideKeyboard()
    }

    fun setDefaultBrowser() {
        val roles = getSystemService(RoleManager::class.java)
        if (roles.isRoleAvailable(RoleManager.ROLE_BROWSER) && !roles.isRoleHeld(RoleManager.ROLE_BROWSER)) {
            roleRequest.launch(roles.createRequestRoleIntent(RoleManager.ROLE_BROWSER))
        } else {
            startSafely(Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
        }
    }

    val isDefaultBrowser: Boolean get() = getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_BROWSER)

    fun startSafely(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            message(getString(R.string.browser_no_app))
        } catch (_: SecurityException) {
            message(getString(R.string.browser_no_app))
        }
    }

    // ---- What the engine asks.

    private fun isCurrent(tab: EngineTab) = browser.currentPage === tab

    override fun changed(tab: EngineTab) {
        browser.sync(tab)
        if (isCurrent(tab)) render()
        if (!tab.loading) browser.save()
    }

    override fun pageStarted(tab: EngineTab, url: String) {
        browser.sync(tab)
        if (isCurrent(tab)) endFind()
    }

    override fun visited(tab: EngineTab, url: String) {
        if (!tab.private) store.visit(url, "")
    }

    override fun titled(tab: EngineTab, url: String, title: String) {
        if (!tab.private) store.setTitle(url, title)
    }

    override fun progress(tab: EngineTab, percent: Int) {
        if (!isCurrent(tab)) return
        progress.progress = percent
        progress.visibility = if (percent in 1..99 && tab.loading) View.VISIBLE else View.INVISIBLE
    }

    override fun findResult(tab: EngineTab, current: Int, total: Int) {
        if (isCurrent(tab)) findCount.text = if (foundText.isEmpty()) "" else getString(R.string.browser_find_count, current, total)
    }

    override fun newTab(opener: EngineTab): EngineTab? {
        val page = browser.childTab(opener) ?: return null
        clearScreens()
        root.post { render() }
        return page
    }

    override fun close(tab: EngineTab) {
        val id = browser.idOf(tab) ?: return
        // A page may only close the tab it was given by a link.
        if (browser.list.find(id)?.openerId == null) return
        root.post { browser.close(id); render() }
    }

    override fun otherApp(tab: EngineTab, address: String, gesture: Boolean) {
        if (!gesture || !isCurrent(tab)) return
        val intent = runCatching {
            if (address.startsWith("intent:", true)) Intent.parseUri(address, Intent.URI_INTENT_SCHEME).apply {
                component = null
                selector = null
                flags = 0
                addCategory(Intent.CATEGORY_BROWSABLE)
            } else if (Regex("^(file|content|javascript|data|about):", RegexOption.IGNORE_CASE).containsMatchIn(address)) return
            else Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE)
        }.getOrNull() ?: return
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.browser_other_app_title)
            .setMessage(getString(R.string.browser_other_app_text, hostOf(tab.url)))
            .setNegativeButton(R.string.browser_cancel, null)
            .setPositiveButton(R.string.browser_open) { _, _ -> startSafely(intent) }
            .show()
    }

    override fun download(tab: EngineTab, url: String, userAgent: String, disposition: String?, mime: String?, length: Long) {
        if (!downloader.supports(url)) return message(getString(R.string.browser_download_unsupported))
        val private = tab.private
        val request = Downloader.Request(url, userAgent, disposition, mime, tab.url, private) { browser.cookies(it, private) }
        message(getString(R.string.browser_download_started, downloader.nameOf(request)))
        downloader.start(request) { name ->
            if (isDestroyed) return@start
            if (name == null) message(getString(R.string.browser_download_failed))
            else message(getString(R.string.browser_download_done, name), getString(R.string.browser_downloads)) { showDownloads() }
            refreshScreen()
        }
        // A tab that only existed to start the download goes again.
        val id = browser.idOf(tab) ?: return
        if (browser.list.find(id)?.openerId != null && !tab.canGoBack && tab.url == ABOUT_BLANK) root.post { browser.close(id); render() }
    }

    private fun androidPermissions(kinds: List<SiteKind>): Array<String> = kinds.flatMap {
        when (it) {
            SiteKind.CAMERA -> listOf(Manifest.permission.CAMERA)
            SiteKind.MICROPHONE -> listOf(Manifest.permission.RECORD_AUDIO)
            SiteKind.LOCATION -> listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
        }
    }.toTypedArray()

    /** Android's own permission first, then the site's answer. */
    override fun sitePermission(tab: EngineTab, origin: String, kinds: List<SiteKind>, answer: (Boolean) -> Unit) {
        val step = siteStep(kinds, { store.siteAnswer(origin, it) }, tab.private)
        if (step == SiteStep.DENY || !isCurrent(tab)) return answer(false)
        withAndroidPermission(androidPermissions(kinds)) { granted ->
            if (!granted) {
                message(getString(R.string.browser_permission_missing))
                answer(false)
            } else if (step == SiteStep.GRANT) answer(true)
            else askSite(tab, origin, kinds, answer)
        }
    }

    private fun withAndroidPermission(names: Array<String>, then: (Boolean) -> Unit) {
        val have = names.filter { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
        val enough = have.size == names.size || have.any { it.contains("LOCATION") }
        if (enough) return then(true)
        if (permissionResult != null) return then(false)
        permissionResult = then
        permissions.launch(names)
    }

    private fun kindName(kind: SiteKind) = getString(when (kind) {
        SiteKind.CAMERA -> R.string.browser_camera
        SiteKind.MICROPHONE -> R.string.browser_microphone
        SiteKind.LOCATION -> R.string.browser_location
    })

    private fun askSite(tab: EngineTab, origin: String, kinds: List<SiteKind>, answer: (Boolean) -> Unit) {
        var answered = false
        fun done(allow: Boolean, keep: SiteAnswer?) {
            if (answered) return
            answered = true
            if (keep != null && !tab.private) kinds.forEach { store.setSiteAnswer(origin, it, keep) }
            answer(allow)
        }
        val choices = mutableListOf(getString(R.string.browser_block) to { done(false, SiteAnswer.BLOCK) }, getString(R.string.browser_allow_once) to { done(true, null) })
        if (!tab.private) choices.add(getString(R.string.browser_allow_always) to { done(true, SiteAnswer.ALLOW) })
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.browser_site_wants, hostOf(origin), kinds.joinToString(", ") { kindName(it) }))
            .setItems(choices.map { it.first }.toTypedArray()) { _, index -> choices[index].second() }
            .setOnDismissListener { done(false, null) } // closing the question means no, this time
            .show()
    }

    override fun chooseFile(intent: Intent, result: ValueCallback<Array<Uri>>): Boolean {
        fileResult?.onReceiveValue(null)
        fileResult = result
        return try {
            fileChooser.launch(intent)
            true
        } catch (_: ActivityNotFoundException) {
            fileResult = null
            false
        }
    }

    override fun certificateProblem(tab: EngineTab, url: String, answer: (Boolean) -> Unit) {
        if (!isCurrent(tab)) return answer(false)
        var proceed = false
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.browser_cert_title)
            .setMessage(getString(R.string.browser_cert_text, hostOf(url)))
            .setNeutralButton(R.string.browser_cert_proceed) { _, _ -> proceed = true }
            .setPositiveButton(R.string.browser_back, null)
            .setOnDismissListener { answer(proceed) }
            .show()
    }

    override fun signIn(tab: EngineTab, host: String, answer: (String?, String?) -> Unit) {
        if (!isCurrent(tab)) return answer(null, null)
        val name = EditText(this).apply { hint = getString(R.string.browser_user_name); setSingleLine() }
        val password = EditText(this).apply {
            hint = getString(R.string.browser_password)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val box = column(name, password).apply { setPadding(dp(24), dp(8), dp(24), 0) }
        var sent = false
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.browser_sign_in_title, host))
            .setView(box)
            .setNegativeButton(R.string.browser_cancel, null)
            .setPositiveButton(R.string.browser_sign_in) { _, _ -> sent = true }
            .setOnDismissListener { if (sent) answer(name.text.toString(), password.text.toString()) else answer(null, null) }
            .show()
    }

    override fun fullscreen(view: View?, leave: () -> Unit) {
        val insets = WindowInsetsControllerCompat(window, root)
        if (view == null) {
            leaveFullscreen = null
            fullscreenBox.removeAllViews()
            fullscreenBox.visibility = View.GONE
            insets.show(WindowInsetsCompat.Type.systemBars())
        } else {
            leaveFullscreen = leave
            (view.parent as? ViewGroup)?.removeView(view)
            fullscreenBox.addView(view, MATCH, MATCH)
            fullscreenBox.visibility = View.VISIBLE
            insets.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            insets.hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun gone(tab: EngineTab) {
        val current = isCurrent(tab)
        root.post {
            browser.drop(tab)
            if (current) {
                message(getString(R.string.browser_page_gone), getString(R.string.browser_reload)) { browser.show(); render() }
                render()
            }
        }
    }
}
