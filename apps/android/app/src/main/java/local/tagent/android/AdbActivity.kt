package local.tagent.android

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.format.DateUtils
import android.widget.Toast
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.AdbAutoOff
import local.tagent.android.core.AdbMode
import local.tagent.android.core.AdbRemote

/**
 * App settings › Remote ADB ("The screen" in docs/design/android-remote-adb.md): the switch that forwards the phone's adb connection (Wireless debugging) to the
 * main engine, how long it stays on, the state of each part (the adb daemon's ports, the pairing dialog, the connection to the engine, the open adb
 * connections) and the commands to run on the computer, which a tap copies. Built again whenever [AdbRuntime] changes.
 */
class AdbActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_remote_adb

    override fun onStart() {
        super.onStart()
        AdbRuntime.listener = { build() }
        build()
    }

    override fun onStop() {
        AdbRuntime.listener = null
        super.onStop()
    }

    private fun autoOffText(choice: AdbAutoOff) = getString(
        when (choice) {
            AdbAutoOff.MIN30 -> R.string.adb_auto_30m
            AdbAutoOff.HOUR1 -> R.string.adb_auto_1h
            AdbAutoOff.HOUR4 -> R.string.adb_auto_4h
            AdbAutoOff.NEVER -> R.string.adb_auto_never
        },
    )

    private fun build() {
        list.removeAllViews()
        note(getString(R.string.adb_intro))
        val on = AdbRuntime.wanted(this)
        switchRow(getString(R.string.adb_switch), getString(R.string.adb_switch_detail), on) { toggle ->
            if (toggle.isChecked && store.engine == null) {
                toggle.isChecked = false
                Toast.makeText(this, R.string.adb_no_engine, Toast.LENGTH_SHORT).show()
            } else {
                AdbForwardService.setOn(this, toggle.isChecked)
                build()
            }
        }
        val choice = AdbRuntime.autoOff(this)
        val offAt = if (on) AdbRuntime.offAt(this) else null
        val detail = if (offAt != null) getString(R.string.adb_off_at, DateUtils.formatDateTime(this, offAt, DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)) else null
        row(getString(R.string.adb_auto_off), listOfNotNull(autoOffText(choice), detail).joinToString(" · ")) { chooseAutoOff(choice) }

        section(R.string.adb_section_state)
        val ports = AdbRuntime.ports
        row(
            getString(R.string.adb_debugging),
            when {
                !on -> getString(R.string.adb_debugging_idle)
                ports.connect != null -> getString(R.string.adb_debugging_found, ports.connect)
                else -> getString(R.string.adb_debugging_missing)
            },
        )
        actionRow(getString(R.string.adb_open_developer), null, R.string.adb_open) {
            startSettings(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS))
        }
        row(
            getString(R.string.adb_mode),
            when {
                !on -> getString(R.string.adb_debugging_idle)
                ports.mode == AdbMode.TCP -> getString(R.string.adb_mode_tcp, ports.tcp)
                ports.mode == AdbMode.WIRELESS -> getString(R.string.adb_mode_wireless, ports.connect)
                else -> getString(R.string.adb_mode_none)
            },
        )
        row(getString(R.string.adb_pairing), if (on && ports.pair != null) getString(R.string.adb_pairing_open, ports.pair) else getString(R.string.adb_pairing_closed))
        val name = engine?.name ?: getString(R.string.app_name)
        row(
            getString(R.string.adb_engine),
            when {
                !on -> getString(R.string.adb_engine_idle)
                else -> when (AdbRuntime.link) {
                    AdbRuntime.Link.CONNECTED -> getString(R.string.adb_engine_connected, name)
                    AdbRuntime.Link.NOT_MAIN -> getString(R.string.adb_engine_not_main, name)
                    AdbRuntime.Link.REFUSED -> getString(R.string.adb_engine_refused, name)
                    AdbRuntime.Link.UNREACHABLE -> getString(R.string.adb_engine_unreachable, name)
                    AdbRuntime.Link.NO_ENGINE -> getString(R.string.adb_no_engine)
                    else -> getString(R.string.adb_engine_connecting, name)
                }
            },
        )
        row(getString(R.string.adb_connections), getString(R.string.adb_connections_value, if (on) AdbRuntime.engine.connections else 0))

        section(R.string.adb_section_commands)
        note(getString(R.string.adb_commands_note))
        val state = AdbRuntime.engine
        val connected = on && AdbRuntime.link == AdbRuntime.Link.CONNECTED
        val host = ENGINE_HOST
        val pair = if (connected && state.pairPort != null) getString(R.string.adb_cmd_pair, host, state.pairPort) else null
        val connect = if (connected && state.connectPort != null) getString(R.string.adb_cmd_connect, host, state.connectPort) else null
        commandRow(R.string.adb_cmd_pair_title, pair)
        commandRow(R.string.adb_cmd_connect_title, connect)

        section(R.string.adb_section_no_wifi)
        note(getString(R.string.adb_no_wifi_note))
        commandRow(R.string.adb_cmd_tcpip_title, getString(R.string.adb_cmd_tcpip))
    }

    private fun commandRow(title: Int, command: String?) {
        row(getString(title), command ?: getString(R.string.adb_cmd_waiting), if (command == null) null else {
            { copy(getString(title), command) }
        })
    }

    private fun chooseAutoOff(current: AdbAutoOff) {
        val options = AdbAutoOff.entries
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.adb_auto_off)
            .setSingleChoiceItems(options.map { autoOffText(it) }.toTypedArray(), options.indexOf(current)) { dialog, which ->
                AdbRuntime.setAutoOff(this, options[which])
                // The clock of a forwarding that is on starts again from now, with the new choice.
                if (AdbRuntime.wanted(this)) AdbForwardService.setOn(this, true)
                dialog.dismiss()
                build()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private companion object {
        /** The engine listens on the loopback of the computer that runs adb (the host of the commands), never on another address. */
        const val ENGINE_HOST = "127.0.0.1"
    }
}
