package local.tagent.android

import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import local.tagent.android.core.BluetoothDevices

/**
 * Debug builds only: a made-up Bluetooth device for the emulator, which has none ("On the emulator" in docs/design/android-bluetooth-battery.md). It goes
 * into the same code as a real one, so the reminder must be on. Only the shell may send to it:
 * `adb -s emulator-5554 shell am broadcast -n local.tagent.android/.BluetoothBatteryDebugReceiver --es what level --es name Buds --ei level 18`
 * (`what`: connect, level, disconnect; `paired` adds a made-up paired device, `--ez connected true` for one the next look finds connected; `look` runs
 * that look, as opening the screen does; `untold` with `--ez on true` makes the phone not say which devices are connected; `forget` removes the made-up
 * devices; `probe` only logs what `BluetoothDevice.getBatteryLevel` and `isConnected` answer on this Android).
 */
class BluetoothBatteryDebugReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val name = intent.getStringExtra("name") ?: "Buds Pro"
        val address = "debug:$name"
        when (intent.getStringExtra("what")) {
            "connect" -> BluetoothBatteryMonitor.onConnected(address, name)
            "level" -> BluetoothBatteryMonitor.onLevel(address, name, intent.getIntExtra("level", -1))
            "disconnect" -> BluetoothBatteryMonitor.onDisconnected(address)
            "paired" -> {
                BluetoothBatteryMonitor.madeUp[address] = BluetoothDevices.Paired(address, name, intent.getBooleanExtra("connected", false))
                BluetoothBatteryMonitor.changed?.invoke()
            }
            "look" -> BluetoothBatteryMonitor.sync(context)
            "untold" -> {
                BluetoothBatteryMonitor.madeUpUntold = intent.getBooleanExtra("on", true)
                BluetoothBatteryMonitor.changed?.invoke()
            }
            "forget" -> {
                BluetoothBatteryMonitor.connected().filter { it.address.startsWith("debug:") }.forEach { BluetoothBatteryMonitor.onDisconnected(it.address) }
                BluetoothBatteryMonitor.madeUp.clear()
                BluetoothBatteryMonitor.madeUpUntold = false
                BluetoothBatteryMonitor.changed?.invoke()
            }
            "probe" -> probe(context)
        }
    }

    private fun probe(context: Context) {
        val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
        val device = adapter.getRemoteDevice("00:11:22:33:44:55")
        for (method in listOf("getBatteryLevel", "isConnected")) {
            val answer = try {
                "answered " + android.bluetooth.BluetoothDevice::class.java.getMethod(method).invoke(device)
            } catch (e: Exception) {
                "failed " + e.javaClass.simpleName + " " + (e.cause?.javaClass?.simpleName ?: "")
            }
            Log.i("BtBatteryProbe", "$method $answer")
        }
    }
}
