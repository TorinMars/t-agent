# T-Agent for Android (`apps/android`)

A native Android app that is a shell around the T-Agent page: the page in a `WebView` (the same page as the browser, the Mac app and the iPhone app), plus the native parts a web page cannot do: scanning the pairing code, keeping the login, a "not reachable" view with failover to another address or a linked engine, a lock with the phone's screen lock, key vibration with a strength, closing the keyboard from the page, and downloads. Kotlin and Android Views (no Compose), Material Components with a Material Design 2 theme, dark only, Android 8.0 (API 26) and later. It is the twin of the iPhone app (`apps/ios`, `docs/design/ios-app.md`): same pairing link, same rules, the same page messages (the app adds the floating ball's).

The page and the server are not part of the app. The server shows a QR code (Settings > Apps > Android app); the app scans it, signs in once with the one-time code in it, and keeps only the engine's name, id and addresses. The code is never saved.

The camera scan uses ZXing without Google Play Services (many phones in China have none). No Google libraries are used.

## Files

Files of `core/` are plain Kotlin with no `android.*` or `androidx.*` import and are covered by the unit tests. The other files hold the screens.

| File | What is in it |
|------|---------------|
| `app/src/main/java/local/tagent/android/core/Json.kt` | Pure. A small JSON reader and writer (`org.json` is only a stub in unit tests) |
| `app/src/main/java/local/tagent/android/core/Urls.kt` | Pure. Parsing of http(s) addresses, origins, the form the app keeps addresses in, the typed address, page paths, local network or remote |
| `app/src/main/java/local/tagent/android/core/Pairing.kt` | Pure. The pairing link `t-agent://pair?d=...` (strict checks of every field), the countdown text, the sign-in address |
| `app/src/main/java/local/tagent/android/core/UrlPolicy.kt` | Pure. What stays in the web view and what opens in the browser, the six page messages and who may send them, the camera and microphone rule, download names |
| `app/src/main/java/local/tagent/android/core/EngineStore.kt` | Pure. The saved engine (name, id, addresses; the main engine, the only one the app works with), its "Sign in to the main engine" flag and the lock and update switch settings over a tiny key-value interface |
| `app/src/main/java/local/tagent/android/core/Reachability.kt` | Pure state machine (health check, timer and clock injected): which address to use, failover, the offline state, the 5 second recheck (stopped while the app is in the background; no other engine is offered), and the texts of the view |
| `app/src/main/java/local/tagent/android/core/LockPolicy.kt` | Pure. The 5 minute rule of the app lock |
| `app/src/main/java/local/tagent/android/core/VersionCompare.kt` | Pure. Is one app version newer than another |
| `app/src/main/java/local/tagent/android/core/AppUpdate.kt` | Pure. When to ask the engine for an update and what counts as one, what "Check for updates" tells (`checkState`), the release page address, whether an install may start without the person; the mouse handle's place (`GestureRect`) and the Back guard (`BackGuard`) |
| `app/src/main/java/local/tagent/android/core/FilePick.kt` | Pure. The page's file chooser: the accept list as the picker's types (MIME types kept, extensions mapped, unknown ones dropped), whether the camera is offered, and the merged addresses of the picker's answer |
| `app/src/main/java/local/tagent/android/core/MainEngineOnly.kt` | Pure. The refusal of an engine that is not the main one (409 `APP_MAIN_ENGINE_ONLY`): the main engine's name and when the saved flag is set or cleared |
| `app/src/main/java/local/tagent/android/core/OngoingRow.kt` | Pure. What the app's one ongoing notification shows for the connection's state and the VPN's phase (no speed): title, text, buttons and what a tap opens; when to post it (not while the person hid it), and the state notices shown once |
| `app/src/main/java/local/tagent/android/core/PollWait.kt` | Pure. The live connection's adaptive wait: 55 s at first, step by step to 300 s while held polls come back on time, below a cut (a NAT or proxy idle time-out) for 6 hours, an older engine's shorter cap; remembered per kind of network |
| `app/src/main/java/local/tagent/android/core/PowerReport.kt` | Pure. The counters of App settings › About › Battery and their lines (what ran, polls, the wait, row posts, core starts, Skip ads events and scans, screen-off time) |
| `app/src/main/java/local/tagent/android/core/EngineEvents.kt` | Pure. The engine's events on the live connection: the topics this app knows and the action of each (the same list as `services/engine-events.js`), which events of an answer are new (`fresh`), and the rule for applying a new profile or app list to a running VPN (`VpnApply`) |
| `app/src/main/java/local/tagent/android/core/EngineNodes.kt` | Pure. The main engine's node tests ("Node tests" in `docs/design/vpn-engine-core.md`): the answers of `vpn-nodes`, `vpn-engine-core` and a poll's `vpn` part, whether a VPN start uses the engine's tests, when the phone runs its own test round (the engine quiet for 30 min, at most every 30 min), which groups are pinned, the config rewrite that turns the periodic checks off, and the lines of the VPN screen's "Main engine" section |
| `app/src/main/java/local/tagent/android/core/Notices.kt` | Pure. The notifications' rules: parsing the engine's long-poll answer, the channel and id of a notice, the back-off (2 s to 60 s), what a tap opens (`NoticeTarget`), the saved seq (`NoticeSeq`), the order of the engine's addresses, the device name, the phone makers that need a hint |
| `app/src/main/java/local/tagent/android/core/Calls.kt` | Pure. The rules of the call-style alerts: the one-minute ring, one call at a time (`CallState`), what stops a call, the missed alert, a call that came too late (`stale`), when the call screen shows the text, when Android 14 needs the full-screen allowance |
| `app/src/main/java/local/tagent/android/core/Alerts.kt` | Pure. Whether a call rings and vibrates (it follows the ringer and Do Not Disturb like a phone call), and why notices or calls may stay quiet (the reasons of App settings, most important first) |
| `app/src/main/java/local/tagent/android/core/SkipAd.kt` | Pure. The rules of skipping splash ads and closing pop-ups: the accepted "Skip" words, the id rule, size and place of a button, the pop-up decision, the window of a few seconds after an app opens, the apps never touched, the scan throttle and node budget, the limits per screen and per minute, which events the service asks for now (`eventNeed`) |
| `app/src/main/java/local/tagent/android/core/SkipRules.kt` | Pure. The rule files (our own format): the same checks as the engine, the normalisation of texts, the regular expression subset and its step budget, the merged rules the phone keeps (`RuleSet`) |
| `app/src/main/java/local/tagent/android/core/FloatBall.kt` | Pure. The floating ball's rules: the forms and their cycle (`BallForms`), the gestures on the ball as a state machine with a clock (`BallTouch`), the wheel's gain and damped fling (`WheelModel`, `Detents`), the lane of an injected swipe (`SwipeLane`), the home and the place above the keyboard (`BallHome`, `BallPlace`), the mouse's numbers and geometry (`MouseRules`, `MouseGeometry`, `Dwell`), the press's target by the form's tool (`MouseTarget`), the Wheel badge's place (`BallBadge`), the terminal's box and the page's frame (`TerminalBox`, `PageFrame`), the copy gate (`CopyGate`), the scripts sent to the page (`BallScript`), the per-device settings (`FloatBallSettings`) |
| `app/src/main/java/local/tagent/android/core/BallStatus.kt` | Pure. The ball's status dot: the worst of the notifications' connection and the VPN as green, amber, red or no dot, with the parts in words and the screen that explains each (`BallStatus`, `StatusPart`), and the dot's size and place on the ball (`BallDot`) |
| `app/src/main/java/local/tagent/android/core/BallPointer.kt` | Pure. What a sideways drag out of the ball is in each form (`BallTool`: Normal selects and captures, Wheel is the mouse), and the Wheel form's pointer outside the terminal: the recorded path, tap or drag at the lift, the path simplified and its timing clamped into strokes (`PointerTrail`, `PointerRules`, `PointerPlan`) |
| `app/src/main/java/local/tagent/android/core/BallShot.kt` | Pure. The Normal form's select-and-capture tool: the region and its kind (`RegionRules`), the element under the cursor and Expand (`UiNode`, `NodePick`, `NodeSnapshot`, `NodeKind`), the card's content and the compact bar's countdown (`CardModel`, `Countdown`), the card's place (`BarPlace`), the saved file's name and the black check (`ShotRules`), the picture waiting for the page (`ShotHandoff`) |
| `app/src/main/java/local/tagent/android/core/SkipAdStats.kt` | Pure. The counts of the skipped ads and pop-ups per app, on this phone only |
| `app/src/main/java/local/tagent/android/core/VpnConfig.kt` | Pure. The one function that turns the engine's Clash profile into the config the VPN core runs (tun on the VpnService's descriptor, a local controller with a random secret, no other listener, DNS, the log level and TCP keep-alive off), with the YAML read by snakeyaml-engine |
| `app/src/main/java/local/tagent/android/core/VpnApps.kt` | Pure. The apps the VPN carries (all, only selected, all except selected): the checks, the toggle, the lists the VpnService Builder gets (T-Agent itself is an app like any other), whether the choice carries T-Agent |
| `app/src/main/java/local/tagent/android/core/AppListTransfer.kt` | Pure. The app list as clipboard text in the ClashMetaForAndroid fork's format (`cmfa-access-control` JSON, or one package per line): reading it with what was left out and why, and writing it |
| `app/src/main/java/local/tagent/android/core/AppSettings.kt` | Pure. The first level of App settings: its items in order, the one line under each from the state, the script that opens the page's own Settings ("Service settings") |
| `app/src/main/java/local/tagent/android/core/Subscription.kt` | Pure. The VPN subscription as the app edits it: the addresses of the app's route, the same check of the link as the engine, the masked form, the engine's view, the bodies |
| `app/src/main/java/local/tagent/android/core/SkipRulesTransfer.kt` | Pure. The skip rules as Settings › Skip ads edits them: the addresses, the bodies of import and convert, the engine's view of the sets, the export file, the refusals and the LiTiaotiao summary |
| `app/src/main/java/local/tagent/android/core/VpnEngine.kt` | Pure. The addresses of the engine's VPN routes, what an answer of the profile route means (new copy, not modified, why not), when to ask again, the failure texts |
| `app/src/main/java/local/tagent/android/core/MihomoApi.kt` | Pure. The core's controller: paths and bodies, the proxy groups with their last delays, the delay and traffic answers, speed and byte texts |
| `app/src/main/java/local/tagent/android/core/LogTail.kt` | Pure. The last lines of the core's log (colour codes dropped, long lines cut) |
| `app/src/main/java/local/tagent/android/core/Capture.kt` | Pure. HTTP/HTTPS capture: the settings, the core's commands and records, body previews, the JSON export |
| `app/src/main/java/local/tagent/android/core/CaptureUid.kt` | Pure. The core's question about a connection's owner (literal addresses only) |
| `app/src/main/java/local/tagent/android/core/CoreProtect.kt` | Pure. The rules of the protect socket: only the core's UID and pid are answered, the answer byte, why a request is refused, the core's exit code for "no answer" |
| `app/src/main/java/local/tagent/android/core/SelfRoute.kt` | Pure. T-Agent outside on this phone: whether T-Agent is inside, the lists with it outside, when the VPN starts again with it outside, the remembered version |
| `app/src/main/java/local/tagent/android/MainActivity.kt` | The one screen of the app: the page, Connect, Not reachable, the lock cover, the pairing flow, failover, sign out, deep links |
| `app/src/main/java/local/tagent/android/WebPage.kt` | The `WebView`: settings, navigation rule, the six bridge listeners, the floating ball's scripts (engine origin only), microphone and camera, file chooser (its own intent, several files, the camera, the clip of the answer), downloads, JavaScript dialogs, new windows |
| `app/src/main/java/local/tagent/android/ScanActivity.kt` | The camera scan screen with the found-engine card and the live countdown (also shows a link from another app, without the camera) |
| `app/src/main/java/local/tagent/android/SettingsScreen.kt` | The base of every App settings screen: the top app bar with Up, the MD2 rows (icon, switch, text button, progress), the one-field dialog, the call to the engine with the login cookie |
| `app/src/main/java/local/tagent/android/SettingsActivity.kt` | App settings, the first level: VPN, Skip ads, Floating ball, Notifications, Account and security, Service settings, About, each with its state in one line |
| `app/src/main/java/local/tagent/android/NotificationsActivity.kt` | App settings › Notifications: the switch, Notification in the status bar (shown or hidden), the connection, battery and maker hints, the test notification, why the phone stays quiet, calls and the test call |
| `app/src/main/java/local/tagent/android/SkipAdsActivity.kt` | App settings › Skip ads: the service, the rules on the engine (built-in, sets, import, export, convert, update), the counts and apps of this phone, the apps where skipping is off |
| `app/src/main/java/local/tagent/android/FloatBallActivity.kt` | App settings › Floating ball: the service, Show the ball, the Status dot switch with the state in words (a tap opens Notifications or the VPN) and its three colours, its forms |
| `app/src/main/java/local/tagent/android/BallStatusWatch.kt` | The states behind the ball's status dot, read in this process only: the connection's published state, `VpnRuntime` and the engine's preferences, watched through listeners (no timer) while the ball is shown; the parts in words |
| `app/src/main/java/local/tagent/android/AccountActivity.kt` | App settings › Account and security: the engine, connect to another T-Agent, the lock, sign out |
| `app/src/main/java/local/tagent/android/AboutActivity.kt` | App settings › About: the versions, Check for updates and Install now, the automatic install, the release page, the open source notices, Battery (the power counters with Copy and Reset) |
| `app/src/main/java/local/tagent/android/AppLock.kt` | The phone's screen lock through BiometricPrompt |
| `app/src/main/java/local/tagent/android/Downloads.kt` | DownloadManager requests with the login cookie (files of the page) |
| `app/src/main/java/local/tagent/android/Updater.kt` | The app's own updates: asks the engine, downloads and checks the newer app, installs it with the PackageInstaller (`UpdateReceiver` gets the answers) |
| `app/src/main/java/local/tagent/android/MainEngineFlag.kt` | Notes in the saved store what the engine answered a call of the app (the refusal of an engine that is not the main one, or an answer that works) |
| `app/src/main/java/local/tagent/android/EngineEventRunner.kt` | Runs the engine's events: each topic runs the fetch of its screen (the profile, the apps, the skip-ad rules, the update check) with the live connection's address; `VpnApplier` restarts a running VPN for a new profile or app list with the screen off, or keeps it pending for the screen's going off or Apply now |
| `app/src/main/java/local/tagent/android/EngineNodesRunner.kt` | The phone's side of the engine's node tests: asks `GET /api/android-app/vpn-nodes` at a VPN start, pins the engine's choice in the running core (`PUT /proxies/<group>`) or drops old pins, applies the event `vpn-nodes`, and at a poll's end or the screen turning on runs one test round of its own when the engine was quiet |
| `app/src/main/java/local/tagent/android/NotificationService.kt` | The notifications' live connection: a foreground service (`remoteMessaging`) that keeps a long poll to the engine with the login cookie and shows each notice, and runs the engine's events (`events=1`, `EngineEventRunner`); the wait is learnt per network (`PollWait`), and a change of the default network ends the open poll |
| `app/src/main/java/local/tagent/android/PowerCounters.kt` | The Battery section's counters: atomic adds where the work happens, one tiny record in `tagent_power` (with the engine's events per topic), the screen on/off broadcasts for the time with the screen off and for a VPN change that waits for it |
| `app/src/main/java/local/tagent/android/Notifier.kt` | The channels (Needs you, Updates, Messages, Calls, and Running in the background through `OngoingNotice`), one notification per notice, the call-style notification of a strong alert, "Sign in again in T-Agent", "Sign in to the main engine" |
| `app/src/main/java/local/tagent/android/OngoingNotice.kt` | The app's one ongoing notification, shared by the live connection and the VPN (one id, one channel): built from both states, posted again only when it changes, not at all while its channel is turned off |
| `app/src/main/java/local/tagent/android/CallSound.kt` | The ringing of a call: the default ringtone (looped, ring volume, transient audio focus) and the call vibration, as the ringer and Do Not Disturb allow |
| `app/src/main/java/local/tagent/android/QuietCheck.kt` | Reads what Android reports (notifications blocked, channels, Do Not Disturb, ringer, volumes) for the "why the phone stays quiet" rows of App settings, and the system page of each reason |
| `app/src/main/java/local/tagent/android/CallRinger.kt` | The call that rings now (one at a time, one minute, then a "Missed alert"; a new notice of the same item stops it) and `CallDeclineReceiver`, the notification's Decline |
| `app/src/main/java/local/tagent/android/IncomingCallActivity.kt` | The call screen of a strong alert: over the lock screen, the title and "T-Agent needs you", two round buttons Open and Dismiss |
| `app/src/main/java/local/tagent/android/BootReceiver.kt` | Starts the live connection after the phone starts and after the app is updated |
| `app/src/main/java/local/tagent/android/SkipAdService.kt` | The accessibility service of "Skip splash ads and pop-ups": turns accessibility nodes into plain data for `SkipAd`, taps; asks for content changes only while a scan window is open or an app with pop-up rules is in front. No network, no web view, no bridge |
| `app/src/main/java/local/tagent/android/FloatBallService.kt` | The accessibility service of the floating ball: the overlay window, the touches, Recents and the notification shade, the wheel's injected swipes in other apps, the two tools out of the ball (Normal: select and capture through `BallShots`; Wheel: the terminal's mouse, or a tap or drag injected after the lift), the place above the keyboard, haptics, the status dot (through `BallStatusWatch`). No network, no web view, no screen content of its own |
| `app/src/main/java/local/tagent/android/FloatBallHub.kt` | The one link between the ball's service and the page (main thread): the terminal's box, the form, the mouse's pointer and the wheel's scroll, through `BallScript` only; the copy gate |
| `app/src/main/java/local/tagent/android/BallView.kt` | The ball itself: a plain see-through 32 dp disc (a 48 dp touch box) with a hairline edge and no icon, the Wheel badge at its top left, the touched, button-down and move-mode looks, the status dot on its edge |
| `app/src/main/java/local/tagent/android/MouseView.kt` | The mouse's drawing in a window that takes no touches: the plus cursor, the dashed line, the dwell ring, the hover outline, the locked highlight with its kind badge, the region, the pointer's trail |
| `app/src/main/java/local/tagent/android/BallShots.kt` | The Normal form's select-and-capture tool: the reads at the cursor, the card (Copy, Share, Screenshot, Expand), the compact bar, the region screenshot saved to Pictures/T-Agent |
| `app/src/main/java/local/tagent/android/SkipRulesFile.kt` | The copy of the merged rules in the app's own folder (what the service reads) |
| `app/src/main/java/local/tagent/android/SkipRulesSync.kt` | Fetches the merged rules from the engine (login cookie, at most every 30 minutes) and sends the per-app switch; used by the app, never by the service |
| `app/src/main/java/local/tagent/android/MihomoVpnService.kt` | The VPN: a foreground VpnService that sets up the tunnel, writes the config, starts the core with the launcher, waits for its controller, watches it (one blocking wait, no polling) and stops it; no speed |
| `app/src/main/java/local/tagent/android/NativeLauncher.kt` | The JNI face of `src/main/cpp/launcher.c`: starts the core as a process of its own with the tun descriptor open, polls it while it starts, waits for its end, stops it (SIGTERM, then SIGKILL after 2 s) |
| `app/src/main/java/local/tagent/android/VpnActivity.kt` | The VPN screen: the switch, the mode, the profile and its update, the apps, then the traffic (read only while the screen is shown), the proxy groups, the log and Detailed log |
| `app/src/main/java/local/tagent/android/AppsActivity.kt` | The apps the VPN carries: the three modes, the installed apps with icon, label and package, search and a switch for system apps; the overflow menu pastes and copies the list (Paste app list asks before it replaces the choice) |
| `app/src/main/java/local/tagent/android/VpnTile.kt` | The Quick Settings tile of the VPN |
| `app/src/main/java/local/tagent/android/OpenSourceActivity.kt` | Open source notices: the core's licence (GPL-3.0 text), its version and source addresses |
| `app/src/main/java/local/tagent/android/CaptureActivity.kt` | HTTP/HTTPS capture: the form, the CA export, the requests, the script, diagnostics and Clear |
| `app/src/main/java/local/tagent/android/CaptureRecordActivity.kt` | One captured request: headers, bodies, Copy as cURL, Export as JSON |
| `app/src/main/java/local/tagent/android/CaptureClient.kt` | The capture commands to the core over its unix socket |
| `app/src/main/java/local/tagent/android/CaptureStore.kt` | The capture settings of this phone (never synced) |
| `app/src/main/java/local/tagent/android/UidServer.kt` | Answers the core which app owns a connection (getConnectionOwnerUid) over a unix socket |
| `app/src/main/java/local/tagent/android/ProtectServer.kt` | Takes the core's own sockets out of the tunnel: receives each descriptor over a unix socket (SCM_RIGHTS) and calls `VpnService.protect`; logs its side into the core's log |
| `app/src/main/java/local/tagent/android/VpnStore.kt` | What the VPN keeps on the phone: the engine's profile copy and ETag, the core's folder, the mode, the apps |
| `app/src/main/java/local/tagent/android/VpnRuntime.kt` | What the VPN is doing now (in this process): the status, a problem, the controller's port and secret (memory only) |
| `app/src/main/java/local/tagent/android/VpnSync.kt` | The VPN's calls to the engine with the login cookie: the profile (ETag), the apps (get, put) and the subscription (read, save, the profile address) |
| `app/src/main/java/local/tagent/android/VpnController.kt` | The calls to the running core's controller on 127.0.0.1, and its streams (`/traffic`) for the VPN screen |
| `app/src/main/java/local/tagent/android/Platform.kt` | SharedPreferences adapter, the real health check, timer, small GET and the cancellable `HttpCall`, edge to edge setup |
| `app/src/test/java/local/tagent/android/core/TestSupport.kt` | Pairing link builders and a fake clock, timers and health answers |
| `app/src/test/java/local/tagent/android/core/EngineEventsTest.kt` | The engine's events: the tolerant parse (events beside notices, an unknown topic, an unknown notice kind), which are new, the topic → action table, the update's version check, and the VPN apply rule (screen on / off, VPN off, Apply now) |
| `app/src/test/java/local/tagent/android/core/EngineNodesTest.kt` | The engine's node tests: the strict parse of the routes and the poll's `vpn` part, when a start uses the engine, the 30-minute rule for the phone's own round, which groups are pinned (url-test and fallback, own members only), the config without periodic checks (load-balance kept), and the lines of the "Main engine" section |
| `app/src/test/java/local/tagent/android/core/JsonTest.kt` | JSON reader and writer checks |
| `app/src/test/java/local/tagent/android/core/UrlsTest.kt` | Address, origin and typed address checks |
| `app/src/test/java/local/tagent/android/core/PairingTest.kt` | Every field of the pairing link, good and bad |
| `app/src/test/java/local/tagent/android/core/UrlPolicyTest.kt` | The navigation table, the page messages, download names |
| `app/src/test/java/local/tagent/android/core/AppSettingsTest.kt` | The first level of App settings: the order of its items and the line under each in every state |
| `app/src/test/java/local/tagent/android/core/SubscriptionTest.kt` | The VPN subscription: the check of the link, the masked form, the engine's view, the bodies (made-up addresses only) |
| `app/src/test/java/local/tagent/android/core/SkipRulesTransferTest.kt` | The skip rules of Settings › Skip ads: addresses, bodies, the engine's view, the export file, refusals and summaries |
| `app/src/test/java/local/tagent/android/core/EngineStoreTest.kt` | Save, load, sanitizing, an engine saved by an older version, the main engine flag, the lock setting, sign out |
| `app/src/test/java/local/tagent/android/core/MainEngineOnlyTest.kt` | The refusal of an engine that is not the main one and the flag it sets |
| `app/src/test/java/local/tagent/android/core/ReachabilityTest.kt` | The state machine with fake health answers and timers |
| `app/src/test/java/local/tagent/android/core/CallsTest.kt` | The ring time, one call at a time, the same-item stop, the missed alert, the late call, the lock screen text, the full-screen allowance |
| `app/src/test/java/local/tagent/android/core/LockPolicyTest.kt` | The 5 minute lock rule |
| `app/src/test/java/local/tagent/android/core/VersionCompareTest.kt` | Version comparison |
| `app/src/test/java/local/tagent/android/core/FilePickTest.kt` | Accept types, the camera rule, merging the single address and the clip, the result of a cancel, a gallery and a photo |
| `app/src/test/java/local/tagent/android/core/OngoingRowTest.kt` | The ongoing row for every connection state with the VPN off, starting and on: title, text, buttons, tap; when the row is posted, left out or cancelled; the state notices |
| `app/src/test/java/local/tagent/android/core/PollWaitTest.kt` | The adaptive wait: growing, a cut at 100 s held for 6 hours without flapping, a silent drop, an older engine's cap, the memory per network |
| `app/src/test/java/local/tagent/android/core/PowerReportTest.kt` | The Battery section: the record, the lines and what they leave out |
| `app/src/test/java/local/tagent/android/core/NoticesTest.kt` | The long-poll answer (reset, bad JSON, long fields), channels, ids, back-off, tap targets, the saved seq, address order, start rules |
| `app/src/test/java/local/tagent/android/core/AlertsTest.kt` | Whether a call rings and vibrates (ringer mode, Do Not Disturb, a blocked channel), and why notices or calls stay quiet, in order of importance |
| `app/src/test/java/local/tagent/android/core/AppUpdateTest.kt` | Update offers, the check interval, the handle's place, the Back guard, the `tagentGesture` message |
| `app/src/test/java/local/tagent/android/core/SkipAdTest.kt` | Accepted and refused "Skip" texts, size and place, pop-up decisions, windows, limits per screen and per minute, the hash of a package name |
| `app/src/test/java/local/tagent/android/core/SkipRulesTest.kt` | The shared fixture files of `test-support/skip-rules` (the same ones the engine's tests read), the merged rules, the regular expression subset |
| `app/src/test/java/local/tagent/android/core/BallStatusTest.kt` | The status dot: every combination of the connection, the sign-in flags and the VPN is the worst of its parts, no dot with nothing on, the words' order, the dot's size and that it stays inside the window and the screen at every dock side |
| `app/src/test/java/local/tagent/android/core/FloatBallTest.kt` | The form cycle, taps, double taps, holds, long presses, drags and swipes with a fake clock, the wheel's fling, detents, the swipe lane, the home, the keyboard, the axis rule of both forms (a thumb's arc stays a swipe), the mouse's geometry, edge rule and dwell, the press target by form, the Wheel badge's place at every dock side, the terminal's box, the copy gate, the scripts, the settings |
| `app/src/test/java/local/tagent/android/core/BallPointerTest.kt` | The tool of each form, and the Wheel form's pointer with a fake clock: a tap within the dwell's slop, a drag otherwise (even one that came back), its shape, ends and own timing kept, the timing clamped, the path simplified to a bounded number of points and strokes, a pause kept, a lift before the press and a cancel injecting nothing |
| `app/src/test/java/local/tagent/android/core/BallShotTest.kt` | The region and its minimum, the default square and the crop, the element under the cursor and Expand, the hover over a snapshot, text or image, the card's actions and place, the compact bar's countdown, the region's text in reading order, the file name, the black check, the picture's hand-off |
| `app/src/test/java/local/tagent/android/core/SkipAdStatsTest.kt` | The counts per app, reset, the cap, damaged data |
| `app/src/test/java/local/tagent/android/core/VpnConfigTest.kt` | The config overrides: tun, controller, listeners removed, DNS, anchors and merge keys, bad profiles, yes stays yes |
| `app/src/test/java/local/tagent/android/core/VpnAppsTest.kt` | Selections, toggling, the limit of 500, the Builder's lists, the own app like any other, an empty allow list, capture's widened tunnel |
| `app/src/test/java/local/tagent/android/core/AppListTransferTest.kt` | The app list on the clipboard: the owner's 23-app list from the ClashMetaForAndroid fork, the fork's modes, a plain list, the byte order mark, bad names and the 500 limit, each problem, copy then paste |
| `app/src/test/java/local/tagent/android/core/CoreProtectTest.kt` | The protect socket: only the core's UID and pid are answered, the answer byte, the refusal reasons, the exit code |
| `app/src/test/java/local/tagent/android/core/SelfRouteTest.kt` | T-Agent outside on this phone: inside or not, the lists with it outside, the fallback only for the core's verdict and never twice, the remembered version |
| `app/src/test/java/local/tagent/android/core/VpnEngineTest.kt` | What the profile route's answers mean, the refresh rule, the failure texts |
| `app/src/test/java/local/tagent/android/core/MihomoApiTest.kt` | Groups and delays, totals, rates, byte texts, encoded paths |
| `app/src/test/java/local/tagent/android/core/LogTailTest.kt` | The log's last lines |
| `app/src/test/java/local/tagent/android/core/CaptureTest.kt` | Capture rules and the configure payload, records, body previews (text, gzip, base64), the export, the UID questions |
| `app/src/main/cpp/launcher.c`, `app/src/main/cpp/CMakeLists.txt` | The fd launcher (C, NDK): starts the VPN core with the tun descriptor left open for it |
| `core/` | tagent-core, the VPN core (Go, GPL-3.0, its own `LICENSE` and `NOTICE`): mihomo pinned in `go.mod` and used unmodified, the capture (`capture/`, `tunhook/`), the control socket (`control/`), the UID client (`uid/`), the protect hook and its connection check (`protect/`), the trust store (`certs/`: Go's roots pointed at Android's CA store) |
| `../../scripts/android-app/build-core.js` | Builds tagent-core for linux/arm64 before every build (cached by the hash of its source) and writes its licence notice (nothing of it is committed) |
| `app/src/main/AndroidManifest.xml` | Permissions, the `t-agent://pair` link filter, cleartext traffic for engines on the local network, the notification service, the boot receiver, the call screen of a strong alert (`IncomingCallActivity`, with `USE_FULL_SCREEN_INTENT`) and the call's Decline (`CallDeclineReceiver`), the skip-ad accessibility service (`SkipAdService`) and the FileProvider of the camera's photos (`res/xml/file_paths.xml`, the cache folder `camera/` only) |
| `app/build.gradle.kts` | The module: version from `VERSION.json`, release signing, dependencies |
| `signing.properties` (optional, git-ignored) | `storeFile`, `storePassword`, `keyAlias`, `keyPassword` of your release key |
| `../../scripts/android-app/build.js` | Finds the JDK and the SDK, runs Gradle, copies the APK to `dist/` and writes `dist/t-agent.json` |

The resources are in `app/src/main/res` (strings, the dark Material Design 2 theme, layouts, the vector icon: a white "T" on #1E2230).

## Build

You need a JDK 17 or newer and the Android SDK (platform 35, build tools, NDK 27.2.12479018 and CMake 3.22.1 for the launcher), and a network on the first build (the VPN core is downloaded once, checked, and cached in `apps/android/.cache/`). Nothing is installed by the build. On T01 they are in `~/.local/jdk17` and `~/.local/android-sdk`; `JAVA_HOME`, `ANDROID_HOME` and `ANDROID_SDK_ROOT` are used first when set.

```bash
npm run build:android                  # release APK -> apps/android/dist/t-agent.apk and dist/t-agent.json
node scripts/android-app/build.js --debug   # debug APK
node scripts/android-app/build.js --test    # only the unit tests
```

The version is the T-Agent version: `app_version` of `VERSION.json` is the `versionName`, and the `versionCode` is `major * 1000000 + minor * 1000 + patch`. A release is signed with `signing.properties` when it exists, else with the debug keystore `~/.android/debug.keystore`, so that every build made on one machine installs over the one before it. A phone refuses to update an app signed with another key: uninstall it first then.

```bash
npm run test:quick -- test/android-app.test.js
```

The test checks the files and the manifest, and, when a JDK 17 and the SDK are found (and `CI` and `TA_SKIP_ANDROID_APP=1` are not set), runs `./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug`.

## Install

- From the engine: in the phone's browser open the engine, then Settings > Apps > Android app and download the APK. Allow the browser to install apps when the phone asks.
- With a cable: `adb install -r apps/android/dist/t-agent.apk`.
- Updates: the engine offers the app of its own version (its build, or the one fetched from the version's GitHub Release, which `scripts/release-publish.js` uploads). While the app is open it asks the engine at most every 30 minutes, downloads a newer app in the background and checks its SHA-256. It installs it by itself once the app has been in the background for a minute (Android 12 and later, after the person allowed the app to install apps; the app restarts). When Android needs the person, the page shows "Version X is ready to install" with Install, and App settings has "Install now" in the "Check for updates" row.
- Check by hand: App settings > About > "Check for updates" asks the engine at once and says "Up to date", "Version X is available" (the row becomes "Update to X"), "Version X is downloaded" (the row becomes "Install now"), or why there is no update (the engine is older than the app, the engine is getting the app from GitHub, the engine could not get it, the engine could not be reached). "Open the release page" opens the GitHub Release of the engine's version in the browser, to get the app by hand. "Install updates automatically" (on by default, a setting of this phone): off, updates are still checked and downloaded, but only your tap on Install now installs them.

## Notifications

The app keeps a foreground service (`NotificationService`, type `remoteMessaging`) while it is signed in and "Notifications" in App settings is on. The service holds one long poll open to the engine (`GET /api/android-notices?after=<seq>&wait=<s>`, a wait that starts at 55 s and grows to 300 s per network unless a proxy cuts it sooner, with the login cookie of the web view and the user agent `T-AgentAndroid/<version>`) and shows each notice it brings, in one of five channels: Calls (high but silent: a strong alert that the app rings itself like an incoming call, the default ringtone and vibration following the phone's ringer and Do Not Disturb, with a call screen over the lock screen, for one minute, then a "Missed alert"; App settings has "Test call"), Needs you (high), Updates, Messages, and Running in the background (low and silent: the app's one ongoing notification, "T-Agent connected to <engine>" with a "Turn off" action; while the VPN is on too, the same row says "VPN on" and has the buttons "Turn off VPN" and "Notification settings"; it shows no speed and is posted only when a state changes, and App settings › Notifications › "Notification in the status bar" opens Android's page of the channel where it can be turned off: the app keeps running, and the VPN stopping with an error or an engine too old get notices of their own). App settings › About › Battery counts what the app did that costs power. The lock screen shows only "T-Agent: something needs you". A tap opens the notice's page in the web view (or the browser for another origin), after the app lock. The service starts at sign-in, at app start and after boot or an update, and stops at sign out and when notifications are turned off. Android 13 and later: the app asks for the permission once after sign-in, with an explanation first. A login that is gone (401, 403, or the engine's 404) stops the service and shows "Sign in again in T-Agent". Details: "Notifications" in `docs/design/android-app.md`.

## Skip splash ads and pop-ups

App settings has an item "Skip ads". It is off until you turn on the accessibility service "Skip splash ads" yourself: its "Open settings" button opens Android's Accessibility settings (Settings > Accessibility > Installed apps or Downloaded apps > Skip splash ads). On Android 13 and later, an app that was not installed from a store has its accessibility switch greyed out until you open App info, tap the three dots at the top right and choose "Allow restricted settings" (the menu shows after you tried to turn the service on once).

What it does: in the first seconds after an app opens, it looks for a small "Skip" button of the app's opening ad (the words "Skip", "Skip ad", "Close ad" in English and Chinese, with or without a countdown) and taps it, once. With a rule file you imported (App settings > Skip ads > Import rules: a file, copied text or an https address; Export saves, shares or copies every rule the phone uses as one file; the page no longer edits the rules), it also taps the buttons and closes the pop-ups those rules name. It never acts in T-Agent, the launcher, the keyboard, Settings, the installer or the permission screen. It reads no other text, stores only a count and a time per app, and sends nothing anywhere. The list in App settings shows the apps it acted in, with a switch for each. Details and limits: `docs/design/android-skip-ads.md`.

## Floating ball

App settings has an item "Floating ball". It needs a second accessibility service, "T-Agent floating ball", apart from skipping ads: "Open settings" opens Android's Accessibility settings, and the Android 13 hint about "Allow restricted settings" applies the same way. The ball is drawn as an accessibility overlay (no "display over other apps" permission). A double tap switches its form: Ball (swipe up for recent apps, down for notifications) and Wheel (drag up or down on it to scroll; in other apps the page moves when you lift your finger, because Android cancels an injected gesture on any real touch). Slide the wheel sideways and the ball comes out as a mouse with a plus cursor above it; hold it still to press. In a T-Agent terminal it selects and copies; anywhere else it outlines the element under the cursor, and a press locks it: lift in place for a card (Copy, Share, Screenshot, Expand), or drag a rectangle for a screenshot saved to Pictures/Screenshots (Android 11 and later). Hold the ball still to move it; it stays above the keyboard. While the ball is on, the page's own mouse handle is hidden in the app. A small dot on the ball's top right edge shows whether the app's background parts work (switch "Status dot", on by default): green when the notifications' connection and the VPN that are on work, amber while one connects or retries (or the VPN starts or stops), red when one needs you (signed out, the main engine needed, the engine too old, the VPN stopped with an error), no dot with both off; App settings › Floating ball says it in words and opens the matching screen. Details: `docs/design/android-floating-ball.md`.

## VPN

App settings has a "VPN" row. The VPN runs **tagent-core as a program of its own**: mihomo, unmodified (a Go module pinned in `core/go.mod`), plus HTTP/HTTPS capture, GPL-3.0, built from `core/` for linux/arm64 by `scripts/android-app/build-core.js` before every build (it needs Go; a cached build is reused) and packed as `libtagentcore.so` in the native library folder, checked byte for byte in the APK, never committed; started by a few lines of C (`launcher.c`) that keep the VpnService's tunnel open for it. The profile comes from your engine, which keeps the subscription address; it is entered and edited only on the VPN screen (Subscription: masked until Show, Update every, Remove, a profile address for other Clash apps), and the VPN screen has the switch, Rule/Global/Direct, the proxy groups with delay tests, traffic and the log, "Apps" chooses which apps use the VPN (all, only some, or all except some; T-Agent itself is an app like any other there: the core hands each of its own sockets to the app to be taken out of the tunnel, so it never loops into it), and a Quick Settings tile turns it on and off. "HTTP/HTTPS capture" on the VPN screen records requests of chosen apps (off by default, data on the phone only). "Open source notices" shows the licence (GPL-3.0) and the address of the exact source. The core is arm64 only. Details: `docs/design/android-vpn.md`.

## The page and the app

The page finds the app by the objects the bridge puts into it (`window.tagentOpen` and the others); in a browser none exists and nothing changes. They are `WebViewCompat.addWebMessageListener` listeners, registered for the engine's origin only, and re-registered when the address in use changes.

| Object | Body | The app |
| --- | --- | --- |
| `tagentOpen` | an http(s) URL | opens it in the browser (`ACTION_VIEW`) |
| `tagentHaptic` | `light`, `medium`, `strong` | keyboard tap, virtual key, or a 30 ms vibration |
| `tagentKeyboard` | `hide` | clears focus and hides the keyboard |
| `tagentApp` | `settings` | shows App settings |
| `tagentGesture` | `x,y,width,height` (CSS pixels) or `none` | the page's mouse handle: excluded from the system's edge swipe (Back) |
| `tagentBall` | `none` or the terminal's box, `x,y,width,height` (CSS pixels) | where the terminal is: the floating ball's mouse gives a press inside it to the page |
| `tagentCopy` | the copied text (1 to 65536 characters) | the mouse's copy in the terminal: the app writes the clipboard, once, right after the lift |
| `tagentShot` | a 32-character hex id | the page asks for the ball's picture of Send to T-Agent; the answer is its data address (the page side and the button come in a later version) |

The other way, the app calls `window.TAMouse.receive({...})` (the floating ball's state, mouse pointer and scroll; built only from fixed words and numbers, and run only while the web view shows the engine's origin). Details: `docs/design/android-floating-ball.md`.

The app takes a message only from the main frame of the server's own origin and only with these exact bodies. The web view's user agent ends with `T-AgentAndroid/<version>`.

## Rules

- Everything the app shows is English; the test fails on CJK text in this folder. The page itself translates itself.
- Pure files stay free of `android.*`: any decision that can be a function (addresses, links, navigation, timing) lives in `core/` with a unit test.
- Material Design 2 only (Material Components, not Material 3): background #121212, surface #1E1E1E, primary #90CAF9, error #EF9A9A, 8 dp grid and corners, 48 dp buttons in sentence case.
- The one-time sign-in code is never stored, logged or shown after use.

## Limits

- Not run on a phone or an emulator: only the unit tests, the build and Android lint ran (T01 has no device). The accessibility service has never run on a real phone: its events, the nodes of real apps and the taps are untested.
- The floating ball has never run on a phone: the overlay, the touches on it, the injected wheel swipes in real apps, Recents and the shade, the keyboard and rotation are untested (see Limits in `docs/design/android-floating-ball.md`).
- Plain `http://` is allowed (engines on the local network have no certificate); mixed content inside a page is blocked.
- Downloads of `blob:` and `data:` addresses are not supported (DownloadManager cannot read them).
- Passkeys inside the app are not available; the authenticator code and the pairing code work.
- Notifications come over a live connection to the engine, not over a push service (no FCM; many phones in China have no Google services). They arrive while the connection is alive: Android may stop it to save battery, and some makers (Xiaomi, Huawei, OPPO, vivo) stop it unless the person allows Auto-start and No restrictions. App settings says so. None of it has run on a phone yet.
