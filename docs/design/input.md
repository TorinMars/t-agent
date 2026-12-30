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
- The keyboard's own network use is the dictionary download from GitHub and voice input ([input-privacy.md](input-privacy.md)); `test/input-app.test.js` keeps it that way. Everything else goes through the app's main process ("Voice input" and "Clipboard auto-send" below).
- The dictionary (rime-ice) is not in the APK: it is downloaded on first use ("The dictionary" below). Without it the keyboard types plain letters.
- The dictionaries are compiled again only when the dictionary, our patches or librime change, not after an app update.
- arm64 only (on another processor the keyboard cannot load librime and types plain letters).
- Building the APK needs, besides what the app needed: Python 3, CMake 3.31.6 and about 1 GB of sources, fetched once into `~/.local/share/t-agent/input-vendor` (`T_INPUT_VENDOR` overrides it). librime is kept in `apps/android/.cache/rime/` by the hash of its pins. A release without these tools does not attach the app.

## The dictionary

No hidden setup step: while Chinese is selected and the dictionary is missing, the candidate bar says so and offers it (prototype `pr-nvzti3g81w`).

- **Bar.** In the primary colour, "Chinese needs a dictionary (about 16 MB, GPL-3.0)" and DOWNLOAD; a tap starts the download from the keyboard. It stays while letters are typed. Then "Downloading the dictionary" with the percentage and a 2dp line, then "Preparing the dictionary...", then normal typing in the same field. A failure says so, in the warning colour, with TRY AGAIN. Not shown in English mode or in password fields. The settings screen keeps its button and shows the same download (`core/DictionaryPlan.kt`, `DictionaryFetch.kt`).
- **From T-Agent first.** The keyboard asks through the app's main process (`ImeBridgeProvider`), which has the login: `GET /api/android-app/dictionary` for the state and `/file` for the bytes (`routes/input-dictionary.js`). The engine fetches the pinned release once from GitHub, through its local proxy when it has one, checks the SHA-256 and keeps it in `<data home>/input-dictionary/` (`services/input-dictionary.js`). While it fetches, the phone waits up to 90 seconds.
- **Else from GitHub.** An older engine, another main engine, signed out, a failed fetch, another pinned release or a broken transfer: the phone downloads from the pinned GitHub address itself. Either way the phone checks the SHA-256 before it installs.

## On the Mac

`npm run build:mac-input` builds `apps/input-macos/dist/T-Input.app`; installing is done by the person ([apps/input-macos/README.md](../../apps/input-macos/README.md)). Building, installing and updating it from T-Agent's page is not built yet.

## Voice input

Chinese first, English inside it, with the speech service chosen in T-Agent (Tencent is the one the owner uses; Bailian works the same way). Audio goes from the device straight to the provider with a short-lived token or signed address; no key is on the phone or in the input method, and nothing is written to disk.

- **One protocol, three clients.** `test-support/speech-protocol.json` holds recorded exchanges of both providers. The page (`test/speech-protocol.test.js`), the Android keyboard (`VoiceProtocolTest`) and the Mac (`SpeechProtocolTests`) replay it.
- **Android.** Hold the mic key, speak, release to insert; slide up to cancel. The keyboard (`:ime`) records and connects itself. It never reads the login cookie: the app's main process asks `POST /api/android-app/speech/token` for it, over a `ContentProvider` that is not exported (`ImeBridgeProvider`, `core/ImeBridge.kt`). The first press asks for the microphone through a small activity. Off in password fields, in fields that ask for no personal learning and with the "Voice input" switch of the keyboard's settings.
- **Mac.** Hold right Option for 0.3 s, speak, release; Esc cancels, and so does using right Option with another key. A capsule under the caret shows the level and the words. It asks `POST /api/input/speech-token`, which answers only a direct request of this computer that carries the token in `<data home>/input-speech.json` (mode 0600, new at every start of T-Agent; `services/input-local.js`). Off under Secure Event Input and with "Voice input" in the input menu (a setting of that Mac, since it is tied to its microphone).
- **When it cannot work** it says why on the screen: signed out, no connection, no permission, not set up, the engine is not the main one, or what the provider refused.
- **Open:** whether macOS lets an input method record (spike S5, [input-phases.md](input-phases.md)). The build is signed ad hoc, so macOS may ask for the microphone again after each rebuild. If an input method cannot record, the fallback of "Mac input method" in [app-merge.md](app-merge.md) (T-Agent.app records) is still to build.

## Clipboard auto-send

While T-Input is the selected Android keyboard, new text copies go to the shared clipboard ([shared-clipboard.md](shared-clipboard.md)). The keyboard hears the copy (`clip/ClipSender.kt`), decides (`core/ClipAutoSend.kt`) and hands the text to the main process, which sends it under the app's own switches: the app is on and "Share this phone's clipboard" is on.

- **Skipped:** clips flagged sensitive, anything copied while a password field is focused, clips the app itself wrote (no echo), empty text, more than 200,000 characters, the same text again, and a copy older than 5 minutes found when the keyboard opens. Nothing is queued when it cannot be sent.
- **Switch:** "Send what I copy" in the keyboard's settings, on by default. The text is never logged; only the time of the last handled copy is stored.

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
| [input-t-agent.md](input-t-agent.md) | The earlier design of voice input and word sync (word sync not built). |
| [input-phases.md](input-phases.md) | Spikes and what is left. |
