package local.tagent.android

import android.content.ComponentName
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.webkit.CookieManager
import local.tagent.android.core.AdbAutoOff
import local.tagent.android.core.BallGestures
import local.tagent.android.core.BluetoothBattery
import local.tagent.android.core.EngineStore
import local.tagent.android.core.DeviceName
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.KeyboardSettings
import local.tagent.android.core.GestureAction
import local.tagent.android.core.LineSettings
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MeshPolicy
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshStart
import local.tagent.android.core.MeshWay
import local.tagent.android.core.MusicSettings
import local.tagent.android.core.OtherVpn
import local.tagent.android.core.PhoneChange
import local.tagent.android.core.PhoneConfig
import local.tagent.android.browser.BrowserComponent
import local.tagent.android.core.PhoneResult
import local.tagent.android.core.PhoneValue
import local.tagent.android.core.SongSort
import local.tagent.android.core.Unavailable

/**
 * The settings of this app for agent sessions ("Phone settings" in docs/design/phone-settings.md): the phone tells the engine its values (when the
 * connection comes up, after a change, and when the event `phone-config` asks) and applies the changes that wait for it, through the same code the screens
 * use. Android permissions, accessibility and the VPN consent are never granted here: such a change answers what the person has to do. Changes are refused
 * while the person has "Let T-Agent agents change settings" off.
 */
object PhoneConfigSync {
    /** The files whose change means the report may have changed. */
    private val FILES = listOf("tagent", FloatBallSettings.PREFS, "tagent_vpn", "tagent_mesh", "tagent_adb", "tagent_bt_battery", "tagent_clipboard", KeyboardSettings.PREFS, MusicSettings.PREFS)
    private const val DEBOUNCE_MS = 3000L
    private const val SETTLE_MS = 2500L

    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    @Volatile private var sent: String? = null
    private var listeners: List<Pair<SharedPreferences, SharedPreferences.OnSharedPreferenceChangeListener>>? = null
    private var debounced: Runnable? = null

    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME

    private fun base(context: Context): String? {
        val engines = EngineStore(PrefsStore(context))
        return engines.notifyBase ?: engines.engine?.primaryUrl
    }

    /** Reports again after a change (debounced; only when something in the report differs). Once per process. */
    fun watch(context: Context) {
        if (listeners != null) return
        val app = context.applicationContext
        listeners = FILES.map { file ->
            val prefs = app.getSharedPreferences(file, Context.MODE_PRIVATE)
            val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> changedSoon(app) }
            prefs.registerOnSharedPreferenceChangeListener(listener)
            prefs to listener
        }
        VpnRuntime.listen { changedSoon(app) }
    }

    /** Reports again after a change that is kept in no preferences file (the browser's switch is Android's component state). */
    fun changed(context: Context) = changedSoon(context.applicationContext)

    private fun changedSoon(app: Context) {
        main.post {
            debounced?.let { main.removeCallbacks(it) }
            debounced = Runnable { base(app)?.let { url -> Live.background { report(app, url, force = false) } } }.also { main.postDelayed(it, DEBOUNCE_MS) }
        }
    }

    /** Takes the waiting changes and applies them, then reports; [force] sends the report even when nothing changed. Any thread. */
    fun sync(context: Context, baseUrl: String, force: Boolean = false) {
        val app = context.applicationContext
        Live.background {
            synchronized(lock) {
                val changes = take(app, baseUrl)
                if (changes.isEmpty()) report(app, baseUrl, force) else applyAll(app, baseUrl, changes)
            }
        }
    }

    private fun call(app: Context, method: String, url: String, body: String?): HttpAnswer? {
        val cookie = try { CookieManager.getInstance().getCookie(url) } catch (e: Throwable) { null }
        val answer = HttpCall(
            method, url, cookie, userAgent(), mapOf("X-Requested-With" to "XMLHttpRequest"),
            readTimeoutMs = 15_000, maxBytes = 256 * 1024, jsonBody = body,
        ).execute()
        MainEngineFlag.note(app, answer)
        return answer
    }

    private fun take(app: Context, baseUrl: String): List<PhoneChange> {
        val answer = call(app, "GET", PhoneConfig.url(baseUrl, "changes?phone=" + ClipboardSync.deviceId(app)), null) ?: return emptyList()
        // An older engine has no such route (404): nothing to do.
        return if (answer.status == 200) PhoneConfig.parseChanges(answer.body, System.currentTimeMillis()) else emptyList()
    }

    private fun phoneName() = DeviceName.of(Build.MANUFACTURER, Build.MODEL)

    private fun report(app: Context, baseUrl: String, force: Boolean) {
        val body = PhoneConfig.snapshotBody(
            ClipboardSync.deviceId(app), phoneName(), BuildConfig.VERSION_NAME, EngineStore(PrefsStore(app)).agentChanges, values(app),
        )
        if (!force && body == sent) return
        val answer = call(app, "PUT", PhoneConfig.url(baseUrl, "snapshot"), body) ?: return
        if (answer.status == 200) sent = body
    }

    private fun applyAll(app: Context, baseUrl: String, changes: List<PhoneChange>) {
        val results = HashMap<String, PhoneResult>()
        val allowed = EngineStore(PrefsStore(app)).agentChanges
        val applied = java.util.concurrent.CountDownLatch(1)
        main.post {
            for (change in changes) {
                results[change.id] = if (!allowed) {
                    PhoneResult(change.id, false, code = "changes-off")
                } else {
                    try {
                        apply(app, change)
                    } catch (e: RuntimeException) {
                        PhoneResult(change.id, false, code = "failed")
                    }
                }
            }
            applied.countDown()
        }
        applied.await(20, java.util.concurrent.TimeUnit.SECONDS)
        // What starts a service (the VPN, the private network) is not up at once: the value reported is read a moment later.
        Thread.sleep(SETTLE_MS)
        val values = values(app)
        val done = changes.map { change ->
            val result = results[change.id] ?: PhoneResult(change.id, false, code = "failed")
            if (!result.ok) return@map result
            val now = values.firstOrNull { it.id == change.setting }?.value
            // A switch that is not as asked after the moment (a service that did not come up) is not reported as done.
            if (change.value is Boolean && now is Boolean && now != change.value) result.copy(ok = false, code = "not-confirmed")
            else result.copy(value = now ?: change.value)
        }
        val body = PhoneConfig.resultsBody(
            ClipboardSync.deviceId(app), phoneName(), BuildConfig.VERSION_NAME, allowed, values, done,
        )
        call(app, "POST", PhoneConfig.url(baseUrl, "results"), body)
        sent = null
    }

    // ---- What the phone says ----

    private fun accessibility(app: Context, service: Class<*>) = AccessibilityState.serviceOn(app, service.name)

    private fun canScreenshot(app: Context): Boolean =
        Build.VERSION.SDK_INT >= 30 && (AccessibilityState.capabilities(app, FloatBallService::class.java.name) ?: 0) and
            android.accessibilityservice.AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT != 0

    /** Why the VPN cannot be turned on from here. The consent is asked only while no other app's VPN is on: asking takes its slot. */
    private fun vpnNeeds(app: Context): String? = when {
        !MihomoVpnService.core(app).isFile -> "vpn-core-missing"
        !VpnStore(app).hasProfile -> "no-profile"
        MeshController.otherVpn(app) == OtherVpn.OTHER -> "replace-vpn"
        !VpnRestorer.consentGranted(app) -> "vpn-consent"
        else -> null
    }

    private fun meshNeeds(app: Context): String? {
        val store = MeshStore(app)
        if (store.registration == null) return "not-registered"
        return when (MeshController.otherVpn(app)) {
            OtherVpn.OTHER -> "replace-vpn"
            OtherVpn.TAGENT -> null
            OtherVpn.NONE -> if (MeshController.consentGranted(app)) null else "vpn-consent"
        }
    }

    private fun vpnOn() = VpnRuntime.status == VpnRuntime.Status.ON || VpnRuntime.status == VpnRuntime.Status.STARTING

    private fun values(app: Context): List<PhoneValue> {
        val engine = EngineStore(PrefsStore(app))
        val ball = FloatBallSettings(PrefsStore(app, FloatBallSettings.PREFS))
        val line = LineSettings(PrefsStore(app, FloatBallSettings.PREFS))
        val vpn = VpnStore(app)
        val mesh = MeshStore(app)
        val music = MusicSettings(PrefsStore(app, MusicSettings.PREFS))
        val power = app.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val ballOn = accessibility(app, FloatBallService::class.java)
        val vpnIsOn = vpnOn()
        // On while it starts too, like the screen's switch.
        val meshIsUp = MeshRuntime.running
        val out = ArrayList<PhoneValue>()
        fun add(id: String, value: Any?, needs: String? = null) { if (value != null) out.add(PhoneValue(id, value, needs)) }
        add("app.version", BuildConfig.VERSION_NAME)
        add("app.engine", engine.engine?.name ?: "none")
        add("app.language", AppLocale.chosen(app)?.word ?: "system")
        add("app.allow-agent-changes", engine.agentChanges)
        add("app.edge-drawer", engine.edgeDrawer)
        add("app.auto-install-updates", engine.autoInstallUpdates)
        add("app.lock", engine.lockEnabled)
        add("notifications.enabled", engine.notificationsEnabled)
        add("notifications.permission", Notifier(app).allowed())
        add("notifications.battery", power?.isIgnoringBatteryOptimizations(app.packageName) ?: false)
        add("ball.accessibility", ballOn)
        for (id in PhoneConfig.IDS.filter { it.startsWith("ball.") && it != "ball.accessibility" }) {
            add(id, PhoneConfig.readBall(id, ball, line), needs = if (id == "ball.show" && !ball.show && !ballOn) "accessibility" else null)
        }
        add("skipads.accessibility", accessibility(app, SkipAdService::class.java))
        add("vpn.on", vpnIsOn, needs = if (vpnIsOn) null else vpnNeeds(app))
        add("vpn.mode", vpn.mode)
        add("vpn.detailed-log", vpn.detailedLog)
        add("vpn.test-less-often", vpn.testLessOften)
        add("vpn.consent", MeshController.otherVpn(app) != OtherVpn.OTHER && VpnRestorer.consentGranted(app))
        add("mesh.registered", mesh.registration != null)
        add("mesh.on", meshIsUp, needs = if (meshIsUp) null else meshNeeds(app))
        add("mesh.idle-minutes", mesh.idleMinutes.toString())
        add("mesh.wake-over-vpn", mesh.allowWakeOverVpn)
        add("clipboard.bubble", ClipboardSync.bubbleOn(app))
        val keyboard = KeyboardSettings(PrefsStore(app, KeyboardSettings.PREFS))
        add("keyboard.voice", keyboard.voice)
        add("keyboard.clip-send", keyboard.clipSend)
        add("keyboard.start-in", keyboard.start)
        add("keyboard.word-sync", keyboard.wordSync)
        val bluetooth = BluetoothBatteryMonitor.isOn(app)
        add("bt-battery.on", bluetooth, needs = if (!bluetooth && !BluetoothBatteryMonitor.permitted(app)) "bluetooth-permission" else null)
        add("bt-battery.threshold", BluetoothBatteryMonitor.threshold(app).toString())
        val adb = AdbRuntime.wanted(app)
        add("adb.on", adb, needs = if (!adb && engine.engine == null) "no-engine" else null)
        add("adb.auto-off", AdbRuntime.autoOff(app).key)
        add("music.permission", MusicPermission.granted(app))
        add("music.show-short", music.showShort)
        add("music.show-lyrics", music.showLyrics)
        add("music.sort", music.sort.name)
        add("music.launcher-icon", MusicSettingsActivity.launcherShown(app))
        add("browser.on", BrowserComponent.isOn(app), needs = if (BrowserComponent.supported) null else "android-version")
        return out
    }

    // ---- Applying (main thread), through the code the screens use ----

    private fun apply(app: Context, change: PhoneChange): PhoneResult {
        fun done() = PhoneResult(change.id, true)
        fun needs(code: String) = PhoneResult(change.id, false, needs = code)
        fun bad() = PhoneResult(change.id, false, code = "invalid-value")
        val value = change.value
        val engine = EngineStore(PrefsStore(app))
        if (change.setting.startsWith("ball.")) {
            val settings = FloatBallSettings(PrefsStore(app, FloatBallSettings.PREFS))
            val line = LineSettings(PrefsStore(app, FloatBallSettings.PREFS))
            if (change.setting.startsWith("ball.gesture.")) {
                val action = GestureAction.parse(value as? String) ?: return bad()
                when (BallGestures.unavailable(action, Build.VERSION.SDK_INT, canScreenshot(app), ClipboardSync.active(app))) {
                    Unavailable.NEEDS_ANDROID_9, Unavailable.NEEDS_ANDROID_11 -> return needs("android-version")
                    Unavailable.NEEDS_SCREENSHOT_CAPABILITY -> return needs("screenshot-capability")
                    Unavailable.NEEDS_SHARED_CLIPBOARD -> return needs("clipboard-off")
                    null -> Unit
                }
            }
            if (change.setting == "ball.show" && value == true && !accessibility(app, FloatBallService::class.java)) return needs("accessibility")
            if (!PhoneConfig.applyBall(change.setting, value, settings, line)) return bad()
            FloatBallHub.settingsChanged()
            return done()
        }
        when (change.setting) {
            "app.edge-drawer" -> engine.edgeDrawer = value as? Boolean ?: return bad()
            "app.auto-install-updates" -> Updater.get(app).autoInstall = value as? Boolean ?: return bad()
            "notifications.enabled" -> {
                val on = value as? Boolean ?: return bad()
                engine.notificationsEnabled = on
                if (on) engine.notifyNeedsSignIn = false
                NotificationService.sync(app)
            }
            "vpn.on" -> {
                val on = value as? Boolean ?: return bad()
                if (!on) {
                    MihomoVpnService.stop(app)
                } else {
                    vpnNeeds(app)?.let { return needs(it) }
                    if (!MihomoVpnService.start(app)) return needs("refused-by-system")
                }
            }
            "vpn.mode" -> VpnActions.setMode(app, (value as? String)?.takeIf { it in listOf("rule", "global", "direct") } ?: return bad())
            "vpn.detailed-log" -> VpnActions.setDetailedLog(app, value as? Boolean ?: return bad())
            "vpn.test-less-often" -> VpnActions.setTestLessOften(app, value as? Boolean ?: return bad())
            "mesh.on" -> return applyMesh(app, change.id, value as? Boolean ?: return bad())
            "mesh.idle-minutes" -> {
                val minutes = (value as? String)?.toIntOrNull()?.takeIf { it in MeshIdle.CHOICES } ?: return bad()
                MeshStore(app).idleMinutes = minutes
            }
            "mesh.wake-over-vpn" -> MeshStore(app).allowWakeOverVpn = value as? Boolean ?: return bad()
            "clipboard.bubble" -> ClipboardSync.setBubble(app, value as? Boolean ?: return bad())
            "keyboard.voice" -> KeyboardSettings(PrefsStore(app, KeyboardSettings.PREFS)).voice = value as? Boolean ?: return bad()
            "keyboard.clip-send" -> KeyboardSettings(PrefsStore(app, KeyboardSettings.PREFS)).clipSend = value as? Boolean ?: return bad()
            "browser.on" -> {
                val on = value as? Boolean ?: return bad()
                if (!BrowserComponent.setOn(app, on)) return needs("android-version")
                changed(app)
            }
            "keyboard.start-in" -> {
                val start = (value as? String)?.takeIf { it in KeyboardSettings.STARTS } ?: return bad()
                KeyboardSettings(PrefsStore(app, KeyboardSettings.PREFS)).start = start
            }
            "bt-battery.on" -> {
                val on = value as? Boolean ?: return bad()
                if (on && !BluetoothBatteryMonitor.permitted(app)) return needs("bluetooth-permission")
                BluetoothBatteryMonitor.setOn(app, on)
            }
            "bt-battery.threshold" -> {
                val threshold = (value as? String)?.toIntOrNull()?.takeIf { it in BluetoothBattery.THRESHOLDS } ?: return bad()
                BluetoothBatteryMonitor.setThreshold(app, threshold)
            }
            "adb.on" -> {
                val on = value as? Boolean ?: return bad()
                if (on && engine.engine == null) return needs("no-engine")
                AdbForwardService.setOn(app, on)
            }
            "adb.auto-off" -> {
                val choice = AdbAutoOff.entries.firstOrNull { it.key == value } ?: return bad()
                AdbRuntime.setAutoOff(app, choice)
                // The clock of a forwarding that is on starts again from now, with the new choice.
                if (AdbRuntime.wanted(app)) AdbForwardService.setOn(app, true)
            }
            "music.show-short" -> MusicSettings(PrefsStore(app, MusicSettings.PREFS)).showShort = value as? Boolean ?: return bad()
            "music.show-lyrics" -> MusicSettings(PrefsStore(app, MusicSettings.PREFS)).showLyrics = value as? Boolean ?: return bad()
            "music.sort" -> MusicSettings(PrefsStore(app, MusicSettings.PREFS)).sort = SongSort.entries.firstOrNull { it.name == value } ?: return bad()
            "music.launcher-icon" -> app.packageManager.setComponentEnabledSetting(
                ComponentName(app.packageName, MusicSettingsActivity.LAUNCHER_ALIAS),
                if (value as? Boolean ?: return bad()) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP,
            )
            else -> return PhoneResult(change.id, false, code = "unknown-setting")
        }
        return done()
    }

    /** The private network's switch, by the same start rules as the person's ([MeshPolicy]); the questions of Android are left to the person. */
    private fun applyMesh(app: Context, id: String, on: Boolean): PhoneResult {
        if (!on) {
            MeshController.stop(app)
            return PhoneResult(id, true)
        }
        meshNeeds(app)?.let { return PhoneResult(id, false, needs = it) }
        val store = MeshStore(app)
        store.wokenOnly = false
        val decision = MeshPolicy.decide(MeshSource.PERSON, true, MeshRuntime.up, MeshController.otherVpn(app), store.allowWakeOverVpn) { MeshController.consentGranted(app) }
        val started = when (decision) {
            is MeshStart.AlreadyUp -> true
            is MeshStart.Start -> if (decision.way == MeshWay.VPN) {
                MeshRuntime.set(MeshRuntime.Status.STARTING, way = MeshWay.VPN)
                MihomoVpnService.meshOn(app, null, wake = false).also { if (!it) MeshRuntime.set(MeshRuntime.Status.OFF) }
            } else {
                MeshVpnService.start(app, MeshSource.PERSON, null, false)
            }
            is MeshStart.AskConsent -> return PhoneResult(id, false, needs = "vpn-consent")
            is MeshStart.AskReplace -> return PhoneResult(id, false, needs = "replace-vpn")
            is MeshStart.Refuse -> false
        }
        if (!started) return PhoneResult(id, false, needs = "refused-by-system")
        MeshController.clearBackNotice(app)
        return PhoneResult(id, true)
    }
}
