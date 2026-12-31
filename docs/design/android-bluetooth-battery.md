# Bluetooth battery reminder

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Bluetooth low battery reminder of the Android app: what Android tells about a device's level and which devices are seen, the rule, the notification, who listens and when nothing can come, the screen, the state, the emulator's debug door, what needs a real phone.

The Android app tells the person with a notification when a Bluetooth device connected to the phone runs low. The user's request (2026-12-23): "add a Bluetooth low battery reminder to the app". Code: `core/BluetoothBattery.kt` (the rule and the reports, pure), `core/BluetoothDevices.kt` (the lists of the screen, pure), `BluetoothBatteryMonitor.kt` (the receiver), `BluetoothBatteryActivity.kt` (the screen), `Notifier.kt` (the notification); debug builds only: `BluetoothBatteryDebugReceiver.kt`. Tests: `BluetoothBatteryTest.kt`, `BluetoothDevicesTest.kt`, `AppSettingsTest.kt`, `AppDoorsTest.kt`.

## The gate for new features

Answers to the three questions of "The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md):

1. **Core or app?** An app: the registry entry `bluetooth-battery` (`kind: 'app'`, `screen: 'native'`, `platforms: ['android']`), off by default because it needs the "Nearby devices" permission.
2. **A pinned place?** No. The page lists it in All apps and search inside the Android app (`openApp:bluetooth-battery`).
3. **Where are its settings?** Its own screen: App settings, "Bluetooth battery".

No `tcli` group and no settings page in the web page (`settings: NONE`, like the other native apps). `tcli settings` has only the registry's `app.bluetooth-battery` (the entry in Manage apps, as for every app); the reminder's own switch and threshold are not there: they belong to one phone's hardware and permission, and the phone sends nothing about it.

## What Android gives

Read in the platform source (Android 8.0 to 16). The app supports API 26 to 35.

- **The broadcast `android.bluetooth.device.action.BATTERY_LEVEL_CHANGED`** (extra `android.bluetooth.device.extra.BATTERY_LEVEL`, -1 for unknown). Not in the public SDK (hidden, a `@SystemApi` constant from Android 13). It exists from Android 8.1; 8.0 does not send it. The Bluetooth process sends it to every receiver that holds `BLUETOOTH` (up to Android 11) or `BLUETOOTH_CONNECT` (from 12), with no privileged permission, so a receiver registered at run time gets it. Receiving a broadcast by its name is not an access to a non-SDK interface. It is sent only when the level changes (and -1 when it is reset at a disconnect). The app registers for it with `RECEIVER_EXPORTED`, because the sender is not the system's user.
- **`BluetoothDevice.getBatteryLevel()` by reflection.** Android 10 to 12 mark it `@UnsupportedAppUsage` (allowed). From Android 13 the source shows a `@SystemApi` without that mark, which would suggest a refusal, but on the API 35 emulator (debug build) the call is allowed: without `BLUETOOTH_CONNECT` it throws `SecurityException`, with it it answers, -1 for a device it knows nothing about. A vendor's Android or a later version may still refuse it, so it is a guarded addition only: any failure means "level unknown". It gives the level of a device that was connected before the app's process started.
- **`BluetoothHeadset.ACTION_VENDOR_SPECIFIC_HEADSET_EVENT`** (public). Carries the AT commands of hands-free devices; the receiver must name the company ids as categories. Two of them tell a battery level: `+IPHONEACCEV` (Apple, 76: key 1, a value 0 to 9, level = (value + 1) x 10) and `+XEVENT=BATTERY` (Plantronics, 85: level and number of levels). Android's own stack reads the same two and then sends the broadcast above, so this adds something only on Android 8.0. The app listens to both.
- **Nothing public was added** in Android 13 to 16 for the level of another device: the public API lists of 14 and 16 have no battery member for `BluetoothDevice`. The headphone metadata (left, right and case levels) needs `BLUETOOTH_PRIVILEGED`, which an ordinary app cannot have.
- **Reading the Battery Service (0x180F) over an own GATT connection** is not done in this version (the coordinator's decision): only what the system already knows or broadcasts. Android 14 and later read the service themselves for LE devices they connect as audio devices, and report it through the same broadcast.

### Which devices are seen

**How a device gets into the list.** By a broadcast after the receiver was registered (a connection, a level, a hands-free report), or by a fresh look (`readConnected`) at every start of the process and every time the screen is opened or resumed. The person's report (2026-12-23): only one device listed, with a watch and a headset in use. The look at that time asked only the GATT list and four audio profiles, so a device connected before the process started and using none of those (a watch with its maker's own link) was never seen. The look asks:

- `BluetoothManager.getConnectedDevices` for GATT and GATT server.
- **Every paired device**, with `BluetoothDevice.isConnected()` by reflection. It is not in the public SDK (a `@SystemApi`); it is guarded like `getBatteryLevel`, and a refusal or a missing method means "no answer". On the API 35 emulator (debug build) it is allowed for an ordinary app: with `BLUETOOTH_CONNECT` it answers (false for an address it does not know), without it it throws `SecurityException`, and no hidden-API line is logged (2026-12-23, the `probe` action). A maker's Android or a later version may refuse it.
- The connected devices of the public profile proxies: HEADSET, A2DP, SAP, HID_DEVICE (API 28), HEARING_AID (29), LE_AUDIO and CSIP_SET_COORDINATOR (33). HEALTH is deprecated and not asked. Each is guarded on its own.

A device the look finds is taken like one that was connected already (no settling time), and the level Android holds is read once. A device in the list that answers "not connected" and is not in the GATT lists is taken out, as at a disconnection. No answer never takes a device out. Nothing polls.

**Paired, not connected.** The screen also lists the paired devices (`getBondedDevices`, the alias the person gave, else the name) that are not in the connected list, without a level. When the phone does not answer "is it connected", the group is called "Paired" and a line says that the phone does not tell which of them are connected (`core/BluetoothDevices.kt`).

Seen, when the device reports it to Android: headsets and earbuds with calls (the hands-free profile, through the HF battery indicator or the two commands above), and on recent Android LE devices whose Battery Service the system reads (LE Audio earbuds, some mice and keyboards).

Not seen: speakers and receivers with music only (A2DP without hands-free) that report nothing; devices that report only inside their maker's own app; most watches and bands (they keep the level to their app); separate left, right and case levels (the system gives one number, and neither command names a part). Where a report carries several batteries, the lowest known one is taken (`lowestKnown`).

## The rule

Per device, in `core/BluetoothBattery.kt`:

- A level at or under the threshold (20% by default; 30, 20 or 10) reminds, and once more at 10% or under (at 5% when the threshold is 10).
- The same step is not said again until the level has been at least 5 points above the threshold (charged), or the device connected again after 10 minutes or more away.
- A device that connects already low is reminded once, 5 seconds after connecting at the earliest, or when its level arrives later.
- Levels outside 0 to 100 and "unknown" say nothing.

## The notification

Its own channel `bluetooth_battery` (default importance, with sound, so it is also heard in the earbuds that run out), made when the reminder is turned on. Title "<name>: 18% battery left" (the alias the person gave the device, else its name), text "Charge it soon.". One per device (tag: a hash of the address; id `ID_BLUETOOTH_BATTERY`): a later step replaces it and sounds again; a changed number changes the showing one silently; it goes when the device disconnects, rises above the threshold, or the reminder is turned off. On a locked screen it says only that a Bluetooth device is running low. A tap opens the app (through its lock) at this screen.

## Who listens

One receiver per process (`BluetoothBatteryMonitor`), registered while the switch is on: at every start of the process (`TAgentApp.onCreate`) and when the switch changes. No service of its own and no added notification. It hears as long as something keeps the app's process alive: the notifications' foreground service (signed in, notifications on), the floating ball's or Skip ads' accessibility service, the private network, the VPN or music while they run. At its start, and whenever the screen is opened, it looks at what is connected already (above). Nothing polls.

**No reminder comes** while the app's process is not running: the app was force-stopped, or it was closed with none of the above turned on, or the maker's battery saver ended it. The screen says so when neither notifications nor an accessibility service is on. A device connected meanwhile is looked at when the process starts again; where Android refuses the call above, its level is only heard at its next change.

## The screen

App settings, "Bluetooth battery": the switch; "Remind at" (30, 20 or 10%); the connected devices with their level, or "Level not reported", one line each; when one of them reports none, a line under the list says that many watches and bands tell their level only to their maker's app; then the other paired devices, one line each. Turning the switch on asks for "Nearby devices" (Android 12 and later) and notifications (13 and later); a refusal of the first leaves the switch off with a line that says why, and a permission taken away later turns it off.

## State

On the phone only (`SharedPreferences` file `tagent_bt_battery`): the switch, the threshold, and per device (a hash of its address) the steps already said and since when it is away. Scope "device": they belong to this phone's permission, hardware and paired devices. No device name or address is sent anywhere or written to a log or crash report.

## On the emulator

The emulator has no Bluetooth device and `adb` cannot send the protected system broadcasts, so debug builds have `BluetoothBatteryDebugReceiver` (only the shell may send to it; the release manifest does not have it): `what` = `connect`, `level`, `disconnect`, with `name` and `level`; `paired` (with `--ez connected true|false`) adds a made-up paired device, which the next `look` finds or takes out; `untold` (`--ez on true`) makes the phone not say which devices are connected; `forget` removes the made-up devices; `probe` logs what the two hidden calls answer (tag `BtBatteryProbe`). It goes into the same code as the real receiver. The made-up paired devices live in memory only.

## What only a real phone can prove

- That the broadcast arrives for the person's earbuds, headset or speaker, and how soon after connecting.
- Which of those devices report a level at all.
- A device connected while the app's process was not running: that the fresh look finds the watch and the headset, and that the maker's Android answers `isConnected()`.
- Whether the watch is paired in the system's Bluetooth list at all. A watch that only its maker's app talks to over LE, without pairing, shows only if it is in a GATT list.
- That the maker's Android (Xiaomi, Huawei, ...) lets the process live and passes the broadcasts on.
- The sound in the earbuds; devices with both a classic and an LE link (one of them disconnecting removes the notification).
