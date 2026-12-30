# T-Agent Browser for Android

The phone browser, a library module of the T-Agent app (`:browser`, one APK, package `local.tagent.android`), in the process `:browser`. How it works, what the first phase has and what is left out: [docs/design/browser-app-android.md](../../../docs/design/browser-app-android.md); how it sits in the app: "The phone browser joins the app" in [docs/design/app-merge.md](../../../docs/design/app-merge.md). Its bookmarks sync with T-Agent ("Bookmarks and sync" in that document); nothing else does: `core/BookmarkSync.kt` is the pure logic, `data/EngineTransport.kt` the network and the link the app's main process writes.

It is off until the person turns it on (App settings, Browser; or `tcli phone config`, `browser.on`), and needs Android 10 or later. Its resources start with `browser_`. The version is the app's (`VERSION.json`).

- `src/main/java/local/tagent/android/browser/core/`: the pure logic, with JVM tests under `src/test`.
- `BrowserComponent.kt`: the switch (Android's component state), opening, the default-browser role. The app's screen is `BrowserSettingsActivity.kt` of `:app`.

```sh
cd apps/android
./gradlew :browser:testDebugUnitTest          # the pure logic
./gradlew :browser:assembleDebugAndroidTest   # the instrumented tests (-PnoNative is enough)
```

## Instrumented tests

On an emulator or a test phone. The test APK is its own app (`local.tagent.android.browser.test`) with the browser turned on, so the T-Agent app is not touched:

```sh
adb install -r browser/build/outputs/apk/androidTest/debug/browser-debug-androidTest.apk
adb shell am instrument -w local.tagent.android.browser.test/androidx.test.runner.AndroidJUnitRunner
```

With `-e screenshots true` the run also writes pictures of the screens, with invented data, to `/sdcard/Android/data/local.tagent.android.browser.test/files/shots`.

## Icons

`node apps/android/browser/icons.js` (from the repository root) makes the drawables from the page's icons.
