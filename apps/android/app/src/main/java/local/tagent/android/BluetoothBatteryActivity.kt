package local.tagent.android

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.BluetoothBattery
import local.tagent.android.core.BluetoothDevices

/**
 * App settings › Bluetooth battery ("The screen" in docs/design/android-bluetooth-battery.md): the switch, the level to remind at, the devices that are
 * connected now with the level each tells, and the other paired devices.
 */
class BluetoothBatteryActivity : SettingsScreen() {
    override val screenTitle = R.string.bt_battery_title

    /** The permission was asked for in this screen and not given: the switch is off again and a line says why. */
    private var refused = false

    private val ask = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (BluetoothBatteryMonitor.permitted(this)) {
            refused = false
            turnOn()
        } else {
            refused = true
            build()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        refused = savedInstanceState?.getBoolean("refused") == true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("refused", refused)
    }

    override fun onResume() {
        super.onResume()
        BluetoothBatteryMonitor.changed = { if (!isFinishing && !isDestroyed) build() }
        // Also picks up a permission taken away or given in Android's settings meanwhile.
        BluetoothBatteryMonitor.sync(this)
        build()
    }

    override fun onPause() {
        super.onPause()
        BluetoothBatteryMonitor.changed = null
    }

    private fun turnOn() {
        BluetoothBatteryMonitor.setOn(this, true)
        Notifier(this).createBatteryChannel()
        build()
    }

    private fun wanted(): Array<String> {
        val list = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) list.add(Manifest.permission.BLUETOOTH_CONNECT)
        if (Build.VERSION.SDK_INT >= 33) list.add(Manifest.permission.POST_NOTIFICATIONS)
        return list.filter { ContextCompat.checkSelfPermission(this, it) != android.content.pm.PackageManager.PERMISSION_GRANTED }.toTypedArray()
    }

    private fun build() {
        list.removeAllViews()
        val permitted = BluetoothBatteryMonitor.permitted(this)
        // A permission taken away in Android's settings turns the switch off, like a refusal.
        if (BluetoothBatteryMonitor.isOn(this) && !permitted) {
            BluetoothBatteryMonitor.setOn(this, false)
            refused = true
        }
        val on = BluetoothBatteryMonitor.isOn(this)
        note(getString(R.string.bt_battery_intro))
        switchRow(getString(R.string.bt_battery_switch), null, on) { toggle ->
            if (!toggle.isChecked) {
                BluetoothBatteryMonitor.setOn(this, false)
                refused = false
                build()
            } else {
                val missing = wanted()
                if (missing.isEmpty()) turnOn() else ask.launch(missing)
            }
        }
        if (refused && !permitted) {
            note(getString(R.string.bt_battery_refused), error = true)
            row(getString(R.string.bt_battery_app_settings), null) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            }
        }
        if (on && !Notifier(this).allowed()) {
            note(getString(R.string.bt_battery_notifications_blocked), error = true)
            row(getString(R.string.bt_battery_app_settings), null) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            }
        }
        val threshold = BluetoothBatteryMonitor.threshold(this)
        row(getString(R.string.bt_battery_threshold), getString(R.string.bt_battery_threshold_detail, threshold, BluetoothBattery.secondStep(threshold))) { chooseThreshold() }
        if (on && !staysAlive()) {
            note(getString(R.string.bt_battery_needs_running), error = true)
            row(getString(R.string.settings_notifications), null) { startActivity(forward(NotificationsActivity::class.java)) }
        }

        section(R.string.bt_battery_section_devices)
        val adapter = (getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
        when {
            !on -> note(getString(R.string.bt_battery_devices_off))
            adapter == null || !adapter.isEnabled -> note(getString(R.string.bt_battery_devices_bluetooth_off))
            else -> devices()
        }
        note(getString(R.string.bt_battery_outro))
    }

    private fun devices() {
        val seen = BluetoothBatteryMonitor.connected().map { BluetoothDevices.Connected(it.address, it.name, it.level) }
        val lists = BluetoothDevices.lists(seen, BluetoothBatteryMonitor.paired(this))
        if (lists.connected.isEmpty()) note(getString(Words.noConnectedDevice(lists.heading)))
        for (device in lists.connected) {
            val level = device.level
            deviceRow(device.name, if (level == null) getString(R.string.bt_battery_no_level) else getString(R.string.bt_battery_level, level))
        }
        if (lists.levelCaption) note(getString(R.string.bt_battery_no_level_detail))
        if (lists.paired.isEmpty()) return
        section(Words.pairedHeading(lists.heading))
        Words.pairedDetail(lists.heading)?.let { note(getString(it)) }
        for (device in lists.paired) deviceRow(device.name, null)
    }

    /** One line per device: the name, and what there is to say about its level at the end. */
    private fun deviceRow(name: String, level: String?) {
        val view = LayoutInflater.from(this).inflate(R.layout.item_device, list, false)
        view.findViewById<TextView>(R.id.device_name).text = name.ifBlank { getString(R.string.bt_battery_unnamed) }
        val end = view.findViewById<TextView>(R.id.device_level)
        if (level == null) end.visibility = View.GONE else end.text = level
        list.addView(view)
    }

    /** Something the person turned on keeps the app's process alive after it is closed: the notifications' connection or an accessibility service. */
    private fun staysAlive(): Boolean =
        (store.notificationsEnabled && store.engine != null && !store.notifyNeedsSignIn) ||
            accessibilityServiceOn(FloatBallService::class.java.name) || accessibilityServiceOn(SkipAdService::class.java.name)

    private fun chooseThreshold() {
        val choices = BluetoothBattery.THRESHOLDS
        val labels = choices.map { getString(R.string.bt_battery_percent, it) }.toTypedArray()
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.bt_battery_threshold)
            .setSingleChoiceItems(labels, choices.indexOf(BluetoothBatteryMonitor.threshold(this))) { dialog, which ->
                BluetoothBatteryMonitor.setThreshold(this, choices[which])
                dialog.dismiss()
                build()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }
}
