package local.tagent.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.core.GestureRect
import local.tagent.android.core.HapticStyle
import local.tagent.android.core.NavigationDecision
import local.tagent.android.core.PageMessage
import local.tagent.android.core.UrlPolicy
import local.tagent.android.core.Urls

/**
 * The one WebView of the app and everything around it: its settings, the navigation rule (the engine's own origin stays, other origins
 * open in the browser), the four messages of the page (the bridge), permissions for the microphone and camera, file choosers,
 * downloads and the JavaScript dialogs. The activity supplies what needs it (permission and file chooser launchers) through [Host].
 */
class WebPage(private val activity: AppCompatActivity, private val container: FrameLayout, private val host: Host) {

    interface Host {
        /** A page of the main frame finished loading (not an error page). */
        fun onPageFinished(url: String?)

        /** The main frame could not be loaded. */
        fun onMainFrameError()

        /** The page asked for the App settings (`tagentApp`). */
        fun onSettingsRequested()

        /** Opens an http(s), mailto, tel or sms address outside the app. */
        fun openExternal(url: String)

        /** Asks for Android permissions; [done] gets the answer per permission. */
        fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit)

        /** Starts a file chooser; [done] gets the result code and data. */
        fun launchChooser(intent: Intent, done: (Int, Intent?) -> Unit)
    }

    private val main = Handler(Looper.getMainLooper())
    private var bridgeRule: String? = null
    private var chooserCallback: ValueCallback<Array<Uri>>? = null
    private var failedMainFrame = false
    private var lastLoaded: String? = null

    /** The address of the engine the page comes from (scheme://host[:port][/prefix]); the origin of this address is the app's own. */
    var server: String = ""
        private set

    lateinit var webView: WebView
        private set

    val currentUrl: String? get() = webView.url
    val userAgent: String get() = webView.settings.userAgentString

    init {
        create()
    }

    // ---- Setup ----

    @SuppressLint("SetJavaScriptEnabled")
    private fun create() {
        val view = WebView(activity)
        view.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        view.setBackgroundColor(Color.parseColor("#121212"))
        view.overScrollMode = WebView.OVER_SCROLL_NEVER
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            userAgentString = userAgentString + " T-AgentAndroid/" + BuildConfig.VERSION_NAME
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(view, false)
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        view.setDownloadListener { url, agent, disposition, mime, _ -> download(url, agent, disposition, mime) }
        container.addView(view)
        webView = view
        bridgeRule = null
        if (server.isNotEmpty()) registerBridge(Urls.originRule(server))
    }

    /** A web view whose process ended is replaced by a new one that loads the same page. */
    private fun rebuild() {
        val again = webView.url ?: lastLoaded
        container.removeView(webView)
        webView.destroy()
        gestureArea = null // the new page reports its handle again
        create()
        again?.let { webView.loadUrl(it) }
    }

    // ---- Loading ----

    /** Sets the address of the engine in use and makes the bridge listen to its origin only. */
    fun setServer(base: String) {
        server = base
        registerBridge(Urls.originRule(base))
    }

    fun load(url: String) {
        failedMainFrame = false
        lastLoaded = url
        webView.loadUrl(url)
    }

    fun stopLoading() = webView.stopLoading()

    /** Empties the page (sign out, cancel). */
    fun blank() {
        setGestureArea(null)
        webView.stopLoading()
        webView.loadUrl("about:blank")
        webView.clearHistory()
        lastLoaded = null
    }

    /** Forgets everything the app's web view stored: login cookies, local storage, cache. */
    fun wipe(done: () -> Unit) {
        blank()
        WebStorage.getInstance().deleteAllData()
        webView.clearCache(true)
        webView.clearFormData()
        CookieManager.getInstance().removeAllCookies { done() }
        CookieManager.getInstance().flush()
    }

    fun canGoBack(): Boolean = webView.canGoBack()
    fun goBack() = webView.goBack()
    fun onPause() {
        CookieManager.getInstance().flush()
        webView.onPause()
    }

    fun onResume() = webView.onResume()

    fun destroy() {
        container.removeView(webView)
        webView.destroy()
    }

    // ---- The bridge: four messages from the page ----

    private fun registerBridge(rule: String?) {
        if (rule == null || rule == bridgeRule) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        for (name in UrlPolicy.MESSAGE_NAMES) {
            try {
                WebViewCompat.removeWebMessageListener(webView, name)
            } catch (e: Exception) {
                // Not registered yet.
            }
            WebViewCompat.addWebMessageListener(webView, name, setOf(rule)) { _, message, sourceOrigin, isMainFrame, _ ->
                onPageMessage(name, message, sourceOrigin, isMainFrame)
            }
        }
        bridgeRule = rule
    }

    private fun onPageMessage(name: String, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean) {
        val accepted = UrlPolicy.pageMessage(name, message.data, isMainFrame, sourceOrigin.toString(), server) ?: return
        when (accepted) {
            is PageMessage.Open -> host.openExternal(accepted.url)
            is PageMessage.Haptic -> haptic(accepted.style)
            PageMessage.HideKeyboard -> hideKeyboard()
            PageMessage.AppSettings -> host.onSettingsRequested()
            is PageMessage.GestureArea -> setGestureArea(accepted.rect)
        }
    }

    // ---- The mouse handle and the edge swipe ----

    /** Where the page's mouse handle is (CSS pixels of the web view), or null while it is hidden. */
    private var gestureArea: GestureRect? = null

    /**
     * The handle sits at the screen's edge, where Android's gesture navigation takes a slide inward as Back. The handle's place is excluded
     * from the system gestures (Android 10 and later; Android grants at most 200 dp of each edge), so the slide that pulls the mouse out, the
     * scroll and the long press stay the page's. See "The mouse handle in the Android app" in docs/design/android-app.md.
     */
    private fun setGestureArea(rect: GestureRect?) {
        if (rect == gestureArea) return
        gestureArea = rect
        applyGestureArea()
    }

    private fun applyGestureArea() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val rect = gestureArea
        val scale = webView.resources.displayMetrics.density
        webView.systemGestureExclusionRects = if (rect == null) emptyList() else listOf(
            Rect(
                (rect.x * scale).toInt(),
                (rect.y * scale).toInt(),
                ((rect.x + rect.width) * scale).toInt() + 1,
                ((rect.y + rect.height) * scale).toInt() + 1,
            ),
        )
    }

    /** Whether a point of the screen (a touch's raw coordinates) lies on the page's mouse handle. */
    fun onMouseHandle(rawX: Float, rawY: Float): Boolean {
        val rect = gestureArea ?: return false
        if (!webView.isShown) return false
        val origin = IntArray(2)
        webView.getLocationOnScreen(origin)
        val scale = webView.resources.displayMetrics.density
        return rect.contains((rawX - origin[0]) / scale, (rawY - origin[1]) / scale)
    }

    private fun haptic(style: HapticStyle) {
        when (style) {
            HapticStyle.LIGHT -> webView.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
            HapticStyle.MEDIUM -> webView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            HapticStyle.STRONG -> {
                if (!vibrate(30)) webView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            }
        }
    }

    private fun vibrate(milliseconds: Long): Boolean {
        val vibrator: Vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (activity.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            activity.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        if (!vibrator.hasVibrator()) return false
        vibrator.vibrate(VibrationEffect.createOneShot(milliseconds, VibrationEffect.DEFAULT_AMPLITUDE))
        return true
    }

    private fun hideKeyboard() {
        webView.clearFocus()
        val manager = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        manager.hideSoftInputFromWindow(webView.windowToken, 0)
    }

    // ---- Downloads ----

    private fun download(url: String, agent: String?, disposition: String?, mime: String?) {
        val scheme = Urls.schemeOf(url)
        if (scheme != "http" && scheme != "https") {
            Toast.makeText(activity, R.string.page_download_unsupported, Toast.LENGTH_LONG).show()
            return
        }
        if (!Urls.sameOrigin(url, server)) {
            host.openExternal(url)
            return
        }
        val start = {
            try {
                val name = Downloads.enqueuePage(activity, url, agent ?: userAgent, disposition, mime)
                Toast.makeText(activity, activity.getString(R.string.page_downloading, name), Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                Toast.makeText(activity, R.string.page_download_unsupported, Toast.LENGTH_LONG).show()
            }
        }
        if (Downloads.canWritePublic(activity)) {
            start()
        } else {
            host.requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE)) { result ->
                if (result[Manifest.permission.WRITE_EXTERNAL_STORAGE] == true) start()
            }
        }
    }

    // ---- Navigation ----

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            return when (UrlPolicy.navigationDecision(url, server, request.isForMainFrame, false)) {
                NavigationDecision.ALLOW -> false
                NavigationDecision.OPEN_EXTERNALLY -> {
                    host.openExternal(url)
                    true
                }
                NavigationDecision.CANCEL -> true
            }
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            failedMainFrame = false
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (failedMainFrame) return
            host.onPageFinished(url)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            // A load that was replaced by another one is not a failure.
            if (error.errorCode == ERROR_UNKNOWN && error.description?.toString()?.contains("ERR_ABORTED") == true) return
            failedMainFrame = true
            host.onMainFrameError()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // The page process was ended by the system (memory): bring the page back in a new web view.
            main.post { rebuild() }
            return true
        }
    }

    // ---- Windows, permissions, file choosers and dialogs ----

    private inner class Chrome : WebChromeClient() {
        /** target=_blank and window.open: a throw-away web view takes the address, which then opens in the browser. */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val catcher = WebView(activity)
            var handled = false
            val capture = { url: String? ->
                if (!handled && url != null && url != "about:blank") {
                    handled = true
                    if (UrlPolicy.navigationDecision(url, server, true, true) == NavigationDecision.OPEN_EXTERNALLY) host.openExternal(url)
                    main.post { catcher.destroy() }
                }
            }
            catcher.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    capture(request.url.toString())
                    return true
                }

                override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                    capture(url)
                    if (handled) view.stopLoading()
                }
            }
            // A window that never gets an address is dropped after a while.
            main.postDelayed({ if (!handled) { handled = true; catcher.destroy() } }, 15000)
            transport.webView = catcher
            resultMsg.sendToTarget()
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            main.post {
                if (!UrlPolicy.grantsMediaCapture(request.origin.toString(), server)) {
                    request.deny()
                    return@post
                }
                val wanted = request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }
                if (wanted.isEmpty()) {
                    request.deny()
                    return@post
                }
                fun androidPermission(resource: String) =
                    if (resource == PermissionRequest.RESOURCE_AUDIO_CAPTURE) Manifest.permission.RECORD_AUDIO else Manifest.permission.CAMERA
                val missing = wanted.map { androidPermission(it) }.filter { ContextCompat.checkSelfPermission(activity, it) != PackageManager.PERMISSION_GRANTED }
                val finish = {
                    val granted = wanted.filter { ContextCompat.checkSelfPermission(activity, androidPermission(it)) == PackageManager.PERMISSION_GRANTED }
                    if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
                }
                if (missing.isEmpty()) finish() else host.requestPermissions(missing.toTypedArray()) { finish() }
            }
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            chooserCallback?.onReceiveValue(null)
            chooserCallback = callback
            return try {
                host.launchChooser(params.createIntent()) { code, data ->
                    chooserCallback?.onReceiveValue(FileChooserParams.parseResult(code, data))
                    chooserCallback = null
                }
                true
            } catch (e: Exception) {
                chooserCallback?.onReceiveValue(null)
                chooserCallback = null
                true
            }
        }

        override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            MaterialAlertDialogBuilder(activity)
                .setTitle(titleFor(url))
                .setMessage(message)
                .setPositiveButton(R.string.page_dialog_ok) { _, _ -> result.confirm() }
                .setOnCancelListener { result.cancel() }
                .show()
            return true
        }

        override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            MaterialAlertDialogBuilder(activity)
                .setTitle(titleFor(url))
                .setMessage(message)
                .setNegativeButton(R.string.page_dialog_cancel) { _, _ -> result.cancel() }
                .setPositiveButton(R.string.page_dialog_ok) { _, _ -> result.confirm() }
                .setOnCancelListener { result.cancel() }
                .show()
            return true
        }

        override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
            val layout = TextInputLayout(activity)
            val field = TextInputEditText(layout.context)
            field.setText(defaultValue ?: "")
            field.setSingleLine(true)
            layout.addView(field)
            val pad = (24 * activity.resources.displayMetrics.density).toInt()
            layout.setPadding(pad, pad / 3, pad, 0)
            MaterialAlertDialogBuilder(activity)
                .setTitle(titleFor(url))
                .setMessage(message)
                .setView(layout)
                .setNegativeButton(R.string.page_dialog_cancel) { _, _ -> result.cancel() }
                .setPositiveButton(R.string.page_dialog_ok) { _, _ -> result.confirm(field.text?.toString() ?: "") }
                .setOnCancelListener { result.cancel() }
                .show()
            return true
        }

        private fun titleFor(url: String?): String? = url?.let { Urls.parse(it)?.host }
    }
}
