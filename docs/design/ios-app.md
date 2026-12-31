# iPhone app (apps/ios)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The iPhone app (`apps/ios`, UIKit shell around the page): why, building on T01 with Xcode (free or paid Apple ID), the screens, the settings tree (Account and security, Service settings, About with Check for updates), pairing with a one-time QR code (`/api/system/app-pairing`, `<login path>/app-pair`), the script messages between the page and the app (open, haptic, keyboard, settings), limits.

> Code: `apps/ios/` (the Xcode project, `apps/ios/README.md` lists every file), `services/app-pairing.js`, `routes/system.js` (`POST /api/system/app-pairing`), `routes/auth.js` (`<login path>/app-pair`), `public/app-pair.html`, `public/js/app-pair.js`, `scripts/h5-shell/IphoneApp.jsx`, `scripts/h5-shell/AppPairing.jsx` (the code part, shared with the Android app). Tests: `test/ios-app-swift.test.js`, `test/app-pairing.test.js`, `scripts/test-h5-iphone-app-browser.cjs`. Design canvas (the user's request "make an Apple app, design first", 2026-12-06): https://claude.ai/artifact/REv3Q2zxy922R26Ne8GyW6

The Android app ([android-app.md](android-app.md)) is its twin: the same pairing code and sign-in page (it says "Signing in the T-Agent app…"), the same four handlers as web message listeners on the window.

## Why a shell app

The page already runs on an iPhone, in Safari or as a Home Screen app. A few things a web page cannot do well there, and the app adds only those; everything else stays the one page of every device ("One experience on every device and engine" in AGENTS.md), like the Mac app ([mac-app.md](mac-app.md)):

- Closing any keyboard after a send, third-party keyboards too (`tagentKeyboard`).
- Key vibration with a strength: Safari plays only one system tap, the app plays light, medium or heavy (`tagentHaptic`).
- Links that programs open go to Safari directly, without the `x-safari-` trick of a Home Screen app ([open-links.md](open-links.md)).
- A login that stays, a Face ID lock, a native view instead of an error page when the engine is down, and another engine while it is down.

Later phases (not built): push notifications for T-Attention (Needs you, reminders) with actions, sent by the main engine beside Telegram ([attention-notifiers.md](attention-notifiers.md)); they need the paid Apple Developer Program and an APNs key. After that a Home Screen widget with the Needs you count, a Live Activity for a working session and Share to a session.

## Building, on T01 only

The user's rule (2026-12-06): the app is built on T01 only (no K01, no cloud build). T01 is a MacBook Pro 13-inch 2020 (Intel i5, 16 GB), macOS 14.8 with only the Command Line Tools, about 119 GB free. Nothing builds or installs the app by itself; the person does it in Xcode:

1. Install full Xcode from the App Store. A current iPhone needs the newest Xcode, and the newest Xcode needs a newer macOS than 14.8, so upgrade T01's macOS first (this model takes macOS 26, the last for Intel Macs).
2. Xcode › Settings › Accounts: sign in with an Apple ID.
3. Write `apps/ios/Signing.local.xcconfig` (git-ignored) with `TAGENT_TEAM = <team id>` and a unique `TAGENT_BUNDLE_ID` (a free Apple ID cannot use an id someone else registered).
4. Connect the iPhone, turn on Developer Mode on it, open `apps/ios/T-Agent.xcodeproj`, choose the iPhone and Run.

A free Apple ID signs the app for 7 days: then it stops opening until it is run from Xcode again (Settings › About shows the date). The paid program signs it for a year and allows push notifications and TestFlight. The version is `app_version` of `VERSION.json`, written into the built Info.plist by a build phase.

Without Xcode, T01 still checks the code: the pure files compile and run their self-test on macOS, and every UIKit file is type-checked against the iOS 16 frameworks of the Mac Catalyst SDK that ships with the Command Line Tools (`test/ios-app-swift.test.js`). Nothing has run on an iPhone or a simulator yet.

## The app

UIKit, programmatic, iOS 16 and later, iPhone and iPad, dark only. Native screens follow MD2's grid, type and colours with native controls (AGENTS.md "UI design"): background #121212, surface #1E1E1E, primary #90CAF9, error #EF9A9A, warning #FFB74D, 8 pt grid and corner radius, 48 pt main buttons, 44 pt targets. Text is English only (no translation layer in the app; the page inside is translated as usual).

- **Connect** (first launch): "Scan the code" (the camera, a QR code from Settings › Apps › iPhone app of the main engine on a computer), or an address typed or pasted (also a `t-agent://pair?…` link). A typed address is checked and loaded at `/`, where the server's login page asks for the authenticator code.
- **Scan**: the camera with a square frame; a valid code shows "Found <name>", the number of addresses and the time left, and "Connect and sign in". An invalid code says why and scanning goes on.
- **The page**: one WKWebView, full screen edge to edge (the page uses the safe-area insets), the default persistent website data store (the login cookie stays), user agent WebKit's plus `Mobile/15E148 T-AgentiOS/<version>`. Navigation follows the Mac app's rule: the server's own origin stays, another origin in the main frame, `target=_blank` and `window.open` go to Safari, iframes load in place. Microphone and camera are granted to the server's own origin only. `alert` / `confirm` / `prompt` are native alerts, downloads go to the share sheet.
- **Not reachable**: when the engine does not answer (at activation, after a failed load), the app tries its other addresses, then shows a native view: "<name> is not reachable", one line per address, "Try again", and checks again every 5 s. No other engine is offered: the app works only with the main engine.
- **App settings** (a sheet; from the page's Settings button, the screen of an engine that is not the main one, or the not-reachable view): see "The settings tree" below.
- **Deep link**: `t-agent://pair?d=…` from another app is handled like a scan.
- Stored: the engine (name, instance id, addresses) and the lock switch in the app's defaults. Never a pairing code. An engine an older version saved with its `linked` engines still decodes (the key is ignored) and the next save leaves them out.
- **Signed in to another engine.** The app works only with the main engine ("Phone apps" in "Main engine" of [settings-sync.md](settings-sync.md)). The iPhone app makes no calls of its own besides the health check, so the page does it: an engine that is not the main one covers its page inside the app with "Sign in to the main engine" (`PhoneAppGate.jsx`), which names the main engine, says how to connect (a pairing code in Settings › Apps there, then Settings › Account and security › Connect to another T-Agent) and that Account and security has Sign out; its "App settings" button posts `settings`. This covers installed apps of every version. The engine also refuses to pair or sign in an app (409 `APP_MAIN_ENGINE_ONLY`). Needs a rebuild in Xcode for the native part (no linked engines, no "Continue on").

## Pairing

A logged-in page makes a one-time code; the app scans it and signs in inside its own web view, so the person never types the authenticator code on the phone.

- **The code** (`services/app-pairing.js`): 32 random bytes (base64url, 43 characters), valid once for 5 minutes. Only its SHA-256 is kept, in memory, at most 20 at a time (the oldest go first); a restart forgets them all.
- **`POST /api/system/app-pairing`** (a logged-in page, same origin): 409 `APP_PAIR_NOT_AVAILABLE` without a login to sign in to (local access mode, or no authenticator bound), 409 `APP_PAIR_NO_ADDRESS` when no address is left. 409 `APP_MAIN_ENGINE_ONLY` on an engine that is not the main one ("Phone apps" in [settings-sync.md](settings-sync.md)). Answers `{ link, qr_svg, expires_at, urls }`: the link and its QR code (the `qrcode` package, SVG) and the addresses.
- **The addresses**: the page's own origin first (the person is using it right now), then the local network and remote addresses of app.json ([mac-app.md](mac-app.md) "Server and floating window integration"), never a loopback one, at most six.
- **The link** (the contract with `apps/ios`): `t-agent://pair?d=<base64url of JSON>`, JSON `{ v: 1, name, id, urls, pair, code, exp }` (older engines added `linked`, which both apps ignore); `pair` is `<login path>/app-pair`, `exp` the end in ms.
- **The sign-in**: the app finds the first address that answers (`GET /api/system/version`, any HTTP answer counts) and loads `<address><login path>/app-pair#code=<code>`. That page (`public/app-pair.html`, open before the login like the login page; its script is in the login gate's open files) takes the code out of the address at once and posts it to `<login path>/app-pair` (same origin). The grant is checked before the code is used, so a refused grant keeps it; then the code is used and the session is saved like a code login (`appPairGrant`: never a recent verification, like a hand-over), and the access log names the device "T-Agent iPhone App". A wrong or used code is a failed login there.
- **The part in Settings** (`IphoneApp.jsx` with `AppPairing.jsx`, Settings › Apps, this device's tab only, on the engine that serves the phone apps; hidden inside the Android app, which has its own part, [android-app.md](android-app.md)): the row "Sign in the app" with "Show a pairing code", then the QR code on white, the addresses, the countdown, "New code" and "Copy setup link" (for a phone that cannot scan the screen). An expired code hides the QR code. A reopened group starts without a code.

## The page and the app

The page finds the app by its script message handlers (`window.webkit.messageHandlers`); in a browser none exists and nothing changes.

| Handler | Body | The app |
| --- | --- | --- |
| `tagentOpen` | an http(s) URL | opens it in Safari (the Mac app's handler of the same name opens the default browser) |
| `tagentHaptic` | `light`, `medium`, `strong` | plays the system's light, medium or heavy impact |
| `tagentKeyboard` | `hide` | ends editing: any keyboard goes down |
| `tagentApp` | `settings` | shows App settings (its first level; the page's own Settings is its item "Service settings") |

The app takes a message only from the main frame of the server's own origin and only with these exact bodies.

- Vibration: `hapticKind` is `app` when `tagentHaptic` exists on a touch screen, so Touch, sound and vibration offers Off / Light / Medium / Strong as on Android ([key-haptics.md](key-haptics.md)).
- Keyboard: a send that closes the keyboard also posts `hide` ([page-terminal-and-bottom-bar.md](page-terminal-and-bottom-bar.md)).
- Client kind: `iphone` ("iPhone app") for drafts and "Last viewed on" ([continue-and-drafts.md](continue-and-drafts.md)); usage data counts the app as a phone.
- Settings › Apps › iPhone app inside the app says that the app has settings of its own instead of showing a pairing code.

## The settings tree

`SettingsViewController` (a UIKit inset-grouped table in a navigation controller; the pure rules in `AppSettings.swift`, checked by the self-test). In the app, the page's Settings button posts `settings` to `tagentApp` instead of opening the page's sheet (`ui.actions.openSettings()` without a group, `public/js/h5.js`; only when the user agent has `T-AgentSettings/1`, which this build adds, so an app built before keeps the page's sheet); a link to a named part (`?settings=<id>`) still opens the page's sheet. The first level, with a symbol and a line each:

| Item | Holds |
| --- | --- |
| Account and security | the engine (name, connected or not, the address in use), Connect to another T-Agent, Lock with Face ID, Sign out of this app |
| Service settings | closes the sheet and opens the page's own Settings (`serviceSettingsScript` in the web view on the engine's origin; `/?settings=service` when the page does not answer "ok"; a message when no address answers) |
| About | the version, "Signed until" (the provisioning profile), Check for updates, Update now |

**Check for updates** asks the page to fetch `/api/system/version` with its own login (`callAsyncJavaScript`, `engineVersionScript`) and compares the engine's `app_version` with the app's (the app's version is the T-Agent version it was built from): "Up to date (X)", "Version X is available", "Your engine runs X, which is older than this app", or "The engine could not be reached". **Update now** opens the App Store or TestFlight page set in `Info.plist` under `TAgentUpdateURL` (empty in the repository; `updateLink` takes only https on apps.apple.com or testflight.apple.com, without a login part or a port); without one it explains how to install the new version from Xcode.

Where the old sheet's rows went: the engine, Connect to another T-Agent, the Face ID lock and Sign out are in Account and security; the version and "Signed until" are in About; the row "Vibration, keys and language: in the page" is the line under the lock (they are in Service settings).

## Limits

- Not run on an iPhone or a simulator: only the self-test, the Catalyst type-check and the page and server tests ran (T01 has no Xcode). The settings tree needs a rebuild in Xcode; until then an installed app keeps its old sheet, and the page's Settings button keeps opening the page's own sheet there.
- Passkeys inside the app need an associated domain (the paid program and a public HTTPS domain); the authenticator code and the pairing code work without.
- The app cannot choose the keyboard of a web field, so English input while spelling (the Mac app's `tagentInputSource`) is not offered.
- No notifications yet (phase 2).
