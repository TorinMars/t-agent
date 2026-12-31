# Android app: App settings (the settings tree)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** App settings of the Android app (the settings tree): the first level (VPN, Skip ads, Floating ball, Music, Notifications, Account and security, Service settings, About) with a line of state each, what each screen holds, where every old control went, the app's routes for the VPN subscription and the skip rules (main engine only), the subscription kept secret, the rules export, what a phone must prove.

The Android app has a native Settings of its own, with one item for the page's own Settings ("Service settings"). This part is the tree, what each screen holds, and where every control of the old single App settings screen went. The iPhone app's tree is in "The settings tree" in [ios-app.md](ios-app.md).

## The settings tree

**Opening it.** In the app, the page's Settings button (the rail: in the drawer on a phone, `ui.actions.openSettings()` without a group: it posts `settings` to the `tagentApp` listener instead of opening the sheet, `public/js/h5.js`), the Not reachable view's "App settings", and the permanent notification's "Turn off" (it opens Notifications on top of the first level) open `SettingsActivity`. The page does this only for an app whose user agent has `T-AgentSettings/1` (this version on: `WebPage.kt` adds it, the iPhone app too); an older build of an app keeps the page's sheet behind the button, since its own screen has no way to the page's settings. Deep links that name a part of the page's Settings (`openSettings('translation')`, `?settings=<id>`) still open the page's sheet at that part, inside the app too. In a phone's or a computer's browser nothing changed: Settings opens the page's sheet.

**Opened by the page: `openApp`.** The page's All apps, search and Manage apps (since 2026-12-23 no longer a list of its own; Apps and plugins has no Android-only rows) list T-Music, VPN, Skip ads and Floating ball inside the app and post `openApp:<id>` (`music`, `vpn`, `skip-ads`, `floating-ball`, `remote-adb`; `clipboard` and `mesh` like them; `mesh` leads into the VPN screen, at its part "Private network": `AppDoors.partOf`) to the `tagentApp` listener. `MainActivity.onOpenAppRequested` maps the id to its item (`AppDoors.screenOf`, `core/AppDoors.kt`, tested in `AppDoorsTest.kt`) and starts `SettingsActivity` with `EXTRA_OPEN` and `EXTRA_DIRECT`: the item's own screen opens at once on top of it (the same code path as the permanent notification's "Turn off"), and when that screen closes `SettingsActivity` closes too, so Back goes to the page, not to this list. An unknown id is ignored and logged. The app announces the message with `T-AgentApps/1` in its user agent next to `T-AgentSettings/1`; an older build gets `settings` from the page instead and shows this list. "Turn off" of such an app in the page hides it from the page's lists only ("Built in step 10" in [apps-built-steps-6-11.md](apps-built-steps-6-11.md)); the screens here stay and keep working. `test/android-app.test.js` fails when the ids of `AppDoors.kt` and the registry's Android-only apps disagree.

**The first level** (`SettingsActivity`, an MD2 list: an icon of 24 dp, the title and one line that says the state now, built by the pure `core/AppSettings.kt` and read again in `onResume`). In this order:

| Item | Its line | Opens |
| --- | --- | --- |
| VPN | Off, On, Starting, Off · no profile yet, Not available on this phone; followed by " · Private network on" while the private network is up | `VpnActivity` (the VPN and the private network, [private-network.md](private-network.md)) |
| Skip ads | On · N rules, On, Off in Android settings | `SkipAdsActivity` |
| Floating ball | On · shown, On · hidden, Off in Android settings | `FloatBallActivity` |
| Remote ADB | Off, On · waiting for Wireless debugging, On | `AdbActivity` ([android-remote-adb.md](android-remote-adb.md)) |
| Shared clipboard | Turned off in T-Agent, Sharing is off for this phone, On | `ClipboardActivity` ([shared-clipboard.md](shared-clipboard.md)) |
| Music | Playing: <title>, <n> songs, Not allowed yet | `MusicActivity` (T-Music, [android-music.md](android-music.md)), without asking for the app lock again |
| Notifications | Connected, Connecting, Can't reach <engine>, Off, signed out, blocked in Android, Sign in to the main engine <name> | `NotificationsActivity` |
| Account and security | the engine's name, plus "locked with the phone's screen lock" while the lock is on | `AccountActivity` |
| Service settings | The settings of T-Agent itself | closes App settings and opens the page's own Settings |
| About | Version X, or Version X · Y is ready to install | `AboutActivity` |

**Every screen** extends `SettingsScreen` (the top app bar with Up, the system bar insets, overline section titles, rows of at least 48 dp with a switch, a text button or a progress circle, the one-field dialog `TextDialog`, the call to the engine with the web view's login cookie, `X-Requested-With` and the main-engine flag). Back and Up go one level up. The screens handle a rotation themselves (`configChanges` in the manifest), so an open dialog and what was read from the engine stay.

**Service settings.** `SettingsActivity` answers `RESULT_SERVICE_SETTINGS`; `MainActivity` runs `AppSettings.SERVICE_SETTINGS_SCRIPT` in the page (`WebPage.runAppScript`, only on the engine's own origin: `window.H5UI.actions.openServiceSettings()`, or `openSettings()` on an older page). When the page does not answer "ok" (not loaded yet, Not reachable), the app loads `/?settings=service`, which opens the sheet as it is once the page is up.

## The screens

- **VPN** (`VpnActivity`, "The VPN screen" in [android-vpn.md](android-vpn.md)): the switch (while on its second line also says "Comes back after a restart and after an update."; on Xiaomi, Redmi, POCO, Huawei, Honor, OPPO, realme, OnePlus, vivo and iQOO phones a tip row "Allow Autostart for T-Agent" opens Android's page of the app, as the Notifications screen's maker hint does: [android-vpn-coming-back.md](android-vpn-coming-back.md)), the mode, "Test nodes less often", the **Subscription** (the link, masked until Show; a tap edits it; the engine's state of it; Update every; the profile address for other Clash apps; Remove), the profile and Update, Apps, HTTP/HTTPS capture, traffic, proxy groups, the log, T-Agent inside or outside, Open source notices. Nothing to set for the VPN coming back: it follows the switch.
- **Skip ads** (`SkipAdsActivity`, "Skipping splash ads and pop-ups" and "Rule files" in [android-skip-ads.md](android-skip-ads.md)): what it does, the accessibility service with "Open settings", the Android 13 hint; **Rules**: the built-in switch, each imported set (switch; a tap offers Update from its address, Export, What was converted, Delete), Import rules (a file, the clipboard or an https address), Export rules, Convert a LiTiaotiao file, Update now; **Apps where skipping is off** (Remove, "Turn skipping off in an app" by package name); **On this phone**: the counts, the apps it acted in with a switch each, Reset counts.
- **Remote ADB** (`AdbActivity`, [android-remote-adb.md](android-remote-adb.md)): the switch that forwards the phone's adb connection (Wireless debugging) to the main engine (off by default), "Turn off after" (30 minutes, 1 hour, 4 hours, never), the state (Wireless debugging and its port with "Open Developer options", the pairing dialog's port, the engine connection, the adb connections) and the two commands to run on the computer (a tap copies one).
- **Left edge opens the task list**: a switch row of the first level itself, above Service settings ([android-edge-drawer.md](android-edge-drawer.md)).
- **Floating ball** (`FloatBallActivity`, [android-floating-ball.md](android-floating-ball.md)): what the line is, the accessibility service with "Open settings", the Android 13 hint, a missing screenshot capability after an update (turn the service off and on), Show the line, Status on the edge (the switch, on by default; three checkboxes VPN, Notifications and Skip ads for the parts the line and the ring show; the Status rows with the state in words and a small drawing of the line with the segment each part gives, a tap opens Notifications, the VPN or Skip ads; a legend of the three-segment line; the four looks, light, orange, red and thin outline, each with a small line), Gestures (two switches, "Long press shows all actions" and "Show gesture hints on the fan", on by default, [the long-press fan](android-floating-ball.md); a row "What the line does" with its lines made from the assignment and a small drawing of the lens, one row per gesture with its action and icon, a tap opening a single-choice dialog of actions where those this phone cannot do are disabled with the reason, the fixed row "Hold still" (the fan of all actions, or Place the line with the switch off), and Reset to defaults; a choice takes effect at once), Touch and distances (six rows with a slider dialog each: the line's touch width and height, the line inset, and the long pull sideways, up and down; Reset to defaults resets them too; while a dialog is open the line shows its touch box or, for a long pull, a line of the pull's length and the note where the ball comes out), and Last selection (what the select tool's last press found and what its read cost, with Copy; in memory only, no screen text).
- **Music** (`MusicActivity`, [android-music.md](android-music.md)): T-Music itself, in T-Agent's task (Back returns here); its top app bar's Player settings (`MusicSettingsActivity`): Show short audio, Access to music, Lyrics files (.lrc) with Add folder and Remove, Export and Import playlists, Show T-Music on the home screen. Every choice is of this phone.
- **Notifications** (`NotificationsActivity`, "Notifications" in [android-app.md](android-app.md) and [android-calls.md](android-calls.md)): the switch, Notification in the status bar (shown or hidden, Change opens Android's page of the channel "Running in the background"; shown with the switch off too, since the VPN uses the same row: "Hiding the ongoing notification" in [android-app.md](android-app.md)), the connection, Allow running in the background, the maker hints, Send a test notification, why the phone stays quiet; **Calls (strong alerts)**: the full-screen permission, Test call, why a call stays quiet, the call hint.
- **Account and security** (`AccountActivity`): the engine (name, local or remote, connected, address), "Sign in to the main engine <name>" while this engine refused the app, Connect to another T-Agent (the scan or a typed address), Lock the app (hidden when the phone has no lock), Sign out of this app. Connect and Sign out go back to `MainActivity` (through the first level), which owns the web view.
- **About** (`AboutActivity`, "Updates" in [android-app.md](android-app.md)): the version (and the engine's), Check for updates (then "Update to X", then "Install now"), Install updates automatically, Open the release page (only when the engine gave one), Open source notices; **Battery** ("Battery" in [android-app.md](android-app.md)): what the app did that costs power, with Copy, and Reset the counters (its last line counts the VPN coming back by itself: "VPN restored: N (boot X, update Y, restart Z)").

## Where the old controls went

Every control of the old single screen is still there; nothing was dropped.

| Old place (App settings, one screen) | Now |
| --- | --- |
| Engine: name, kind, state, address | Account and security |
| Sign in to the main engine <name> | Account and security |
| Connect to another T-Agent | Account and security |
| Notifications: switch, state, background, maker hints, test notification, quiet reasons | Notifications |
| Calls: full-screen permission, Test call, quiet reasons, call hint | Notifications › Calls (strong alerts) |
| Skip splash ads: state, Open settings, Android 13 hint, counts, apps with switches, Reset counts | Skip ads |
| Skip splash ads: "Manage rules" (opened the page's card) | Skip ads › Rules (the page's card is gone) |
| Floating ball: state, Open settings, Android 13 hint, the screenshot capability, Show the line, Status on the edge, Gestures, Touch and distances, Last selection | Floating ball |
| VPN row | the VPN item |
| Open source notices (under VPN) | About, and still on the VPN screen |
| Lock the app | Account and security |
| Version, Check for updates, Install updates automatically, Open the release page | About |
| (new) Battery counters | About › Battery |
| (new) Notification in the status bar | Notifications |
| Sign out of this app | Account and security |

From the page (Settings › Apps › Android app), these moved into the app and left the page, with their search entries: the card "VPN" (the subscription link, Update every, the engine's state, Update now, the profile address for other Clash apps, Remove) is now the Subscription section of the VPN screen; the card "Skip ads: rules" (the built-in switch, the sets, Import, Convert, Update now, the errors of a refused file, the apps where skipping is off) is now Skip ads › Rules, plus Export of every rule as one file. `?settings=vpn` and `?settings=skip-rules`, `openSettings('vpn')` and `openSettings('skip-rules')` land on the Apps group (Android app), which says "VPN subscription and skip-ad rules: edit this in the Android app: Settings › VPN / Skip ads." The page keeps only the APK download (with the fetch progress) and the pairing of the Android and iPhone apps; the data stays on the main engine.

## The app's routes

All under `/api/android-app`, behind the login, refused on an engine that is not the main one (409 `APP_MAIN_ENGINE_ONLY`, `createPhoneAppsMainOnly` in `routes/vpn.js`). Mutations need `X-Requested-With`.

- `vpn-config` (`createVpnAppConfigRouter`): `GET /` the view plus the full `subscription_url` (only this route answers it; the page's routes keep only a hint); `PUT /` (and `POST /`, as `HttpURLConnection` has no `PATCH`) `{ subscription_url?, update_hours? }` with the same check as the engine's page had (http or https, at most 2,048 characters, no spaces; the refusal text is shown under the field), "" removes it; `POST /refresh`; `POST /token` a new profile address (shown once); `DELETE /token`.
- `skip-rules` (routes of "Rule files" in [android-skip-ads.md](android-skip-ads.md)): `GET /?summary=1` the sets for the screen, `GET /` the merged file (Export), `POST /import`, `POST /convert`, `POST|PATCH /sets/:id`, `DELETE /sets/:id`, `POST /sets/:id/refresh`, `GET /sets/:id/export`, `POST|PATCH /builtin`, `POST /off-apps`.

**The subscription address is a secret.** It is never logged (the route tests capture the console and look for a made-up key), never kept on the phone (it lives in the VPN screen's memory only; `VpnStore` keeps the profile, not the address), never put in a notification or an error text, and shown masked (`Subscription.mask`: scheme, host and port, eight dots and the last four characters) until the person taps Show. Tests use made-up addresses.

**Export.** The phone builds the file from `GET /api/android-app/skip-rules` (every enabled rule of the enabled sets; the phone's own copy when the engine does not answer): our format, version 1, "T-Agent rules", `updated_at`, the rules, pretty-printed (`SkipRulesTransfer.exportText`); `builtin`, `off_apps` and the sets stay out. Save to a file (Android's document picker), Share (`FileProvider`, `cache/export/` only), or Copy: Import takes it back from the clipboard.

## What a phone must prove

Nothing of this ran on a device or an emulator; the JVM tests cover the pure parts (`AppSettingsTest`, `SubscriptionTest`, `SkipRulesTransferTest`). On a phone: the page's Settings button and "Turn off" open the native screens; Service settings opens the page's sheet (also from the Not reachable view, once the engine is back); each line refreshes after a change below; rotation keeps an open dialog; the subscription saves, refuses a bad address with the engine's text, shows and hides; Import from a file, the clipboard and an address, Export to a file, Share and Copy, Convert then Import; the per-app switches and the off list; the Music line (Playing, the song count, Not allowed yet) and T-Music opening without a second lock; the VPN's "Comes back" line while on and the Autostart row on those makers (opens the app's page in Android's settings).
