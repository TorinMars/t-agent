# Android VPN: coming back after a restart, an update and the end of the process

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Android VPN coming back by itself: the person's wish (`VpnStore.wantedOn`, who sets and clears it, the wish of an older version from `core.pid`), the restore rule (start without the person, or the notification "Tap to turn the VPN back on"), `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` and what Android allows from them, the sticky restart and its limit, Always-on and the restore in either order, the one wait for a network, the VPN screen's line and the Autostart tip, what a phone must prove.

> Code: `apps/android/app/src/main/java/local/tagent/android/core/VpnRestore.kt` (pure: the rules and `OnceWait`), `VpnRestorer.kt`, `BootReceiver.kt`, `MihomoVpnService.kt` (`onStartCommand`, `onRevoke`, `fail`, `restartAllowed`), `VpnStore.kt` (`wantedOn`, `restartTimes`), `Notifier.kt` (`showVpnRestore`), `VpnActivity.kt` (the line and the Autostart row), `core/PowerReport.kt` (the Battery line). Tests: `VpnRestoreTest.kt`, `PowerReportTest.kt`, `test/android-app.test.js`. The VPN itself: [android-vpn.md](android-vpn.md).

The VPN keeps its state across a restart of the phone, an update of the app and the end of the app's process (the user's request, 2026-12-10: "after an app upgrade and after the phone restarts, the VPN should keep its earlier state, which is usually on"). The rules are the pure `core/VpnRestore.kt` (tests `VpnRestoreTest.kt`); `VpnRestorer.kt` applies them to the phone's state; `BootReceiver.kt` and `MihomoVpnService.kt` call it.

## The slot

T-Agent never takes the VPN slot from another VPN app without the person saying so (2026-12-23). Android allows one VPN, and `VpnService.prepare()` is not a question: for an app the person allowed before, it takes the slot from the VPN that is on, at once, whether or not anything is started afterwards (AOSP `Vpn.prepare`; seen on the API 35 emulator with a second VPN app: its `onRevoke` ran at `prepare()` on the remote wake, the private network switch before its "Replace?" dialog, the tile, and both restores, also the VPN's restore after an update while the VPN was not even wanted). So every path that may start one of the app's two VPNs first looks for another VPN (`MeshController.otherVpn`: a network with the VPN transport that is not this app's) and calls `prepare()` only when the rule allows it (the pure `core/VpnSlot.kt`, tests `VpnSlotTest.kt`):

- A remote wake with "Allow waking over another VPN" off: nothing happens, the phone reports `busy-vpn`.
- The person turns the private network or the VPN on (switch, notification tap, tile): "Replace the VPN that is on?" first, `prepare()` only after "Replace". The tile opens the VPN screen for it.
- A restore: never. One notification says why.
- The app's own two never replace each other: turning the VPN on takes the slot without a question, and the private network goes on beside it; turned on, woken or restored while the VPN is on, the private network goes beside it (`SlotStep.BESIDE`, no `prepare()`; "Together with the T-Agent VPN" in [private-network.md](private-network.md)).

A network of another app's VPN that leaves this app out (its per-app list) is still listed by Android, so it is still found.

## The wish

`VpnStore.wantedOn` says whether the person wants the VPN on. It is a preference of this phone (scope device: it describes this phone's VPN, which no other device runs), in the VPN's own preferences file (`wanted_on`, "on" or "off"). Who changes it (`VpnRestore.next`):

| Event | Where | The wish |
|-------|-------|----------|
| The person turns it on | `ACTION_START` without a restore extra: the switch, the consent dialog's OK, the tile, the notification "Tap to turn the VPN back on" (it opens the screen with `EXTRA_START`) | on |
| Android's Always-on VPN starts it | the action `android.net.VpnService` | on |
| The person turns it off | `ACTION_STOP`: the switch, the tile, "Turn off VPN" on the ongoing row | off |
| Android revokes it | `onRevoke`: another VPN app took over, or the person disconnected it in Android's settings. Android's choice wins: it does not come back | off |
| It stops with an error | `fail` (a start failed), `stopAll(<reason>)` (the core ended) | unchanged: the next restore tries again; "The VPN stopped" says why |
| A restore starts it | `ACTION_START` with `EXTRA_RESTORE`, or Android's restart | unchanged (on) |

Before this version nothing recorded the wish. When nothing is saved, a core still marked as running counts as on (`VpnRestore.wanted`): `noBackup/vpn/core.pid` holds the core's pid while it runs and every stop of the app clears it (`stopCore`, the watch, `killStale`), so a pid there after the process ended means the VPN was on when it ended. So the first update to this version from a phone with the VPN on, and the first restart after it, bring it back too; the first restore writes the derived wish, so from then on it is the saved one.

## Restore

`VpnRestore.decide` (`wantedOn, hasProfile, coreInstalled, alreadyRunning`, the other VPN, then the consent): nothing when the wish is off or the VPN runs already (`VpnRuntime.running`: Android's Always-on may have started it first). Otherwise, with the core (arm64), a profile and Android's consent (`VpnService.prepare(context) == null`) it starts the service exactly as the switch does (`MihomoVpnService.start(context, reason)`: the same foreground start, the saved mode and apps; no screen opens). HTTP/HTTPS capture stays off, as after every start of the app (it is in memory only). When something is missing (in this order: the core, the profile, another VPN that is on, the consent), or Android refuses the start, no start without the person is possible: one ordinary notification "Tap to turn the VPN back on" (`Notifier.showVpnRestore`, id `Notices.ID_VPN_RESTORE`, channel "a task has an update") with the reason opens the VPN screen, which asks the consent when needed and starts it; the VPN is off with the same reason as its problem, so the VPN screen's problem line and the floating ball's status dot say it as they do for a stop (in that process). It is cleared when the VPN is on again, the person turns it off, or Android revokes it.

## The two broadcasts

The private network's tunnel has a restore of its own. The VPN's restore does not wait for it; the private network goes beside the VPN, and when both are about to be restored it waits for the VPN's start ("Coming back after an update, a restart and the end of the process" in [private-network.md](private-network.md)).

`BootReceiver` gets `BOOT_COMPLETED` (after the phone starts and is unlocked once) and `MY_PACKAGE_REPLACED` (after the app is updated; the app's own updater installs in the background, the process ends, and the new app gets this broadcast: "Updates" in [android-app.md](android-app.md)). For both it calls `NotificationService.sync` and `VpnRestorer.restore(reason)`; both only ask Android to start their service, so the receiver returns at once and neither waits for the other. Android 12 and later allow an app in the background to start a foreground service when it "receives the `ACTION_BOOT_COMPLETED`, `ACTION_LOCKED_BOOT_COMPLETED`, or `ACTION_MY_PACKAGE_REPLACED` intent action in a broadcast receiver" (the exemptions in developer.android.com/develop/background-work/services/fgs/restrictions-bg-start). Android 15 forbids a `BOOT_COMPLETED` receiver to launch the types `dataSync`, `camera`, `mediaPlayback`, `phoneCall`, `mediaProjection` and `microphone` (behavior-changes-15, "Restrictions on BOOT_COMPLETED broadcast receivers launching foreground services"); `systemExempted` is not one of them. The type `systemExempted` itself needs the app to be a VPN app "configured using Settings > Network & Internet > VPN" (the service types page), which the consent makes it; the manifest has `FOREGROUND_SERVICE_SYSTEM_EXEMPTED` and `RECEIVE_BOOT_COMPLETED` already. A refusal (`ForegroundServiceStartNotAllowedException`, an `IllegalStateException`, or a `SecurityException`) is caught in `MihomoVpnService.send` and turns into the notification, never a crash; a refusal inside the service's own `startForeground` does the same.

## Android's restart after it ended the process

While the wish is on, `onStartCommand` answers `START_STICKY` (otherwise `START_NOT_STICKY`): when Android ends the process to free memory, or the app crashes, while the VPN runs, Android creates the service again later with a null intent. That is a restore with the reason `RESTART` and the same rules (wish, consent, profile, core); then the service goes to the foreground as for a start. Android does not promise when (its restart delay grows after repeated ends) or that it happens at all: not after the person force-stops the app, not after an update (the package's processes end and its services are not restarted: `MY_PACKAGE_REPLACED` covers that), and some makers' systems drop it. A stop of the service itself (the person's stop, an error stop: both call `stopSelf`) is never restarted, so a core that keeps dying ends the service and cannot loop. Against a process that keeps ending, at most 3 of Android's restarts in 10 minutes start the VPN (`VpnRestore.allowRestart`, the times in `restart_times`); the next one asks with the notification instead. Starting a foreground service from such a restart is not in Android's documented list of exemptions; Android's service code allows a background start to an app whose VPN consent (the app op `ACTIVATE_VPN`) is granted, which is also what lets the tile start it. If a phone refuses it anyway, the notification asks.

## Always-on VPN

Android's own Always-on starts the service at boot with the action `android.net.VpnService`. Both paths end in one VPN: the service's start commands run one after another on one thread, and a start command that finds the core running only shows the row (`VpnRestore.startNeeded(coreAlive, running)`); a restore that comes after the system's start finds `VpnRuntime.running` and does nothing. `VpnRestoreTest` runs both orders.

## No network yet

Starting needs no network: the profile is on the phone, the tunnel is set up locally, the core waits for its controller and not for the internet, and the fetch of the profile at a start gives up after a few seconds (the copy on the phone is then used). The first connections simply wait for a network like any app's. Only a core without its geo databases (a first start that never finished) needs the network to start. So when a restore's start fails while the phone has no network other than a VPN (`VpnRestorer.networkUp`), it waits once for one: a network callback registered only for that wait (`OnceWait`: the first network or 10 minutes, whichever comes first, then the callback is unregistered), and then the same rules decide again. Not on a timer, and at most once per process.

## What the person sees

The VPN screen says it under the switch while on ("Comes back after a restart and after an update."). On Xiaomi, Redmi, POCO, Huawei, Honor, OPPO, realme, OnePlus, vivo and iQOO phones (`OemHint`), a tip row while on: "Allow Autostart for T-Agent: On Xiaomi, OPPO, vivo and Huawei phones allow Autostart for T-Agent, or the system will not start it after a restart"; a tap opens Android's page of the app (where those systems keep Autostart or link to it), as the Notifications screen's maker hint does. These systems do not deliver `BOOT_COMPLETED` to an app without Autostart, and the app cannot read that switch reliably, so it does not claim to know it. The Battery section counts the VPN coming back: "VPN restored: N (boot X, update Y, restart Z)", counted when the core answered after a restore.

## What a phone must prove

Nothing of this ran on a phone or an emulator: the JVM tests cover the rules, `test/android-app.test.js` the sources. A device has to prove: a restart with the VPN on brings it back after the unlock without opening the app, with the same mode and apps, and a restart with it off leaves it off; an update with it on brings it back; turned off in Android's settings it stays off after a restart; with the consent taken by another VPN app while T-Agent was not running, the notification appears after a restart; Android's restart after the process was killed (`adb shell am kill` is not enough on all versions; the system's low-memory kill) brings it back; HyperOS and the other makers with Autostart off and on; Always-on set in Android gives one VPN, no double start. Android's restart of a sticky service is not promised (see there), and the makers' systems may not deliver `BOOT_COMPLETED` without Autostart.
