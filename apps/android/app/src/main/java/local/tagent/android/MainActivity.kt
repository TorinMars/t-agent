package local.tagent.android

import android.content.ActivityNotFoundException
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.core.ShotHandoff
import local.tagent.android.core.AddressRow
import local.tagent.android.core.AppDoors
import local.tagent.android.core.AppLanguage
import local.tagent.android.core.AppSettings
import local.tagent.android.core.AppUpdate
import local.tagent.android.core.BackChoice
import local.tagent.android.core.BackEdge
import local.tagent.android.core.BackGuard
import local.tagent.android.core.EdgeDrawer
import local.tagent.android.core.EngineStore
import local.tagent.android.core.LockPolicy
import local.tagent.android.core.NoticeTarget
import local.tagent.android.core.NotifyPolicy
import local.tagent.android.core.TargetDecision
import local.tagent.android.core.OfflineInfo
import local.tagent.android.core.OpenLink
import local.tagent.android.core.Pairing
import local.tagent.android.core.PairingLink
import local.tagent.android.core.PairingParse
import local.tagent.android.core.ProbeResult
import local.tagent.android.core.ProbeRound
import local.tagent.android.core.Reachability
import local.tagent.android.core.ReachabilityAction
import local.tagent.android.core.ReachabilityController
import local.tagent.android.core.ReachabilityState
import local.tagent.android.core.SavedEngine
import local.tagent.android.core.ScreenPart
import local.tagent.android.core.SettingsItem
import local.tagent.android.core.Urls
import kotlin.math.max

/**
 * The one screen of the app: the engine's page, or Connect, or Not reachable, under a lock cover when the lock is on. Scan and App settings
 * are activities of their own on top of it. The flows (pairing, failover, sign out) are here; the decisions are in the core package.
 */
class MainActivity : AppCompatActivity(), WebPage.Host {
    companion object {
        /** A tap on a notification: the page of the notice's target (EXTRA_NOTICE_TARGET), or just the app when there is none. */
        const val ACTION_OPEN_NOTICE = "local.tagent.android.OPEN_NOTICE"

        /** "Turn off" on the permanent notification: App settings. */
        const val ACTION_OPEN_SETTINGS = "local.tagent.android.OPEN_SETTINGS"

        /** A tap on the Bluetooth battery reminder: that screen of App settings. */
        const val ACTION_OPEN_BLUETOOTH_BATTERY = "local.tagent.android.OPEN_BLUETOOTH_BATTERY"

        /** "Open" on a call (the notification's answer button or the call screen): the same as a tap on a notice, and the ringing stops. */
        const val ACTION_ANSWER_CALL = "local.tagent.android.ANSWER_CALL"
        const val EXTRA_NOTICE_TARGET = "local.tagent.android.NOTICE_TARGET"
    }

    private lateinit var store: EngineStore
    private lateinit var page: WebPage
    private lateinit var content: FrameLayout
    private lateinit var connectView: View
    private lateinit var offlineView: View
    private lateinit var busyView: View
    private lateinit var lockView: View
    private lateinit var cancelSignIn: MaterialButton

    private var controller: ReachabilityController? = null
    private var round: ProbeRound? = null

    /** The engine whose sign-in page is loading; it is saved when the signed-in page has loaded. */
    private var signingIn: SavedEngine? = null
    private var lastPath = "/"

    private var backgroundedAtMs: Long? = null
    private var pausedAtMs: Long? = null
    private var authenticating = false
    private var authenticateWhenResumed = false
    private var deferredLink: String? = null

    /** A notification's tap that came while the lock cover was up: done once the person has unlocked. */
    private var deferredAction: (() -> Unit)? = null

    /** The page path of a tapped notification that waits for the engine's page to load (the app was not showing it yet). */
    private var pendingOpenPath: String? = null

    private lateinit var updater: Updater
    private val main = Handler(Looper.getMainLooper())
    /** Installs a ready update once the app has been in the background for a while (posted in onStop, removed in onStart). */
    private val installInBackground = Runnable { if (::updater.isInitialized) updater.install(byPerson = false) }
    /** The version whose "ready" message was shown in this run of the app. */
    private var offeredVersion: String? = null
    private val backGuard = BackGuard()
    /** The same rule for a touch that began in the system's left edge zone ("The left edge" in docs/design/android-edge-drawer.md). */
    private val edgeGuard = BackGuard()
    private var keyboardUp = false

    private var permissionCallback: ((Map<String, Boolean>) -> Unit)? = null
    private var chooserCallback: ((Int, Intent?) -> Unit)? = null

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        permissionCallback?.invoke(result)
        permissionCallback = null
    }
    private val chooserLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chooserCallback?.invoke(result.resultCode, result.data)
        chooserCallback = null
    }
    private val notificationPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }
    private val scanLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) result.data?.getStringExtra(ScanActivity.EXTRA_LINK)?.let { handleLinkText(it) }
    }
    private val settingsLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        when (result.resultCode) {
            SettingsActivity.RESULT_CONNECT_ANOTHER -> showConnect()
            SettingsActivity.RESULT_SIGNED_OUT -> signOut()
            SettingsActivity.RESULT_SERVICE_SETTINGS -> openServiceSettings()
        }
    }

    /**
     * "Service settings" of App settings: the page's own Settings. The page opens it in place when it shows the engine's page (AppSettings.SERVICE_SETTINGS_SCRIPT);
     * otherwise the app loads `/?settings=service`, at once or once the engine is reachable.
     */
    private fun openServiceSettings() {
        val showing = (controller?.state as? ReachabilityState.Showing) != null
        if (!showing) {
            openNotice(AppSettings.SERVICE_SETTINGS_PATH)
            return
        }
        page.runAppScript(AppSettings.SERVICE_SETTINGS_SCRIPT) { answer ->
            if (!AppSettings.serviceSettingsOpened(answer)) openNotice(AppSettings.SERVICE_SETTINGS_PATH)
        }
    }

    // ---- Life cycle ----

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        FloatBallHub.watch(application) // the floating ball's "Open T-Agent" needs to know which screen of the app is in front
        Edge.enable(this)
        setContentView(R.layout.activity_main)
        shownLocales = resources.configuration.locales.toLanguageTags()
        store = EngineStore(PrefsStore(this))
        content = findViewById(R.id.content)
        connectView = findViewById(R.id.connect_view)
        offlineView = findViewById(R.id.offline_view)
        busyView = findViewById(R.id.busy_view)
        lockView = findViewById(R.id.lock_view)
        cancelSignIn = findViewById(R.id.cancel_sign_in)
        ViewCompat.setAccessibilityHeading(offlineView.findViewById(R.id.offline_title), true)

        // The status bar, the navigation bar and the keyboard are padding of the container: the page sits above all of them.
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, max(bars.bottom, keyboard.bottom))
            val up = insets.isVisible(WindowInsetsCompat.Type.ime())
            if (up != keyboardUp) {
                keyboardUp = up
                syncEdge()
            }
            WindowInsetsCompat.CONSUMED
        }

        page = WebPage(this, findViewById(R.id.web_container), this)
        updater = Updater.get(this)
        updater.tidy()
        updater.listener = { offerUpdate() }
        setUpConnectView()
        setUpOfflineView()
        cancelSignIn.setOnClickListener { cancelSigningIn() }
        lockView.findViewById<View>(R.id.lock_unlock).setOnClickListener { authenticate() }
        onBackPressedDispatcher.addCallback(this, backCallback)

        if (LockPolicy.locksAtLaunch(store.lockEnabled)) showLock(authenticate = true)
        route()
        // The live connection of the notifications comes back with the app (after an update, a crash, or a phone that stopped it).
        NotificationService.sync(this)
        // The private network too, when it was up as the app's process ended (also with notifications off).
        MeshRestorer.restore(this, local.tagent.android.core.MeshRestore.Reason.APP)
        // Remote ADB comes back the same way when its switch is still on (and has not run past its auto-off time).
        AdbForwardService.sync(this)
        if (savedInstanceState == null) handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        main.removeCallbacks(installInBackground)
        updater.pageShown(true)
        page.cameToFront()
        // Music that was on when the process ended plays again ("Coming back after a restart" in docs/design/android-music.md).
        MusicResume.check(this)
        val away = backgroundedAtMs
        if (away != null) {
            if (LockPolicy.locksOnReturn(store.lockEnabled, away, System.currentTimeMillis())) {
                if (lockView.visibility != View.VISIBLE) showLock(authenticate = true) else authenticateWhenResumed = true
            } else if (lockView.visibility == View.VISIBLE && !authenticating) {
                removeLock()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        page.onResume()
        syncBall()
        val paused = pausedAtMs
        pausedAtMs = null
        val current = controller
        if (current != null) {
            val away = if (paused != null) System.currentTimeMillis() - paused else 0L
            if (current.state is ReachabilityState.Offline || Reachability.shouldRecheckAfter(away)) current.becameActive()
        }
        if (authenticateWhenResumed && lockView.visibility == View.VISIBLE) {
            authenticateWhenResumed = false
            authenticate()
        }
        checkForUpdate()
        offerUpdate()
    }

    override fun onPause() {
        resumed = false
        syncBall()
        pausedAtMs = System.currentTimeMillis()
        page.onPause()
        super.onPause()
    }

    override fun onStop() {
        backgroundedAtMs = System.currentTimeMillis()
        updater.pageShown(false)
        // Nothing in the page runs for nobody: its timers pause after a grace, and the Not reachable view stops rechecking ("The page in the background").
        page.wentToBackground()
        controller?.wentAway()
        if (updater.ready != null && updater.autoInstall) main.postDelayed(installInBackground, AppUpdate.INSTALL_DELAY_MS)
        // Cover the page when the app goes to the background, so the app switcher does not show it.
        if (store.lockEnabled && lockView.visibility != View.VISIBLE) showLock(authenticate = false)
        super.onStop()
    }

    override fun onDestroy() {
        FloatBallHub.pageInFront(false)
        updater.listener = null
        controller?.stop()
        round?.cancel()
        // Also when the activity is only recreated: the old page's pending timer pause would stop the new page ("The page in the background").
        page.destroy()
        super.onDestroy()
    }

    // ---- Screens ----

    private enum class Screen { PAGE, CONNECT, OFFLINE, BUSY }

    private fun show(screen: Screen) {
        shownScreen = screen
        connectView.visibility = if (screen == Screen.CONNECT) View.VISIBLE else View.GONE
        offlineView.visibility = if (screen == Screen.OFFLINE) View.VISIBLE else View.GONE
        busyView.visibility = if (screen == Screen.BUSY) View.VISIBLE else View.GONE
        cancelSignIn.visibility = if (screen == Screen.PAGE && signingIn != null) View.VISIBLE else View.GONE
        page.webView.importantForAccessibility =
            if (screen == Screen.PAGE) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        if (screen != Screen.PAGE) hideKeyboard()
        syncBall()
    }

    // ---- The floating ball's "Send to T-Agent" ("Send to T-Agent" in docs/design/android-floating-ball.md) ----

    private var resumed = false
    private var shownScreen = Screen.PAGE

    /** The page may take the ball's picture (`tagentShot`) only while the engine's page is in front: no lock cover, no other screen. */
    private fun syncBall() {
        if (!::page.isInitialized) return
        syncEdge()
        FloatBallHub.pageInFront(resumed && shownScreen == Screen.PAGE && signingIn == null && lockView.visibility != View.VISIBLE)
    }

    /** The page asks for the picture by its id: read from the gallery (at most ShotHandoff.MAX_BYTES) off the main thread and answered as a data address. */
    override fun onShotRequest(id: String, answer: (String) -> Unit) {
        val uri = FloatBallHub.takeShot(id) ?: return
        Thread {
            val data = try {
                contentResolver.openInputStream(android.net.Uri.parse(uri))?.use { input ->
                    val bytes = input.readBytes()
                    if (bytes.size > ShotHandoff.MAX_BYTES) null else "data:image/png;base64," + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
                }
            } catch (e: Exception) {
                null
            }
            main.post { if (data != null) answer(data) else Toast.makeText(this, R.string.ball_shot_failed, Toast.LENGTH_SHORT).show() }
        }.start()
    }

    private fun showBusy(text: String) {
        busyView.findViewById<TextView>(R.id.busy_text).text = text
        show(Screen.BUSY)
    }

    private fun hideKeyboard() {
        val manager = getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
        manager.hideSoftInputFromWindow(content.windowToken, 0)
    }

    /** The saved engine's page, or the Connect screen when there is none. */
    private fun route() {
        val engine = store.engine
        if (engine == null) showConnect() else startEngine(engine)
    }

    private fun showConnect() {
        controller?.stop()
        controller = null
        round?.cancel()
        signingIn = null
        val field = connectView.findViewById<TextInputEditText>(R.id.connect_field)
        field.setText("")
        connectView.findViewById<TextInputLayout>(R.id.connect_field_layout).error = null
        // Connecting to another engine can be cancelled when an engine is saved already.
        connectView.findViewById<View>(R.id.connect_cancel).visibility = if (store.engine != null) View.VISIBLE else View.GONE
        show(Screen.CONNECT)
    }

    /** An error where the person is looking: on the Connect screen when it is up, else in a dialog. */
    private fun report(message: String) {
        if (connectView.visibility == View.VISIBLE) {
            connectView.findViewById<TextInputLayout>(R.id.connect_field_layout).error = message
        } else {
            MaterialAlertDialogBuilder(this).setTitle(R.string.cannot_connect).setMessage(message).setPositiveButton(R.string.ok, null).show()
        }
    }

    // ---- Connect ----

    private fun setUpConnectView() {
        val field = connectView.findViewById<TextInputEditText>(R.id.connect_field)
        val layout = connectView.findViewById<TextInputLayout>(R.id.connect_field_layout)
        connectView.findViewById<View>(R.id.connect_scan_button).setOnClickListener {
            scanLauncher.launch(Intent(this, ScanActivity::class.java))
        }
        val connect = {
            layout.error = null
            connectTyped(field.text?.toString() ?: "")
        }
        connectView.findViewById<View>(R.id.connect_button).setOnClickListener { connect() }
        field.setOnEditorActionListener { _, _, _ ->
            connect()
            true
        }
        connectView.findViewById<View>(R.id.connect_cancel).setOnClickListener { route() }
    }

    private fun connectTyped(text: String) {
        val layout = connectView.findViewById<TextInputLayout>(R.id.connect_field_layout)
        if (text.trim().lowercase().startsWith("t-agent:")) {
            handleLinkText(text)
            return
        }
        val address = Urls.manualAddress(text)
        if (address == null) {
            layout.error = getString(R.string.connect_error_address)
            return
        }
        showBusy(getString(R.string.connect_checking))
        round?.cancel()
        val next = ProbeRound(listOf(address)) { winner, _ ->
            round = null
            if (winner == null) {
                show(Screen.CONNECT)
                layout.error = getString(R.string.connect_error_no_answer, address)
                return@ProbeRound
            }
            val root = Urls.serverPageUrl(address, "/") ?: return@ProbeRound
            startSignIn(SavedEngine.manual(address), address, root)
        }
        round = next
        next.start(Live.healthCheck)
    }

    // ---- Links and pairing ----

    private fun handleIntent(intent: Intent?) {
        when (intent?.action) {
            ACTION_OPEN_NOTICE, ACTION_OPEN_SETTINGS, ACTION_OPEN_BLUETOOTH_BATTERY, ACTION_ANSWER_CALL -> {
                val action = intent.action
                if (action == ACTION_ANSWER_CALL) CallRinger.dismiss(this)
                val target = intent.getStringExtra(EXTRA_NOTICE_TARGET)
                // A notification is used once: a recreated activity must not open it again.
                intent.action = null
                intent.removeExtra(EXTRA_NOTICE_TARGET)
                // "Turn off" of the permanent notification opens App settings › Notifications.
                val run = {
                    when (action) {
                        ACTION_OPEN_SETTINGS -> openAppSettings(SettingsItem.NOTIFICATIONS)
                        ACTION_OPEN_BLUETOOTH_BATTERY -> openAppSettings(SettingsItem.BLUETOOTH_BATTERY, direct = true)
                        else -> openNotice(target)
                    }
                }
                if (lockView.visibility == View.VISIBLE) deferredAction = run else run()
                return
            }
        }
        val data = intent?.data ?: return
        if (intent.action != Intent.ACTION_VIEW || !"t-agent".equals(data.scheme, ignoreCase = true)) return
        // The link is used once: a recreated activity must not use it again.
        intent.data = null
        val text = data.toString()
        if (OpenLink.HOST.equals(data.host, ignoreCase = true)) {
            // An app-first link (the engine's /open page): only its page path counts, loaded on the engine the app is signed in to, as a tap on a notice is. A link
            // that is not a page path of the engine is ignored; with no engine signed in yet the app just stays where it is (the connect screen).
            val path = OpenLink.pathOf(text) ?: return
            val run = { openNotice(path) }
            if (lockView.visibility == View.VISIBLE) deferredAction = run else run()
            return
        }
        if (lockView.visibility == View.VISIBLE) {
            deferredLink = text
            return
        }
        scanLauncher.launch(Intent(this, ScanActivity::class.java).putExtra(ScanActivity.EXTRA_LINK, text))
    }

    /**
     * What a tap on a notice opens (core: [NoticeTarget]): a page path or an address of the engine loads in the web view, another origin opens in the
     * browser, anything else just brings the app to the front. When the engine's page is not on screen yet, the path waits for it.
     */
    private fun openNotice(target: String?) {
        val engine = store.engine ?: return
        when (val decision = NoticeTarget.decide(target, engine.urls)) {
            is TargetDecision.WebView -> {
                val base = (controller?.state as? ReachabilityState.Showing)?.url
                val url = base?.let { Urls.serverPageUrl(it, decision.path) }
                if (url != null && signingIn == null) {
                    page.load(url)
                    show(Screen.PAGE)
                } else {
                    pendingOpenPath = decision.path
                }
            }
            is TargetDecision.Browser -> openExternal(decision.url)
            TargetDecision.Ignore -> Unit
        }
    }

    private fun handleLinkText(text: String) {
        when (val parsed = Pairing.parse(text)) {
            is PairingParse.Failure -> report(Words.pairing(this, parsed.reason))
            is PairingParse.Success -> begin(parsed.link)
        }
    }

    private fun begin(link: PairingLink) {
        if (link.isExpired(System.currentTimeMillis())) {
            report(getString(R.string.pair_expired))
            return
        }
        showBusy(getString(R.string.connect_connecting_to, link.name))
        round?.cancel()
        // The first address of the link that answers; the one-time code goes to that address only.
        val next = ProbeRound(link.urls) { winner, _ ->
            round = null
            if (winner == null) {
                show(if (store.engine == null) Screen.CONNECT else Screen.PAGE)
                report(getString(R.string.connect_error_pair_no_answer, link.name))
                return@ProbeRound
            }
            // A code that ran out while the addresses were tried does not go to the server.
            if (link.isExpired(System.currentTimeMillis())) {
                show(if (store.engine == null) Screen.CONNECT else Screen.PAGE)
                report(getString(R.string.pair_expired))
                return@ProbeRound
            }
            startSignIn(SavedEngine.fromLink(link), link.urls[winner], Pairing.loadUrl(link.urls[winner], link))
        }
        round = next
        next.start(Live.healthCheck)
    }

    /** Loads a sign-in page; the saved engine (if any) stays until the signed-in page has loaded. */
    private fun startSignIn(engine: SavedEngine, base: String, url: String) {
        controller?.stop()
        controller = null
        signingIn = engine
        page.setServer(base)
        page.load(url)
        show(Screen.PAGE)
    }

    private fun cancelSigningIn() {
        signingIn = null
        page.blank()
        route()
    }

    // ---- The page (WebPage.Host) ----

    override fun onPageFinished(url: String?) {
        controller?.loadFinished()
        val server = page.server
        if (url == null || server.isEmpty() || url.startsWith("about:")) return
        val pending = signingIn
        if (pending == null) {
            Urls.pagePath(url, server)?.let { if (!it.contains("/app-pair")) lastPath = it }
            checkForUpdate()
            // The person signed in again after the notifications stopped for a missing login: try the connection again.
            if (store.notifyNeedsSignIn && Urls.isSignedInPage(url, server)) {
                store.notifyNeedsSignIn = false
                NotificationService.sync(this)
            }
            return
        }
        if (!Urls.isSignedInPage(url, server)) return
        // The sign-in worked: from here the engine is the one the app keeps.
        signingIn = null
        syncBall()
        store.save(pending)
        // A new sign-in starts the notifications of this engine from the present, and asks once for the permission (Android 13 and later).
        store.notifySeq = null
        store.notifyBase = null
        store.notifyNeedsSignIn = false
        Notifier(this).clearSignInAgain()
        NotificationService.sync(this)
        askForNotifications()
        cancelSignIn.visibility = View.GONE
        lastPath = "/"
        startWatching(pending, server)
    }

    override fun onMainFrameError() {
        if (signingIn != null) {
            signingIn = null
            page.blank()
            route()
            report(getString(R.string.sign_in_failed))
        } else {
            controller?.loadFailed()
        }
    }

    override fun onSettingsRequested() = openAppSettings(null)

    override fun onEdgeReady() = syncEdge()

    /**
     * The page's All apps, search or Manage apps opens an Android-only app (`openApp:<id>`): its native screen opens at once, and Back returns to the page. An id this
     * version does not know (an app of a later version) is ignored and logged.
     */
    override fun onOpenAppRequested(id: String) {
        val item = AppDoors.screenOf(id)
        if (item == null) {
            Log.w("TAgent", "The page asked to open an unknown app: $id")
            return
        }
        openAppSettings(item, direct = true, part = AppDoors.partOf(id))
    }

    /** The page's language, the person's choice: the app's own language follows it ("The Android app" in docs/design/interface-language.md). */
    override fun onPageLanguage(language: AppLanguage) = AppLocale.learn(this, language)

    // The activity handles a change of the locale itself (the page must not reload): its own views get their words again.
    private var shownLocales: String? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val locales = newConfig.locales.toLanguageTags()
        if (shownLocales != null && locales != shownLocales) relabel()
        shownLocales = locales
    }

    /** The words of the Connect, Not reachable and lock views, read again in the language now. */
    private fun relabel() {
        for ((id, text) in listOf(
            R.id.connect_title to R.string.connect_title, R.id.connect_intro to R.string.connect_intro, R.id.connect_scan_button to R.string.connect_scan,
            R.id.connect_hint to R.string.connect_hint, R.id.connect_button to R.string.connect_button, R.id.connect_cancel to R.string.cancel,
            R.id.offline_settings to R.string.offline_settings, R.id.lock_title to R.string.lock_title, R.id.lock_unlock to R.string.lock_unlock,
            R.id.cancel_sign_in to R.string.cancel,
        )) findViewById<TextView>(id)?.setText(text)
        connectView.findViewById<TextInputLayout>(R.id.connect_field_layout).hint = getString(R.string.connect_field_hint)
        offlineInfo?.let { configureOffline(it) } ?: offlineView.findViewById<TextView>(R.id.offline_try_again).setText(R.string.offline_try_again)
    }

    /** App settings (its first level), and on top of it the screen of [item] when one is given, at its [part] when one is given. */
    private fun openAppSettings(item: SettingsItem?, direct: Boolean = false, part: ScreenPart? = null) {
        if (lockView.visibility == View.VISIBLE) return
        val engine = controller?.target ?: store.engine
        val connected = (controller?.state as? ReachabilityState.Showing)?.url
        settingsLauncher.launch(
            Intent(this, SettingsActivity::class.java)
                .putExtra(SettingsActivity.EXTRA_ENGINE, engine?.let { SavedEngine.encode(it) })
                .putExtra(SettingsActivity.EXTRA_CONNECTED, connected)
                .putExtra(SettingsActivity.EXTRA_OPEN, item?.name)
                .putExtra(SettingsActivity.EXTRA_DIRECT, direct)
                .putExtra(SettingsActivity.EXTRA_PART, part?.name),
        )
    }

    override fun openExternal(url: String) {
        val scheme = Urls.schemeOf(url)
        if (scheme !in setOf("http", "https", "mailto", "tel", "sms")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    override fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit) {
        permissionCallback = done
        permissionLauncher.launch(permissions)
    }

    override fun launchChooser(intent: Intent, done: (Int, Intent?) -> Unit) {
        chooserCallback = done
        chooserLauncher.launch(intent)
    }

    // ---- Reachability ----

    private fun makeController(engine: SavedEngine): ReachabilityController {
        controller?.stop()
        val made = ReachabilityController(engine, Live.healthCheck, Live.scheduler, { System.currentTimeMillis() }) { action -> handle(action) }
        controller = made
        return made
    }

    private fun startEngine(engine: SavedEngine) {
        showBusy(getString(R.string.connect_connecting_to, engine.name))
        makeController(engine).start()
    }

    /** After a sign-in the page is on screen already: watch its address from now on. */
    private fun startWatching(engine: SavedEngine, base: String) {
        makeController(engine).assumeShowing(base)
    }

    private fun handle(action: ReachabilityAction) {
        when (action) {
            is ReachabilityAction.Load -> {
                val old = page.server
                val keep = pendingOpenPath ?: Urls.pagePath(page.currentUrl, old) ?: lastPath
                pendingOpenPath = null
                page.setServer(action.url)
                page.load(Urls.serverPageUrl(action.url, keep) ?: Urls.serverPageUrl(action.url, "/") ?: action.url)
                show(Screen.PAGE)
            }
            is ReachabilityAction.ShowOffline -> {
                configureOffline(action.info)
                show(Screen.OFFLINE)
            }
            is ReachabilityAction.UpdateOffline -> configureOffline(action.info)
        }
    }

    private fun setUpOfflineView() {
        offlineView.findViewById<View>(R.id.offline_try_again).setOnClickListener { controller?.retry() }
        offlineView.findViewById<View>(R.id.offline_settings).setOnClickListener { onSettingsRequested() }
    }

    private var offlineInfo: OfflineInfo? = null

    private fun configureOffline(info: OfflineInfo) {
        offlineInfo = info
        offlineView.findViewById<TextView>(R.id.offline_title).text = getString(R.string.offline_title, info.engineName)
        val rows = offlineView.findViewById<LinearLayout>(R.id.offline_rows)
        rows.removeAllViews()
        for (row in info.rows) rows.addView(addressRow(row))
        // The app knows one engine, the main engine: no other engine is offered while it is down; the app keeps trying its addresses.
        val tryAgain = offlineView.findViewById<MaterialButton>(R.id.offline_try_again)
        tryAgain.isEnabled = !info.checking
        tryAgain.setText(if (info.checking) R.string.offline_checking else R.string.offline_try_again)
        offlineView.findViewById<TextView>(R.id.offline_recheck).text = getString(R.string.offline_recheck, info.engineName)
    }

    private fun addressRow(row: AddressRow): View {
        val line = LinearLayout(this)
        line.orientation = LinearLayout.VERTICAL
        line.setPadding(0, dp(8), 0, dp(8))
        val address = TextView(this)
        address.setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body1)
        address.text = row.url
        val result = TextView(this)
        result.setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Caption)
        result.setTextColor(getColor(R.color.on_surface_medium))
        result.text = when (val value = row.result) {
            is ProbeResult.Answered -> getString(R.string.row_http, value.status)
            ProbeResult.NoAnswer -> getString(R.string.row_no_answer)
            ProbeResult.TimedOut -> getString(R.string.row_timed_out)
        }
        line.addView(address)
        line.addView(result)
        return line
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    // ---- Settings results ----

    private fun signOut() {
        showBusy(getString(R.string.signing_out))
        controller?.stop()
        controller = null
        signingIn = null
        store.wipe()
        BrowserSyncProvider.forget(this)
        NotificationService.sync(this)
        Notifier(this).clearAll()
        CallRinger.dismiss(this)
        page.wipe {
            lastPath = "/"
            showConnect()
        }
    }

    // ---- Lock ----

    private fun showLock(authenticate: Boolean) {
        lockView.visibility = View.VISIBLE
        syncBall()
        hideKeyboard()
        lockView.findViewById<View>(R.id.lock_unlock).visibility = if (authenticate) View.INVISIBLE else View.VISIBLE
        if (authenticate) authenticateWhenResumed = true
    }

    private fun removeLock() {
        lockView.visibility = View.GONE
        syncBall()
        authenticateWhenResumed = false
        deferredLink?.let {
            deferredLink = null
            scanLauncher.launch(Intent(this, ScanActivity::class.java).putExtra(ScanActivity.EXTRA_LINK, it))
        }
        deferredAction?.let {
            deferredAction = null
            it()
        }
    }

    private fun authenticate() {
        if (authenticating || lockView.visibility != View.VISIBLE) return
        authenticating = true
        lockView.findViewById<View>(R.id.lock_unlock).visibility = View.INVISIBLE
        AppLock.authenticate(this, getString(R.string.lock_prompt_title), getString(R.string.lock_prompt_subtitle)) { result ->
            authenticating = false
            when (result) {
                // With nothing to check with (the phone has no screen lock any more) there is nothing to guard either.
                AppLock.Result.SUCCESS, AppLock.Result.UNAVAILABLE -> removeLock()
                AppLock.Result.FAILED -> lockView.findViewById<View>(R.id.lock_unlock).visibility = View.VISIBLE
            }
        }
    }

    // ---- Notifications ("Notifications" in docs/design/android-app.md) ----

    /** Once, after the first sign-in: a MaterialAlertDialog says why, then Android asks for the permission (Android 13 and later). */
    private fun askForNotifications() {
        val granted = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!store.notificationsEnabled || !NotifyPolicy.shouldAskPermission(Build.VERSION.SDK_INT, granted, store.notifyPermissionAsked)) return
        store.notifyPermissionAsked = true
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.notify_permission_title)
            .setMessage(R.string.notify_permission_message)
            .setNegativeButton(R.string.notify_permission_later, null)
            .setPositiveButton(R.string.notify_permission_allow) { _, _ ->
                if (Build.VERSION.SDK_INT >= 33) notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            .show()
    }

    // ---- Updates ("Updates" in docs/design/android-app.md) ----

    /** Asks the engine the page comes from for a newer app (Updater keeps to once every 30 minutes). */
    private fun checkForUpdate() {
        val base = (controller?.state as? ReachabilityState.Showing)?.url ?: return
        if (signingIn == null) {
            updater.check(base)
            SkipRulesSync.fetch(this, base) // the rules of the skipping of ads (kept as a copy on the phone), at most every 30 minutes
        }
    }

    /** Once per version and run of the app: a message that the update is ready, with Install. */
    private fun offerUpdate() {
        val version = updater.ready ?: return
        val person = updater.waitsForPerson
        // Offered again when the switch "Install updates automatically" changed since (the text differs).
        val offered = if (person) "$version!" else version
        if (offered == offeredVersion || lockView.visibility == View.VISIBLE || content.visibility != View.VISIBLE) return
        offeredVersion = offered
        Snackbar.make(content, getString(if (person) R.string.update_ready_person else R.string.update_ready_later, version), 10_000)
            .setAction(if (person) R.string.update_install else R.string.update_install_now) { updater.install(byPerson = true) }
            .show()
    }

    // ---- Back ----

    // Every touch is seen here first: one that begins on the page's mouse handle keeps Back from acting (BackGuard), for phones whose own
    // gestures ignore the handle's exclusion from the edge swipe.
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (::page.isInitialized) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    val onHandle = page.onMouseHandle(event.rawX, event.rawY)
                    backGuard.touchDown(onHandle)
                    edgeGuard.touchDown(!onHandle && EdgeDrawer.atLeftEdge(event.x, leftGestureInset(), resources.displayMetrics.density))
                }
                MotionEvent.ACTION_UP -> {
                    backGuard.touchUp(SystemClock.uptimeMillis())
                    edgeGuard.touchUp(SystemClock.uptimeMillis())
                }
                MotionEvent.ACTION_CANCEL -> {
                    backGuard.touchCancel(SystemClock.uptimeMillis())
                    edgeGuard.touchCancel(SystemClock.uptimeMillis())
                }
            }
        }
        return super.dispatchTouchEvent(event)
    }

    private fun leftGestureInset(): Int = ViewCompat.getRootWindowInsets(window.decorView)?.getInsets(WindowInsetsCompat.Type.systemGestures())?.left ?: 0

    // ---- The left edge drawer (docs/design/android-edge-drawer.md) ----

    /** The switch is on and the engine's page is what the person sees, with its shell drawn: anywhere else Back is as always. */
    private fun edgeActive(): Boolean = ::page.isInitialized && ::store.isInitialized && store.edgeDrawer && page.drawerReady &&
        shownScreen == Screen.PAGE && signingIn == null && lockView.visibility != View.VISIBLE

    /** Gives the system the strip to leave to the page, and the page the start of its own strip and whether the keyboard is up. */
    private fun syncEdge() {
        if (!::page.isInitialized) return
        page.setEdgeStrip(edgeActive())
        if (page.drawerReady) page.runAppScript(EdgeDrawer.stateScript(store.edgeDrawer, keyboardUp)) { }
    }

    private fun drive(step: EdgeDrawer.Step, event: BackEventCompat? = null) {
        val (x, y) = event?.let { page.toPage(it.touchX, it.touchY) } ?: (0 to 0)
        page.runAppScript(EdgeDrawer.driveScript(step, x, y, event?.progress ?: 0f)) { }
    }

    /**
     * Android 14 and later say which edge a Back gesture started at and follow it (`android:enableOnBackInvokedCallback` of this activity): one that started
     * at the left edge drives the page's drawer and is never a Back. A Back without an edge (older systems, some makers' gestures, the navigation bar's
     * button, a key) is decided by where the last touch began.
     */
    private val backCallback = object : OnBackPressedCallback(true) {
        private var edge = BackEdge.NONE
        private var driving = false

        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            val said = when (backEvent.swipeEdge) {
                BackEventCompat.EDGE_LEFT -> BackEdge.LEFT
                BackEventCompat.EDGE_RIGHT -> BackEdge.RIGHT
                else -> BackEdge.NONE
            }
            edge = EdgeDrawer.edgeOf(said, backEvent.touchX, backEvent.touchY)
            driving = edge == BackEdge.LEFT && edgeActive() && !backGuard.blocks(SystemClock.uptimeMillis())
            if (driving) drive(EdgeDrawer.Step.START, backEvent)
        }

        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (driving) drive(EdgeDrawer.Step.MOVE, backEvent)
        }

        override fun handleOnBackCancelled() {
            if (driving) drive(EdgeDrawer.Step.CANCEL)
            edge = BackEdge.NONE
            driving = false
            edgeGuard.touchDown(false) // the gesture was given up: the next Back is its own
        }

        override fun handleOnBackPressed() {
            val from = edge
            val driven = driving
            edge = BackEdge.NONE
            driving = false
            if (driven) {
                edgeGuard.touchDown(false)
                drive(EdgeDrawer.Step.COMMIT)
                return
            }
            val now = SystemClock.uptimeMillis()
            if (backGuard.blocks(now)) return
            val choice = EdgeDrawer.choose(edgeActive(), from, edgeGuard.blocks(now))
            edgeGuard.touchDown(false)
            if (choice == BackChoice.DRAWER) drive(EdgeDrawer.Step.OPEN) else onBack()
        }
    }

    /**
     * The app's Back. With the left edge feature on, the page is asked first to close its top layer itself: a drawer the app opened has no touch of the person
     * on the page behind it, and the web view's Back would skip its history entry and leave the app ("The right edge" in docs/design/android-edge-drawer.md).
     */
    private fun onBack() {
        if (edgeActive()) page.runAppScript(EdgeDrawer.PAGE_BACK_SCRIPT) { answer -> if (answer != "true") leave() } else leave()
    }

    private fun leave() {
        when {
            lockView.visibility == View.VISIBLE -> moveTaskToBack(true)
            signingIn != null -> cancelSigningIn()
            connectView.visibility == View.VISIBLE && store.engine != null -> route()
            connectView.visibility == View.VISIBLE || offlineView.visibility == View.VISIBLE || busyView.visibility == View.VISIBLE -> moveTaskToBack(true)
            page.canGoBack() -> page.goBack()
            else -> moveTaskToBack(true)
        }
    }
}
