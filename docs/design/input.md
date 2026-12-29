# T-Input: the input method

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

T-Input types Chinese pinyin and English on Android phones and on Macs, with [Rime](https://rime.im) (librime) on both. It came from the separate repository
`t-input` (merged 2026-12-29, "One repository and one app" in [app-merge.md](app-merge.md); old and new commit hashes: [input-history-map.tsv](input-history-map.tsv)).

## Where it is

| Folder | What it is |
|---|---|
| `apps/android/keyboard` | The Android keyboard (`:keyboard`), part of the T-Agent app, in the process `:ime`. |
| `apps/android/rime` | librime, its JNI layer and the dictionary (`:rime`); `native/build.py` builds librime. |
| `apps/input-macos` | The Mac input method (identifier `com.torinmars.inputmethod.TInput`). |
| `apps/input-shared` | The pinned sources (`pins.json`), `fetch.py`, `assemble.py` and our Rime patches. |

## On Android

- One app: the keyboard appears as "T-Input" in Android's list of keyboards, from the T-Agent app. App settings > Keyboard turns it on, chooses it and downloads the dictionary. The page's Keyboard app (`app:input`, off until turned on) leads there.
- No permission of its own, and no DevTools socket or WebView in its process. `TAgentApp` starts only the language there ("Processes" in [app-merge.md](app-merge.md)).
- The only network use is one download of the dictionary ([input-privacy.md](input-privacy.md)); `test/input-app.test.js` keeps it that way.
- The dictionary (rime-ice) is not in the APK: it is downloaded on first use and checked against its SHA-256. Without it the keyboard types plain letters.
- The dictionaries are compiled again only when the dictionary, our patches or librime change, not after an app update.
- arm64 only (on another processor the keyboard cannot load librime and types plain letters).
- Building the APK needs, besides what the app needed: Python 3, CMake 3.31.6 and about 1 GB of sources, fetched once into `~/.local/share/t-agent/input-vendor` (`T_INPUT_VENDOR` overrides it). librime is kept in `apps/android/.cache/rime/` by the hash of its pins. A release without these tools does not attach the app.

## On the Mac

`npm run build:mac-input` builds `apps/input-macos/dist/T-Input.app`; installing is done by the person ([apps/input-macos/README.md](../../apps/input-macos/README.md)). Building, installing and updating it from T-Agent's page is not built yet.

## Tests

- `test/input-app.test.js`: the module rules (Node).
- `./gradlew :keyboard:testDebugUnitTest :rime:testDebugUnitTest` in `apps/android` (also part of `node scripts/android-app/build.js --test`).
- On a device: `adb push` the pinned rime-ice `full.zip` to `/data/local/tmp/rime-ice.zip`, then `./gradlew :rime:connectedDebugAndroidTest :keyboard:connectedDebugAndroidTest`. They install their own test packages, not the app, and put the previous keyboard back.
- `apps/input-macos/scripts/check.sh`: unit tests and librime through Swift.

## Approved screens

The Mac prototype `pr-wkqa0dul7d` and the Android prototype, both in T-Agent's Prototypes: simplified Chinese, full pinyin, 26 keys, the microphone key in the bottom row, the Mac windows dark only.

| Document | What it covers |
|---|---|
| [input-architecture.md](input-architecture.md) | The parts and how they talk. |
| [input-engine.md](input-engine.md) | librime on macOS and Android, learning, sensitive fields. |
| [input-dictionaries-and-licences.md](input-dictionaries-and-licences.md) | Dictionaries, licences, pins. |
| [input-privacy.md](input-privacy.md) | What stays on the device and what may leave it. |
| [input-t-agent.md](input-t-agent.md) | Voice input and word sync (not built). |
| [input-phases.md](input-phases.md) | Spikes and what is left. |
