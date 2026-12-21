package local.tagent.android

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.format.Formatter
import android.view.View
import android.webkit.CookieManager
import android.widget.TextView
import android.widget.Toast
import local.tagent.android.core.AppUpdate
import local.tagent.android.core.CrashReport
import local.tagent.android.core.Json
import local.tagent.android.core.NotifyConnection
import local.tagent.android.core.PowerFeatures
import local.tagent.android.core.PowerReport
import local.tagent.android.core.UpdateCheck
import local.tagent.android.core.UpdateCheckState
import local.tagent.android.core.Urls

/**
 * App settings › About ("Updates" in docs/design/android-app.md): the version of the app and of the engine, "Check for updates" (a tap checks; when a newer
 * app is offered the row becomes "Update to X", which downloads it, then "Install now", which installs it), "Install updates automatically", "Open the
 * release page" (only when the engine gave one) and the open source notices.
 */
class AboutActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_about

    // "Check for updates" and what its row does next.
    private enum class CheckAction { CHECK, UPDATE, INSTALL }

    private var versionSubtitle: TextView? = null
    private var checkRow: Row? = null
    private var releaseRow: Row? = null
    private var checkAction = CheckAction.CHECK
    private var checkVersion: String? = null
    private var releaseUrl: String? = null
    private var engineVersion: String? = null
    private var working = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        build()
        checkVersions()
    }

    private fun build() {
        list.removeAllViews()
        section(R.string.settings_app)
        versionSubtitle = row(getString(R.string.settings_version), getString(R.string.settings_version_value, BuildConfig.VERSION_NAME)).subtitle
        checkRow = row(getString(R.string.settings_check), getString(R.string.settings_checking)) { onCheckRow() }
        switchRow(getString(R.string.settings_auto_install), getString(R.string.settings_auto_install_detail), Updater.get(this).autoInstall) { toggle ->
            Updater.get(this).autoInstall = toggle.isChecked
        }
        val release = row(getString(R.string.settings_release_page), getString(R.string.settings_release_page_detail)) { openReleasePage() }
        release.view.visibility = View.GONE
        releaseRow = release
        section(R.string.vpn_section_about)
        CrashRecord.last(this)?.let { last ->
            val time = android.text.format.DateUtils.formatDateTime(this, last.atMs, android.text.format.DateUtils.FORMAT_SHOW_DATE or android.text.format.DateUtils.FORMAT_SHOW_TIME or android.text.format.DateUtils.FORMAT_ABBREV_ALL)
            row(getString(R.string.settings_last_crash), getString(R.string.settings_last_crash_detail, time, last.app, CrashReport.shortName(last.root)))
        }
        row(getString(R.string.vpn_open_source), getString(R.string.vpn_open_source_detail)) { startActivity(Intent(this, OpenSourceActivity::class.java)) }
        buildBattery()
    }

    // ---- Battery ("Battery" in docs/design/android-app.md) ----

    /** The lines of the Battery section now: what runs, then the counters (numbers only: no address, no token, no engine name). */
    private fun batteryLines(): List<String> {
        PowerCounters.init(this)
        PowerCounters.save()
        val features = PowerFeatures(
            notifications = store.notificationsEnabled && NotificationService.state != NotifyConnection.OFF,
            vpn = VpnRuntime.running,
            skipAds = accessibilityServiceOn(SkipAdService::class.java.name),
            ball = accessibilityServiceOn(FloatBallService::class.java.name),
            rowHidden = OngoingNotice.hidden(this),
        )
        return PowerReport.lines(PowerCounters.snapshot(), features, PowerCounters.wait, System.currentTimeMillis(), PowerCounters.screenOffNowMs(), PowerCounters.skipAdsAsks)
    }

    private fun buildBattery() {
        section(R.string.settings_battery)
        val lines = batteryLines()
        val counters = actionRow(getString(R.string.settings_battery_counters), lines.joinToString("\n"), R.string.settings_battery_copy) {
            copy(getString(R.string.settings_battery), batteryLines().joinToString("\n"))
        }
        counters.subtitle.typeface = android.graphics.Typeface.MONOSPACE
        counters.subtitle.textSize = 11f
        row(getString(R.string.settings_battery_reset), getString(R.string.settings_battery_reset_detail)) {
            PowerCounters.reset()
            build()
            checkVersions()
        }
    }

    /** Asks the engine for its version and for the app it offers, and shows the state in the "Check for updates" row. */
    private fun checkVersions() {
        val base = connectedUrl ?: engine?.primaryUrl
        if (base == null) {
            showCheck(UpdateCheck(UpdateCheckState.UNREACHABLE))
            return
        }
        working = true
        showProgress(getString(R.string.settings_checking))
        val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
        Live.background {
            val cookie = CookieManager.getInstance().getCookie(base)
            val found = Urls.healthUrl(base)?.let { Live.get(it, cookie, agent) }?.takeIf { it.status == 200 }?.let {
                (runCatching { Json.parse(it.body) }.getOrNull() as? Map<*, *>)?.get("app_version") as? String
            }
            Live.post {
                if (isFinishing || isDestroyed) return@post
                if (found != null) {
                    engineVersion = found
                    versionSubtitle?.text = getString(R.string.settings_version_value_engine, BuildConfig.VERSION_NAME, found)
                }
                Updater.get(this).inspect(base, engineVersion) { result -> if (!isFinishing && !isDestroyed) showCheck(result) }
            }
        }
    }

    private fun showProgress(text: String) {
        val row = checkRow ?: return
        row.progress.visibility = View.VISIBLE
        row.subtitle.visibility = View.VISIBLE
        row.subtitle.text = text
        row.title.setTextColor(getColor(R.color.on_surface_medium))
    }

    /** The row after a check: its title and next step by state, the result on its second line, and the release page row when the engine gave one. */
    private fun showCheck(result: UpdateCheck) {
        working = false
        val row = checkRow ?: return
        val version = result.version.orEmpty()
        val (action, title, detail) = when (result.state) {
            UpdateCheckState.AVAILABLE -> Triple(CheckAction.UPDATE, getString(R.string.settings_update, version), getString(R.string.settings_check_available, version))
            UpdateCheckState.DOWNLOADED -> Triple(
                CheckAction.INSTALL, getString(R.string.settings_update_install_now),
                getString(R.string.settings_check_downloaded, version) + savedNote() +
                    (Updater.get(this).lastError?.let { "\n" + getString(R.string.settings_update_detail_error, it) } ?: ""),
            )
            UpdateCheckState.UP_TO_DATE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_up_to_date, version))
            UpdateCheckState.ENGINE_OLDER -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_engine_older, version))
            UpdateCheckState.FETCHING -> Triple(
                CheckAction.CHECK, getString(R.string.settings_check),
                if (result.version != null) getString(R.string.settings_check_fetching, version) else getString(R.string.settings_check_fetching_plain),
            )
            UpdateCheckState.FETCH_ERROR -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_fetch_error, Words.fetch(this, result.fetch)))
            UpdateCheckState.UNREACHABLE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_unreachable))
            UpdateCheckState.NO_APP -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_no_app))
            UpdateCheckState.NOT_INSTALLABLE -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_not_installable, version))
            UpdateCheckState.MAIN_ENGINE_ONLY -> Triple(CheckAction.CHECK, getString(R.string.settings_check), getString(R.string.settings_check_main_only, Words.mainEngine(this, version)))
        }
        checkAction = action
        checkVersion = result.version
        row.title.text = title
        row.title.setTextColor(getColor(if (action == CheckAction.CHECK) R.color.on_surface else R.color.primary))
        row.progress.visibility = View.GONE
        row.subtitle.visibility = View.VISIBLE
        row.subtitle.text = detail
        releaseUrl = result.releaseUrl
        releaseRow?.view?.visibility = if (result.releaseUrl != null) View.VISIBLE else View.GONE
    }

    /** "Only 4.1 MB of 28.0 MB was downloaded" when the ready update came as a delta ("Delta updates" in docs/design/android-app-delta.md), else nothing. */
    private fun savedNote(): String {
        val (fetched, size) = Updater.get(this).readyFetched ?: return ""
        if (fetched >= size) return ""
        return "\n" + getString(R.string.settings_update_saved, Formatter.formatShortFileSize(this, fetched), Formatter.formatShortFileSize(this, size))
    }

    /** The download's progress on the check row: the bytes fetched of those to fetch, and the whole app's size when a delta fetches less. */
    private fun showDownload(fetched: Long, total: Long, size: Long) {
        val row = checkRow ?: return
        if (!working) return
        val version = checkVersion.orEmpty()
        val short = { bytes: Long -> Formatter.formatShortFileSize(this, bytes) }
        row.subtitle.text = if (total < size) {
            getString(R.string.settings_update_downloading_delta, version, short(fetched), short(total), short(size))
        } else {
            getString(R.string.settings_update_downloading_bytes, version, short(fetched), short(total))
        }
    }

    // The check row: a tap checks again, downloads the update ("Update to X") or installs the downloaded one ("Install now"). Android's installer asks when
    // it has to.
    private fun onCheckRow() {
        if (working) return
        when (checkAction) {
            CheckAction.CHECK -> checkVersions()
            CheckAction.UPDATE -> startUpdate()
            CheckAction.INSTALL -> installNow()
        }
    }

    private fun installNow() {
        if (Updater.get(this).install(byPerson = true)) {
            Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
        } else {
            checkVersions()
        }
    }

    private fun startUpdate() {
        val base = connectedUrl ?: engine?.primaryUrl ?: return
        val updater = Updater.get(this)
        if (updater.ready != null) {
            installNow()
            return
        }
        working = true
        showProgress(getString(R.string.settings_update_downloading, checkVersion.orEmpty()))
        updater.progress = { fetched, total, size -> if (!isFinishing && !isDestroyed) showDownload(fetched, total, size) }
        updater.check(base, force = true) { version ->
            updater.progress = null
            if (isFinishing || isDestroyed) return@check
            if (version != null && updater.install(byPerson = true)) {
                working = false
                checkRow?.progress?.visibility = View.GONE
                checkRow?.title?.text = getString(R.string.settings_update_install_now)
                checkRow?.title?.setTextColor(getColor(R.color.primary))
                checkRow?.subtitle?.text = getString(R.string.settings_update_install)
                checkAction = CheckAction.INSTALL
                Toast.makeText(this, R.string.settings_update_install, Toast.LENGTH_SHORT).show()
            } else {
                showCheck(UpdateCheck(UpdateCheckState.AVAILABLE, checkVersion, releaseUrl = releaseUrl))
                checkRow?.subtitle?.text = getString(R.string.settings_update_failed)
            }
        }
    }

    /** Opens the GitHub Release of the engine's version in the browser (the last resort when the engine cannot offer the app). */
    private fun openReleasePage() {
        val url = AppUpdate.releaseUrl(mapOf("release_url" to releaseUrl)) ?: return
        startSettings(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
    }
}
