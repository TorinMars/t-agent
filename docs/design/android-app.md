# Android app (apps/android)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code: `apps/android/` (the Gradle project; `apps/android/README.md` lists every file), `scripts/android-app/build.js` (`npm run build:android`), `services/android-apk.js`, `apps/android/.../Updater.kt` and `core/AppUpdate.kt` (the app's own updates), `scripts/release-publish.js` (attaches the app to the GitHub Release), `routes/system.js` (`GET /api/system/android-app`, `/api/system/android-app/apk`), `scripts/h5-shell/AndroidApp.jsx`, `scripts/h5-shell/AppPairing.jsx` (shared with the iPhone app). The pairing itself is the iPhone app's ([ios-app.md](ios-app.md) "Pairing"). Tests: `test/android-app.test.js` (static checks, and the Gradle unit tests and a debug build where a JDK 17 and the Android SDK are found), `test/android-apk.test.js`, `test/release-publish.test.js`, `test/mouse-ball-model.test.js`, `scripts/test-h5-android-app-browser.cjs`, `scripts/test-h5-mouse-ball-browser.cjs`. Design canvas (the user's request "make an Android app", 2026-12-07): https://claude.ai/artifact/W5DbECE4uFcXrQopeqffGH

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

No cable and no store: the engine offers the app of its own version, from one of two places.

- **Its own build.** `services/android-apk.js` reads `apps/android/dist/` of the install folder: the app counts only when `t-agent.json` names a version `X.Y.Z` and its `size` matches the file (a build still being written is not offered). Only T01 builds (see above).
- **The GitHub Release.** `scripts/release-publish.js` builds the app (when `apps/android/dist` does not hold the version) and attaches `t-agent-<version>.apk` and then `t-agent-<version>.json` (`version`, `version_code`, `built_at`, `size`, `sha256`) to the GitHub Release of each version (`gh release upload --clobber`; the APK first, so a description never points at a missing file; `--no-android` leaves it out; a failure is printed and does not fail the release). An engine that has no app of its version (it cannot build: no JDK or Android SDK, such as K01; or it was just updated) fetches these two files from `https://github.com/<updateRepository>/releases/download/v<version>/`, with redirects only to `github.com`, `objects.githubusercontent.com` and `release-assets.githubusercontent.com` over https, checks the size and the SHA-256 of the description and keeps them in `<data home>/android-app/`. The description is written last, so a half-fetched file is never offered. A failed fetch (no release, no network) is tried again after 15 minutes. Nothing is fetched when `UPDATE_CHECK_ENABLED=false` or in a test process.
- The engine offers the newer of the two (the same version: its own build). Android itself refuses an app signed with another key, so every APK must come from T01 ("Updates").
- `GET /api/system/android-app` (behind the login): `{ available: false }` or `{ available: true, version, size, built_at, sha256, file_name, source }` (`source` is `build` or `github`). Asking starts the fetch when the offered app is older than the engine (or there is none): the answer then has `fetching: true` while it runs, and `fetch_error: <CODE>` after a failure (`ANDROID_APP_NOT_RELEASED`, `ANDROID_APP_FETCH_HASH`, `ANDROID_APP_FETCH_SIZE`, `ANDROID_APP_FETCH_META`, `ANDROID_APP_FETCH_HOST`, ...), next to an older app that is still offered. `GET /api/system/android-app/apk`: the offered file as `application/vnd.android.package-archive`, `attachment; filename="t-agent-<version>.apk"`; 404 `ANDROID_APP_NOT_BUILT` without one.
- **The part in Settings** (`AndroidApp.jsx`, Settings › Info, this device's tab only; hidden inside the iPhone app): "Get the app" shows the version and size and "Download the app" (a link to the file, so the phone's browser downloads it with its login), and says Android asks once to allow installs from the browser. While the engine fetches it says "Getting the app of this version from GitHub…" and asks again every 3 seconds (`FETCH_POLL_MS`); after a failed fetch it names the code and says it is tried again in 15 minutes, or to run `npm run build:android` in the install folder (as it does with no app at all). "Sign in the app" is the pairing code of the iPhone app (`AppPairing.jsx`), plus "Open in the app" on an Android phone: the `t-agent://pair?d=…` link itself, so the app on the same phone signs in without a scan. Inside the Android app the part shows only "App settings".
- The steps on a phone: open T-Agent in the phone's browser (signed in), Settings › Info › Android app, Download the app, install, Show a pairing code, Open in the app. From a computer: scan the QR code with the app instead. By cable: `adb install -r apps/android/dist/t-agent.apk`.
- After that the app keeps itself current ("Updates").

## Updates

The app updates itself from the engine it shows, so a phone follows its engine: when the engine is updated (and has fetched or built the app of its version), the phone follows. The rules are `Updater.kt` (Android side) and `core/AppUpdate.kt` (the pure rules, with `AppUpdateTest.kt`).

- **Asking.** From `onResume` and after each page load, but at most once every 30 minutes (`AppUpdate.CHECK_INTERVAL_MS`; App settings asks at once). The app asks the engine the page comes from (`GET /api/system/android-app`, with the login cookie). An offer counts only when it is available, `X.Y.Z`, newer than the app's `VERSION_NAME`, not a version Android refused before, not larger than 64 MB and with a SHA-256. While the engine says `fetching`, there is nothing to take yet; the next ask finds it.
- **Downloading.** In the background, with the cookie, into `noBackupFilesDir/updates` as `t-agent-<version>.apk.part`, without following redirects. The size and the SHA-256 must match the offer; only then is it renamed (a wrong file is deleted). Older files are removed at start.
- **Installing by itself.** A `PackageInstaller` session with `USER_ACTION_NOT_REQUIRED` (Android 12 and later), started once the app has been in the background for 60 seconds (`INSTALL_DELAY_MS`; posted in `onStop`, removed in `onStart`, so an app in use is never replaced). The system restarts the app after the update. The install needs "Install unknown apps" to be allowed for this app (`REQUEST_INSTALL_PACKAGES`, `UPDATE_PACKAGES_WITHOUT_USER_ACTION`), and Android decides in the end whether it may skip the confirmation.
- **When Android needs the person.** The first update (Android asks once to allow installs), an older Android than 12, installs not allowed yet: the session is dropped, the version is marked as needing the person, and the page shows a Snackbar "Version X is ready to install" with Install (once per version and run of the app; not over the lock screen). Install starts the session again with Android's confirmation. App settings has the same row: "Install version X" when the download is there, else "Update to X", which downloads first (and shows the last error of Android).
- **Refused for good.** A conflict (another signing key), an incompatible or an invalid package marks the version as refused: it is deleted and not offered again (a newer version is). A blocked install, no space or an aborted confirmation keep the file and offer Install again.
- **Limits.** (1) The first update always needs the person. (2) A silent install works only on Android 12 and later and only after "Install unknown apps" was allowed for the app; before that, the Snackbar. (3) The app restarts when it updates, after the minute in the background. (4) The new app must be signed with the key of the installed one, and that is T01's key: an APK from another machine is refused (the person can uninstall and install the new one, which signs them out). (5) The engine must have the release asset of its version: the release of a version without the Android asset (`--no-android`, a failed build or upload) leaves the engine without a newer app until it builds one itself. (6) The version code is major × 1,000,000 + minor × 1,000 + patch, so a release must never go back.

## The app

Kotlin, Android Views (no Compose), Material Components for Android in an MD2 theme (`Theme.MaterialComponents.NoActionBar`), dark only, the same colours as the iPhone app (background #121212, surface #1E1E1E, primary #90CAF9, error #EF9A9A), 8 dp grid and corner radius, 48 dp main buttons, sentence-case buttons. English only. Dependencies: AndroidX core, appcompat, webkit, biometric, Material Components and ZXing (`zxing-android-embedded`, so scanning works without Google Play services).

- **Connect** (first launch): "Scan the code", or an address or `t-agent://` link typed or pasted.
- **Scan** (`ScanActivity`): the camera, asked for only here; a valid code shows "Found <name>", the number of addresses and the time left, "Scan again" and "Connect and sign in". A `t-agent://pair` link from another app (the page's "Open in the app") opens the same card without the camera.
- **The page**: one WebView, edge to edge with the system bars and the keyboard as padding (`adjustResize` and window insets), the user agent WebView's plus ` T-AgentAndroid/<version>`, cookies kept. The server's own origin stays; another origin in the main frame, `target=_blank` and `window.open` go to the browser. Microphone and camera only for the server's origin, after Android's permission. File inputs, downloads of the server's files (DownloadManager with the cookie; `blob:` and `data:` downloads are not supported), JavaScript dialogs as Material dialogs, Back goes back in the page and leaves the app at its start.
- **Not reachable**: the iPhone app's rules (a port of its reachability state machine): the other addresses first, then the native view with one row per address, "Try again", "Continue on <linked engine>" for up to two, a check every 5 s.
- **App settings** (`SettingsActivity`): the engines ("Open" on a linked one switches without saving), "Connect to another T-Agent", "Lock the app" (BiometricPrompt with a strong or weak biometric or the screen lock, at launch and after 5 minutes away; hidden when the phone has no lock), the version and the update, "Sign out of this app" (forgets the engine, the cookies and the web storage).
- Stored in SharedPreferences: the engine (name, instance id, addresses, linked engines) and the lock switch. Never a pairing code.

## The page and the app

The app registers five web message listeners (`WebViewCompat.addWebMessageListener`) with the server's origin as the only allowed origin; WebView puts each on the window under its name. The page finds a handler by name in WebKit's message handlers or on the window (`OpenLink.appHandler` in `public/js/open-link.js`, `appHaptic` in `key-haptics.mjs`), so one page serves the Mac, iPhone and Android apps.

| Listener | Body | The app |
| --- | --- | --- |
| `tagentOpen` | an http(s) URL | opens it in the browser (`ACTION_VIEW`) |
| `tagentHaptic` | `light`, `medium`, `strong` | the keyboard tap, the virtual key, or a 30 ms vibration |
| `tagentKeyboard` | `hide` | clears the focus and hides the input method |
| `tagentApp` | `settings` | opens App settings |
| `tagentGesture` | `none` or `x,y,width,height` (whole CSS pixels) | keeps the page's mouse handle free of the system's edge swipe ("The mouse handle in the Android app") |

The app takes a message only from the main frame of the server's origin and only with these bodies (`UrlPolicy.pageMessage`; for `tagentGesture` the body must parse with `GestureRect.parse`: four whole numbers, each side 1 to 400). The page side: `hapticKind` is `app` (checked before the Vibration API), a send that closes the keyboard posts `hide`, the client kind is `android` ("Android app") for drafts and "Last viewed on" ([continue-and-drafts.md](continue-and-drafts.md)), the access log names the device "T-Agent Android App" and the login history "Signed in by the Android app with a pairing code".

## The mouse handle in the Android app

The terminal's mouse handle ("The mouse handle" in [page-terminal-mouse-ball.md](page-terminal-mouse-ball.md)) sits on a screen edge, and Android's gesture navigation takes a slide inward from the edge as Back, so the handle's scroll, its long press and the slide that pulls the mouse out kept going back in the page. Two layers keep the touch with the page:

- **The exclusion.** The page tells the app where the handle is (`tagentGesture`, from `reportGesture` in `MouseBall.jsx`; `gestureArea` in `mouse-ball-model.mjs`): its 44 x 72 touch box widened to the screen edge it sits on and 8 px taller above and below, as `x,y,width,height` in CSS pixels, on each placement that is not a move (so not while the handle is carried), and `none` when the handle is hidden or the chunk is disposed. Unchanged values are not sent again; a browser or the other apps have no listener and get nothing. The app turns it into `webView.systemGestureExclusionRects` (CSS pixels times the density; `WebPage.setGestureArea`), so the system leaves that rectangle to the app. Limits of Android: from Android 10 only, and the system grants at most 200 dp of each edge's height (the handle's box is 88 dp at most, so one handle fits; the system may cut the rest of a request). The page's area is dropped when the page is blanked or recreated.
- **The Back guard.** Some phone makers' gestures ignore the exclusion. `MainActivity.dispatchTouchEvent` asks `WebPage.onMouseHandle` whether a touch began on the handle and feeds a `BackGuard` (`core/AppUpdate.kt`): `onBack()` returns at once while such a touch is down, for 400 ms after it ended and for 3 seconds after the system took it away (`ACTION_CANCEL`), because the system then sends Back when the finger lifts. A touch that begins elsewhere ends the guard. The cost: a Back by the person within these 3 seconds of a cancelled handle touch is ignored.

## Limits

- Not run on a phone or an emulator yet: the unit tests of the pure Kotlin code, lint, the release and debug builds, and the page and server tests ran on T01. The WebView bridge, permissions, file chooser, downloads, the lock, the camera scan and the insets are unverified on a device. So is everything of "Updates" (the PackageInstaller session, the silent install, the restart, the Snackbar) and of "The mouse handle in the Android app" (whether the exclusion and the Back guard keep the edge swipe away on real phones, with their own gesture navigation).
- The app comes only from the engine (its own build or the GitHub Release of its version); there is no store listing.
- No notifications yet (a later phase).
