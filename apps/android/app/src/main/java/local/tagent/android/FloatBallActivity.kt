package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.DialogInterface
import android.content.Intent
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import com.google.android.material.checkbox.MaterialCheckBox
import android.widget.TextView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.slider.LabelFormatter
import com.google.android.material.slider.Slider
import local.tagent.android.core.Area
import local.tagent.android.core.BallGestures
import local.tagent.android.core.BallPart
import local.tagent.android.core.BallSize
import local.tagent.android.core.BallStatus
import local.tagent.android.core.EdgeParts
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.GestureAction
import local.tagent.android.core.GestureAssignment
import local.tagent.android.core.GestureSlot
import local.tagent.android.core.LastPick
import local.tagent.android.core.LineLook
import local.tagent.android.core.PartLook
import local.tagent.android.core.StatusScreen
import local.tagent.android.core.Unavailable
import local.tagent.android.core.way
import kotlin.math.roundToInt

/**
 * App settings › Floating ball ("Settings" in docs/design/android-floating-ball.md): what the ball is, the state of its accessibility service with "Open
 * settings", the Android 13 hint, the capabilities the tool's screenshots need, "Show the ball", the status on the edge (its switch, the state in words
 * and its two colours), the gestures (a summary made from the assignment, one row per slot with a single-choice dialog, the long press as a fixed row),
 * "Touch and distances" (the edge line's touch box and the long swipe's distances, a slider dialog each; "Reset to defaults"), and what the tool's last
 * selection found ("Last selection"). Built again whenever the screen comes back (the person turns the service on in Android's settings) and after each
 * change of a gesture; the state in words follows each change while the screen is shown ([BallStatusWatch]).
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
        FloatBallHub.showMeasure(null) // the touch box's outline and the measuring line are only for the open size dialog
        super.onStop()
    }

    private fun build() {
        list.removeAllViews()
        row(getString(R.string.settings_float_ball_intro), null)
        val on = accessibilityServiceOn(FloatBallService::class.java.name)
        val granted = if (on) AccessibilityState.capabilities(this, FloatBallService::class.java.name) ?: 0 else 0
        actionRow(getString(R.string.settings_skip_state), getString(if (on) R.string.settings_skip_state_on else R.string.settings_skip_state_off), R.string.settings_skip_open) {
            openAccessibilitySettings()
        }
        // Android 13 and later grey the switch out for an app from outside a store: the same hint as for skipping ads.
        if (!on && Build.VERSION.SDK_INT >= 33) {
            actionRow(getString(R.string.settings_skip_restricted), getString(R.string.settings_skip_restricted_detail), R.string.settings_skip_restricted_open) { openAppDetails() }
        }
        // The tool's screenshots and text need capabilities that a service turned on before this version may not have yet (Android grants them
        // when it is turned on): asked of Android, and said when they are missing.
        if (on) {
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
        // The status on the edge: the switch, the three parts to show (checkboxes, enabled while the switch is on), the state in words, the legend of the line and
        // the looks of a part (working does not need words: it is the light one).
        val partRows = mutableListOf<Pair<Row, MaterialCheckBox>>()
        switchRow(getString(R.string.settings_float_ball_edge), getString(R.string.settings_float_ball_edge_detail), settings.statusEdge) { toggle ->
            settings.statusEdge = toggle.isChecked
            FloatBallHub.settingsChanged()
            for ((item, box) in partRows) enablePart(item, box, toggle.isChecked)
        }
        for (part in BallPart.values()) {
            val (title, detail) = partWords(part)
            val box = MaterialCheckBox(this)
            val item = row(getString(title), getString(detail))
            box.isChecked = settings.statusShows(part)
            box.contentDescription = getString(title)
            (item.view as LinearLayout).addView(box)
            item.view.setPaddingRelative(dp(32), item.view.paddingTop, item.view.paddingEnd, item.view.paddingBottom)
            item.view.setOnClickListener { box.performClick() }
            box.setOnClickListener {
                settings.setStatusShows(part, box.isChecked)
                FloatBallHub.settingsChanged()
            }
            enablePart(item, box, settings.statusEdge)
            partRows += item to box
        }
        statusBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }.also { list.addView(it) }
        buildStatus()
        legend()
        // What each look means, each with a small drawing of the ball with all three arcs in that look.
        for ((look, title, detail) in listOf(
            Triple(PartLook.WORKING, R.string.settings_float_ball_edge_on, R.string.settings_float_ball_edge_on_detail),
            Triple(PartLook.TRYING, R.string.settings_float_ball_edge_orange, R.string.settings_float_ball_edge_orange_detail),
            Triple(PartLook.NEEDS_YOU, R.string.settings_float_ball_edge_red, R.string.settings_float_ball_edge_red_detail),
            Triple(PartLook.OFF, R.string.settings_float_ball_edge_off, R.string.settings_float_ball_edge_off_detail),
        )) {
            val item = row(getString(title), getString(detail))
            item.icon.setImageDrawable(LookIcon(EdgeParts.all(look)))
            item.icon.visibility = View.VISIBLE
        }
        gestures(settings, on && granted and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT != 0)
        sizes(settings)
        // What the last press of the select tool found and what its read cost ("Last selection" in the design document): in this
        // process's memory only, numbers and the app's package, never the screen's text. Copy puts it on the clipboard for a bug report.
        val last = LastPick.report
        if (last == null) {
            row(getString(R.string.settings_float_ball_last), getString(R.string.settings_float_ball_last_none))
        } else {
            actionRow(getString(R.string.settings_float_ball_last), Words.pickSummary(this, last), R.string.settings_skip_copy) {
                copy(getString(R.string.settings_float_ball_last), last.text())
            }
        }
    }

    /**
     * The gestures ("Gestures" in docs/design/android-floating-ball.md): what the ball does now in short lines (made from the assignment), one row per
     * slot (the gesture, and its action or why this phone cannot do it), the long press as a fixed row, and "Reset to defaults". A change takes effect at
     * the ball's next touch (the service reads the assignment at each one) and is told to the running ball.
     */
    private fun gestures(settings: FloatBallSettings, canScreenshot: Boolean) {
        section(R.string.settings_float_ball_gestures)
        val now = settings.gestures
        // The long press ("The long-press fan" in the design document): the fan of all actions, or the ball's move as before; the hints are for the fan.
        val fan = settings.fanOnLongPress
        switchRow(getString(R.string.settings_float_ball_fan), getString(R.string.settings_float_ball_fan_detail), fan) { toggle ->
            settings.fanOnLongPress = toggle.isChecked
            FloatBallHub.settingsChanged()
            build()
        }
        val hints = switchRow(getString(R.string.settings_float_ball_fan_hints), getString(R.string.settings_float_ball_fan_hints_detail), settings.fanHints) { toggle ->
            settings.fanHints = toggle.isChecked
            FloatBallHub.settingsChanged()
        }
        if (!fan) {
            hints.view.alpha = 0.38f
            hints.toggle.isEnabled = false
            hints.view.setOnClickListener(null)
            hints.view.isClickable = false
        }
        row(getString(R.string.settings_float_ball_summary), summary(now, fan)).icon.apply {
            setImageDrawable(LookIcon(null))
            visibility = View.VISIBLE
        }
        for (slot in GestureSlot.entries) {
            val action = now[slot]
            val why = BallGestures.unavailable(action, Build.VERSION.SDK_INT, canScreenshot)
            val words = getString(settingWords(action)) + (why?.let { " · " + getString(reasonOf(it)) } ?: "")
            val item = row(getString(slotName(slot)), words) { choose(settings, slot, canScreenshot) }
            MouseView.iconOf(action)?.let { withIcon(item, it) }
        }
        row(getString(R.string.gesture_slot_long_press), getString(if (fan) R.string.gesture_show_all_actions else R.string.gesture_move_ball))
    }

    /**
     * "Touch and distances" ("Settings" in docs/design/android-floating-ball.md): the edge line's touch box (width and height) and the long swipe's
     * distance in each way, one row each with its value, a slider dialog, and "Reset to defaults" (the gestures' too). A change takes effect at the ball's
     * next touch (the line's box at once) and is told to the running ball.
     */
    private fun sizes(settings: FloatBallSettings) {
        section(R.string.settings_float_ball_sizes)
        for (size in BallSize.entries) {
            row(getString(sizeName(size)), getString(R.string.settings_float_ball_size_value, settings.size(size))) { chooseSize(settings, size) }
        }
        row(getString(R.string.settings_float_ball_reset), null) {
            settings.resetGestures()
            settings.resetSizes()
            FloatBallHub.settingsChanged()
            build()
        }
    }

    /**
     * The dialog of one size (MD2: title, the value, a slider with the size's range and step, "Default" at the start, Cancel and OK at the end). OK stores the
     * value and tells the running ball. While the dialog is open the ball shows what the size measures ([FloatBallHub.showMeasure]): the outline of the
     * line's touch box, or for a long distance a line of the swipe's length from the ball, which comes out of the line for it; it follows the slider
     * (the value is stored as it moves and put back at Cancel), so the person sees what they choose. Where the screen's edge is near, a long distance
     * says how much a swipe from the ball really needs.
     */
    private fun chooseSize(settings: FloatBallSettings, size: BallSize) {
        val value = TextView(this).apply {
            setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Headline6)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val slider = Slider(this).apply {
            valueFrom = size.min.toFloat()
            valueTo = size.max.toFloat()
            stepSize = size.step.toFloat()
            this.value = settings.size(size).toFloat()
            labelBehavior = LabelFormatter.LABEL_GONE
            contentDescription = getString(sizeName(size))
        }
        // Under the slider: what a swipe from the ball needs where the screen's edge shortens the distance (only for a long distance, only while the ball is shown).
        val near = TextView(this).apply {
            setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2)
            gravity = Gravity.CENTER_HORIZONTAL
            visibility = if (size.way != null && FloatBallHub.reachDp(size, size.default) != null) View.INVISIBLE else View.GONE
        }
        fun show() {
            val chosen = slider.value.roundToInt()
            value.text = getString(R.string.settings_float_ball_size_value, chosen)
            val needed = FloatBallHub.reachDp(size, chosen)
            if (near.visibility != View.GONE) {
                val shortened = needed != null && needed < chosen
                near.text = if (shortened) getString(R.string.settings_float_ball_near_edge, needed) else ""
                near.visibility = if (shortened) View.VISIBLE else View.INVISIBLE
            }
        }
        val original = settings.size(size)
        var confirmed = false
        slider.addOnChangeListener { _, _, _ ->
            settings.setSize(size, slider.value.roundToInt())
            FloatBallHub.settingsChanged()
            show()
        }
        show()
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(8), dp(24), 0)
            addView(value)
            addView(slider)
            addView(near)
        }
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(sizeName(size))
            .setView(body)
            .setNeutralButton(R.string.settings_float_ball_size_default, null)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.ok) { _, _ ->
                confirmed = true
                settings.setSize(size, slider.value.roundToInt())
                FloatBallHub.settingsChanged()
                build()
            }
            .create()
        FloatBallHub.showMeasure(size)
        dialog.setOnDismissListener {
            FloatBallHub.showMeasure(null)
            if (!confirmed) {
                settings.setSize(size, original)
                FloatBallHub.settingsChanged()
            }
        }
        dialog.show()
        // "Default" moves the slider and keeps the dialog open (the neutral button closes it unless its own listener takes the click).
        dialog.getButton(DialogInterface.BUTTON_NEUTRAL).setOnClickListener { slider.value = size.default.toFloat() }
    }

    private fun sizeName(size: BallSize): Int = when (size) {
        BallSize.LINE_WIDTH -> R.string.settings_float_ball_line_width
        BallSize.LINE_HEIGHT -> R.string.settings_float_ball_line_height
        BallSize.LONG_LEFT -> R.string.settings_float_ball_long_left
        BallSize.LONG_RIGHT -> R.string.settings_float_ball_long_right
        BallSize.LONG_UP -> R.string.settings_float_ball_long_up
        BallSize.LONG_DOWN -> R.string.settings_float_ball_long_down
    }

    /** The single-choice dialog of a slot: its actions, those this phone cannot do disabled with the reason; a choice takes effect at once. */
    private fun choose(settings: FloatBallSettings, slot: GestureSlot, canScreenshot: Boolean) {
        val choices = BallGestures.choices(slot)
        val reasons = choices.map { BallGestures.unavailable(it, Build.VERSION.SDK_INT, canScreenshot) }
        val labels = choices.mapIndexed { i, action -> getString(settingWords(action)) + (reasons[i]?.let { " (" + getString(reasonOf(it)) + ")" } ?: "") }
        val adapter = object : ArrayAdapter<String>(this, android.R.layout.simple_list_item_single_choice, labels) {
            override fun isEnabled(position: Int): Boolean = reasons[position] == null
            override fun areAllItemsEnabled(): Boolean = false
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                super.getView(position, convertView, parent).apply { alpha = if (reasons[position] == null) 1f else 0.38f }
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(slotName(slot))
            .setSingleChoiceItems(adapter, choices.indexOf(settings.gestures[slot])) { shown, which ->
                if (reasons[which] != null) return@setSingleChoiceItems
                shown.dismiss()
                settings.setGesture(slot, choices[which])
                FloatBallHub.settingsChanged()
                build()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    /** An action's name in Settings: the drag sign's words, but "Open T-Agent" says both of its ways here, and "Open T-Music" says what it does. */
    private fun settingWords(action: GestureAction): Int = when (action) {
        GestureAction.OPEN_APP -> R.string.gesture_open_app_setting
        GestureAction.OPEN_MUSIC -> R.string.gesture_open_music_setting
        else -> MouseView.wordsOf(action)
    }

    /** What the ball does, one short line per lane or tap that does something, made from the assignment; the long press always moves it. */
    private fun summary(a: GestureAssignment, fan: Boolean): String {
        val lines = mutableListOf<String>()
        fun words(action: GestureAction) = getString(settingWords(action))
        fun lane(name: Int, short: GestureSlot, long: GestureSlot) {
            val s = a[short]
            val l = a[long]
            when {
                s == l && s != GestureAction.NONE -> lines += getString(name) + ": " + words(s)
                s != l && s != GestureAction.NONE && l != GestureAction.NONE -> lines += getString(name) + ": " + words(s) + ". " + getString(R.string.gesture_long_one) + ": " + words(l)
                s != GestureAction.NONE -> lines += getString(name) + ", " + getString(R.string.gesture_short) + ": " + words(s)
                l != GestureAction.NONE -> lines += getString(name) + ", " + getString(R.string.gesture_long) + ": " + words(l)
            }
        }
        if (a[GestureSlot.TAP] != GestureAction.NONE) lines += getString(R.string.gesture_slot_tap) + ": " + words(a[GestureSlot.TAP])
        if (a[GestureSlot.DOUBLE_TAP] != GestureAction.NONE) lines += getString(R.string.gesture_slot_double_tap) + ": " + words(a[GestureSlot.DOUBLE_TAP])
        lane(R.string.gesture_lane_side, GestureSlot.SIDE_SHORT, GestureSlot.SIDE_LONG)
        if (a[GestureSlot.HOLD] != GestureAction.NONE) lines += getString(R.string.gesture_slot_hold) + ": " + words(a[GestureSlot.HOLD])
        lane(R.string.gesture_lane_up, GestureSlot.UP_SHORT, GestureSlot.UP_LONG)
        lane(R.string.gesture_lane_down, GestureSlot.DOWN_SHORT, GestureSlot.DOWN_LONG)
        lines += getString(R.string.gesture_slot_long_press) + ": " + getString(if (fan) R.string.gesture_show_all_actions else R.string.gesture_move_ball)
        return lines.joinToString("\n")
    }

    private fun slotName(slot: GestureSlot): Int = Words.gestureSlot(slot)

    private fun reasonOf(reason: Unavailable): Int = when (reason) {
        Unavailable.NEEDS_ANDROID_9 -> R.string.gesture_needs_android_9
        Unavailable.NEEDS_ANDROID_11 -> R.string.gesture_needs_android_11
        Unavailable.NEEDS_SCREENSHOT_CAPABILITY -> R.string.gesture_needs_screenshot_capability
    }

    /**
     * The state in words, the same as the ring: "Nothing to show" with nothing on, one row while everything works, else one row for each part that does
     * not (the worst first), each opening the screen that explains it (Notifications, the VPN or Skip ads). Each row shows the ball as that part makes it look.
     * The rows tell all three parts, whichever the checkboxes show on the ball: they are information, and a tap fixes the part.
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
                        setImageDrawable(LookIcon(EdgeParts.all(PartLook.WORKING)))
                        visibility = View.VISIBLE
                    }
                }
                else -> for (part in now.problems) {
                    val item = row(getString(R.string.settings_float_ball_status), BallStatusWatch.words(this, part)) { open(part.screen) }
                    item.icon.setImageDrawable(LookIcon(EdgeParts.only(part.part, PartLook.of(part.level))))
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
            StatusScreen.SKIP_ADS -> startActivity(forward(SkipAdsActivity::class.java))
        }
    }

    /** The name and the position of a part, for its checkbox row and the legend. */
    private fun partWords(part: BallPart): Pair<Int, Int> = when (part) {
        BallPart.VPN -> R.string.settings_float_ball_part_vpn to R.string.settings_float_ball_part_vpn_detail
        BallPart.NOTIFICATIONS -> R.string.settings_float_ball_part_notifications to R.string.settings_float_ball_part_notifications_detail
        BallPart.SKIP_ADS -> R.string.settings_float_ball_part_skip to R.string.settings_float_ball_part_skip_detail
    }

    /** A part's checkbox row follows the switch: dimmed and not tappable while the status is off. */
    private fun enablePart(item: Row, box: MaterialCheckBox, enabled: Boolean) {
        item.view.isEnabled = enabled
        item.view.isClickable = enabled
        box.isEnabled = enabled
        item.view.alpha = if (enabled) 1f else 0.38f
    }

    /**
     * The legend of the edge line: the line drawn large (3 times, all parts working) with the name of each part beside its segment, so the person sees which
     * segment is which. Vectors drawn by the ball's own code ([BallView.drawLine]).
     */
    private fun legend() {
        val scale = resources.displayMetrics.density * LEGEND_SCALE
        val outline = LineLook.OUTLINE_DP * scale
        val line = object : View(this) {
            override fun onDraw(canvas: Canvas) {
                val bar = Area(outline, outline, outline + LineLook.WIDTH_DP * scale, outline + LineLook.HEIGHT_DP * scale)
                BallView.drawLine(context, canvas, Paint(Paint.ANTI_ALIAS_FLAG), bar, scale, EdgeParts.all(PartLook.WORKING))
            }
        }
        line.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        val labels = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val segment = (LineLook.SEGMENT_DP * LEGEND_SCALE).roundToInt()
        for ((i, part) in BallPart.values().withIndex()) {
            val label = TextView(this).apply {
                setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Subtitle1)
                text = getString(partWords(part).first)
                gravity = Gravity.CENTER_VERTICAL
            }
            // The first label starts at the segment (the outline is above it), the next after a gap of 2 dp (and the two outlines) at the same scale.
            val top = if (i == 0) (LineLook.OUTLINE_DP * LEGEND_SCALE).roundToInt() else (LineLook.GAP_DP * LEGEND_SCALE).roundToInt()
            labels.addView(label, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(segment)).apply { topMargin = dp(top) })
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(16), dp(8), dp(16), dp(8))
            contentDescription = getString(R.string.settings_float_ball_legend)
        }
        val lineWidth = ((LineLook.WIDTH_DP + 2 * LineLook.OUTLINE_DP) * LEGEND_SCALE).roundToInt()
        val lineHeight = ((LineLook.HEIGHT_DP + 2 * LineLook.OUTLINE_DP) * LEGEND_SCALE).roundToInt()
        box.addView(line, LinearLayout.LayoutParams(dp(lineWidth), dp(lineHeight)).apply { marginEnd = dp(32) })
        box.addView(labels)
        list.addView(box)
    }

    /**
     * The look of the ball as a row's 24 dp icon: the ball at 3/4 size (24 dp) at its rest opacity with the ring of [parts] (null: the plain ring), drawn by the ball's own
     * code ([BallView.drawBall]).
     */
    private inner class LookIcon(private val parts: EdgeParts?) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val size = dp(24)

        override fun draw(canvas: Canvas) {
            val scale = resources.displayMetrics.density * 0.75f
            val fill = BallView.withAlpha(BallView.DISC, BallView.REST_ALPHA)
            BallView.drawBall(this@FloatBallActivity, canvas, paint, bounds.exactCenterX(), bounds.exactCenterY(), scale, fill, parts)
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }

    private companion object {
        /** The legend draws the edge line this many times larger than it is. */
        const val LEGEND_SCALE = 3
    }
}
