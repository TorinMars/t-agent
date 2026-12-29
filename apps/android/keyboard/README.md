# android

The Android keyboard: Chinese pinyin and English typing. Voice input, pairing and word sync come later.

| Folder | What it is |
|---|---|
| `native/build.py` | Builds `librime.so` (arm64) from the pinned sources. |
| `engine/` | librime's JNI layer, the shipped data and its deployment. |
| `app/` | The keyboard service, its views and the settings screen. |

## Build

Needs a JDK 17 and the Android SDK with NDK 27.2.12479018 and CMake 3.31.6. Nothing is installed by the build.

```sh
python3 -I shared/fetch.py rime-ice librime-source leveldb marisa-trie opencc yaml-cpp librime-lua lua boost
cd android
echo "sdk.dir=$HOME/.local/android-sdk" > local.properties
JAVA_HOME=~/.local/jdk17/Contents/Home ./gradlew :app:assembleDebug
```

The APK is `app/build/outputs/apk/debug/app-debug.apk`, signed with the debug key. There is no release signing yet.

## Test

```sh
./gradlew :app:testDebugUnitTest                                              # keyboard behaviour, no device
ANDROID_SERIAL=emulator-5554 ./gradlew :engine:connectedDebugAndroidTest      # librime with the shipped data
ANDROID_SERIAL=emulator-5554 ./gradlew :app:connectedDebugAndroidTest         # the real keyboard, key by key
```

The last one makes T-Input the current keyboard for the run and puts the previous one back. It leaves screenshots in
`/data/local/tmp/tinput-shots/` on the device. A debug build has a screen with a note field (`.TestFieldActivity`, `--ez password true` for a password
field).
