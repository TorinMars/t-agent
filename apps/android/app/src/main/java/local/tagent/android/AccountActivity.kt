package local.tagent.android

import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.Urls

/**
 * App settings › Account and security ("The settings tree" in docs/design/android-app-settings.md): the engine this app is signed in to (its name, whether it is
 * connected, its address), "Sign in to the main engine <name>" while this engine refused the app ("Signed in to another engine"), "Connect to another
 * T-Agent" (the scan or a typed address), "Lock the app" (hidden when the phone has no lock) and "Sign out of this app". Connect and Sign out are answers
 * to MainActivity (through SettingsActivity), which owns the web view.
 */
class AccountActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_account

    override fun onStart() {
        super.onStart()
        build()
    }

    private fun kindOf(url: String): String =
        getString(if (Urls.isLocalNetworkAddress(url)) R.string.settings_kind_local else R.string.settings_kind_remote)

    private fun build() {
        list.removeAllViews()
        section(R.string.settings_engines)
        val current = engine
        if (current == null) {
            row(getString(R.string.settings_no_engine), null)
        } else {
            val url = connectedUrl ?: current.primaryUrl
            val state = getString(if (connectedUrl != null) R.string.settings_state_connected else R.string.settings_state_not_reachable)
            row(current.name, kindOf(url) + " · " + state + "\n" + url)
            // This engine said it is not the main one: the app works only with the main engine ("Signed in to another engine" in
            // docs/design/android-app.md). A tap connects to another T-Agent (the main engine's pairing code).
            store.mainEngineOnly?.let { Words.mainEngine(this, it) }?.let { main ->
                val refused = row(getString(R.string.settings_main_only, main), getString(R.string.settings_main_only_detail, main)) { answer(SettingsActivity.RESULT_CONNECT_ANOTHER) }
                refused.title.setTextColor(getColor(R.color.error))
            }
        }
        row(getString(R.string.settings_connect_another), null) { answer(SettingsActivity.RESULT_CONNECT_ANOTHER) }

        if (AppLock.isAvailable(this)) {
            section(R.string.settings_phone)
            switchRow(getString(R.string.settings_lock), getString(R.string.settings_lock_detail), store.lockEnabled) { toggle -> setLock(toggle) }
        }

        section(R.string.settings_app)
        val signOut = row(getString(R.string.settings_sign_out), null) { confirmSignOut() }
        signOut.title.setTextColor(getColor(R.color.error))
    }

    private fun answer(code: Int) {
        setResult(code)
        finish()
    }

    private fun setLock(toggle: SwitchMaterial) {
        if (!toggle.isChecked) {
            store.lockEnabled = false
            return
        }
        // Turning the lock on asks once, so a lock that cannot be opened is never switched on.
        toggle.isChecked = false
        AppLock.authenticate(this, getString(R.string.settings_lock_unlock_to_enable), null) { result ->
            store.lockEnabled = result == AppLock.Result.SUCCESS
            // The screen may have been built again meanwhile (the phone's own lock screen is an activity of its own): draw it from the store.
            if (!isFinishing && !isDestroyed) build()
        }
    }

    private fun confirmSignOut() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.settings_sign_out_title)
            .setMessage(R.string.settings_sign_out_message)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.settings_sign_out_confirm) { _, _ -> answer(SettingsActivity.RESULT_SIGNED_OUT) }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
    }
}
