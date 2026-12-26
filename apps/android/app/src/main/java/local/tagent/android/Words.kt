package local.tagent.android

import android.content.Context
import local.tagent.android.core.AskKind
import local.tagent.android.core.AskWord
import local.tagent.android.core.BluetoothDevices
import local.tagent.android.core.ClipSend
import local.tagent.android.core.Capture
import local.tagent.android.core.FanButton
import local.tagent.android.core.FanGroup
import local.tagent.android.core.GestureSlot
import local.tagent.android.core.EngineNodes
import local.tagent.android.core.FetchFailure
import local.tagent.android.core.FetchReason
import local.tagent.android.core.GestureAction
import local.tagent.android.core.ImportProblem
import local.tagent.android.core.MainEngineOnly
import local.tagent.android.core.Notices
import local.tagent.android.core.PairingError
import local.tagent.android.core.PickOutcome
import local.tagent.android.core.PickReport
import local.tagent.android.core.SelectFailover
import local.tagent.android.core.PlaylistImportException
import local.tagent.android.core.SkipRulesTransfer
import local.tagent.android.core.UnreachableLine
import local.tagent.android.core.UnreachableReason
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnEngine

/**
 * The words of the core's results ("The Android app" in docs/design/interface-language.md): the pure models under core/ return reasons and kinds, never
 * English sentences, and this maps each one to its string resource, so every text of the app is in res/values and its translations.
 */
object Words {
    /** What kind of thing an item asks: the start of the notification's title. */
    fun askKind(kind: AskKind): Int = when (kind) {
        AskKind.REMINDER -> R.string.ask_kind_reminder
        AskKind.REVIEW -> R.string.ask_kind_review
        AskKind.SIGNIN -> R.string.ask_kind_signin
        AskKind.RESTART -> R.string.ask_kind_restart
        AskKind.ERROR -> R.string.ask_kind_error
        AskKind.PERMISSION -> R.string.ask_kind_permission
        AskKind.QUESTION -> R.string.ask_kind_question
    }

    fun askAction(word: AskWord): Int = when (word) {
        AskWord.MARK_DONE -> R.string.ask_action_done
        AskWord.IT_WAS_ME -> R.string.ask_action_it_was_me
        AskWord.LATER -> R.string.ask_action_later
        AskWord.CONFIRM -> R.string.ask_action_confirm
        AskWord.SEND_BACK -> R.string.ask_action_send_back
        AskWord.OPEN_SESSION -> R.string.ask_action_open_session
        AskWord.OPEN_LINK -> R.string.ask_action_open_link
        AskWord.REPLY -> R.string.ask_action_reply
        AskWord.HANDLED -> R.string.ask_action_handled
        AskWord.NOT_ME -> R.string.ask_action_not_me
        AskWord.SHOW_SESSIONS -> R.string.ask_action_show_sessions
    }

    /** The caption over the paired devices that are not listed as connected. */
    fun pairedHeading(heading: BluetoothDevices.PairedHeading): Int = when (heading) {
        BluetoothDevices.PairedHeading.NOT_CONNECTED -> R.string.bt_battery_section_paired
        BluetoothDevices.PairedHeading.UNTOLD -> R.string.bt_battery_section_paired_untold
    }

    fun pairedDetail(heading: BluetoothDevices.PairedHeading): Int? = when (heading) {
        BluetoothDevices.PairedHeading.NOT_CONNECTED -> null
        BluetoothDevices.PairedHeading.UNTOLD -> R.string.bt_battery_paired_untold_detail
    }

    fun noConnectedDevice(heading: BluetoothDevices.PairedHeading): Int = when (heading) {
        BluetoothDevices.PairedHeading.NOT_CONNECTED -> R.string.bt_battery_devices_none
        BluetoothDevices.PairedHeading.UNTOLD -> R.string.bt_battery_devices_none_seen
    }

    /** What the toast says after a send to the shared clipboard. */
    fun clipSend(context: Context, result: ClipSend): String = context.getString(
        when (result) {
            ClipSend.SENT -> R.string.clipboard_sent
            ClipSend.ALREADY -> R.string.clipboard_already
            ClipSend.EMPTY -> R.string.clipboard_empty
            ClipSend.TOO_LARGE -> R.string.clipboard_too_large
            ClipSend.OFF -> R.string.clipboard_state_app_off
            ClipSend.PAUSED -> R.string.clipboard_state_paused
            ClipSend.UNSUPPORTED -> R.string.clipboard_unsupported
            ClipSend.NOT_SIGNED_IN -> R.string.clipboard_not_signed_in
            ClipSend.MAIN_ENGINE_ONLY -> R.string.clipboard_main_engine
            ClipSend.FAILED -> R.string.clipboard_failed
        },
    )

    fun pairing(context: Context, reason: PairingError): String = context.getString(
        when (reason) {
            PairingError.NOT_A_LINK -> R.string.pair_error_not_a_link
            PairingError.TOO_LONG -> R.string.pair_error_too_long
            PairingError.NOT_PAIRING -> R.string.pair_error_not_pairing
            PairingError.DAMAGED -> R.string.pair_error_damaged
            PairingError.OTHER_VERSION -> R.string.pair_error_other_version
            PairingError.NO_NAME -> R.string.pair_error_no_name
            PairingError.NO_ID -> R.string.pair_error_no_id
            PairingError.ADDRESS_COUNT -> R.string.pair_error_address_count
            PairingError.BAD_ADDRESS -> R.string.pair_error_bad_address
            PairingError.NO_PATH -> R.string.pair_error_no_path
            PairingError.NO_CODE -> R.string.pair_error_no_code
            PairingError.NO_EXPIRY -> R.string.pair_error_no_expiry
        },
    )

    /** Why the engine could not get the app from GitHub (an unknown code of a newer engine is shown as it is). */
    fun fetch(context: Context, reason: FetchReason?): String = when (reason?.failure ?: FetchFailure.UNKNOWN) {
        FetchFailure.UNKNOWN -> context.getString(R.string.fetch_error_unknown)
        FetchFailure.NOT_RELEASED -> context.getString(R.string.fetch_error_not_released)
        FetchFailure.HTTP -> context.getString(R.string.fetch_error_http, reason!!.detail)
        FetchFailure.HASH -> context.getString(R.string.fetch_error_hash)
        FetchFailure.SIZE -> context.getString(R.string.fetch_error_size)
        FetchFailure.META -> context.getString(R.string.fetch_error_meta)
        FetchFailure.UNTRUSTED -> context.getString(R.string.fetch_error_untrusted)
        FetchFailure.TIMEOUT -> context.getString(R.string.fetch_error_timeout)
        FetchFailure.WRITE -> context.getString(R.string.fetch_error_write)
        FetchFailure.REPOSITORY -> context.getString(R.string.fetch_error_repository)
        FetchFailure.FAILED -> context.getString(R.string.fetch_error_failed)
        FetchFailure.OTHER -> reason!!.detail
    }

    /** The main engine's name as the engine gave it, or the words for "the main engine" when it gave none ([MainEngineOnly.UNNAMED]). */
    fun mainEngine(context: Context, name: String): String = if (name == MainEngineOnly.UNNAMED) context.getString(R.string.main_engine_unnamed) else name

    /** Why the engine gave no VPN profile, for the status line of the VPN screen; [hasCopy] adds that the saved profile is used. */
    fun vpnProfile(context: Context, reason: VpnEngine.Failure, hasCopy: Boolean, main: String? = null): String {
        val text = when (reason) {
            VpnEngine.Failure.NO_SUBSCRIPTION -> return context.getString(R.string.vpn_profile_error_no_subscription)
            VpnEngine.Failure.UNREADABLE -> return context.getString(R.string.vpn_profile_error_unreadable) // it says itself that the last copy stays
            VpnEngine.Failure.UNAVAILABLE -> context.getString(R.string.vpn_profile_error_unavailable)
            VpnEngine.Failure.SIGN_IN -> context.getString(R.string.vpn_profile_error_sign_in)
            VpnEngine.Failure.UNREACHABLE -> context.getString(R.string.vpn_profile_error_unreachable)
            VpnEngine.Failure.OTHER -> context.getString(R.string.vpn_profile_error_other)
            VpnEngine.Failure.MAIN_ENGINE_ONLY -> context.getString(R.string.vpn_profile_error_main_only, mainEngine(context, main ?: MainEngineOnly.UNNAMED))
        }
        return if (hasCopy) context.getString(R.string.vpn_profile_copy_used, text) else text
    }

    /** "just now", "2 min ago", "3 h ago". */
    fun ago(context: Context, ago: EngineNodes.Ago): String = when (ago.unit) {
        EngineNodes.AgoUnit.NOW -> context.getString(R.string.ago_now)
        EngineNodes.AgoUnit.MINUTES -> context.getString(R.string.ago_minutes, ago.count)
        EngineNodes.AgoUnit.HOURS -> context.getString(R.string.ago_hours, ago.count)
    }

    /** The extra line under "Can't reach <engine>" in App settings › Notifications: "Last try 2 min ago: connection refused". */
    fun unreachable(context: Context, line: UnreachableLine): String = context.getString(
        R.string.settings_notify_unreachable_why,
        ago(context, line.ago),
        when (line.reason.kind) {
            UnreachableReason.Kind.READ_TIMEOUT -> context.getString(R.string.unreachable_read_timeout)
            UnreachableReason.Kind.CONNECT_TIMEOUT -> context.getString(R.string.unreachable_connect_timeout)
            UnreachableReason.Kind.NO_HOST -> context.getString(R.string.unreachable_no_host)
            UnreachableReason.Kind.REFUSED -> context.getString(R.string.unreachable_refused)
            UnreachableReason.Kind.NO_ROUTE -> context.getString(R.string.unreachable_no_route)
            UnreachableReason.Kind.CONNECT_FAILED -> context.getString(R.string.unreachable_connect_failed)
            UnreachableReason.Kind.RESET -> context.getString(R.string.unreachable_reset)
            UnreachableReason.Kind.CERTIFICATE -> context.getString(R.string.unreachable_certificate)
            UnreachableReason.Kind.TLS -> context.getString(R.string.unreachable_tls)
            UnreachableReason.Kind.HTTP -> context.getString(R.string.unreachable_http, line.reason.status ?: 0)
            UnreachableReason.Kind.BAD_ANSWER -> context.getString(R.string.unreachable_bad_answer)
            UnreachableReason.Kind.NO_LOGIN -> context.getString(R.string.unreachable_no_login)
            UnreachableReason.Kind.OTHER -> context.getString(R.string.unreachable_other)
        },
    )

    /** The line of the engine's core on the VPN screen. */
    fun engineCore(context: Context, line: EngineNodes.CoreLine): String = when (line.state) {
        EngineNodes.CoreState.UNSUPPORTED -> context.getString(R.string.vpn_engine_core_unsupported)
        EngineNodes.CoreState.OFF -> context.getString(R.string.vpn_engine_core_off)
        EngineNodes.CoreState.DOWNLOADING -> context.getString(R.string.vpn_engine_core_downloading, line.detail.orEmpty())
        EngineNodes.CoreState.FAILED -> context.getString(R.string.vpn_engine_core_failed, line.detail ?: context.getString(R.string.vpn_engine_core_download_failed))
        EngineNodes.CoreState.READY -> context.getString(R.string.vpn_engine_core_ready, line.detail.orEmpty())
        EngineNodes.CoreState.READY_RUNNING -> context.getString(R.string.vpn_engine_core_running, line.detail.orEmpty())
        EngineNodes.CoreState.NOT_DOWNLOADED -> context.getString(R.string.vpn_engine_core_not_downloaded)
    }

    /** "Nodes tested 2 min ago by T01: Auto → HK 01 + 2 more". */
    fun nodesTested(context: Context, tested: EngineNodes.Tested, engineName: String): String {
        val choice = tested.choice
        val first = context.getString(R.string.vpn_engine_choice, choice.group, choice.proxy)
        val all = if (choice.more > 0) context.resources.getQuantityString(R.plurals.vpn_engine_choice_more, choice.more, first, choice.more) else first
        return context.getString(R.string.vpn_engine_tested, ago(context, EngineNodes.ago(tested.agoMs)), engineName, all)
    }

    fun nodeHealth(context: Context, counts: SelectFailover.Counts, agoMs: Long): String =
        context.getString(R.string.vpn_engine_health_value, counts.working, counts.dead, ago(context, EngineNodes.ago(agoMs)))

    /** "GPT: switched from A to B (A not reachable from the engine)", or the return to the person's pick. */
    fun selectSwitch(context: Context, switch: SelectFailover.Switch, phoneFailed: Boolean = false): String =
        if (switch.back) context.getString(R.string.vpn_engine_switch_back, switch.group, switch.to, switch.from)
        else context.getString(if (phoneFailed) R.string.vpn_engine_switch_failed else R.string.vpn_engine_switch_dead, switch.group, switch.from, switch.to)

    /** The hint of a run in engine mode ([EngineMode.hint]): "T01 not reachable for 3 min: nodes are not being tested. Turn off ..."; [minutes] since the cause began. */
    fun engineHint(context: Context, reason: local.tagent.android.core.EngineMode.Reason, engine: String, minutes: Long): String = context.getString(
        when (reason) {
            local.tagent.android.core.EngineMode.Reason.UNREACHABLE -> R.string.vpn_engine_hint_unreachable
            local.tagent.android.core.EngineMode.Reason.STALE -> R.string.vpn_engine_hint_stale
        },
        engine, minutes.toInt(),
    )

    fun phoneLine(context: Context, line: EngineNodes.PhoneLine): String = context.getString(
        when (line) {
            EngineNodes.PhoneLine.STARTING_POINT -> R.string.vpn_engine_starting_point
            EngineNodes.PhoneLine.CHOICE_OFF -> R.string.vpn_engine_phone_choice_off
            EngineNodes.PhoneLine.SWITCH_OFF -> R.string.vpn_engine_phone_switch_off
            EngineNodes.PhoneLine.NOT_ASKED -> R.string.vpn_engine_phone_not_asked
        },
    )

    /** The one line under the Apps row of the VPN screen: all apps, only the selected ones, all but the selected ones. */
    fun vpnApps(context: Context, selection: VpnApps.Selection): String {
        val count = selection.packages.size
        return when (selection.mode) {
            VpnApps.Mode.ALL -> context.getString(R.string.vpn_apps_mode_all)
            VpnApps.Mode.ALLOW -> context.resources.getQuantityString(R.plurals.vpn_apps_summary_allow, count, count)
            VpnApps.Mode.DENY -> context.resources.getQuantityString(R.plurals.vpn_apps_summary_deny, count, count)
        }
    }

    /** Why a rule of a LiTiaotiao file was not converted. */
    private fun skipReason(context: Context, reason: SkipRulesTransfer.SkipReason?): String = context.getString(
        when (reason ?: SkipRulesTransfer.SkipReason.INVALID) {
            SkipRulesTransfer.SkipReason.BAD_RULE -> R.string.skip_reason_bad_rule
            SkipRulesTransfer.SkipReason.EMPTY_TRIGGER -> R.string.skip_reason_empty_trigger
            SkipRulesTransfer.SkipReason.TOO_MANY_TRIGGERS -> R.string.skip_reason_too_many_triggers
            SkipRulesTransfer.SkipReason.EMPTY_ACTION -> R.string.skip_reason_empty_action
            SkipRulesTransfer.SkipReason.TEXT_TOO_LONG -> R.string.skip_reason_text_too_long
            SkipRulesTransfer.SkipReason.BROKEN_VALUE -> R.string.skip_reason_broken_value
            SkipRulesTransfer.SkipReason.BAD_HASH -> R.string.skip_reason_bad_hash
            SkipRulesTransfer.SkipReason.INVALID -> R.string.skip_reason_invalid
        },
    )

    /** The lines of "What was converted" (a LiTiaotiao file). */
    fun skipSummary(context: Context, lines: List<SkipRulesTransfer.SummaryLine>): List<String> = lines.map { line ->
        when (line.kind) {
            SkipRulesTransfer.LineKind.APPS -> context.getString(R.string.skip_summary_apps, line.count)
            SkipRulesTransfer.LineKind.CONVERTED -> context.getString(R.string.skip_summary_converted, line.count)
            SkipRulesTransfer.LineKind.SKIPPED -> context.getString(R.string.skip_summary_skipped, line.count)
            SkipRulesTransfer.LineKind.RULE_SKIPPED -> context.getString(R.string.skip_summary_rule_skipped, line.app, line.rule, skipReason(context, line.reason))
            SkipRulesTransfer.LineKind.MORE -> context.getString(R.string.skip_summary_more)
            SkipRulesTransfer.LineKind.APP_SKIPPED -> context.getString(R.string.skip_summary_app_skipped, line.app, skipReason(context, line.reason))
            SkipRulesTransfer.LineKind.REPAIRED -> context.getString(R.string.skip_summary_repaired, line.count)
            SkipRulesTransfer.LineKind.IGNORED_FLAGS -> context.getString(R.string.skip_summary_ignored_flags, line.flags.joinToString(context.getString(R.string.list_separator)))
            SkipRulesTransfer.LineKind.IGNORED_KEYS -> context.getString(R.string.skip_summary_ignored_keys, line.count)
        }
    }

    /** Why a playlists file of T-Music was refused, for "Nothing was imported". */
    fun importProblem(context: Context, e: PlaylistImportException): String {
        val list = if (e.inFavourites) context.getString(R.string.music_favourites) else context.getString(R.string.music_import_in_playlist, e.playlist.orEmpty())
        return when (e.problem) {
            ImportProblem.TOO_LARGE -> context.getString(R.string.music_import_too_large)
            ImportProblem.NOT_JSON -> context.getString(R.string.music_import_not_json)
            ImportProblem.NOT_PLAYLISTS -> context.getString(R.string.music_import_not_playlists)
            ImportProblem.NO_VERSION -> context.getString(R.string.music_import_no_version)
            ImportProblem.NEWER -> context.getString(R.string.music_import_newer, e.number)
            ImportProblem.EMPTY -> context.getString(R.string.music_import_empty)
            ImportProblem.LISTS_NOT_LIST -> context.getString(R.string.music_import_lists_not_list)
            ImportProblem.TOO_MANY_PLAYLISTS -> context.getString(R.string.music_import_too_many_playlists, e.number)
            ImportProblem.PLAYLIST_NOT_OBJECT -> context.getString(R.string.music_import_playlist_not_object, e.number)
            ImportProblem.PLAYLIST_NO_NAME -> context.getString(R.string.music_import_playlist_no_name, e.number)
            ImportProblem.SONGS_NOT_LIST -> context.getString(R.string.music_import_songs_not_list, list)
            ImportProblem.TOO_MANY_SONGS -> context.getString(R.string.music_import_too_many_songs, list, e.number)
            ImportProblem.SONG_NOT_OBJECT -> context.getString(R.string.music_import_song_not_object, list, e.number)
            ImportProblem.SONG_NO_PATH -> context.getString(R.string.music_import_song_no_path, list, e.number)
            ImportProblem.SONG_BAD_PATH -> context.getString(R.string.music_import_song_bad_path, list, e.number)
            ImportProblem.SONG_NO_SIZE -> context.getString(R.string.music_import_song_no_size, list, e.number)
        }
    }

    /** The error of the capture core's answer, or that it did not answer; null when the answer has no error. */
    fun captureError(context: Context, answer: Map<*, *>?): String? = if (answer == null) context.getString(R.string.capture_no_answer) else Capture.error(answer)

    /** The lock screen's version of a notification. */
    fun publicText(context: Context, text: Notices.PublicText): String = context.getString(
        when (text) {
            Notices.PublicText.NEEDS_YOU -> R.string.notify_public_needs_you
            Notices.PublicText.UPDATE -> R.string.notify_public_update
            Notices.PublicText.MESSAGE -> R.string.notify_public_message
        },
    )

    /** The name of a gesture (the settings' rows, and the hint on a fan button's label). */
    fun gestureSlot(slot: GestureSlot): Int = when (slot) {
        GestureSlot.TAP -> R.string.gesture_slot_tap
        GestureSlot.DOUBLE_TAP -> R.string.gesture_slot_double_tap
        GestureSlot.SIDE_SHORT -> R.string.gesture_slot_side_short
        GestureSlot.SIDE_LONG -> R.string.gesture_slot_side_long
        GestureSlot.HOLD -> R.string.gesture_slot_hold
        GestureSlot.UP_SHORT -> R.string.gesture_slot_up_short
        GestureSlot.UP_LONG -> R.string.gesture_slot_up_long
        GestureSlot.DOWN_SHORT -> R.string.gesture_slot_down_short
        GestureSlot.DOWN_LONG -> R.string.gesture_slot_down_long
    }

    /**
     * The name of a button of the long-press fan ("The long-press fan" in docs/design/android-floating-ball.md): an action's own words (T-Agent's says it goes
     * back to the previous app while T-Agent is in front, as the lens's mark does), the ball's buttons', and the keyboard's by what it would do now.
     */
    fun fanTitle(button: FanButton, appInFront: Boolean, keyboardShown: Boolean): Int = when (button) {
        FanButton.OPEN_APP -> if (appInFront) R.string.gesture_back_to_app else R.string.gesture_open_app
        FanButton.HIDE_LINE -> R.string.fan_hide_line
        FanButton.PLACE_LINE -> R.string.fan_place_line
        FanButton.BALL_SETTINGS -> R.string.fan_ball_settings
        FanButton.KEYBOARD -> if (keyboardShown) R.string.fan_keyboard_hide else R.string.fan_keyboard_show
        else -> MouseView.wordsOf(button.action ?: GestureAction.NONE)
    }

    /** What a button of the fan says under its name when no gesture does the same: how a stay-down button is chosen; null for the others. */
    fun fanStay(button: FanButton): Int? = when (button) {
        FanButton.SELECT -> R.string.fan_stay_to_start
        FanButton.PLACE_LINE -> R.string.fan_stay_to_place_line
        else -> null
    }

    /** The icon of a button of the fan: the action's own (the lens mark's) or the fan's own. */
    fun fanIcon(button: FanButton): Int = when (button) {
        FanButton.SELECT -> R.drawable.ic_fan_select
        FanButton.HIDE_LINE -> R.drawable.ic_fan_hide
        FanButton.PLACE_LINE -> R.drawable.ic_fan_place
        FanButton.BALL_SETTINGS -> R.drawable.ic_fan_settings
        FanButton.KEYBOARD -> R.drawable.ic_fan_keyboard
        else -> MouseView.iconOf(button.action ?: GestureAction.NONE) ?: R.drawable.ic_gesture_home
    }

    /** The colour of a group of fan buttons. */
    fun fanColour(group: FanGroup): Int = when (group) {
        FanGroup.SYSTEM -> R.color.fan_system
        FanGroup.CAPTURE -> R.color.fan_capture
        FanGroup.DEVICE -> R.color.fan_device
        FanGroup.APP -> R.color.fan_app
        FanGroup.BALL -> R.color.fan_ball
    }

    /** The second line of "Last selection" (App settings › Floating ball): the result, then the time, the app and what the read cost. Copy keeps English. */
    fun pickSummary(context: Context, report: PickReport): String {
        val res = context.resources
        val result = when (report.outcome) {
            PickOutcome.FOUND -> context.getString(R.string.pick_found)
            PickOutcome.FOUND_LATE -> context.getString(R.string.pick_found_late, report.answeredAfter ?: 0L)
            PickOutcome.NOTHING -> context.getString(R.string.pick_nothing)
            PickOutcome.NOT_READY -> context.getString(R.string.pick_not_ready, report.waited ?: 0L)
            PickOutcome.FAILED -> context.getString(R.string.pick_failed, report.error ?: context.getString(R.string.pick_unknown))
            PickOutcome.NOT_ALLOWED -> context.getString(R.string.pick_not_allowed)
        }
        val cost = if (report.outcome == PickOutcome.NOT_READY && report.asked == 0 && report.nodes == 0) {
            context.getString(R.string.pick_running)
        } else {
            val read = context.getString(
                R.string.pick_cost,
                res.getQuantityString(R.plurals.pick_windows, report.asked, report.asked),
                res.getQuantityString(R.plurals.pick_nodes, report.nodes, report.nodes),
                report.ms,
            )
            if (report.failed > 0) context.getString(R.string.pick_cost_failed, read, res.getQuantityString(R.plurals.pick_node_calls, report.failed, report.failed)) else read
        }
        val app = report.app ?: context.getString(R.string.pick_unknown_app)
        return result + "\n" + listOf(report.clock(), app, cost).joinToString(" · ")
    }
}
