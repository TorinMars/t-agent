# Android app (apps/android)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code: `apps/android/` (the Gradle project; `apps/android/README.md` lists every file), `scripts/android-app/build.js` (`npm run build:android`), `services/android-apk.js`, `routes/system.js` (`GET /api/system/android-app`, `/api/system/android-app/apk`), `scripts/h5-shell/AndroidApp.jsx`, `scripts/h5-shell/AppPairing.jsx` (shared with the iPhone app). The pairing itself is the iPhone app's ([ios-app.md](ios-app.md) "Pairing"). Tests: `test/android-app.test.js` (static checks, and the Gradle unit tests and a debug build where a JDK 17 and the Android SDK are found), `test/android-apk.test.js`, `scripts/test-h5-android-app-browser.cjs`. Design canvas (the user's request "make an Android app", 2026-12-07): https://claude.ai/artifact/W5DbECE4uFcXrQopeqffGH

## Why a shell app

The twin of the iPhone app ([ios-app.md](ios-app.md)): the same page of every device inside a WebView ("One experience on every device and engine" in AGENTS.md), with native code only where a browser tab is weak on Android:

- Closing any keyboard after a send, third-party ones too (`tagentKeyboard`: the input method is hidden).
- Key vibration with a strength (`tagentHaptic`), the same Off / Light / Medium / Strong as Chrome's Vibration API, played by the system's haptics.
- Links that programs open go to the browser at once (`tagentOpen`), without the link bar.
- A login that stays, a lock with the phone's fingerprint, face or screen lock, the Back button going back in the page, a native view and a linked engine when the engine is down.

Later phases (not built): notifications for T-Attention (FCM needs Google services, which most phones sold in China lack, so the choice is made then), a home screen widget with the Needs you count, Share to a session.

## Building, on T01 only

The user's rule for the phone apps (2026-12-06): built on T01 only. T01 has JDK 17 (`~/.local/jdk17`), the Android SDK (`~/.local/android-sdk`, platforms 34 to 36) and Gradle 8.11.1 in `~/.gradle`; no Android Studio, no account, no store.

- `npm run build:android` (`scripts/android-app/build.js`) finds the JDK (`JAVA_HOME` if it is 17 or later, else `~/.local/jdk17`, else `java_home -v 17`) and the SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/.local/android-sdk`, `~/Library/Android/sdk`), writes `local.properties`, runs `./gradlew --no-daemon :app:assembleRelease` and copies the APK to `apps/android/dist/t-agent.apk` with `dist/t-agent.json` (`version`, `version_code`, `built_at`, `size`, `sha256`). `--debug` builds the debug APK, `--test` runs the unit tests.
- AGP 8.7.3, Kotlin 2.0.21, compileSdk and targetSdk 35, minSdk 26 (Android 8). The version is `app_version` of `VERSION.json`; the version code is major × 1,000,000 + minor × 1,000 + patch.
- Signing: `apps/android/signing.properties` (git-ignored) names a release key; without it the build signs with T01's debug key (`~/.android/debug.keystore`), so every build from T01 installs over the last one. A build from another machine has another key, and Android refuses it as an update.
- `dist/`, `build/`, `local.properties`, `signing.properties` and key files are git-ignored. Nothing builds by itself: the person runs the command in the install folder of the engine that should offer the app.

## Getting the app

No cable and no store: the engine offers the APK it built.

- `services/android-apk.js` reads `apps/android/dist/` of the install folder: the app is offered only when `t-agent.json` names a version `X.Y.Z` and its `size` matches the file (a build still being written is not offered).
- `GET /api/system/android-app` (behind the login): `{ available: false }` or `{ available: true, version, size, built_at, sha256, file_name }`. `GET /api/system/android-app/apk`: the file as `application/vnd.android.package-archive`, `attachment; filename="t-agent-<version>.apk"`; 404 `ANDROID_APP_NOT_BUILT` without one.
- **The part in Settings** (`AndroidApp.jsx`, Settings › Info, this device's tab only; hidden inside the iPhone app): "Get the app" shows the version and size and "Download the app" (a link to the file, so the phone's browser downloads it with its login), and says Android asks once to allow installs from the browser; without a build it says to run `npm run build:android` in the install folder. "Sign in the app" is the pairing code of the iPhone app (`AppPairing.jsx`), plus "Open in the app" on an Android phone: the `t-agent://pair?d=…` link itself, so the app on the same phone signs in without a scan. Inside the Android app the part shows only "App settings".
- The steps on a phone: open T-Agent in the phone's browser (signed in), Settings › Info › Android app, Download the app, install, Show a pairing code, Open in the app. From a computer: scan the QR code with the app instead. By cable: `adb install -r apps/android/dist/t-agent.apk`.
- Updates: App settings compares the app's version with the engine's APK and offers "Update to <version>", which downloads it with the login cookie and opens the installer (`REQUEST_INSTALL_PACKAGES`; Android sends the person to "Install unknown apps" once).

## The app

Kotlin, Android Views (no Compose), Material Components for Android in an MD2 theme (`Theme.MaterialComponents.NoActionBar`), dark only, the same colours as the iPhone app (background #121212, surface #1E1E1E, primary #90CAF9, error #EF9A9A), 8 dp grid and corner radius, 48 dp main buttons, sentence-case buttons. English only. Dependencies: AndroidX core, appcompat, webkit, biometric, Material Components and ZXing (`zxing-android-embedded`, so scanning works without Google Play services).

- **Connect** (first launch): "Scan the code", or an address or `t-agent://` link typed or pasted.
- **Scan** (`ScanActivity`): the camera, asked for only here; a valid code shows "Found <name>", the number of addresses and the time left, "Scan again" and "Connect and sign in". A `t-agent://pair` link from another app (the page's "Open in the app") opens the same card without the camera.
- **The page**: one WebView, edge to edge with the system bars and the keyboard as padding (`adjustResize` and window insets), the user agent WebView's plus ` T-AgentAndroid/<version>`, cookies kept. The server's own origin stays; another origin in the main frame, `target=_blank` and `window.open` go to the browser. Microphone and camera only for the server's origin, after Android's permission. File inputs, downloads of the server's files (DownloadManager with the cookie; `blob:` and `data:` downloads are not supported), JavaScript dialogs as Material dialogs, Back goes back in the page and leaves the app at its start.
- **Not reachable**: the iPhone app's rules (a port of its reachability state machine): the other addresses first, then the native view with one row per address, "Try again", "Continue on <linked engine>" for up to two, a check every 5 s.
- **App settings** (`SettingsActivity`): the engines ("Open" on a linked one switches without saving), "Connect to another T-Agent", "Lock the app" (BiometricPrompt with a strong or weak biometric or the screen lock, at launch and after 5 minutes away; hidden when the phone has no lock), the version and the update, "Sign out of this app" (forgets the engine, the cookies and the web storage).
- Stored in SharedPreferences: the engine (name, instance id, addresses, linked engines) and the lock switch. Never a pairing code.

## The page and the app

The app registers four web message listeners (`WebViewCompat.addWebMessageListener`) with the server's origin as the only allowed origin; WebView puts each on the window under its name. The page finds a handler by name in WebKit's message handlers or on the window (`OpenLink.appHandler` in `public/js/open-link.js`, `appHaptic` in `key-haptics.mjs`), so one page serves the Mac, iPhone and Android apps.

| Listener | Body | The app |
| --- | --- | --- |
| `tagentOpen` | an http(s) URL | opens it in the browser (`ACTION_VIEW`) |
| `tagentHaptic` | `light`, `medium`, `strong` | the keyboard tap, the virtual key, or a 30 ms vibration |
| `tagentKeyboard` | `hide` | clears the focus and hides the input method |
| `tagentApp` | `settings` | opens App settings |

The app takes a message only from the main frame of the server's origin and only with these bodies (`UrlPolicy.pageMessage`). The page side: `hapticKind` is `app` (checked before the Vibration API), a send that closes the keyboard posts `hide`, the client kind is `android` ("Android app") for drafts and "Last viewed on" ([continue-and-drafts.md](continue-and-drafts.md)), the access log names the device "T-Agent Android App" and the login history "Signed in by the Android app with a pairing code".

## Limits

- Not run on a phone or an emulator yet: the unit tests of the pure Kotlin code, lint, the release and debug builds, and the page and server tests ran on T01. The WebView bridge, permissions, file chooser, downloads, the lock, the camera scan and the insets are unverified on a device.
- The app comes only from the engine; there is no store listing and no automatic update in the background.
- No notifications yet (a later phase).
