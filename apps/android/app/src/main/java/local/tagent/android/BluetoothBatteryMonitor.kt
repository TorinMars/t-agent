package local.tagent.android

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import local.tagent.android.core.BluetoothBattery
import local.tagent.android.core.BluetoothDevices
import java.security.MessageDigest

/**
 * The Bluetooth battery reminder ("Who listens" in docs/design/android-bluetooth-battery.md). One receiver for the app's process, registered while the
 * switch is on (TAgentApp at every start of the process, the screen when the switch changes); whatever keeps the process alive (the connection of the
 * notifications, an accessibility service) keeps it listening. Nothing polls. Main thread only. No device name or address is logged or sent anywhere.
 */
@SuppressLint("MissingPermission", "StaticFieldLeak")
object BluetoothBatteryMonitor {
    /** A device that is connected now; [level] is null while it has not told one. */
    class Device(val address: String, var name: String, var level: Int?, var connectedAt: Long)

    // Scope "device": the switch needs this phone's permission and hardware, and the devices are paired with this phone, so nothing of it goes to the
    // engine ("State" in docs/design/android-bluetooth-battery.md). A device is stored under a hash of its address.
    private const val PREFS = "tagent_bt_battery"
    private const val KEY_ON = "on"
    private const val KEY_THRESHOLD = "threshold"

    private const val ACTION_LEVEL = "android.bluetooth.device.action.BATTERY_LEVEL_CHANGED"
    private const val EXTRA_LEVEL = "android.bluetooth.device.extra.BATTERY_LEVEL"

    private val main = Handler(Looper.getMainLooper())
    private val devices = LinkedHashMap<String, Device>()
    private val waiting = HashMap<String, Runnable>()
    private var app: Context? = null
    private var receiver: BroadcastReceiver? = null

    // The debug build's made-up paired devices, and its "the phone does not say which are connected" (BluetoothBatteryDebugReceiver.kt); both stay
    // empty in a release build. Memory only.
    val madeUp = LinkedHashMap<String, BluetoothDevices.Paired>()
    var madeUpUntold = false

    /** Called when the list of connected devices or a level changes; the open screen sets it. */
    var changed: (() -> Unit)? = null

    private fun prefs(context: Context) = PrefsStore(context, PREFS)

    fun isOn(context: Context): Boolean = prefs(context).getBoolean(KEY_ON, false)

    fun threshold(context: Context): Int = BluetoothBattery.threshold(prefs(context).getString(KEY_THRESHOLD))

    /** The permission to hear about devices: BLUETOOTH_CONNECT from Android 12, the install-time BLUETOOTH before. */
    fun permitted(context: Context): Boolean =
        Build.VERSION.SDK_INT < 31 || ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    fun setOn(context: Context, on: Boolean) {
        prefs(context).putBoolean(KEY_ON, on)
        sync(context)
    }

    fun setThreshold(context: Context, threshold: Int) {
        prefs(context).putString(KEY_THRESHOLD, threshold.toString())
        devices.values.toList().forEach { look(it) }
    }

    /** The connected devices seen so far, in the order they appeared. */
    fun connected(): List<Device> = devices.values.toList()

    /** Starts or stops listening as the switch and the permission say. Safe to call as often as needed. */
    fun sync(context: Context) {
        val to = context.applicationContext
        app = to
        if (!isOn(to) || !permitted(to)) {
            stop(to)
            return
        }
        if (receiver == null) register(to)
        readConnected(to)
    }

    private fun stop(context: Context) {
        receiver?.let { runCatching { context.unregisterReceiver(it) } }
        receiver = null
        waiting.values.forEach { main.removeCallbacks(it) }
        waiting.clear()
        val notifier = Notifier(context)
        devices.keys.toList().forEach { notifier.clearBattery(key(it)) }
        notifier.clearAllBattery()
        devices.clear()
        changed?.invoke()
    }

    private fun register(context: Context) {
        val filter = IntentFilter().apply {
            addAction(ACTION_LEVEL)
            addAction(BluetoothDevice.ACTION_ACL_CONNECTED)
            addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
            addAction(BluetoothHeadset.ACTION_VENDOR_SPECIFIC_HEADSET_EVENT)
            BluetoothBattery.VENDOR_COMPANY_IDS.forEach { addCategory("${BluetoothHeadset.VENDOR_SPECIFIC_HEADSET_EVENT_COMPANY_ID_CATEGORY}.$it") }
        }
        val made = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                try {
                    heard(intent)
                } catch (e: RuntimeException) {
                    // An odd report (a missing extra, a refusal) means the level is unknown.
                }
            }
        }
        // Exported: the senders are the Bluetooth process, which is not the system's user; the actions are protected broadcasts.
        ContextCompat.registerReceiver(context, made, filter, ContextCompat.RECEIVER_EXPORTED)
        receiver = made
    }

    private fun heard(intent: Intent) {
        if (intent.action == BluetoothAdapter.ACTION_STATE_CHANGED) {
            if (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, 0) == BluetoothAdapter.STATE_OFF) devices.keys.toList().forEach { onDisconnected(it) }
            return
        }
        @Suppress("DEPRECATION")
        val device = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE) ?: return
        when (intent.action) {
            BluetoothDevice.ACTION_ACL_CONNECTED -> {
                onConnected(device.address, nameOf(device))
                systemLevel(device)?.let { onLevel(device.address, nameOf(device), it) }
            }
            BluetoothDevice.ACTION_ACL_DISCONNECTED -> onDisconnected(device.address)
            ACTION_LEVEL -> onLevel(device.address, nameOf(device), intent.getIntExtra(EXTRA_LEVEL, -1))
            BluetoothHeadset.ACTION_VENDOR_SPECIFIC_HEADSET_EVENT -> {
                @Suppress("DEPRECATION")
                val args = intent.extras?.get(BluetoothHeadset.EXTRA_VENDOR_SPECIFIC_HEADSET_EVENT_ARGS) as? Array<*> ?: return
                val level = BluetoothBattery.vendorLevel(
                    intent.getStringExtra(BluetoothHeadset.EXTRA_VENDOR_SPECIFIC_HEADSET_EVENT_CMD),
                    intent.getIntExtra(BluetoothHeadset.EXTRA_VENDOR_SPECIFIC_HEADSET_EVENT_CMD_TYPE, -1),
                    args.toList(),
                ) ?: return
                onLevel(device.address, nameOf(device), level)
            }
        }
    }

    /** The name the person gave the device when there is one (Android 11 and later), else its own. */
    private fun nameOf(device: BluetoothDevice): String {
        val alias = if (Build.VERSION.SDK_INT >= 30) runCatching { device.alias }.getOrNull() else null
        return alias?.takeIf { it.isNotBlank() } ?: runCatching { device.name }.getOrNull().orEmpty()
    }

    /**
     * The level Android already holds. Not in the public SDK (a hidden method, a system API from Android 13): a refusal or a missing method means
     * "unknown".
     */
    @SuppressLint("DiscouragedPrivateApi")
    fun systemLevel(device: BluetoothDevice): Int? = try {
        (BluetoothDevice::class.java.getMethod("getBatteryLevel").invoke(device) as? Int)?.takeIf { BluetoothBattery.valid(it) }
    } catch (e: Exception) {
        null
    } catch (e: LinkageError) {
        null
    }

    /**
     * Whether the device is connected now, or null when the phone does not say. `BluetoothDevice.isConnected()` is not in the public SDK (a system
     * API): guarded like [systemLevel].
     */
    @SuppressLint("DiscouragedPrivateApi")
    private fun connectionAnswer(device: BluetoothDevice): Boolean? = try {
        BluetoothDevice::class.java.getMethod("isConnected").invoke(device) as? Boolean
    } catch (e: Exception) {
        null
    } catch (e: LinkageError) {
        null
    }

    private fun adapterOf(context: Context): BluetoothAdapter? = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    private fun bonded(adapter: BluetoothAdapter): List<BluetoothDevice> = runCatching { adapter.bondedDevices?.toList() }.getOrNull().orEmpty()

    private fun pairedOf(device: BluetoothDevice) =
        BluetoothDevices.Paired(device.address, nameOf(device), if (madeUpUntold) null else connectionAnswer(device))

    private fun madeUpPaired() = madeUp.values.map { if (madeUpUntold) it.copy(connected = null) else it }

    /** The paired devices, each with whether it is connected now. */
    fun paired(context: Context): List<BluetoothDevices.Paired> =
        adapterOf(context)?.let { adapter -> bonded(adapter).map { pairedOf(it) } }.orEmpty() + madeUpPaired()

    /**
     * A look at what is connected already ("Which devices are seen" in docs/design/android-bluetooth-battery.md): at every [sync], so at the start of
     * the process and whenever the screen is opened or resumed. It asks the GATT lists, every paired device, and the profiles; it takes out a device
     * that answers "not connected".
     */
    private fun readConnected(context: Context) {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        val adapter = manager.adapter ?: return
        fun found(list: List<BluetoothDevice>) {
            if (receiver == null) return
            for (device in list) {
                if (devices.containsKey(device.address)) continue
                onConnected(device.address, nameOf(device), alreadyThere = true)
                systemLevel(device)?.let { onLevel(device.address, nameOf(device), it) }
            }
        }
        try {
            if (!adapter.isEnabled) return
            val gatt = listOf(BluetoothProfile.GATT, BluetoothProfile.GATT_SERVER)
                .flatMap { runCatching { manager.getConnectedDevices(it) }.getOrNull().orEmpty() }
            found(gatt)
            val paired = bonded(adapter)
            found(paired.filter { pairedOf(it).connected == true })
            madeUpPaired().filter { it.connected == true }.forEach { onConnected(it.address, it.name, alreadyThere = true) }
            BluetoothDevices.gone(devices.keys.toList(), gatt.map { it.address }.toSet()) { address ->
                val made = madeUp[address]
                when {
                    madeUpUntold -> null
                    made != null -> made.connected
                    // Throws for what is no address (a made-up device): no answer.
                    else -> runCatching { connectionAnswer(adapter.getRemoteDevice(address)) }.getOrNull()
                }
            }.forEach { onDisconnected(it) }
            val profiles = mutableListOf(BluetoothProfile.HEADSET, BluetoothProfile.A2DP, BluetoothProfile.SAP)
            if (Build.VERSION.SDK_INT >= 28) profiles.add(BluetoothProfile.HID_DEVICE)
            if (Build.VERSION.SDK_INT >= 29) profiles.add(BluetoothProfile.HEARING_AID)
            if (Build.VERSION.SDK_INT >= 33) profiles.addAll(listOf(BluetoothProfile.LE_AUDIO, BluetoothProfile.CSIP_SET_COORDINATOR))
            for (profile in profiles) {
                // Each on its own: a phone that lacks or refuses one profile still answers for the others.
                runCatching {
                    adapter.getProfileProxy(context, object : BluetoothProfile.ServiceListener {
                        override fun onServiceConnected(id: Int, proxy: BluetoothProfile) {
                            runCatching { found(proxy.connectedDevices) }
                            runCatching { adapter.closeProfileProxy(id, proxy) }
                        }

                        override fun onServiceDisconnected(id: Int) {}
                    }, profile)
                }
            }
        } catch (e: RuntimeException) {
            // A refusal: only what is broadcast later is seen.
        }
    }

    // ---- What happened to a device (also the door of the debug build's made-up devices) ----

    fun onConnected(address: String, name: String, alreadyThere: Boolean = false) {
        val context = app?.takeIf { receiver != null } ?: return
        val now = System.currentTimeMillis()
        val known = devices[address]
        if (known == null) devices[address] = Device(address, name, null, if (alreadyThere) now - BluetoothBattery.SETTLE_MILLIS else now)
        else if (name.isNotBlank()) known.name = name
        save(context, address, BluetoothBattery.connected(state(context, address), now))
        changed?.invoke()
    }

    fun onLevel(address: String, name: String, level: Int) {
        if (app == null || receiver == null) return
        // A level from a device that was not seen connecting: it is connected.
        if (!devices.containsKey(address)) onConnected(address, name, alreadyThere = true)
        val device = devices[address] ?: return
        if (name.isNotBlank()) device.name = name
        // -1 is "unknown": the last number is not kept for a device that no longer tells one.
        device.level = level.takeIf { BluetoothBattery.valid(it) }
        changed?.invoke()
        look(device)
    }

    fun onDisconnected(address: String) {
        val context = app?.takeIf { receiver != null } ?: return
        waiting.remove(address)?.let { main.removeCallbacks(it) }
        val gone = devices.remove(address) != null
        save(context, address, BluetoothBattery.disconnected(state(context, address), System.currentTimeMillis()))
        Notifier(context).clearBattery(key(address))
        if (gone) changed?.invoke()
    }

    /** Applies the rule to a device's level, after the settling time of a fresh connection. */
    private fun look(device: Device) {
        val context = app?.takeIf { receiver != null } ?: return
        val wait = BluetoothBattery.settleWait(device.connectedAt, System.currentTimeMillis())
        if (wait > 0) {
            if (waiting.containsKey(device.address)) return
            val later = Runnable {
                waiting.remove(device.address)
                devices[device.address]?.let { look(it) }
            }
            waiting[device.address] = later
            main.postDelayed(later, wait)
            return
        }
        val level = device.level ?: return
        val decision = BluetoothBattery.decide(state(context, device.address), level, threshold(context))
        save(context, device.address, decision.state)
        val notifier = Notifier(context)
        when (decision.action) {
            BluetoothBattery.Action.REMIND -> notifier.showBattery(key(device.address), device.name, level, alert = true)
            BluetoothBattery.Action.UPDATE -> if (notifier.batteryShown(key(device.address))) notifier.showBattery(key(device.address), device.name, level, alert = false)
            BluetoothBattery.Action.CLEAR -> notifier.clearBattery(key(device.address))
            BluetoothBattery.Action.NONE -> {}
        }
    }

    private fun key(address: String): String =
        MessageDigest.getInstance("SHA-256").digest(address.toByteArray()).take(8).joinToString("") { "%02x".format(it) }

    private fun state(context: Context, address: String) = BluetoothBattery.State.decode(prefs(context).getString("s." + key(address)))

    private fun save(context: Context, address: String, state: BluetoothBattery.State) = prefs(context).putString("s." + key(address), state.encode())
}
