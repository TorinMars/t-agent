package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.os.Build
import androidx.core.content.ContextCompat
import local.tagent.android.core.FloatBallSettings

/**
 * App settings › Floating ball ("Settings" in docs/design/android-floating-ball.md): what the ball is, the state of its accessibility service with "Open
 * settings", the Android 13 hint, the capabilities the mouse's screenshots need, "Show the ball", and how each form works. Built again whenever the screen comes back (the person turns the service on in
 * Android's settings).
 */
class FloatBallActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_float_ball

    override fun onStart() {
        super.onStart()
        build()
    }

    private fun build() {
        list.removeAllViews()
        row(getString(R.string.settings_float_ball_intro), null)
        val on = accessibilityServiceOn(FloatBallService::class.java.name)
        actionRow(getString(R.string.settings_skip_state), getString(if (on) R.string.settings_skip_state_on else R.string.settings_skip_state_off), R.string.settings_skip_open) {
            openAccessibilitySettings()
        }
        // Android 13 and later grey the switch out for an app from outside a store: the same hint as for skipping ads.
        if (!on && Build.VERSION.SDK_INT >= 33) {
            actionRow(getString(R.string.settings_skip_restricted), getString(R.string.settings_skip_restricted_detail), R.string.settings_skip_restricted_open) { openAppDetails() }
        }
        // The mouse's screenshots and text need capabilities that a service turned on before this version may not have yet (Android grants them
        // when it is turned on): asked of Android, and said when they are missing.
        if (on) {
            val granted = AccessibilityState.capabilities(this, FloatBallService::class.java.name) ?: 0
            if (Build.VERSION.SDK_INT < 30) {
                row(getString(R.string.settings_float_ball_needs_android_11), null)
            } else if (granted and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT == 0 ||
                granted and AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT == 0
            ) {
                actionRow(getString(R.string.settings_float_ball_capabilities), getString(R.string.settings_float_ball_capabilities_detail), R.string.settings_skip_open) {
                    openAccessibilitySettings()
                }
            }
        }
        val settings = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS))
        switchRow(getString(R.string.settings_float_ball_show), getString(R.string.settings_float_ball_show_detail), settings.show) { toggle ->
            settings.show = toggle.isChecked
            FloatBallHub.settingsChanged()
        }
        section(R.string.settings_float_ball_forms)
        // How each form works, with its icon (the ball's own drawables).
        for ((icon, title, detail) in listOf(
            Triple(R.drawable.ic_ball_normal, R.string.settings_float_ball_normal, R.string.settings_float_ball_normal_detail),
            Triple(R.drawable.ic_ball_wheel, R.string.settings_float_ball_wheel, R.string.settings_float_ball_wheel_detail),
            Triple(R.drawable.ic_ball_cursor, R.string.settings_float_ball_mouse, R.string.settings_float_ball_mouse_detail),
        )) {
            val item = row(getString(title), getString(detail))
            val drawable = ContextCompat.getDrawable(this, icon)?.mutate()
            drawable?.setTint(getColor(R.color.on_surface_medium))
            item.title.setCompoundDrawablesRelativeWithIntrinsicBounds(drawable, null, null, null)
            item.title.compoundDrawablePadding = dp(16)
        }
    }
}
