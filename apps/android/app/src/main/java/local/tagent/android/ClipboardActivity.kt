package local.tagent.android

import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.widget.Toast
import local.tagent.android.core.ClipList

/**
 * App settings › Shared clipboard ("Phase 2: the Android app" in docs/design/shared-clipboard.md): this phone's switch (kept on the engine, where the
 * app's page lists it next to the computers), a send button, the tile, and what receiving needs.
 */
class ClipboardActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_clipboard

    private var state: ClipList? = null
    private var answered = false

    override fun onResume() {
        super.onResume()
        answered = false
        build()
        val base = engineBase()
        if (base == null) {
            answered = true
            build()
            return
        }
        ClipboardSync.receive(this, base) { list ->
            if (isFinishing || isDestroyed) return@receive
            state = list
            answered = true
            build()
        }
    }

    private fun build() {
        list.removeAllViews()
        note(getString(R.string.clipboard_intro))
        val now = state
        val line = when {
            !answered -> R.string.clipboard_state_loading
            now == null -> R.string.settings_engine_no_answer
            !now.enabled -> R.string.clipboard_state_app_off
            now.share -> R.string.clipboard_state_on
            else -> R.string.clipboard_state_paused
        }
        val item = switchRow(getString(R.string.clipboard_switch), getString(line), now?.share ?: ClipboardSync.shares(this)) { toggle ->
            val base = engineBase()
            val wanted = toggle.isChecked
            if (base == null) {
                toggle.isChecked = !wanted
            } else {
                ClipboardSync.setShare(this, base, wanted) { ok ->
                    if (isFinishing || isDestroyed) return@setShare
                    if (ok) state = state?.copy(share = wanted) else Toast.makeText(this, R.string.clipboard_switch_failed, Toast.LENGTH_SHORT).show()
                    build()
                }
            }
        }
        item.toggle.isEnabled = answered && now != null
        item.view.isEnabled = item.toggle.isEnabled
        if (!store.notificationsEnabled) {
            note(getString(R.string.clipboard_needs_notifications), error = true)
            row(getString(R.string.settings_notifications), null) { startActivity(forward(NotificationsActivity::class.java)) }
        }

        val needsBall = !accessibilityServiceOn(FloatBallService::class.java.name)
        val detail = getString(R.string.clipboard_bubble_detail) + if (needsBall) "\n" + getString(R.string.clipboard_bubble_needs_ball) else ""
        switchRow(getString(R.string.clipboard_bubble_switch), detail, ClipboardSync.bubbleOn(this)) { toggle -> ClipboardSync.setBubble(this, toggle.isChecked) }

        section(R.string.clipboard_section_send)
        actionRow(getString(R.string.clipboard_send), getString(R.string.clipboard_send_detail), R.string.clipboard_send_button) {
            startActivity(ClipboardSendActivity.intent(this))
        }
        if (Build.VERSION.SDK_INT >= 33) row(getString(R.string.clipboard_add_tile), getString(R.string.clipboard_add_tile_detail)) { addTile() }
        note(getString(R.string.clipboard_outro))
    }

    private fun addTile() {
        if (Build.VERSION.SDK_INT < 33) return
        val manager = getSystemService(StatusBarManager::class.java) ?: return
        manager.requestAddTileService(
            ComponentName(this, ClipboardTile::class.java), getString(R.string.clipboard_send), Icon.createWithResource(this, R.drawable.ic_clipboard), mainExecutor,
        ) { result ->
            if (result == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED) Toast.makeText(this, R.string.clipboard_tile_there, Toast.LENGTH_SHORT).show()
        }
    }
}
