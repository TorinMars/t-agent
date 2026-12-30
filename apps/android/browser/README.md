# T-Agent Browser for Android

The design, what phase 0 found and what is built: [docs/design/android-app.md](../docs/design/android-app.md). This is phase 1, a browser; it does not talk to T-Agent yet.

It needs a JDK 17 and the Android SDK (platform 35). The version is `version` of the repository's `package.json`.

```sh
cd android
export JAVA_HOME=...            # a JDK 17
echo "sdk.dir=..." > local.properties
./gradlew testDebugUnitTest     # the pure logic (app/src/main/java/local/tagent/browser/core)
./gradlew assembleRelease       # app/build/outputs/apk/release/app-release.apk
```

Install only the release build on a phone. A debuggable build always has WebView debugging on, and the app cannot switch it off.

`signing.properties` (git-ignored: `storeFile`, `storePassword`, `keyAlias`, `keyPassword`) names the person's own key. Without it the machine's debug key signs.

## Instrumented tests

On an emulator or a test phone (they clear the app's data):

```sh
./gradlew assembleDebug assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w local.tagent.browser.test/androidx.test.runner.AndroidJUnitRunner
```

With `-e screenshots true` the run also writes pictures of the screens, with invented data, to `/sdcard/Android/data/local.tagent.browser/files/shots`.

## Icons

`node android/icons.js` (from the repository root) makes the drawables from the desktop app's icons.
