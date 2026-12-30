package local.tagent.android

import androidx.activity.result.contract.ActivityResultContracts
import local.tagent.android.browser.BrowserComponent

/**
 * App settings › Browser ("The phone browser joins the app" in docs/design/app-merge.md): the switch that turns T-Agent Browser on (its launcher icon and the
 * link filters; off until then), a button that opens it, and Android's question about the default browser. Android 10 or later.
 */
class BrowserSettingsActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_browser

    private val role = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { build() }

    override fun onResume() {
        super.onResume()
        build()
    }

    private fun build() {
        list.removeAllViews()
        if (!BrowserComponent.supported) {
            note(getString(R.string.settings_browser_unsupported))
            return
        }
        val on = BrowserComponent.isOn(this)
        switchRow(getString(R.string.settings_browser_switch), getString(R.string.settings_browser_switch_detail), on) { toggle ->
            BrowserComponent.setOn(applicationContext, toggle.isChecked)
            PhoneConfigSync.changed(applicationContext)
            build()
        }
        if (on) {
            actionRow(getString(R.string.settings_browser_open), null, R.string.settings_browser_open_action) { BrowserComponent.open(this) }
            val isDefault = BrowserComponent.isDefault(this)
            val line = getString(if (isDefault) R.string.settings_browser_is_default else R.string.settings_browser_not_default)
            row(getString(R.string.settings_browser_default_title), line) { askDefault() }
        }
        note(getString(R.string.settings_browser_note))
    }

    private fun askDefault() {
        val request = BrowserComponent.defaultRequest(this)
        if (request != null) role.launch(request) else startSettings(android.content.Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
    }
}
