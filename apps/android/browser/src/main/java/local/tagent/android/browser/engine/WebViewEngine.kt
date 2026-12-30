package local.tagent.android.browser.engine

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.os.Message
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.HttpAuthHandler
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import local.tagent.android.browser.core.ABOUT_BLANK
import local.tagent.android.browser.core.SiteKind
import local.tagent.android.browser.core.isWebUrl
import local.tagent.android.browser.core.originOf

private const val PRIVATE_PREFIX = "private-"

private class PageView(context: Context) : WebView(context) {
    fun documentHeight() = computeVerticalScrollRange()
}

// Is the touched element, or one around it below the page itself, a scrolling box or one that handles touches alone?
private const val SCROLLS_INSIDE = """(function(fx,fy){var v=window.visualViewport,
x=v?v.offsetLeft+fx*v.width:fx*innerWidth,y=v?v.offsetTop+fy*v.height:fy*innerHeight,e=document.elementFromPoint(x,y);
for(;e&&e!==document.body&&e!==document.documentElement;e=e.parentElement){var s=getComputedStyle(e);
if(s.touchAction==='none'||/(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+1)return true}return false})"""

/** Android System WebView. A private tab lives in a profile of its own, which is emptied and later deleted. */
class WebViewEngine(private val context: Context) : Engine {
    override val privateSupported = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    private var privateName: String? = null
    private var privateCount = 0

    init {
        // A profile cannot be deleted once the process has used it, so the ones of earlier runs go here.
        if (privateSupported) {
            val profiles = ProfileStore.getInstance()
            profiles.allProfileNames.filter { it.startsWith(PRIVATE_PREFIX) }.forEach { runCatching { profiles.deleteProfile(it) } }
        }
    }

    private fun privateProfile(): Profile {
        val name = privateName ?: "$PRIVATE_PREFIX${System.currentTimeMillis()}-${++privateCount}".also { privateName = it }
        return ProfileStore.getInstance().getOrCreateProfile(name)
    }

    override fun newTab(private: Boolean, host: TabHost): EngineTab {
        check(!private || privateSupported) { "private tabs need WebView profiles" }
        val view = PageView(context)
        if (private) {
            privateProfile()
            WebViewCompat.setProfile(view, privateName!!)
        }
        return WebViewTab(view, private, host, cookieManager(private))
    }

    private fun cookieManager(private: Boolean): CookieManager = if (private) privateProfile().cookieManager else CookieManager.getInstance()

    override fun endPrivate() {
        val name = privateName ?: return
        val profile = ProfileStore.getInstance().getProfile(name) ?: return
        profile.cookieManager.removeAllCookies(null)
        profile.webStorage.deleteAllData()
        profile.geolocationPermissions.clearAll()
        privateName = null // the next private tab starts in a new, empty profile
    }

    override fun clearData(cookies: Boolean, cache: Boolean) {
        if (cookies) {
            CookieManager.getInstance().removeAllCookies(null)
            WebStorage.getInstance().deleteAllData()
            GeolocationPermissions.getInstance().clearAll()
        }
        if (cache) WebView(context).apply { clearCache(true); destroy() }
    }

    override fun cookies(url: String, private: Boolean): String? = cookieManager(private).getCookie(url)

    override fun addCookie(url: String, cookie: String, private: Boolean) = cookieManager(private).setCookie(url, cookie)
}

// WrongConstant: lint does not know WEB_AUTHENTICATION among the features of this androidx.webkit version.
@SuppressLint("SetJavaScriptEnabled", "WrongConstant")
private class WebViewTab(private val web: PageView, override val private: Boolean, private val host: TabHost, cookies: CookieManager) : EngineTab {
    override val view: View get() = web
    override var url = ABOUT_BLANK
        private set
    override var title = ""
        private set
    override var loading = false
        private set
    override val canGoBack get() = web.canGoBack()
    override val canGoForward get() = web.canGoForward()
    override val contentHeight get() = web.documentHeight()

    override fun scrollsInside(x: Float, y: Float, answer: (Boolean) -> Unit) {
        if (web.width == 0 || web.height == 0) return
        web.evaluateJavascript("$SCROLLS_INSIDE(${x / web.width},${y / web.height})") { answer(it == "true") }
    }
    private val phoneAgent: String = web.settings.userAgentString
    private var destroyed = false
    /** Where the main frame is going: a certificate problem is reported before the page starts. */
    private var heading: String? = null

    override var desktop = false
        set(value) {
            if (field == value) return
            field = value
            web.settings.userAgentString =
                if (value) phoneAgent.replace(Regex("\\(Linux; Android[^)]*\\)"), "(X11; Linux x86_64)").replace(" Mobile Safari", " Safari").replace(Regex(" Version/[\\d.]+"), "")
                else phoneAgent
            web.settings.useWideViewPort = true
            web.settings.loadWithOverviewMode = value
        }

    init {
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = true
        }
        // Passkeys of any website. They work only once the person's password manager accepts this browser.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(web.settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER)
        }
        cookies.setAcceptThirdPartyCookies(web, true) // as the desktop app; sign-in pages often need them
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { address, agent, disposition, mime, length -> host.download(this, address, agent, disposition, mime, length) }
        web.setOnScrollChangeListener { _, _, y, _, before -> host.scrolled(this, before, y) }
        web.setFindListener { current, total, done -> if (done) host.findResult(this, if (total == 0) 0 else current + 1, total) }
    }

    override fun load(url: String) {
        this.url = url
        heading = url
        web.loadUrl(url)
    }

    override fun reload() = web.reload()
    override fun stop() = web.stopLoading()
    override fun back() = web.goBack()
    override fun forward() = web.goForward()
    override fun find(text: String) = web.findAllAsync(text)
    override fun findNext(forward: Boolean) = web.findNext(forward)
    override fun clearFind() = web.clearMatches()
    override fun evaluate(script: String, result: (String) -> Unit) = web.evaluateJavascript(script) { result(it) }

    override fun setShown(shown: Boolean) {
        web.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        if (shown) web.onResume() else web.onPause()
    }

    override fun saveState(): Any? = Bundle().takeIf { web.saveState(it) != null }

    override fun restoreState(state: Any?): Boolean {
        val bundle = state as? Bundle ?: return false
        val list = web.restoreState(bundle) ?: return false
        url = list.currentItem?.url ?: return false
        title = list.currentItem?.title.orEmpty()
        return true
    }

    override fun destroy() {
        if (destroyed) return
        destroyed = true
        (web.parent as? android.view.ViewGroup)?.removeView(web)
        if (private) web.clearCache(true)
        web.destroy()
    }

    private fun update(address: String?) {
        if (address != null && (isWebUrl(address) || address == ABOUT_BLANK)) url = address
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val address = request.url.toString()
            if (isWebUrl(address) || address == ABOUT_BLANK) {
                if (request.isForMainFrame) heading = address
                return false
            }
            if (request.isForMainFrame) host.otherApp(this@WebViewTab, address, request.hasGesture())
            return true
        }

        override fun onPageStarted(view: WebView, address: String, favicon: Bitmap?) {
            loading = true
            update(address)
            title = ""
            host.pageStarted(this@WebViewTab, url)
            host.changed(this@WebViewTab)
        }

        override fun doUpdateVisitedHistory(view: WebView, address: String, isReload: Boolean) {
            update(address)
            if (isWebUrl(address) && !isReload) host.visited(this@WebViewTab, address)
            host.changed(this@WebViewTab)
        }

        override fun onPageFinished(view: WebView, address: String) {
            loading = false
            update(view.url)
            if (title.isEmpty()) title = view.title.orEmpty() // a page restored from history may not report its title again
            host.changed(this@WebViewTab)
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            // Only the page itself can be continued by the person; a part of a page with a bad certificate is left out.
            if (error.url != heading && error.url != url && error.url != view.url) return handler.cancel()
            host.certificateProblem(this@WebViewTab, error.url) { if (it) handler.proceed() else handler.cancel() }
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, realmHost: String, realm: String) {
            host.signIn(this@WebViewTab, realmHost) { name, password -> if (name == null || password == null) handler.cancel() else handler.proceed(name, password) }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            host.gone(this@WebViewTab)
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onProgressChanged(view: WebView, percent: Int) = host.progress(this@WebViewTab, percent)

        override fun onReceivedTitle(view: WebView, text: String?) {
            title = text.orEmpty()
            val address = view.url
            if (address != null && isWebUrl(address)) host.titled(this@WebViewTab, address, title)
            host.changed(this@WebViewTab)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, result: Message): Boolean {
            if (!isUserGesture) return false // a window the person did not ask for
            val tab = host.newTab(this@WebViewTab) as? WebViewTab ?: return false
            (result.obj as WebView.WebViewTransport).webView = tab.web
            result.sendToTarget()
            return true
        }

        override fun onCloseWindow(window: WebView) = host.close(this@WebViewTab)

        override fun onPermissionRequest(request: PermissionRequest) {
            val kinds = request.resources.map {
                when (it) {
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE -> SiteKind.CAMERA
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE -> SiteKind.MICROPHONE
                    else -> null
                }
            }
            val origin = originOf(request.origin.toString())
            if (origin == null || kinds.any { it == null }) return request.deny()
            host.sitePermission(this@WebViewTab, origin, kinds.filterNotNull()) { if (it) request.grant(request.resources) else request.deny() }
        }

        override fun onGeolocationPermissionsShowPrompt(address: String, callback: GeolocationPermissions.Callback) {
            val origin = originOf(address) ?: return callback.invoke(address, false, false)
            // Not retained: the app keeps the answer itself, so that Settings can show and remove it.
            host.sitePermission(this@WebViewTab, origin, listOf(SiteKind.LOCATION)) { callback.invoke(address, it, false) }
        }

        override fun onShowFileChooser(view: WebView, result: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
            host.chooseFile(params.createIntent().apply { if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, true) }, result)

        override fun onShowCustomView(shown: View, callback: CustomViewCallback) = host.fullscreen(shown) { callback.onCustomViewHidden() }

        override fun onHideCustomView() = host.fullscreen(null) {}
    }
}
