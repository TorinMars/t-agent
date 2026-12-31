# Phone settings: agent sessions read and change the Android app's settings

Part of [DESIGN.md](../../DESIGN.md).

**In this file:** `tcli phone`: agent sessions read and change the Android app's settings: the report, the delivery and its expiry, levels, the phone's switch, the inventory.

`tcli phone` lets an agent session list, read, change, add to and remove from the settings of the T-Agent Android app on the person's phone (the owner's request, 2026-12-29). It is part of App settings, not an app of its own. Later parts of the app (a keyboard, a browser) add their settings to the same list.

## The flow

1. The phone reports its values to the main engine (`PUT /api/android-app/config/snapshot`): when the live connection comes up, after a change (debounced 3 s, only when the report differs) and when the engine asks.
2. A command makes the engine emit the event `phone-config` (no data). The phone asks `GET .../changes?phone=<id>`, applies each change on the main thread through the code the screens use, waits 2.5 s for what starts a service, and posts `POST .../results` with a new report. The command waits up to 45 s.
3. A change not finished in 10 minutes is dropped and never applied later: waiting changes are memory only, so a restart of the engine drops them too, and the app skips an expired one. A command that got no answer says so (exit 5); the record shows `waiting for the phone`, then `expired`.

The phone is known by the random id of its install (the one the shared clipboard uses). With several phones, `--phone <name>`. Only the main engine serves phones: elsewhere the command says which engine to use. An older app ignores the event and reports nothing ("No phone has reported"); an older engine answers 404, which the app ignores. The live connection runs only while Notifications is on.

## Where things live

- Titles, types, choices and levels: `lib/phone-config-catalog.js` on the engine. The phone sends only id, value and `needs`, so a phone cannot lower a level and titles are English whatever the phone's language. (This differs from the first design, where the report carried the titles.)
- `services/phone-config.js` (delivery, expiry, engine-side settings), `routes/phone-config.js` (the app's side), `routes/tcli-settings.js` `/agent/phone/*`, `scripts/tcli-phone.js`. App: `core/PhoneConfig.kt` (pure), `PhoneConfigSync.kt`, `VpnActions.kt`.
- The engine keeps the last report in `system_state` `phone_config_v1` (at most 8 phones, 90 days). Settings the engine already holds for the phone (VPN apps, skip rules, clipboard share) are not reported or stored again: they are read and written through the engine's own services, and the existing events (`vpn-apps`, `skip-rules`, `clipboard`) wake the phone.

## Levels, record and Undo

Those of [agent-settings.md](agent-settings.md): normal is applied at once, confirm asks the person on a page (the same cards, `On <phone>`), page is only on the phone. Confirm: turning on the VPN (and off), the private network (and off), Remote ADB, the floating line, the clipboard share and bubble, the detailed VPN log, waking over another VPN, built-in skip rules, the Bluetooth reminder, automatic install; turning notifications off (the channel closes); the VPN mode other than rule; VPN apps; skipping turned on in an app or a rule set; gestures set to screenshot, select, recent clipboard or send clipboard; Remote ADB never turning off. The changes are in the same record (`tcli settings history`, Settings, Advanced) with kind `phone`; a normal applied change can be undone, lists cannot (use `add` / `rm`).

## What stays on the phone

- **The switch** "Let T-Agent agents change settings" in App settings, on by default, per phone. Off: reading works, every change is refused (by the engine, and by the app if one is already waiting). Agents cannot change it.
- **Needs you on the phone:** Android permissions, the accessibility services, the VPN consent, another app's VPN, installs, the screen lock. They are reported as `needs` and never granted from here. The VPN consent is asked about only while no other app's VPN is on, because asking takes the VPN slot.
- **Secrets** are never reported, stored or logged: no tokens, cookies, subscription addresses, keys, proxy names, SMS or clipboard content.

## Inventory

Covered (`tcli phone config list`):

- App settings: left edge opens the task list, automatic install, app lock (read only), language (read only), signed-in engine name, app version, the agent switch (read only).
- Notifications: the switch; permission and battery limits (read only).
- Floating ball: accessibility (read only), show, status on the edge and its parts, the fan and its hints, the nine gesture slots, edge, height, inset, the three long pulls, the touch box's width and height.
- Skip ads: accessibility (read only), apps where it is off, built-in rules, imported sets that are on (engine).
- VPN: on, mode, detailed log, test less often, consent (read only), apps mode and apps (engine).
- Private network: joined (read only), on, idle minutes, waking over another VPN.
- Shared clipboard: share (engine), copies beside the line.
- Bluetooth battery: on, threshold. Remote ADB: on, auto-off.
- T-Music: permission (read only), short audio, lyrics, sort, home screen icon.

Not covered, and why:

- VPN subscriptions and the profile address: the address is a secret; subscriptions are edited on the VPN screen.
- The proxy chosen in each VPN group: needs the running core and the names are subscription data.
- Traffic capture: records the phone's traffic; started on the phone only.
- Importing, converting and deleting skip rule sets, and the reset of the skip counts: content, done on the screen.
- Account: signing in, connecting to another T-Agent, sign out: the person's sign-in.
- The app's language: follows the language chosen on the page.
- Notification channels, Do Not Disturb, the full-screen permission of calls, the maker's autostart page, test notification and test call: Android's own screens or one-off actions.
- Joining the private network the first time, and replacing another app's VPN: the person agrees on the phone.
- T-Browser: `browser.on` turns the phone's browser on or off (turning it on asks the person; below Android 10 the phone answers `android-version`). The default-browser role is Android's own dialog.
- The keyboard (T-Input): turning it on is Android's own screen and downloading the dictionary is an action. Its two switches are in the list: `keyboard.voice` and `keyboard.clip-send` (turning either on asks the person, as anything that starts recording or sending does), and so is `keyboard.start-in` (`english`, `chinese` or `last`).
- T-Music playlists and favourites, export and import, the lyric folder grants: content and Android grants.
- "Reset to defaults", "Check for updates", "Update now": actions, not settings.

## Fan assignments

The long-press fan has a fixed set and order of buttons, so there is nothing to assign beyond the fan's two switches; gestures are the assignments.
