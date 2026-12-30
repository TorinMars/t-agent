package local.tagent.android

import android.Manifest
import android.app.Activity
import android.annotation.SuppressLint
import android.content.ClipData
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
import android.provider.MediaStore
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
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
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.core.AppLanguage
import local.tagent.android.core.EdgeDrawer
import local.tagent.android.core.FilePick
import local.tagent.android.core.GestureRect
import local.tagent.android.core.HapticStyle
import local.tagent.android.core.NavigationDecision
import local.tagent.android.core.PageMessage
import local.tagent.android.core.PickTypes
import local.tagent.android.core.UrlPolicy
import local.tagent.android.core.Urls
import local.tagent.android.keyboard.voice.SoundFocus
import local.tagent.android.keyboard.voice.SoundHold
import java.io.File

/**
 * The one WebView of the app and everything around it: its settings, the navigation rule (the engine's own origin stays, other origins
 * open in the browser), the messages of the page (the bridge) and the floating ball's scripts, permissions for the microphone and camera, file choosers,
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

        /** The page asked for the native screen of an Android-only app (`tagentApp` `openApp:<id>`, core/AppDoors.kt); [id] is a well-formed registry id, possibly unknown to this version. */
        fun onOpenAppRequested(id: String)

        /** The page's shell is drawn (`tagentApp` `edge:ready`): the left edge drawer can be used. */
        fun onEdgeReady()

        /** The page told its language, the person's choice (`tagentApp` `lang:en` / `lang:zh`). */
        fun onPageLanguage(language: AppLanguage)

        /** Opens an http(s), mailto, tel or sms address outside the app. */
        fun openExternal(url: String)

        /** Asks for Android permissions; [done] gets the answer per permission. */
        fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit)

        /** Starts a file chooser; [done] gets the result code and data. */
        fun launchChooser(intent: Intent, done: (Int, Intent?) -> Unit)

        /** The page asks for the floating ball's picture by its id (`tagentShot`); [answer] sends the page its data address ("data:image/png;base64,..."). */
        fun onShotRequest(id: String, answer: (String) -> Unit)
    }

    private val main = Handler(Looper.getMainLooper())
    private var bridgeRule: String? = null
    private var openPick: Pick? = null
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
            // T-AgentSettings/1: this app has its own Settings with "Service settings" ("The settings tree" in docs/design/android-app-settings.md), so
            // the page's Settings button opens them (h5.js openSettings). T-AgentApps/1: the app understands `openApp:<id>` (core/AppDoors.kt), so the page's All apps and search
            // open the native screen of an Android-only app (h5.js openNativeApp); without it the page sends `settings` instead.
            userAgentString = userAgentString + " T-AgentAndroid/" + BuildConfig.VERSION_NAME + " T-AgentSettings/1 T-AgentApps/1"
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
        // The strip is placed by the height: again after a rotation, the keyboard or a split screen.
        view.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (edgeStrip && bottom - top != oldBottom - oldTop) view.post { if (view === webView) applyGestureArea() }
        }
        bridgeRule = null
        if (server.isNotEmpty()) registerBridge(Urls.originRule(server))
    }

    /** A web view whose process ended is replaced by a new one that loads the same page. */
    private fun rebuild() {
        val again = webView.url ?: lastLoaded
        container.removeView(webView)
        webView.destroy()
        speechBridge?.pageChanged()
        sound.give()
        gestureArea = null // the new page reports its handle again
        drawerReady = false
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
        drawerReady = false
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

    // ---- The page in the background ("The page in the background" in docs/design/android-app.md) ----

    // The timers are a process-wide switch of the WebView: a pause from any page stops every page, so a page in front resumes them
    // whoever paused them, and a destroyed page takes its pending pause with it.
    private val pauseTimersLater = Runnable {
        // Not while the page waits for a file the person is picking (or a photo being taken): its answer must run at once.
        if (openPick?.answered == false) return@Runnable
        webView.pauseTimers()
        PowerCounters.pagePaused()
    }

    /**
     * The app went to the background (or the screen went off): after [TIMERS_GRACE_MS] the page's JavaScript timers, layout and parsing are paused, so its
     * polls and clocks stop while nobody sees them. The grace is longer than the page's own 60 s after which it closes its terminal sockets and its streams
     * when hidden, so those run first. The notification connection is native and goes on.
     */
    fun wentToBackground() {
        speechBridge?.stop()
        sound.give() // the page takes it again if it still records when it is shown
        main.removeCallbacks(pauseTimersLater)
        main.postDelayed(pauseTimersLater, TIMERS_GRACE_MS)
    }

    /** The app is in front again: the timers run again before the page is shown (it then reconnects what it closed). */
    fun cameToFront() {
        main.removeCallbacks(pauseTimersLater)
        webView.resumeTimers()
    }

    fun destroy() {
        main.removeCallbacks(pauseTimersLater)
        // A page made later must not start with paused timers.
        webView.resumeTimers()
        openPick?.answer(null)
        openPick = null
        speechBridge?.destroy()
        speechBridge = null
        sound.give()
        container.removeView(webView)
        webView.destroy()
    }

    // ---- The bridge: the messages from the page ----

    private fun registerBridge(rule: String?) {
        if (rule == null || rule == bridgeRule) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        for (name in UrlPolicy.MESSAGE_NAMES) {
            try {
                WebViewCompat.removeWebMessageListener(webView, name)
            } catch (e: Exception) {
                // Not registered yet.
            }
            WebViewCompat.addWebMessageListener(webView, name, setOf(rule)) { _, message, sourceOrigin, isMainFrame, reply ->
                onPageMessage(name, message, sourceOrigin, isMainFrame, reply)
            }
        }
        bridgeRule = rule
    }

    /** Music pauses while the page records. */
    private val sound by lazy { SoundHold(SoundFocus(activity.applicationContext)) }

    /** The page's reading aloud with the phone's engine; made at the first question of the page (the engine itself later still). */
    private var speechBridge: SpeechBridge? = null
    private fun speech(): SpeechBridge = speechBridge ?: SpeechBridge(activity.applicationContext).also { speechBridge = it }

    private fun onPageMessage(name: String, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy) {
        val accepted = UrlPolicy.pageMessage(name, message.data, isMainFrame, sourceOrigin.toString(), server) ?: return
        when (accepted) {
            is PageMessage.Open -> host.openExternal(accepted.url)
            is PageMessage.Haptic -> haptic(accepted.style)
            PageMessage.HideKeyboard -> hideKeyboard()
            PageMessage.AppSettings -> host.onSettingsRequested()
            PageMessage.EdgeReady -> {
                drawerReady = true
                host.onEdgeReady()
            }
            is PageMessage.OpenApp -> host.onOpenAppRequested(accepted.id)
            is PageMessage.Language -> host.onPageLanguage(accepted.language)
            is PageMessage.GestureArea -> setGestureArea(accepted.rect)
            // The answer goes only to this listener of this page (the engine's origin, the main frame), never to another one.
            is PageMessage.Shot -> host.onShotRequest(accepted.id) { data -> reply.postMessage(data) }
            // The phone's own voice for the page (SpeechBridge); the events go back on this listener's reply.
            is PageMessage.Speech -> speech().onCommand(accepted.command, reply)
            is PageMessage.Microphone -> if (accepted.hold) sound.take() else sound.give()
        }
    }

    /**
     * Runs a fixed script of the app (core/AppSettings.kt `SERVICE_SETTINGS_SCRIPT`) in the page and hands its answer (JSON text) to [then]; only while the web view
     * shows the engine's own origin, else [then] gets null at once.
     */
    fun runAppScript(script: String, then: (String?) -> Unit) {
        val url = webView.url
        if (url == null || server.isEmpty() || !Urls.sameOrigin(url, server)) {
            then(null)
            return
        }
        webView.evaluateJavascript(script) { answer -> then(answer) }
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
        val scale = webView.resources.displayMetrics.density
        // The handle's box, then what is left of the left edge's budget for the drawer's strip (EdgeDrawer.strip).
        val strip = if (edgeStrip) EdgeDrawer.strip((webView.height / scale).toInt(), gestureArea) else null
        webView.systemGestureExclusionRects = listOfNotNull(gestureArea, strip).map { rect ->
            Rect(
                (rect.x * scale).toInt(),
                (rect.y * scale).toInt(),
                ((rect.x + rect.width) * scale).toInt() + 1,
                ((rect.y + rect.height) * scale).toInt() + 1,
            )
        }
    }

    // ---- The left edge drawer (docs/design/android-edge-drawer.md) ----

    /** The page's shell said it takes the drawer calls; false from the start of the next page load. */
    var drawerReady = false
        private set

    private var edgeStrip = false

    /** Asks the system for the left edge strip, or gives it back. */
    fun setEdgeStrip(on: Boolean) {
        if (on == edgeStrip) return
        edgeStrip = on
        applyGestureArea()
    }

    /** A point of the window (dp of the window's pixels) as CSS pixels of the page. */
    fun toPage(windowX: Float, windowY: Float): Pair<Int, Int> {
        val origin = IntArray(2)
        webView.getLocationInWindow(origin)
        val scale = webView.resources.displayMetrics.density
        return ((windowX - origin[0]) / scale).toInt() to ((windowY - origin[1]) / scale).toInt()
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
            drawerReady = false // the new page says so itself
            setEdgeStrip(false)
            speechBridge?.pageChanged() // a new page: what the old one was reading stops
            sound.give() // and it records nothing any more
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

    // ---- Choosing files ("Choosing files" in docs/design/android-app.md) ----

    /** The camera's file of the chooser that is open: the address the camera writes to, and the file. */
    private class CameraShot(val uri: Uri, val file: File)

    /** One open chooser: the page's callback, which is answered exactly once (a second answer is ignored). */
    private class Pick(private val callback: ValueCallback<Array<Uri>>) {
        var answered = false
            private set

        fun answer(uris: Array<Uri>?) {
            if (answered) return
            answered = true
            callback.onReceiveValue(uris)
        }
    }

    /** The camera permission was refused in this run of the app: the camera is left out of the next choosers instead of asking again each time. */
    private var cameraRefused = false

    /**
     * Opens the system's picker for the page's file input and answers the page exactly once. The intent is built here (not by
     * `FileChooserParams.createIntent`) so that several files, the accept list and the camera behave the same on every WebView version, and the
     * answer is read here (not by `FileChooserParams.parseResult`, which looks at the single `data` address only and drops a clip).
     */
    private fun showFileChooser(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) {
        openPick?.answer(null)
        val pick = Pick(callback)
        openPick = pick
        val failed = {
            pick.answer(null)
            Toast.makeText(activity, R.string.page_no_file_picker, Toast.LENGTH_LONG).show()
        }
        try {
            val types = FilePick.types(params.acceptTypes?.toList()) { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
            val launch = { shot: CameraShot? ->
                if (!pick.answered) {
                    try {
                        host.launchChooser(chooserIntent(params, types, shot)) { code, data -> pick.answer(readChoice(code, data, shot)) }
                    } catch (e: Exception) {
                        shot?.file?.delete()
                        failed()
                    }
                }
            }
            if (FilePick.offersCamera(types, params.isCaptureEnabled)) {
                withCameraPermission { allowed -> launch(if (allowed) newCameraShot() else null) }
            } else {
                launch(null)
            }
        } catch (e: Exception) {
            failed()
        }
    }

    /** Runs [then] with whether the camera may be used: the permission is asked for once per run of the app when it is missing. */
    private fun withCameraPermission(then: (Boolean) -> Unit) {
        val granted = { ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED }
        when {
            granted() -> then(true)
            cameraRefused -> then(false)
            else -> host.requestPermissions(arrayOf(Manifest.permission.CAMERA)) {
                val ok = granted()
                if (!ok) cameraRefused = true
                then(ok)
            }
        }
    }

    /** A new empty file in the cache for a photo, and its FileProvider address; null when the cache cannot be written. Older photos are removed. */
    private fun newCameraShot(): CameraShot? = try {
        val folder = File(activity.cacheDir, CAMERA_FOLDER).apply { mkdirs() }
        val limit = System.currentTimeMillis() - CAMERA_KEEP_MS
        folder.listFiles()?.filter { it.lastModified() < limit }?.forEach { it.delete() }
        val file = File.createTempFile("photo-", ".jpg", folder)
        CameraShot(FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file), file)
    } catch (e: Exception) {
        null
    }

    /** Files from a document picker or a gallery (GET_CONTENT), and with [shot] a camera among the apps of the chooser. */
    private fun chooserIntent(params: WebChromeClient.FileChooserParams, types: PickTypes, shot: CameraShot?): Intent {
        val get = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.type)
        if (types.mimeTypes.isNotEmpty()) get.putExtra(Intent.EXTRA_MIME_TYPES, types.mimeTypes.toTypedArray())
        if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) get.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        val chooser = Intent.createChooser(get, params.title?.takeIf { it.isNotBlank() } ?: activity.getString(R.string.page_choose_file))
        if (shot != null) {
            val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, shot.uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            camera.clipData = ClipData.newRawUri("", shot.uri)
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
        }
        return chooser
    }

    /** What the picker answered, as the page wants it: every address of the single and the clip, or the camera's photo; null for a cancel. */
    private fun readChoice(code: Int, data: Intent?, shot: CameraShot?): Array<Uri>? {
        val clip = data?.clipData
        val clipItems = if (clip == null) emptyList() else (0 until clip.itemCount).map { clip.getItemAt(it)?.uri?.toString() }
        val picked = FilePick.result(code == Activity.RESULT_OK, data?.data?.toString(), clipItems, shot?.uri?.toString(), shot != null && shot.file.length() > 0)
        // A photo that was not used (a gallery file was chosen, or the camera was closed) is not kept.
        if (shot != null && picked?.contains(shot.uri.toString()) != true) shot.file.delete()
        return picked?.map { Uri.parse(it) }?.toTypedArray()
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
            showFileChooser(callback, params)
            return true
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

    private companion object {
        /** The cache folder of the camera's photos (res/xml/file_paths.xml) and how long a photo stays there. */
        const val CAMERA_FOLDER = "camera"
        const val CAMERA_KEEP_MS = 24L * 60 * 60 * 1000

        /** How long the app is in the background before the page's timers pause: after the page's own 60 s (sockets and streams closed when hidden). */
        const val TIMERS_GRACE_MS = 90_000L
    }
}
