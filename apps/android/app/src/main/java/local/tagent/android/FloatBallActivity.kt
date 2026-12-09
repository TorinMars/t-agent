package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.View
import android.widget.LinearLayout
import local.tagent.android.core.BallBadge
import local.tagent.android.core.BallStatus
import local.tagent.android.core.DotColor
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.LastPick
import local.tagent.android.core.StatusScreen

/**
 * App settings › Floating ball ("Settings" in docs/design/android-floating-ball.md): what the ball is, the state of its accessibility service with "Open
 * settings", the Android 13 hint, the capabilities the mouse's screenshots need, "Show the ball", the status dot (its switch, the state in words and its
 * three colours), how each form works (with a drawing of its look), and what the mouse's last selection found ("Last selection"). Built again whenever the screen comes back (the person turns the service on in Android's settings); the state
 * in words follows each change while the screen is shown ([BallStatusWatch]).
 */
class FloatBallActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_float_ball

    /** The rows of the state in words: built again on their own at each change. */
    private var statusBox: LinearLayout? = null
    private var status: BallStatus? = null
    private val watch by lazy { BallStatusWatch(this) { next -> status = next; buildStatus() } }

    override fun onStart() {
        super.onStart()
        build()
        watch.start()
    }

    override fun onStop() {
        watch.stop()
        super.onStop()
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
        switchRow(getString(R.string.settings_float_ball_dot), getString(R.string.settings_float_ball_dot_detail), settings.statusDot) { toggle ->
            settings.statusDot = toggle.isChecked
            FloatBallHub.settingsChanged()
        }
        statusBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }.also { list.addView(it) }
        buildStatus()
        // The three colours, with the ball's own dots.
        for ((color, title, detail) in listOf(
            Triple(DotColor.GREEN, R.string.settings_float_ball_dot_green, R.string.settings_float_ball_dot_green_detail),
            Triple(DotColor.AMBER, R.string.settings_float_ball_dot_amber, R.string.settings_float_ball_dot_amber_detail),
            Triple(DotColor.RED, R.string.settings_float_ball_dot_red, R.string.settings_float_ball_dot_red_detail),
        )) {
            val item = row(getString(title), getString(detail))
            item.icon.setImageDrawable(DotIcon(color))
            item.icon.visibility = View.VISIBLE
        }
        section(R.string.settings_float_ball_forms)
        // How each form works, with a small drawing of its look (the ball's own drawing: plain; plain with the Wheel badge).
        for ((wheel, title, detail) in listOf(
            Triple(false, R.string.settings_float_ball_normal, R.string.settings_float_ball_normal_detail),
            Triple(true, R.string.settings_float_ball_wheel, R.string.settings_float_ball_wheel_detail),
        )) {
            val item = row(getString(title), getString(detail))
            item.icon.setImageDrawable(LookIcon(wheel))
            item.icon.visibility = View.VISIBLE
        }
        // What the last press of the mouse outside the terminal found and what its read cost ("Last selection" in the design document): in this
        // process's memory only, numbers and the app's package, never the screen's text. Copy puts it on the clipboard for a bug report.
        val last = LastPick.report
        if (last == null) {
            row(getString(R.string.settings_float_ball_last), getString(R.string.settings_float_ball_last_none))
        } else {
            actionRow(getString(R.string.settings_float_ball_last), last.summary(), R.string.settings_skip_copy) {
                copy(getString(R.string.settings_float_ball_last), last.text())
            }
        }
    }

    /**
     * The state in words, the same as the dot: "Nothing to show" with nothing on, one row while everything works, else one row for each part that does not
     * (the worst first), each opening the screen that explains it (Notifications, or the VPN).
     */
    private fun buildStatus() {
        val box = statusBox ?: return
        box.removeAllViews()
        parent = box
        try {
            val now = status
            when {
                now == null -> row(getString(R.string.settings_float_ball_status), getString(R.string.settings_float_ball_status_none))
                now.problems.isEmpty() -> {
                    val words = now.parts.joinToString(" · ") { BallStatusWatch.words(this, it) }
                    row(getString(R.string.settings_float_ball_status), getString(R.string.settings_float_ball_status_working, words)).icon.apply {
                        setImageDrawable(DotIcon(DotColor.GREEN))
                        visibility = View.VISIBLE
                    }
                }
                else -> for (part in now.problems) {
                    val item = row(getString(R.string.settings_float_ball_status), BallStatusWatch.words(this, part)) { open(part.screen) }
                    item.icon.setImageDrawable(DotIcon(part.color))
                    item.icon.visibility = View.VISIBLE
                }
            }
        } finally {
            parent = null
        }
    }

    private fun open(screen: StatusScreen) {
        when (screen) {
            StatusScreen.NOTIFICATIONS -> startActivity(forward(NotificationsActivity::class.java))
            StatusScreen.VPN -> startActivity(Intent(this, VpnActivity::class.java).putExtra(VpnActivity.EXTRA_BASE, engineBase()))
        }
    }

    /**
     * The look of a form as a row's 24 dp icon: the ball's plain disc at 3/4 size (24 dp), with the Wheel badge for the Wheel, drawn by the ball's own
     * code ([BallView.drawDisc], [BallView.drawBadge]) at the ball's rest opacity.
     */
    private inner class LookIcon(private val wheel: Boolean) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val size = dp(24)

        override fun draw(canvas: Canvas) {
            val density = resources.displayMetrics.density
            val scale = 0.75f
            val radius = BallView.BALL_DP / 2f * density * scale
            val x = bounds.exactCenterX()
            val y = bounds.exactCenterY()
            val fill = BallView.FILL
            BallView.drawDisc(canvas, paint, x, y, radius, Color.argb((BallView.REST_ALPHA * 255).toInt(), Color.red(fill), Color.green(fill), Color.blue(fill)), density)
            if (wheel) {
                val (bx, by) = BallBadge.centre(BallView.BALL_DP)
                BallView.drawBadge(this@FloatBallActivity, canvas, paint, x + bx * density * scale, y + by * density * scale, density * scale)
            }
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }

    /** A status dot as a row's 24 dp icon, drawn as the ball draws it ([BallView.drawDot]). */
    private inner class DotIcon(private val color: DotColor) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val size = dp(24)

        override fun draw(canvas: Canvas) {
            BallView.drawDot(this@FloatBallActivity, canvas, paint, bounds.exactCenterX(), bounds.exactCenterY(), color, resources.displayMetrics.density)
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }
}
