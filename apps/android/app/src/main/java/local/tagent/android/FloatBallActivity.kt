package local.tagent.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.DialogInterface
import android.content.Intent
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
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
import local.tagent.android.core.BallStatus
import local.tagent.android.core.EdgeParts
import local.tagent.android.core.FloatBallSettings
import local.tagent.android.core.GestureAction
import local.tagent.android.core.GestureAssignment
import local.tagent.android.core.GestureSlot
import local.tagent.android.core.LastPick
import local.tagent.android.core.LensLook
import local.tagent.android.core.LensSide
import local.tagent.android.core.LinePage
import local.tagent.android.core.LineLook
import local.tagent.android.core.LineSettings
import local.tagent.android.core.PageSize
import local.tagent.android.core.PartLook
import local.tagent.android.core.StatusScreen
import local.tagent.android.core.TapPass
import local.tagent.android.core.Unavailable
import kotlin.math.roundToInt

/**
 * App settings › Floating ball ("Settings page (2026-12-13)" in docs/design/android-floating-ball.md): what the line is, the state of its accessibility
 * service with "Open settings", the Android 13 hint, the capabilities the tool's screenshots need, "Show the line", the status on the edge (its switch, the
 * state in words and its two colours, drawn as pieces of the line), the gestures (a summary made from the assignment with a small lens, one row per slot
 * with a single-choice dialog, the long press as a fixed row), "Touch and distances" (the line's touch box, its inset and the three long pulls, a slider
 * dialog each; "Reset to defaults"), and what the tool's last selection found ("Last selection"). Everything it reads and writes of the line goes through
 * [LineSettings] and [LinePage] (the migrations of the older keys are theirs). Built again whenever the screen comes back (the person turns the service on in
 * Android's settings) and after each change of a gesture; the state in words follows each change while the screen is shown ([BallStatusWatch]).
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
        row(getString(R.string.settings_float_line_intro), null)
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
        val line = LineSettings(PrefsStore(this, FloatBallSettings.PREFS))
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
        // What each look means, each with a small drawing of the line with all three segments in that look.
        for ((look, title, detail) in listOf(
            Triple(PartLook.WORKING, R.string.settings_float_ball_edge_on, R.string.settings_float_ball_edge_on_detail),
            Triple(PartLook.TRYING, R.string.settings_float_ball_edge_orange, R.string.settings_float_ball_edge_orange_detail),
            Triple(PartLook.NEEDS_YOU, R.string.settings_float_ball_edge_red, R.string.settings_float_ball_edge_red_detail),
            Triple(PartLook.OFF, R.string.settings_float_ball_edge_off, R.string.settings_float_ball_edge_off_detail),
        )) {
            val item = row(getString(title), getString(detail))
            item.icon.setImageDrawable(LineIcon(EdgeParts.all(look)))
            item.icon.visibility = View.VISIBLE
        }
        gestures(settings, on && granted and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT != 0)
        sizes(settings, line)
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
     * The gestures ("Gestures" in docs/design/android-floating-ball.md): what the line does now in short lines (made from the assignment, with a small
     * lens), one row per slot (the gesture, and its action or why this phone cannot do it; "Pull out and hold" also says what it does or that with None there
     * is no pull-out stage), the long press as a fixed row, and "Reset to defaults". A change takes effect at the line's next touch (the service reads the
     * assignment at each one) and is told to the running ball.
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
            setImageDrawable(LensIcon())
            visibility = View.VISIBLE
        }
        for (slot in GestureSlot.entries) {
            val action = now[slot]
            val why = BallGestures.unavailable(action, Build.VERSION.SDK_INT, canScreenshot, ClipboardSync.active(this))
            var words = getString(settingWords(action)) + (why?.let { " · " + getString(reasonOf(it)) } ?: "")
            if (slot == GestureSlot.HOLD) words += "\n" + getString(holdHelp(action))
            val item = row(getString(slotName(slot)), words) { choose(settings, slot, canScreenshot) }
            MouseView.iconOf(action)?.let { withIcon(item, it) }
        }
        row(getString(R.string.gesture_slot_long_press), getString(if (fan) R.string.gesture_show_all_actions else R.string.settings_float_line_place))
    }

    /** What "Pull out and hold" says under its action: the ball comes out after the long pull, or with None there is no pull-out stage ([LinePage.holdHelp]). */
    private fun holdHelp(action: GestureAction): Int = when (LinePage.holdHelp(action)) {
        LinePage.HoldHelp.PULLS_OUT -> R.string.settings_float_line_hold_pulls_out
        LinePage.HoldHelp.NO_PULL_OUT -> R.string.settings_float_line_hold_none
    }

    /**
     * "Touch and distances" ("Settings page (2026-12-13)" in docs/design/android-floating-ball.md): the line's touch box (width and height), its inset and
     * the long pull in each of the three ways ([LinePage.SIZES]), one row each with its value, a slider dialog, and "Reset to defaults" (the gestures' too).
     * A change takes effect at the line's next touch (the box and the inset at once) and is told to the running ball.
     */
    private fun sizes(settings: FloatBallSettings, line: LineSettings) {
        section(R.string.settings_float_ball_sizes)
        for (size in LinePage.SIZES) {
            var words = getString(R.string.settings_float_ball_size_value, size.read(settings, line))
            if (size == PageSize.INSET) words += "\n" + getString(R.string.settings_float_line_inset_help)
            row(getString(sizeName(size)), words) { chooseSize(settings, line, size) }
        }
        row(getString(R.string.settings_float_ball_reset), null) {
            settings.resetGestures()
            LinePage.resetSizes(settings, line)
            FloatBallHub.settingsChanged()
            build()
        }
    }

    /**
     * The dialog of one size (MD2: title, the value, a slider with the size's range and step, "Default" at the start, Cancel and OK). OK stores the
     * value and tells the running ball. While the dialog is open the ball shows what the size measures ([FloatBallHub.showMeasure]): the outline of the
     * line's touch box (also for the inset), or for a long pull a line of its length from the line; it follows the slider (the value is stored as it
     * moves and put back at Cancel), so the person sees what they choose. Under the slider: for a long pull how much a pull really needs where the screen's
     * edge is near, and where the ball comes out (a note, not a setting: [LinePage.pullOutNote], none while "Pull out and hold" is None); for the inset
     * what it is for.
     */
    private fun chooseSize(settings: FloatBallSettings, line: LineSettings, size: PageSize) {
        val value = TextView(this).apply {
            setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Headline6)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val slider = Slider(this).apply {
            valueFrom = size.min.toFloat()
            valueTo = size.max.toFloat()
            stepSize = size.step.toFloat()
            this.value = size.read(settings, line).toFloat()
            labelBehavior = LabelFormatter.LABEL_GONE
            contentDescription = getString(sizeName(size))
        }
        // Under the slider: what a pull needs where the screen's edge shortens the distance (only for a long pull, only while the line is shown).
        val near = TextView(this).apply {
            setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2)
            gravity = Gravity.CENTER_HORIZONTAL
            visibility = if (size.isPull && FloatBallHub.reachDp(size, size.default) != null) View.INVISIBLE else View.GONE
        }
        // Where the ball comes out (a long pull) or what the inset is for: plain supporting text.
        val hold = settings.gestures[GestureSlot.HOLD]
        val support = TextView(this).apply {
            setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2)
            gravity = Gravity.CENTER_HORIZONTAL
            visibility = if (size.isPull && LinePage.pullOutNote(hold, size.default) == null || !size.isPull && size != PageSize.INSET) View.GONE else View.VISIBLE
            if (size == PageSize.INSET) text = getString(R.string.settings_float_line_inset_help)
        }
        fun show() {
            val chosen = slider.value.roundToInt()
            value.text = getString(R.string.settings_float_ball_size_value, chosen)
            if (size.isPull) {
                LinePage.pullOutNote(hold, chosen)?.let { support.text = getString(R.string.settings_float_line_pull_out, it) }
            }
            if (near.visibility != View.GONE) {
                val needed = FloatBallHub.reachDp(size, chosen)
                val shortened = needed != null && needed < chosen
                near.text = if (shortened) getString(R.string.settings_float_ball_near_edge, needed) else ""
                near.visibility = if (shortened) View.VISIBLE else View.INVISIBLE
            }
        }
        val original = size.read(settings, line)
        var confirmed = false
        slider.addOnChangeListener { _, _, _ ->
            size.write(settings, line, slider.value.roundToInt())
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
            addView(support)
        }
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(sizeName(size))
            .setView(body)
            .setNeutralButton(R.string.settings_float_ball_size_default, null)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.ok) { _, _ ->
                confirmed = true
                size.write(settings, line, slider.value.roundToInt())
                FloatBallHub.settingsChanged()
                build()
            }
            .create()
        FloatBallHub.showMeasure(size)
        dialog.setOnDismissListener {
            FloatBallHub.showMeasure(null)
            if (!confirmed) {
                size.write(settings, line, original)
                FloatBallHub.settingsChanged()
            }
        }
        dialog.show()
        // "Default" moves the slider and keeps the dialog open (the neutral button closes it unless its own listener takes the click).
        dialog.getButton(DialogInterface.BUTTON_NEUTRAL).setOnClickListener { slider.value = size.default.toFloat() }
    }

    private fun sizeName(size: PageSize): Int = when (size) {
        PageSize.LINE_WIDTH -> R.string.settings_float_ball_line_width
        PageSize.LINE_HEIGHT -> R.string.settings_float_ball_line_height
        PageSize.INSET -> R.string.settings_float_line_inset
        PageSize.LONG_SIDE -> R.string.settings_float_line_long_side
        PageSize.LONG_UP -> R.string.settings_float_ball_long_up
        PageSize.LONG_DOWN -> R.string.settings_float_ball_long_down
    }

    /** The single-choice dialog of a slot: its actions, those this phone cannot do disabled with the reason; a choice takes effect at once. */
    private fun choose(settings: FloatBallSettings, slot: GestureSlot, canScreenshot: Boolean) {
        val choices = BallGestures.choices(slot)
        val reasons = choices.map { BallGestures.unavailable(it, Build.VERSION.SDK_INT, canScreenshot, ClipboardSync.active(this)) }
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

    /** An action's name in Settings: the lens mark's words, but "Open T-Agent" says both of its ways here, and "Open T-Music" says what it does. */
    private fun settingWords(action: GestureAction): Int = when (action) {
        GestureAction.OPEN_APP -> R.string.gesture_open_app_setting
        GestureAction.OPEN_MUSIC -> R.string.gesture_open_music_setting
        else -> MouseView.wordsOf(action)
    }

    /** What the line does, one short line per lane or tap that does something, made from the assignment; the long press always moves it. */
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
        lines += getString(R.string.gesture_slot_long_press) + ": " + getString(if (fan) R.string.gesture_show_all_actions else R.string.settings_float_line_place)
        return lines.joinToString("\n")
    }

    private fun slotName(slot: GestureSlot): Int = Words.gestureSlot(slot)

    private fun reasonOf(reason: Unavailable): Int = when (reason) {
        Unavailable.NEEDS_ANDROID_9 -> R.string.gesture_needs_android_9
        Unavailable.NEEDS_ANDROID_11 -> R.string.gesture_needs_android_11
        Unavailable.NEEDS_SCREENSHOT_CAPABILITY -> R.string.gesture_needs_screenshot_capability
        Unavailable.NEEDS_SHARED_CLIPBOARD -> R.string.gesture_needs_shared_clipboard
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
            tapPassRow()
            val now = status
            when {
                now == null -> row(getString(R.string.settings_float_ball_status), getString(R.string.settings_float_ball_status_none))
                now.problems.isEmpty() -> {
                    val words = now.parts.joinToString(" · ") { BallStatusWatch.words(this, it) }
                    row(getString(R.string.settings_float_ball_status), getString(R.string.settings_float_ball_status_working, words)).icon.apply {
                        setImageDrawable(LineIcon(EdgeParts.all(PartLook.WORKING)))
                        visibility = View.VISIBLE
                    }
                }
                else -> for (part in now.problems) {
                    val item = row(getString(R.string.settings_float_ball_status), BallStatusWatch.words(this, part)) { open(part.screen) }
                    item.icon.setImageDrawable(LineIcon(EdgeParts.only(part.part, PartLook.of(part.level))))
                    item.icon.visibility = View.VISIBLE
                }
            }
        } finally {
            parent = null
        }
    }

    /** Says when a tap on the line cannot be passed to the app below until the service is turned off and on ([TapPass.needsRestart]). */
    private fun tapPassRow() {
        val granted = AccessibilityState.capabilities(this, FloatBallService::class.java.name)
        val tap = FloatBallSettings(PrefsStore(this, FloatBallSettings.PREFS)).gestures[GestureSlot.TAP]
        val can = granted != null && granted and AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES != 0
        if (!TapPass.needsRestart(accessibilityServiceOn(FloatBallService::class.java.name), tap, can, tapPassOutcomes.failing)) return
        row(getString(R.string.settings_float_ball_status), getString(R.string.settings_float_ball_tap_pass_blocked)) { openAccessibilitySettings() }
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
     * The line as a row's 24 dp icon: the line with the segments of [parts] (null: the plain bar), its height fitted to the icon, drawn by the line's own code
     * ([BallView.drawLine]).
     */
    private inner class LineIcon(private val parts: EdgeParts?) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val size = dp(24)

        override fun draw(canvas: Canvas) {
            // px per dp such that the bar and its two outlines fill the icon's height.
            val scale = bounds.height() / (LineLook.HEIGHT_DP + 2 * LineLook.OUTLINE_DP)
            val w = LineLook.WIDTH_DP * scale
            val h = LineLook.HEIGHT_DP * scale
            val left = bounds.exactCenterX() - w / 2f
            val top = bounds.exactCenterY() - h / 2f
            BallView.drawLine(this@FloatBallActivity, canvas, paint, Area(left, top, left + w, top + h), scale, parts)
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }

    /**
     * The Back lens as a row's 24 dp icon: the lens of the armed stage at the left edge of the icon (the bell of [LensLook.profile] drawn flatter and a
     * little shallower so it reads at this size, [LENS_SCALE_X] across and [LENS_SCALE_Y] along the edge) with the white Back chevron on it ([LensLook.chevron]).
     */
    private inner class LensIcon : Drawable() {
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = LensLook.FILL }
        private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = LensLook.WHITE
        }
        private val lens = Path()
        private val chevron = Path()
        private val size = dp(24)

        override fun draw(canvas: Canvas) {
            val density = resources.displayMetrics.density
            val half = bounds.height() / density / 2f
            // The lens in the icon's own dp: x from the icon's left edge, y from its middle; the bell is cut at the icon's top and bottom.
            val points = LensLook.profile(LensSide.LEFT, 0f, 0f, LensLook.PEAK_DP, LensLook.SIGMA_DP, -half / LENS_SCALE_Y, half / LENS_SCALE_Y)
            lens.reset()
            var i = 0
            while (i < points.size) {
                val x = bounds.left + points[i] * LENS_SCALE_X * density
                val y = bounds.exactCenterY() + points[i + 1] * LENS_SCALE_Y * density
                if (i == 0) lens.moveTo(x, y) else lens.lineTo(x, y)
                i += 2
            }
            lens.close()
            canvas.drawPath(lens, fill)
            val c = LensLook.chevron(LensSide.LEFT, 0f, 0f, LensLook.PEAK_DP * LENS_SCALE_X, scale = LENS_CHEVRON_SCALE)
            chevron.reset()
            chevron.moveTo(bounds.left + c[0] * density, bounds.exactCenterY() + c[1] * density)
            chevron.lineTo(bounds.left + c[2] * density, bounds.exactCenterY() + c[3] * density)
            chevron.lineTo(bounds.left + c[4] * density, bounds.exactCenterY() + c[5] * density)
            stroke.strokeWidth = LensLook.CHEVRON_STROKE_DP * LENS_CHEVRON_SCALE * density
            canvas.drawPath(chevron, stroke)
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) { fill.alpha = alpha; stroke.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { fill.colorFilter = colorFilter; stroke.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }

    private companion object {
        /** The legend draws the edge line this many times larger than it is. */
        const val LEGEND_SCALE = 3

        /** The small lens drawing squeezes the lens to fit a 24 dp icon: its depth and its height (along the edge) are this fraction of the real lens; the chevron is this big. */
        const val LENS_SCALE_X = 0.45f
        const val LENS_SCALE_Y = 0.125f
        const val LENS_CHEVRON_SCALE = 0.5f
    }
}
