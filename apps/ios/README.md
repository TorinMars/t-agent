# T-Agent for iPhone (`apps/ios`)

A native iPhone app that is a shell around the T-Agent page: the page in a `WKWebView` (the same page as the browser and the Mac app), plus the native parts a web page cannot do: scanning the pairing code, keeping the login, an Offline view with failover to another address of the engine (the app works only with the main engine), a Face ID lock, haptics, and sharing downloads. UIKit and WebKit only (no packages), iOS 16.0 and later, iPhone and iPad, dark only.

The page and the server are not part of the app. The server shows a QR code (Settings > Apps > iPhone app); the app scans it, signs in once with the one-time code in it, and keeps only the engine's name, id and addresses. The code is never saved.

## Files

Pure files import only Foundation and are covered by the self-test; the UIKit files hold the screens and are only type-checked on a Mac without Xcode.

| File | What is in it |
|------|---------------|
| `TAgent/Pairing.swift` | Pure. The pairing link `t-agent://pair?d=...` (strict checks of every field), the typed address, the countdown text |
| `TAgent/URLPolicy.swift` | Pure. Same origin, what stays in the web view and what opens in Safari, the four page messages (`tagentOpen`, `tagentHaptic`, `tagentKeyboard`, `tagentApp`) and who may send them, the camera and microphone rule, page addresses, download names |
| `TAgent/EngineStore.swift` | Pure. The saved engine (name, id, addresses; an older saved engine with linked engines still decodes) and the lock setting in `UserDefaults` (injected) |
| `TAgent/Reachability.swift` | Pure state machine (health check, timer and clock injected): which address to use, failover, the Offline state, the 5 second recheck; plus the real health check and timer |
| `TAgent/LockPolicy.swift` | Pure. The 5 minute rule of the Face ID lock |
| `TAgent/AppSettings.swift` | Pure. App settings: the items of its first level, the script that opens the page's own Settings, the check for updates (version compare), the update link (App Store or TestFlight only) and the Xcode how-to |
| `TAgent/Provision.swift` | Pure. Reads `ExpirationDate` from `embedded.mobileprovision` (how long the install works) |
| `TAgent/AppDelegate.swift` | `@main`, the scene configuration |
| `TAgent/SceneDelegate.swift` | The window, `t-agent://` links at launch and later, background and foreground |
| `TAgent/RootViewController.swift` | The one screen of the window: page or Connect, the pairing flow, the settings sheet, sign out, the lock cover |
| `TAgent/WebViewController.swift` | The `WKWebView`, its navigation and UI delegates, message handlers (through a weak proxy), downloads, dialogs, the failover wiring |
| `TAgent/ConnectViewController.swift` | The Connect screen: scan, or type an address (a pasted pairing link works too) |
| `TAgent/ScanViewController.swift` | The camera scan screen with the found-engine card and the live countdown |
| `TAgent/OfflineView.swift` | The "not reachable" view with Try again and App settings |
| `TAgent/SettingsViewController.swift` | App settings: the first level (Account and security, Service settings, About) and its two pushed tables (the engine, Connect to another T-Agent, the Face ID lock, sign out; the version, the signing date, Check for updates, Update now) |
| `TAgent/LockView.swift` | The lock cover and the LocalAuthentication check |
| `TAgent/Theme.swift` | Colours, the button style, shared small views |
| `TAgent/Assets.xcassets` | The app icon (one 1024 px PNG without alpha) and the launch colour |
| `SelfTest/main.swift`, `SelfTest/Checks.swift` | The self-test: the pure files plus these two compile into a command line program on a Mac |
| `Info.plist` | URL scheme `t-agent`, scene manifest, launch screen, usage texts for the camera, microphone and Face ID, dark style |
| `Signing.xcconfig` | Bundle id and team id (empty by default); includes your `Signing.local.xcconfig` |
| `T-Agent.xcodeproj` | The Xcode 16 project (a synchronized folder `TAgent`, one target `T-Agent`) and the shared scheme |
| `../../scripts/ios-app/make-icon.swift` | Writes the icon PNG from `scripts/app-icons/t-agent.jpg` (run by hand; the result is committed) |

## Checks that run on a Mac without Xcode

```bash
npm run test:quick -- test/ios-app-swift.test.js
```

The test compiles the pure files with `SelfTest/*.swift` into a temporary folder and runs it (hundreds of `ok` lines, then `N passed, 0 failed`), type-checks every file of `TAgent/` for iOS 16 through Mac Catalyst (`swiftc -typecheck -target x86_64-apple-ios16.0-macabi`, needs the Command Line Tools only), and lints the project files with `plutil`. It does not build the app, run it, or start a simulator. It is skipped off macOS and with `TA_SKIP_SWIFT_APP=1`.

## Build and install on your iPhone (on T01)

Nothing is built by the server, and nothing here is automatic. You need full Xcode:

1. T01 is a MacBook Pro 13-inch 2020 (Intel) with macOS 14.8 and only the Command Line Tools. A current iPhone needs the newest Xcode, and that needs a newer macOS: upgrade macOS first, then install Xcode from the App Store and open it once to accept the licence.
2. In Xcode > Settings > Accounts, sign in with your Apple ID (a free one works).
3. Next to `Signing.xcconfig`, create `Signing.local.xcconfig` (git ignores it) with your team id and a bundle id of your own:

   ```
   TAGENT_TEAM = ABCDE12345
   TAGENT_BUNDLE_ID = com.example.tagent
   ```

4. Connect the iPhone with a cable. On the iPhone turn on Developer Mode (Settings > Privacy & Security > Developer Mode) and restart it when asked.
5. Open `apps/ios/T-Agent.xcodeproj`, choose your iPhone as the destination and press Run. The first time, trust the developer on the iPhone (Settings > General > VPN & Device Management).
6. A free Apple ID's install stops opening after 7 days. Press Run again (Settings › About shows the date under "Signed until"). Your login and engine stay.

The app version is the T-Agent version: a build phase reads `app_version` from `VERSION.json` and writes it into the built `Info.plist`.

Updates: Settings › About › "Check for updates" asks your engine (through the page's login) for its version and compares it with the app's. "Update now" opens the App Store or TestFlight page set in `Info.plist` under `TAgentUpdateURL` (only an https address on apps.apple.com or testflight.apple.com is used; it is empty here). Without one it explains how to install the new version from Xcode (steps 5 and 6 above).

## Rules

- Everything the app shows is English; the test fails on CJK text in this folder. The page itself translates itself.
- Pure files stay free of UIKit: any decision that can be a function (addresses, links, navigation, timing) lives there with a self-test line.
- Deployment target iOS 16.0: use only APIs that exist in the iOS 16.4 SDK (the Mac Catalyst check uses the macOS 13.3 SDK).
- The one-time sign-in code is never stored, logged or shown after use.
