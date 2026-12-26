package local.tagent.android

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.text.format.DateUtils
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.button.MaterialButtonToggleGroup
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.SlotStep
import local.tagent.android.core.VpnPath
import local.tagent.android.core.VpnSlot
import local.tagent.android.core.LogTail
import local.tagent.android.core.EngineFiles
import local.tagent.android.core.EngineMode
import local.tagent.android.core.EngineNodes
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.ProfilePickup
import local.tagent.android.core.SelfRoute
import local.tagent.android.core.Subscription
import local.tagent.android.core.Subscriptions
import local.tagent.android.core.VpnApply
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnConfig
import local.tagent.android.core.VpnEngine
import java.io.RandomAccessFile
import java.net.HttpURLConnection

/**
 * App settings › VPN ("The VPN screen" in docs/design/android-vpn.md): the switch and its state, the mode (Rule, Global, Direct), the subscriptions (
 * the list of subscriptions with the one in use, each added, edited, updated and deleted here; the profile address for other Clash apps), the profile and its update,
 * the apps the VPN carries, then, while it is on, the traffic, the proxy groups (choose a proxy, test the delays) and the core's log, and the open source notices.
 * The subscription, the profile and the apps come from the engine ([VpnSync]); the state comes from [VpnRuntime]; the running core is asked through [VpnController].
 * The subscription's address is never logged and never kept on the phone: it lives in this screen's memory while the screen is open.
 * The speed is read here, from the core's `GET /traffic` stream, only while the screen is shown (started in onStart, ended in onStop): nothing else reads
 * it, and the ongoing notification shows no speed (the user, 2026-12-10, to save power).
 */
class VpnActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_BASE = "local.tagent.android.vpn.BASE"
        /** The Quick Settings tile (and a shortcut) open this screen to ask for Android's consent, then start. */
        const val EXTRA_START = "local.tagent.android.vpn.START_NOW"
        /** The lines of the log shown on the screen itself; View log shows the last 200. */
        private const val LOG_LINES_SHORT = 6
        /** How many of the engine's recorded changes of the profile the screen lists. */
        private const val SHOWN_CHANGES = 5
    }

    private lateinit var list: LinearLayout
    private lateinit var store: VpnStore
    private var base: String? = null
    private var profileNote: String? = null
    private var updating = false
    private var groups: List<MihomoApi.Group> = emptyList()
    private var groupsBox: LinearLayout? = null
    private var trafficText: TextView? = null
    private var stateView: TextView? = null
    private var logText: TextView? = null
    private var testing = false

    // The subscription as the engine answered (with its full address), or why it could not be read; null and null while it is being read.
    private var subscription: Subscription.View? = null
    private var subscriptionError: String? = null
    private var subscriptionBox: LinearLayout? = null
    /** The row of the list whose call runs. */
    private var busyRow: String? = null
    /** Making or removing the profile address runs. */
    private var subscriptionBusy = false
    /** A profile fetch was asked while one ran: one more follows, then what waits for it. */
    private var updateAgain = false
    private val afterUpdate = ArrayList<() -> Unit>()

    // The main engine's twin core ("The VPN screen" in docs/design/vpn-engine-core.md): its status as the engine answered; null while unknown, or when the
    // engine has no such route (an older engine: the section is left out and the phone does everything itself).
    private var engineCore: EngineNodes.Status? = null
    private var engineBusy = false

    private val ticker = object : Runnable {
        override fun run() {
            tick()
            list.postDelayed(this, 1000)
        }
    }
    private val changed: () -> Unit = {
        build()
        syncTraffic()
    }

    /** The last line of the traffic stream this screen reads while it is shown; null before the first. */
    @Volatile private var traffic: MihomoApi.Traffic? = null
    @Volatile private var trafficCall: HttpURLConnection? = null
    /** Which reading is current: a reading that ended (onStop, the VPN off) leaves its loop when this changes. */
    @Volatile private var trafficRun = 0
    private var shown = false
    /** A reading runs (main thread only). */
    private var reading = false

    private val consent = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) MihomoVpnService.start(this) else Toast.makeText(this, R.string.vpn_consent_refused, Toast.LENGTH_LONG).show()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        store = VpnStore(this)
        base = intent.getStringExtra(EXTRA_BASE)?.also { store.base = it } ?: store.base
        list = findViewById(R.id.settings_list)
        val toolbar = findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(R.string.vpn_title)
        toolbar.setNavigationOnClickListener { finish() }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settings_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        build()
        if (intent.getBooleanExtra(EXTRA_START, false) && !VpnRuntime.running) turnOn()
        syncWithEngine()
        loadSubscription()
    }

    override fun onStart() {
        super.onStart()
        VpnRuntime.listen(changed)
        shown = true
        loadEngineCore()
        build()
        syncTraffic()
        list.postDelayed(ticker, 500)
    }

    override fun onStop() {
        VpnRuntime.unlisten(changed)
        list.removeCallbacks(ticker)
        shown = false
        syncTraffic()
        super.onStop()
    }

    /**
     * Reads the core's traffic stream (a JSON line a second) while this screen is shown and the VPN is on, and ends the reading otherwise. A broken stream is
     * opened again after 2 seconds while both still hold.
     */
    private fun syncTraffic() {
        val wanted = shown && VpnRuntime.status == VpnRuntime.Status.ON
        if (!wanted) {
            if (reading) {
                reading = false
                trafficRun++
                val call = trafficCall
                trafficCall = null
                traffic = null
                if (call != null) Live.background { try { call.disconnect() } catch (e: Exception) { /* closed already */ } }
            }
            return
        }
        if (reading) return
        reading = true
        val mine = ++trafficRun
        Thread({
            while (trafficRun == mine && VpnRuntime.status == VpnRuntime.Status.ON) {
                try {
                    val call = VpnController.stream(MihomoApi.trafficPath()) ?: break
                    trafficCall = call
                    if (call.responseCode == 200) {
                        call.inputStream.bufferedReader().use { reader ->
                            while (trafficRun == mine) {
                                val line = reader.readLine() ?: break
                                traffic = MihomoApi.parseTraffic(line) ?: continue
                            }
                        }
                    }
                    call.disconnect()
                } catch (e: Exception) {
                    // the screen went away, the core is stopping, or the stream broke: tried again below while this reading lasts
                }
                if (trafficRun == mine) Thread.sleep(2000)
            }
            // Ended by itself (the core stopped): the next state change may start a new reading.
            list.post { if (trafficRun == mine) reading = false }
        }, "vpn-screen-traffic").apply { isDaemon = true }.start()
    }

    // ---- Rows ----

    private fun section(title: Int, into: LinearLayout = list) {
        val text = TextView(this)
        text.setText(title)
        text.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        val pad = (16 * resources.displayMetrics.density).toInt()
        text.setPadding(pad, pad * 3 / 2, pad, pad / 4)
        ViewCompat.setAccessibilityHeading(text, true)
        into.addView(text)
        val line = View(this)
        line.setBackgroundColor(getColor(R.color.divider))
        line.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
        into.addView(line)
    }

    private class Row(val view: View, val title: TextView, val subtitle: TextView, val action: MaterialButton, val toggle: SwitchMaterial, val progress: View)

    private fun row(title: String, subtitle: String?, into: LinearLayout = list, onClick: (() -> Unit)? = null): Row {
        val view = LayoutInflater.from(this).inflate(R.layout.item_row, list, false)
        val titleView = view.findViewById<TextView>(R.id.row_title)
        val subtitleView = view.findViewById<TextView>(R.id.row_subtitle)
        titleView.text = title
        if (subtitle.isNullOrEmpty()) subtitleView.visibility = View.GONE else subtitleView.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        into.addView(view)
        return Row(view, titleView, subtitleView, view.findViewById(R.id.row_action), view.findViewById(R.id.row_switch), view.findViewById(R.id.row_progress))
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    // ---- The screen ----

    private fun build() {
        list.removeAllViews()
        groupsBox = null
        subscriptionBox = null
        trafficText = null
        stateView = null
        logText = null
        val status = VpnRuntime.status
        section(R.string.vpn_section)
        if (!MihomoVpnService.core(this).isFile) {
            // Not an arm64 phone: the APK carries the core for arm64 only ("The core" in docs/design/android-vpn.md).
            row(getString(R.string.vpn_not_available), getString(R.string.vpn_error_no_core))
            // The subscription still serves other Clash apps (the profile address), so it is edited here too.
            addSubscriptionBox()
            section(R.string.vpn_section_about)
            row(getString(R.string.vpn_open_source), getString(R.string.vpn_open_source_detail)) { startActivity(Intent(this, OpenSourceActivity::class.java)) }
            return
        }
        val main = row(getString(R.string.vpn_switch), stateText())
        stateView = main.subtitle
        main.toggle.visibility = View.VISIBLE
        main.toggle.contentDescription = getString(R.string.vpn_switch)
        main.toggle.isChecked = status == VpnRuntime.Status.ON || status == VpnRuntime.Status.STARTING
        main.toggle.isEnabled = status != VpnRuntime.Status.STOPPING
        main.view.setOnClickListener { main.toggle.performClick() }
        main.toggle.setOnClickListener { if (main.toggle.isChecked) turnOn() else MihomoVpnService.stop(this) }
        if (status == VpnRuntime.Status.STARTING) {
            main.progress.visibility = View.VISIBLE
        }
        VpnRuntime.problem?.let { problem ->
            val line = row(getString(R.string.vpn_problem), problem)
            line.subtitle.setTextColor(getColor(R.color.error))
        }
        // Phones whose system does not start an app after a restart unless the person allows Autostart; the app cannot read that switch, so it only says so.
        if (status == VpnRuntime.Status.ON && local.tagent.android.core.OemHint.needed(android.os.Build.MANUFACTURER)) {
            row(getString(R.string.vpn_autostart), getString(R.string.vpn_autostart_detail)) { openAppDetails() }
        }
        // A new profile or app list from the engine that the running VPN has not taken yet ("Applying a change" in docs/design/android-vpn.md).
        VpnRuntime.pendingApply?.takeIf { VpnRuntime.running }?.let { pending ->
            val title = when (pending) {
                VpnApply.Pending.PROFILE -> R.string.vpn_pending_profile
                VpnApply.Pending.APPS -> R.string.vpn_pending_apps
                VpnApply.Pending.BOTH -> R.string.vpn_pending_both
            }
            val line = row(getString(title), getString(R.string.vpn_pending_detail))
            line.action.visibility = View.VISIBLE
            line.action.setText(R.string.vpn_apply_now)
            line.action.setOnClickListener { VpnApplier.applyNow(this) }
        }
        buildMode()
        addSubscriptionBox()

        section(R.string.vpn_section_profile)
        val profile = row(getString(R.string.vpn_profile), profileText()) { update() }
        profile.action.visibility = if (updating) View.GONE else View.VISIBLE
        profile.action.setText(R.string.vpn_update)
        profile.action.setOnClickListener { update() }
        if (updating) profile.progress.visibility = View.VISIBLE
        val appsNow = store.apps
        // T-Agent kept outside on this phone ("T-Agent outside on this phone" in docs/design/android-vpn.md): said under the apps and in the line below.
        val selfOutside = VpnApps.carries(appsNow, packageName) && SelfRoute.remembered(store.selfOutsideVersion, BuildConfig.VERSION_CODE.toLong())
        val appsText = Words.vpnApps(this, appsNow) + (if (selfOutside) "\n" + getString(R.string.vpn_self_outside_phone) else "") + "\n" + getString(R.string.vpn_apps_hint)
        row(getString(R.string.vpn_apps), appsText) {
            startActivity(Intent(this, AppsActivity::class.java).putExtra(VpnActivity.EXTRA_BASE, base))
        }
        row(getString(R.string.capture_title), getString(if (VpnRuntime.captureOn) R.string.capture_row_on else R.string.capture_row_off)) {
            startActivity(Intent(this, CaptureActivity::class.java))
        }

        if (status == VpnRuntime.Status.ON) {
            section(R.string.vpn_section_traffic)
            trafficText = row(getString(R.string.vpn_traffic), getString(R.string.vpn_traffic_waiting)).subtitle
            val box = LinearLayout(this)
            box.orientation = LinearLayout.VERTICAL
            list.addView(box)
            groupsBox = box
            buildGroups()
            loadGroups()
        }

        buildEngineCore()

        section(R.string.vpn_section_log)
        val log = row(getString(R.string.vpn_log), null) { showLog() }
        log.subtitle.visibility = View.VISIBLE
        log.subtitle.typeface = android.graphics.Typeface.MONOSPACE
        log.subtitle.textSize = 11f
        log.subtitle.text = logTail(LOG_LINES_SHORT)
        logText = log.subtitle
        log.action.visibility = View.VISIBLE
        log.action.setText(R.string.vpn_view_log)
        log.action.setOnClickListener { showLog() }
        // Detailed log: warning by default, the profile's own level (a line per connection) while on ("The core's settings for power" in docs/design/android-vpn.md).
        val detailed = store.detailedLog
        val level = row(
            getString(R.string.vpn_detailed_log),
            getString(if (detailed) R.string.vpn_detailed_log_on else R.string.vpn_detailed_log_off, if (detailed) getString(R.string.vpn_detailed_log_profile_level) else VpnConfig.QUIET_LOG_LEVEL),
        )
        level.toggle.visibility = View.VISIBLE
        level.toggle.contentDescription = getString(R.string.vpn_detailed_log)
        level.toggle.isChecked = detailed
        level.view.setOnClickListener { level.toggle.performClick() }
        level.toggle.setOnClickListener { setDetailedLog(level.toggle.isChecked) }

        section(R.string.vpn_section_about)
        if (selfOutside) {
            val self = row(getString(R.string.vpn_self_outside_phone), null)
            self.action.visibility = View.VISIBLE
            self.action.setText(R.string.vpn_self_try_again)
            self.action.setOnClickListener {
                store.selfOutsideVersion = null
                MihomoVpnService.restart(this)
                build()
            }
        } else {
            row(getString(if (VpnApps.carries(appsNow, packageName)) R.string.vpn_self_inside else R.string.vpn_self_direct), null)
        }
        row(getString(R.string.vpn_open_source), getString(R.string.vpn_open_source_detail)) { startActivity(Intent(this, OpenSourceActivity::class.java)) }
    }

    private fun engineCoreUrl(address: String) = address.trimEnd('/') + "/api/android-app/vpn-engine-core"

    /** `GET /api/android-app/vpn-engine-core`: the section shows what the engine answers; an older engine (404) or no answer leaves it out. */
    private fun loadEngineCore() {
        val address = base ?: return
        VpnSync.config(this, address, "GET", engineCoreUrl(address), null) { answer ->
            if (isFinishing || isDestroyed) return@config
            engineCore = if (answer?.status == 200) EngineNodes.parseStatus(answer.body) else null
            build()
        }
    }

    /** The switch "Test nodes and download rule sets on the main engine" (shared by every engine through the vpn setting); a running VPN takes it at its next start. */
    private fun setEngineCore(on: Boolean) {
        val address = base ?: return
        engineBusy = true
        build()
        VpnSync.config(this, address, "POST", engineCoreUrl(address), Json.write(mapOf("enabled" to on))) { answer ->
            engineBusy = false
            if (isFinishing || isDestroyed) return@config
            val status = if (answer?.status == 200) EngineNodes.parseStatus(answer.body) else null
            if (status != null) engineCore = status else Toast.makeText(this, R.string.vpn_engine_failed, Toast.LENGTH_LONG).show()
            build()
        }
    }

    private fun buildEngineCore() {
        val status = engineCore ?: return
        val name = EngineStore(PrefsStore(this)).engine?.name ?: getString(R.string.vpn_engine_unnamed)
        section(R.string.vpn_section_engine)
        val switch = row(getString(R.string.vpn_engine_switch), getString(R.string.vpn_engine_switch_detail, name))
        switch.toggle.visibility = View.VISIBLE
        switch.toggle.contentDescription = getString(R.string.vpn_engine_switch)
        switch.toggle.isChecked = status.enabled
        switch.toggle.isEnabled = !engineBusy
        if (engineBusy) switch.progress.visibility = View.VISIBLE
        switch.view.setOnClickListener { if (!engineBusy) switch.toggle.performClick() }
        switch.toggle.setOnClickListener { setEngineCore(switch.toggle.isChecked) }
        val choose = row(getString(R.string.vpn_engine_choose), getString(R.string.vpn_engine_choose_detail))
        choose.toggle.visibility = View.VISIBLE
        choose.toggle.contentDescription = getString(R.string.vpn_engine_choose)
        choose.toggle.isChecked = store.engineChooses
        choose.view.setOnClickListener { choose.toggle.performClick() }
        choose.toggle.setOnClickListener { val on = choose.toggle.isChecked; Live.background { EngineNodesRunner.setChooses(this, on) } }
        row(getString(R.string.vpn_engine_core), Words.engineCore(this, EngineNodes.coreLine(status)))
        if (status.enabled && status.supported) {
            // The choice the phone pinned last (current), else what the engine answered with its status.
            val now = System.currentTimeMillis()
            val pinned = VpnRuntime.engineChoicesMs?.takeIf { VpnRuntime.engineTests && VpnRuntime.engineChoices.isNotEmpty() }
            val tested = if (pinned != null) EngineNodes.tested((now - pinned) / 1000, VpnRuntime.engineChoices) else EngineNodes.tested(status.testedAgoS, status.groups)
            row(getString(R.string.vpn_engine_nodes), tested?.let { Words.nodesTested(this, it, name) } ?: getString(R.string.vpn_engine_nodes_none))
            val counts = VpnRuntime.engineNodeCounts
            val countsMs = VpnRuntime.engineNodeCountsMs
            if (counts != null && countsMs != null) row(getString(R.string.vpn_engine_health), Words.nodeHealth(this, counts, now - countsMs))
            val testing = VpnRuntime.testNow
            row(
                getString(R.string.vpn_engine_test_now),
                getString(when (testing) {
                    EngineNodes.TestNow.RUNNING -> R.string.vpn_engine_test_now_running
                    EngineNodes.TestNow.SLOW -> R.string.vpn_engine_test_now_slow
                    EngineNodes.TestNow.FAILED -> R.string.vpn_engine_test_now_failed
                    EngineNodes.TestNow.IDLE -> R.string.vpn_engine_test_now_hint
                }),
            ) { if (testing != EngineNodes.TestNow.RUNNING) Live.background { EngineNodesRunner.testNow(this) } }
            VpnRuntime.lastSelectSwitch?.let { row(getString(R.string.vpn_engine_switch_last), Words.selectSwitch(this, it.switch, it.phoneFailed)) }
            if (EngineNodes.hostProxy(status)) row(getString(R.string.vpn_engine_host_proxy, name), null)
            val (mirrored, waiting) = VpnRuntime.engineFilesMirrored to VpnRuntime.engineFilesWaiting
            if (EngineFiles.shown(mirrored, waiting)) {
                row(getString(R.string.vpn_engine_files), if (waiting == 0) getString(R.string.vpn_engine_files_value, mirrored) else getString(R.string.vpn_engine_files_waiting, mirrored, waiting))
            }
        }
        val nowMs = System.currentTimeMillis()
        EngineNodes.phoneLine(VpnRuntime.status == VpnRuntime.Status.ON, VpnRuntime.engineTests, store.engineChooses, status.enabled)
            ?.let { row(getString(R.string.vpn_engine_phone), Words.phoneLine(this, it)) }
        // A hint only, never an action: the engine looks gone, so the person may turn the switch off.
        if (VpnRuntime.status == VpnRuntime.Status.ON) {
            EngineMode.hint(VpnRuntime.engineTests, nowMs, VpnRuntime.engineReport, VpnRuntime.startedMs, VpnRuntime.engineCantReachSinceMs, VpnRuntime.pollWaitMs, VpnRuntime.awakeSinceMs)?.let {
                row(getString(R.string.vpn_engine_phone), Words.engineHint(this, it.reason, name, ((nowMs - it.sinceMs) / 60_000L).coerceAtLeast(0L)))
            }
        }
        if (status.enabled && VpnRuntime.status != VpnRuntime.Status.ON) row(getString(R.string.vpn_engine_phone), getString(R.string.vpn_engine_starting_point))
    }

    /** Saves "Detailed log" and, while the VPN runs, gives the running core the level at once (`PATCH /configs`); the next start writes it in the config anyway. */
    private fun setDetailedLog(on: Boolean) {
        store.detailedLog = on
        build()
        if (VpnRuntime.status != VpnRuntime.Status.ON) return
        Live.background {
            val level = VpnConfig.logLevel(if (on) store.profile?.let { VpnConfig.profileLogLevel(it) } else null, on)
            val answer = VpnController.call("PATCH", MihomoApi.configsPath(), MihomoApi.logLevelBody(level))
            if (answer == null || answer.status !in 200..299) Live.post { Toast.makeText(this, R.string.vpn_detailed_log_failed, Toast.LENGTH_LONG).show() }
        }
    }

    /** Android's page of this app, where these phones keep (or link to) Autostart; the same page the Notifications screen opens for it. */
    private fun openAppDetails() {
        try {
            startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName")))
        } catch (e: RuntimeException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    private fun stateText(): String = when (VpnRuntime.status) {
        VpnRuntime.Status.OFF -> getString(R.string.vpn_state_off)
        VpnRuntime.Status.STARTING -> getString(R.string.vpn_state_starting)
        // While on: it comes back by itself after a restart and an update (docs/design/android-vpn-coming-back.md).
        VpnRuntime.Status.ON -> getString(R.string.vpn_state_on, DateUtils.formatElapsedTime((System.currentTimeMillis() - VpnRuntime.startedMs) / 1000)) + "\n" + getString(R.string.vpn_comes_back) +
            (if (MeshRuntime.up && MeshRuntime.beside) "\n" + getString(R.string.vpn_carries_mesh) else "")
        VpnRuntime.Status.STOPPING -> getString(R.string.vpn_state_stopping)
    }

    private fun buildMode() {
        val view = LayoutInflater.from(this).inflate(R.layout.item_vpn_mode, list, false)
        val group = view.findViewById<MaterialButtonToggleGroup>(R.id.vpn_mode)
        val ids = mapOf("rule" to R.id.vpn_mode_rule, "global" to R.id.vpn_mode_global, "direct" to R.id.vpn_mode_direct)
        group.check(ids.getValue(store.mode))
        group.addOnButtonCheckedListener { _, checked, isChecked ->
            if (!isChecked) return@addOnButtonCheckedListener
            val mode = ids.entries.first { it.value == checked }.key
            if (mode != store.mode) setMode(mode)
        }
        list.addView(view)
    }

    private fun setMode(mode: String) {
        store.mode = mode
        // While the core carries the private network, its mode is part of the rules it was given (MeshConfig): the config is built again.
        if (VpnRuntime.status == VpnRuntime.Status.ON && MeshRuntime.beside) {
            MihomoVpnService.reload(this, restartIfFails = true)
        } else if (VpnRuntime.status == VpnRuntime.Status.ON) {
            Live.background {
                val answer = VpnController.call("PATCH", MihomoApi.configsPath(), MihomoApi.modeBody(mode))
                if (answer == null || answer.status !in 200..299) Live.post { Toast.makeText(this, R.string.vpn_mode_failed, Toast.LENGTH_LONG).show() }
                else Live.post { loadGroups() }
            }
        }
    }

    private fun profileText(): String {
        profileNote?.let { return it }
        if (store.refusedMs != null) return Words.vpnProfile(this, VpnEngine.Failure.UNREADABLE, store.profile != null)
        if (store.profile == null) return getString(R.string.vpn_profile_none)
        val at = store.fetchedMs ?: return getString(R.string.vpn_profile_saved)
        val ago = DateUtils.getRelativeTimeSpanString(at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()
        return getString(R.string.vpn_profile_updated, ago)
    }

    // ---- The subscription ("The subscription" in docs/design/android-vpn.md) ----

    private fun addSubscriptionBox() {
        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        list.addView(box)
        subscriptionBox = box
        buildSubscription()
    }

    private fun buildSubscription() {
        val box = subscriptionBox ?: return
        box.removeAllViews()
        section(R.string.vpn_section_subscription, box)
        val view = subscription
        if (view == null) {
            val error = subscriptionError
            if (error == null) {
                row(getString(R.string.vpn_section_subscription), getString(R.string.vpn_subscription_loading), box).progress.visibility = View.VISIBLE
            } else {
                val failed = row(getString(R.string.vpn_section_subscription), getString(R.string.vpn_subscription_failed, error), box) { loadSubscription() }
                failed.subtitle.setTextColor(getColor(R.color.error))
                failed.action.visibility = View.VISIBLE
                failed.action.setText(R.string.offline_try_again)
                failed.action.setOnClickListener { loadSubscription() }
            }
            return
        }
        val screen = Subscriptions.screen(view)
        if (screen.missing) {
            val line = TextView(this)
            line.setText(R.string.vpn_sub_missing)
            line.setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Caption)
            line.setTextColor(getColor(R.color.error))
            line.setPadding(dp(16), dp(8), dp(16), 0)
            box.addView(line)
        }
        for (row in screen.rows) subscriptionRow(box, row, screen.missing)
        if (screen.canAdd) row(getString(R.string.vpn_sub_add), null, box) { addSubscription() }
        // What follows belongs to the one in use.
        if (screen.rows.none { it.inUse && it.state != Subscriptions.State.NoAddress }) return
        row(getString(R.string.vpn_subscription_changes), changesText(screen.changes), box)
        val made = view.tokenCreatedMs?.let { getString(R.string.vpn_profile_address_made, DateUtils.formatDateTime(this, it, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)) }
        val address = row(getString(R.string.vpn_profile_address), listOfNotNull(made, getString(R.string.vpn_profile_address_detail)).joinToString("\n"), box) { makeToken() }
        address.action.visibility = View.VISIBLE
        address.action.setText(if (view.tokenMade) R.string.vpn_profile_address_make_new else R.string.vpn_profile_address_make)
        address.action.setOnClickListener { makeToken() }
        if (view.tokenMade) row(getString(R.string.vpn_profile_address_remove), null, box) { removeToken() }
    }

    private fun nameOf(row: Subscriptions.Row) = row.name ?: getString(R.string.vpn_sub_default)

    private fun subscriptionRow(box: LinearLayout, row: Subscriptions.Row, missing: Boolean) {
        val view = LayoutInflater.from(this).inflate(R.layout.item_vpn_subscription, box, false)
        val radio = view.findViewById<com.google.android.material.radiobutton.MaterialRadioButton>(R.id.sub_radio)
        radio.isChecked = row.inUse
        radio.isEnabled = row.canChoose
        view.findViewById<TextView>(R.id.sub_name).text = nameOf(row)
        val state = row.state
        val stateText = when (state) {
            Subscriptions.State.NoAddress -> getString(R.string.vpn_sub_none)
            Subscriptions.State.NeverFetched -> getString(R.string.vpn_subscription_engine_never)
            is Subscriptions.State.Failed -> getString(R.string.vpn_subscription_engine_error, state.message)
            is Subscriptions.State.Fetched -> getString(R.string.vpn_sub_fetched, state.proxies, DateUtils.getRelativeTimeSpanString(state.atMs, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString())
        }
        val detail = view.findViewById<TextView>(R.id.sub_detail)
        detail.text = listOf(row.hint, stateText).filter { it.isNotEmpty() }.joinToString(" · ")
        if (state is Subscriptions.State.Failed) detail.setTextColor(getColor(R.color.error))
        ViewCompat.setStateDescription(view, if (row.inUse) getString(R.string.vpn_sub_in_use) else null)
        view.findViewById<View>(R.id.sub_progress).visibility = if (busyRow == row.id) View.VISIBLE else View.GONE
        view.setOnClickListener {
            if (busyRow != null) return@setOnClickListener
            if (row.state == Subscriptions.State.NoAddress || !row.canChoose) editSubscription(row) else if (Subscriptions.choosable(row, missing)) choose(row.id)
        }
        val more = view.findViewById<android.widget.ImageButton>(R.id.sub_more)
        more.contentDescription = getString(R.string.vpn_sub_more, nameOf(row))
        more.tooltipText = more.contentDescription
        more.setOnClickListener {
            if (busyRow != null) return@setOnClickListener
            val menu = androidx.appcompat.widget.PopupMenu(this, more)
            for (action in row.actions) {
                val title = when (action) {
                    Subscriptions.Action.EDIT -> R.string.vpn_sub_edit
                    Subscriptions.Action.UPDATE -> R.string.vpn_sub_update_now
                    Subscriptions.Action.DELETE -> if (row.id == Subscriptions.DEFAULT_ID) R.string.vpn_subscription_remove else R.string.vpn_sub_delete
                }
                menu.menu.add(0, action.ordinal, action.ordinal, title)
            }
            menu.setOnMenuItemClickListener { item ->
                when (Subscriptions.Action.values()[item.itemId]) {
                    Subscriptions.Action.EDIT -> editSubscription(row)
                    Subscriptions.Action.UPDATE -> updateSubscriptionNow(row)
                    Subscriptions.Action.DELETE -> confirmDelete(row)
                }
                true
            }
            menu.show()
        }
        box.addView(view)
    }

    /** One call that changes the list: the row shows progress; the engine's answer is the new list, a refusal is said; [then] runs after a success. */
    private fun listCall(rowId: String, method: String, url: String, body: String?, then: () -> Unit) {
        val address = base ?: return
        if (busyRow != null) return
        busyRow = rowId
        buildSubscription()
        VpnSync.config(this, address, method, url, body) { answer ->
            if (isFinishing || isDestroyed) return@config
            busyRow = null
            val saved = answer?.takeIf { it.status == 200 }?.let { Subscription.parseView(it.body) }
            if (saved != null) {
                subscription = saved
                then()
            } else {
                Toast.makeText(this, answerText(answer), Toast.LENGTH_LONG).show()
            }
            buildSubscription()
        }
    }

    /** The one in use: the engine is told, then the phone takes the new profile the way it takes any new one (the row shows progress until then). */
    private fun choose(id: String) {
        val address = base ?: return
        listCall(id, "POST", Subscriptions.useUrl(address), Subscriptions.useBody(id)) {
            busyRow = id
            update(refresh = false) {
                busyRow = null
                buildSubscription()
            }
        }
    }

    private fun updateSubscriptionNow(row: Subscriptions.Row) {
        val address = base ?: return
        val url = if (row.id == Subscriptions.DEFAULT_ID) Subscription.refreshUrl(address) else Subscriptions.refreshUrl(address, row.id)
        listCall(row.id, "POST", url, null) { if (row.inUse) update(refresh = false) }
    }

    private fun confirmDelete(row: Subscriptions.Row) {
        val address = base ?: return
        val removal = Subscriptions.removal(row)
        val title = if (removal == Subscriptions.Removal.DEFAULT_ADDRESS) R.string.vpn_subscription_remove_title else R.string.vpn_sub_delete_title
        val message = when (removal) {
            Subscriptions.Removal.DEFAULT_ADDRESS -> getString(R.string.vpn_subscription_remove_message)
            Subscriptions.Removal.IN_USE -> getString(R.string.vpn_sub_delete_in_use, nameOf(row))
            Subscriptions.Removal.OTHER -> getString(R.string.vpn_sub_delete_message, nameOf(row))
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setMessage(message)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(if (removal == Subscriptions.Removal.DEFAULT_ADDRESS) R.string.vpn_subscription_remove_confirm else R.string.vpn_sub_delete) { _, _ ->
                if (removal == Subscriptions.Removal.DEFAULT_ADDRESS) listCall(row.id, "PUT", Subscription.configUrl(address), Subscription.saveBody("", null)) {}
                else listCall(row.id, "DELETE", Subscriptions.entryUrl(address, row.id), null) { if (row.inUse) update(refresh = false) }
            }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
    }

    /** The newest changes of the engine's copy of the profile, one line each (counts only: the engine keeps no name, server or key). */
    private fun changesText(changes: List<Subscription.Change>): String {
        if (changes.isEmpty()) return getString(R.string.vpn_subscription_changes_none)
        val now = System.currentTimeMillis()
        val lines = changes.takeLast(SHOWN_CHANGES).reversed().map { change ->
            val parts = ArrayList<String>()
            for (section in change.sections) {
                val text = when (section) {
                    "proxies" -> if (change.quiet) getString(R.string.vpn_change_servers_only) else change.proxies?.let { proxyText(it) } ?: getString(R.string.vpn_change_proxies_plain)
                    "proxy-groups" -> getString(R.string.vpn_change_groups)
                    "rules" -> getString(R.string.vpn_change_rules)
                    else -> getString(R.string.vpn_change_providers)
                }
                if (text !in parts) parts.add(text)
            }
            getString(R.string.vpn_subscription_change_line, DateUtils.getRelativeTimeSpanString(change.atMs, now, DateUtils.MINUTE_IN_MILLIS).toString(), parts.joinToString(", "))
        }
        return (listOf(getString(R.string.vpn_subscription_changes_total, changes.size)) + lines).joinToString("\n")
    }

    private fun proxyText(proxies: Subscription.ProxyChange) = when {
        proxies.namesOnly -> getString(R.string.vpn_change_names_only, proxies.renamed)
        proxies.reordered -> getString(R.string.vpn_change_reordered)
        else -> getString(R.string.vpn_change_proxies, proxies.added, proxies.removed, proxies.changed, proxies.renamed)
    }

    private fun hoursText(hours: Int) = when (hours) {
        0 -> getString(R.string.vpn_subscription_hours_never)
        1 -> getString(R.string.vpn_subscription_hours_one)
        else -> getString(R.string.vpn_subscription_hours_value, hours)
    }

    private fun loadSubscription() {
        val address = base
        if (address == null) {
            subscriptionError = getString(R.string.vpn_no_engine)
            buildSubscription()
            return
        }
        subscription = null
        subscriptionError = null
        buildSubscription()
        VpnSync.config(this, address, "GET", Subscription.configUrl(address), null) { answer ->
            if (isFinishing || isDestroyed) return@config
            val view = answer?.takeIf { it.status == 200 }?.let { Subscription.parseView(it.body) }
            if (view != null) subscription = view else subscriptionError = answerText(answer)
            buildSubscription()
        }
    }

    private fun answerText(answer: local.tagent.android.HttpAnswer?): String = when {
        answer == null -> getString(R.string.settings_engine_no_answer)
        else -> local.tagent.android.core.MainEngineOnly.nameOf(answer.status, answer.body)?.let { getString(R.string.settings_main_only, Words.mainEngine(this, it)) }
            ?: Subscription.errorMessage(answer.body) ?: getString(R.string.settings_engine_status, answer.status)
    }

    private fun problemText(problem: Subscription.Problem) = getString(
        when (problem) {
            Subscription.Problem.EMPTY -> R.string.vpn_subscription_bad_empty
            Subscription.Problem.TOO_LONG -> R.string.vpn_subscription_bad_long
            Subscription.Problem.SPACES -> R.string.vpn_subscription_bad_spaces
            Subscription.Problem.NOT_URL -> R.string.vpn_subscription_bad_url
            Subscription.Problem.SCHEME -> R.string.vpn_subscription_bad_scheme
        },
    )

    private fun nameProblemText(problem: Subscriptions.NameProblem) = getString(
        when (problem) {
            Subscriptions.NameProblem.EMPTY -> R.string.vpn_sub_name_empty
            Subscriptions.NameProblem.TOO_LONG -> R.string.vpn_sub_name_long
            Subscriptions.NameProblem.INVALID -> R.string.vpn_sub_name_bad
        },
    )

    private fun addSubscription() {
        val address = base ?: return
        form(R.string.vpn_sub_new_title, withName = true, name = "", url = "", hours = Subscription.DEFAULT_HOURS, takes = false) { result ->
            Call("POST", Subscriptions.listUrl(address), Subscriptions.addBody(result.name.orEmpty(), result.url.orEmpty(), result.hours))
        }
    }

    /** Edits one: the form echoes the saved address (the default's is in the view; an added one's is asked for). */
    private fun editSubscription(row: Subscriptions.Row) {
        val address = base ?: return
        val view = subscription ?: return
        val entry = view.list?.entries?.firstOrNull { it.id == row.id }
        val hours = entry?.updateHours ?: view.updateHours
        if (row.id == Subscriptions.DEFAULT_ID) {
            // The default is saved through the single-subscription route, which every engine has.
            form(R.string.vpn_sub_edit_title, withName = false, name = "", url = view.url, hours = hours, takes = row.inUse) { result ->
                if (result.url == null && result.hours == null) null else Call("PUT", Subscription.configUrl(address), Subscription.saveBody(result.url, result.hours))
            }
            return
        }
        if (busyRow != null) return
        busyRow = row.id
        buildSubscription()
        VpnSync.config(this, address, "GET", Subscriptions.entryUrl(address, row.id), null) { answer ->
            if (isFinishing || isDestroyed) return@config
            busyRow = null
            buildSubscription()
            val url = answer?.takeIf { it.status == 200 }?.let { Subscriptions.urlOf(it.body) }
            if (url == null) {
                Toast.makeText(this, answerText(answer), Toast.LENGTH_LONG).show()
                return@config
            }
            form(R.string.vpn_sub_edit_title, withName = true, name = row.name.orEmpty(), url = url, hours = hours, takes = row.inUse) { result ->
                if (result.name == null && result.url == null && result.hours == null) null else Call("POST", Subscriptions.entryUrl(address, row.id), Subscriptions.editBody(result.name, result.url, result.hours))
            }
        }
    }

    private class Call(val method: String, val url: String, val body: String)

    /** The form; [request] gives the call for what was saved (null: nothing changed). [takes]: the phone takes the profile again after it (the one in use). */
    private fun form(title: Int, withName: Boolean, name: String, url: String, hours: Int, takes: Boolean, request: (SubscriptionDialog.Result) -> Call?) {
        val address = base ?: return
        SubscriptionDialog.show(this, title, withName, name, url, hours, { hoursText(it) }, { nameProblemText(it) }, { problemText(it) }) { result, finish ->
            val call = request(result)
            if (call == null) {
                finish(null, false)
                return@show
            }
            VpnSync.config(this, address, call.method, call.url, call.body) { answer ->
                if (isFinishing || isDestroyed) return@config
                val saved = answer?.takeIf { it.status == 200 }?.let { Subscription.parseView(it.body) }
                if (saved == null) {
                    finish(answerText(answer), answer?.let { Subscriptions.aboutName(it.body) } == true)
                    return@config
                }
                finish(null, false)
                subscription = saved
                buildSubscription()
                Toast.makeText(this, R.string.vpn_subscription_saved, Toast.LENGTH_SHORT).show()
                // The engine fetched the new address: the phone takes the new profile.
                if (takes) update(refresh = false)
            }
        }
    }

    /** A new profile address for other Clash apps: shown once, with Copy; the engine keeps only its hash, and the old one stops working. */
    private fun makeToken() {
        val address = base ?: return
        if (subscriptionBusy) return
        subscriptionBusy = true
        buildSubscription()
        VpnSync.config(this, address, "POST", Subscription.tokenUrl(address), null) { answer ->
            if (isFinishing || isDestroyed) return@config
            subscriptionBusy = false
            val token = answer?.takeIf { it.status == 200 }?.let { Subscription.tokenOf(it.body) }
            if (token == null) {
                Toast.makeText(this, answerText(answer), Toast.LENGTH_LONG).show()
                buildSubscription()
                return@config
            }
            val profileAddress = Subscription.profileAddress(address, token)
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.vpn_profile_address_new_title)
                .setMessage(getString(R.string.vpn_profile_address_new_message, profileAddress))
                .setNegativeButton(R.string.vpn_close, null)
                .setPositiveButton(R.string.vpn_copy_address) { _, _ ->
                    val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("T-Agent VPN profile address", profileAddress))
                    if (android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(this, R.string.settings_copied, Toast.LENGTH_SHORT).show()
                }
                .show()
            loadSubscription()
        }
    }

    private fun removeToken() {
        val address = base ?: return
        if (subscriptionBusy) return
        subscriptionBusy = true
        buildSubscription()
        VpnSync.config(this, address, "DELETE", Subscription.tokenUrl(address), null) { answer ->
            if (isFinishing || isDestroyed) return@config
            subscriptionBusy = false
            val view = answer?.takeIf { it.status == 200 }?.let { Subscription.parseView(it.body) }
            if (view != null) {
                subscription = view
                Toast.makeText(this, R.string.vpn_profile_address_removed, Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, answerText(answer), Toast.LENGTH_LONG).show()
            }
            buildSubscription()
        }
    }

    // ---- Engine ----

    private fun syncWithEngine() {
        val address = base ?: return
        VpnSync.fetchApps(this, address) { changedApps -> if (changedApps) { build(); if (VpnRuntime.running) MihomoVpnService.restart(this) } }
        if (VpnEngine.shouldRefresh(store.fetchedMs, System.currentTimeMillis())) update(refresh = false)
    }

    /** Asks the engine for the profile: `refresh` (the Update button) makes the engine fetch the subscription first. A changed profile is taken into a running VPN in place, or restarts it. */
    private fun update(refresh: Boolean = true, then: (() -> Unit)? = null) {
        val address = base
        if (address == null) {
            profileNote = getString(R.string.vpn_no_engine)
            then?.invoke()
            build()
            return
        }
        then?.let { afterUpdate.add(it) }
        if (updating) {
            updateAgain = true // what the running fetch brings may be from before the last change
            return
        }
        updating = true
        profileNote = null
        build()
        VpnSync.fetchProfile(this, address, refresh) { result ->
            updating = false
            ProfilePickupRunner.record(applicationContext, ProfilePickup.Why.UPDATE, result)
            // In place when the core can take it, otherwise a restart now (the person is on this screen and asked).
            if (result is VpnEngine.ProfileResult.Updated && VpnRuntime.running) MihomoVpnService.reload(this, restartIfFails = true)
            profileNote = when (result) {
                is VpnEngine.ProfileResult.Failed -> Words.vpnProfile(this, result.reason, store.profile != null, result.main)
                else -> null
            }
            if (updateAgain) {
                updateAgain = false
                update(refresh = false)
            } else {
                val waiting = afterUpdate.toList()
                afterUpdate.clear()
                waiting.forEach { it() }
            }
            if (!isFinishing) build()
        }
    }

    // ---- Start ----

    private fun turnOn(replaceAgreed: Boolean = false) {
        if (store.profile == null) {
            Toast.makeText(this, R.string.vpn_error_no_profile, Toast.LENGTH_LONG).show()
            update()
            build()
            return
        }
        // prepare() takes the VPN slot: with another app's VPN on, the person says so first (VpnSlot).
        if (VpnSlot.step(VpnPath.VPN_SWITCH, MeshController.otherVpn(this), replaceAgreed) == SlotStep.ASK_PERSON) {
            askReplace()
            return
        }
        val prepare = VpnService.prepare(this)
        if (prepare != null) consent.launch(prepare) else MihomoVpnService.start(this)
    }

    /** MD2 dialog: the VPN that is on goes away. The switch shows the real state again when the person says no. */
    private fun askReplace() {
        val back = {
            update()
            build()
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.mesh_replace_title)
            .setMessage(R.string.vpn_replace_other)
            .setNegativeButton(android.R.string.cancel) { _, _ -> back() }
            .setOnCancelListener { back() }
            .setPositiveButton(R.string.mesh_replace_action) { _, _ -> turnOn(replaceAgreed = true) }
            .show()
    }

    // ---- Traffic, groups, log ----

    private fun tick() {
        logText?.text = logTail(LOG_LINES_SHORT)
        stateView?.text = stateText()
        if (VpnRuntime.status != VpnRuntime.Status.ON) return
        // The reading of this screen (syncTraffic) keeps the last line.
        val traffic = traffic ?: return
        trafficText?.text = getString(
            R.string.vpn_traffic_value, MihomoApi.perSecond(traffic.up), MihomoApi.perSecond(traffic.down), MihomoApi.bytes(traffic.upTotal), MihomoApi.bytes(traffic.downTotal),
        )
    }

    private fun logTail(lines: Int): String {
        val file = store.log
        if (!file.isFile) return getString(R.string.vpn_log_empty)
        return try {
            RandomAccessFile(file, "r").use { f ->
                val size = f.length()
                val from = maxOf(0L, size - LogTail.MAX_BYTES)
                f.seek(from)
                val bytes = ByteArray((size - from).toInt())
                f.readFully(bytes)
                LogTail.lines(String(bytes, Charsets.UTF_8), lines, partialStart = from > 0).joinToString("\n").ifEmpty { getString(R.string.vpn_log_empty) }
            }
        } catch (e: Exception) {
            getString(R.string.vpn_log_empty)
        }
    }

    private fun copyLog() {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("T-Agent VPN log", logTail(LogTail.MAX_LINES)))
        Toast.makeText(this, R.string.vpn_log_copied, Toast.LENGTH_SHORT).show()
    }

    /** The last 200 lines of the core's log in a dialog, scrolled to the end, with Copy. */
    private fun showLog() {
        val text = TextView(this)
        text.typeface = android.graphics.Typeface.MONOSPACE
        text.textSize = 11f
        text.setTextIsSelectable(true)
        text.setTextColor(getColor(R.color.on_surface))
        text.text = logTail(LogTail.MAX_LINES)
        val pad = dp(16)
        text.setPadding(pad, dp(8), pad, dp(8))
        val scroll = android.widget.ScrollView(this)
        scroll.addView(text)
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.vpn_log)
            .setView(scroll)
            .setNegativeButton(R.string.vpn_close, null)
            .setPositiveButton(R.string.vpn_copy) { _, _ -> copyLog() }
            .show()
    }

    private fun loadGroups() {
        Live.background {
            val answer = VpnController.get(MihomoApi.proxiesPath(), 8000)
            val parsed = answer?.takeIf { it.status == 200 }?.let { MihomoApi.parseGroups(it.body) }
            Live.post {
                if (parsed != null) groups = parsed
                if (!isFinishing) buildGroups()
            }
        }
    }

    private fun buildGroups() {
        val box = groupsBox ?: return
        box.removeAllViews()
        section(R.string.vpn_section_groups, box)
        if (groups.isEmpty()) {
            row(getString(R.string.vpn_groups_none), null, box)
            return
        }
        for (group in groups) {
            val chosen = group.proxies.firstOrNull { it.name == group.now }
            val delay = chosen?.delayMs?.let { " · $it ms" } ?: ""
            val item = row(group.name, getString(R.string.vpn_group_now, group.now ?: "-") + delay, box) { chooseProxy(group) }
            item.action.visibility = View.VISIBLE
            item.action.setText(R.string.vpn_test)
            item.action.isEnabled = !testing
            item.action.setOnClickListener { testGroup(group) }
        }
    }

    private fun chooseProxy(group: MihomoApi.Group) {
        val labels = group.proxies.map { it.name + (it.delayMs?.let { ms -> " · $ms ms" } ?: "") }.toTypedArray()
        val dialog = MaterialAlertDialogBuilder(this).setTitle(group.name)
        if (group.selectable) {
            dialog.setSingleChoiceItems(labels, group.proxies.indexOfFirst { it.name == group.now }) { shown, which ->
                shown.dismiss()
                select(group, group.proxies[which].name)
            }
        } else {
            dialog.setItems(labels, null)
        }
        dialog.setNegativeButton(R.string.cancel, null).show()
    }

    private fun select(group: MihomoApi.Group, proxy: String) {
        Live.background {
            val answer = VpnController.call("PUT", MihomoApi.selectPath(group.name), MihomoApi.selectBody(proxy))
            Live.post {
                if (answer == null || answer.status !in 200..299) Toast.makeText(this, R.string.vpn_select_failed, Toast.LENGTH_LONG).show()
                else store.subscriptionPicks = store.subscriptionPicks.let { all -> all + (store.coreSubscription to (all[store.coreSubscription].orEmpty() + (group.name to proxy))) }
                loadGroups()
            }
        }
    }

    private fun testGroup(group: MihomoApi.Group) {
        if (testing) return
        testing = true
        buildGroups()
        Live.background {
            VpnController.get(MihomoApi.groupDelayPath(group.name), MihomoApi.DELAY_TIMEOUT_MS + 3000)
            Live.post {
                testing = false
                loadGroups()
            }
        }
    }
}
