# The engine on each platform

> Part of the T-Input design. The index of all parts is [DESIGN.md](../../DESIGN.md).

## The common contract

Both apps use librime's C API (`rime_api.h`): set up with the shared and user data folders, deploy, create a session, `process_key`, read
`get_context` (composing text and candidates) and `get_commit` (text to insert), `set_option` (such as ASCII mode), `select_schema`,
`delete_candidate`, `sync_user_data`. One engine per process, one session per text field.

Deployment compiles the dictionaries and takes a while on a phone. It runs in the background after install and update; until it is done the keyboard
types plain Latin letters. Whether to ship the compiled files (rime-ice publishes `full_compiled.zip`, tied to a librime version) is decided after
measuring (S3).

Logging: librime's log must never hold typed text. The log level is set to errors only, and the Android build turns logging off
(`ENABLE_LOGGING=OFF`). The prebuilt Mac library wrote none of the test input at any level (S1).

## Plugins

rime-ice uses Lua scripts (date, calculator, correction hints, ordering of English words), so librime needs **librime-lua** (BSD-3-Clause). librime's
release workflow builds the official macOS binaries with librime-lua, librime-octagram and librime-predict (confirmed in the pinned archive, S1). For Android the plugin is built into the library (`BUILD_MERGED_PLUGINS`), which adds Lua itself (MIT).

## macOS

Built (phase 3); how to build and check it is in [mac/README.md](../../mac/README.md). Not yet installed on any Mac.

- An app bundle for `~/Library/Input Methods/`, built with InputMethodKit: `IMKServer` and one `TInputController` (`IMKInputController`) per client.
  Composing text goes out with `setMarkedText`, committed text with `insertText`.
- Swift, with librime's C headers imported directly. The bundle holds the official universal librime 1.19.0 (checksum pinned) and only the librime-lua
  plugin. The app itself is built for the processor of the building Mac. Spike S1 passed: it loads from Swift, librime-lua runs, rime-ice types, and
  no typed text appeared in librime's logs even at the most detailed level (the app logs errors only, to no file). The library needs macOS 11 (arm64)
  or 10.15 (Intel); the app declares macOS 12.
- The first deployment took about 4 seconds on the M-series build Mac; keys type plain letters until it is done.
- Key handling is in `TInputKit`, apart from the engine and the windows, and unit tested.
- **Shift** (either one) tapped alone, within half a second, switches Chinese and English; letters being composed are inserted as typed. Shift used
  with a key or a mouse click does not switch. The mode is one for the whole input method. In English mode keys never reach the engine.
- A Command shortcut while composing inserts the typed letters first. In a secure field the composing text is dropped and keys pass through.
- The candidate window is our own dark panel (`IMKCandidates` offers too little control), below the line, above it where there is no room.
- The menu bar shows "中 T-Input" or "A T-Input" while T-Input is in use, with Pinyin and English; the system's input menu has the same two items.
  Voice, word sync and Preferences join them in their phases.
- **Signing.** This Mac has no code-signing identity, so the build signs ad hoc. An ad-hoc signature changes with every build, and macOS may then ask
  for permissions again. A self-signed certificate made once, as t-browser does, is the proposal (needs the owner's approval). Whether macOS 27
  accepts such an input method is spike S5, not run.
- **Microphone.** Whether an input method process can ask for and keep the microphone permission is not confirmed (S5). If it cannot, a small helper
  app inside the bundle records and hands the text back.
- Installing copies the bundle to `~/Library/Input Methods/` and the person adds it in System Settings. No build or test does this without the
  owner's approval.

## Android

- One app: the keyboard service (`InputMethodService`), a small settings and pairing activity, and a library module `engine` that holds librime and
  the JNI layer. Kotlin, `minSdk 26` and `targetSdk 35` as t-agent's Android app, arm64-v8a only in the first version.
- librime publishes **no Android binaries** (the 1.19.0 release has macOS and Windows only). It is built from the pinned source with the NDK, together
  with leveldb, marisa-trie, yaml-cpp, OpenCC, librime-lua and Lua, plus Boost headers and libraries. Needs a spike (S2); this is the largest
  technical risk. librime needs CMake 3.25 or newer, which this Mac does not have ([tools.md](tools.md)).
- The JNI layer is thin: it passes keys down and returns plain objects for the composing text, candidates and commit. Text crosses JNI as UTF-8 bytes,
  because JNI's "modified UTF-8" breaks characters outside the basic plane (rare hanzi, emoji).
- OpenCC's compiled data files are built by a host tool, so cross-compiling needs a host build first or the data taken from the pinned macOS release.
  Decided in S2.
- The microphone permission is asked for by the settings activity; a keyboard service cannot ask for it itself.
- fcitx5-android (LGPL-2.1) is another working librime-on-Android to read for its build scripts. No code is copied without recording its licence.

## Chinese, English, and learning

- Schema `rime_ice` (full pinyin) mixes English words into the candidates through its `melt_eng` dictionary. English mode is Rime's ASCII mode:
  keys go straight through. Whether the English keyboard on a phone needs word suggestions is a question for the screen design; it would use the same
  English dictionary.
- **What Rime learns.** Chinese words the person commits go into the user dictionary. rime-ice turns learning **off** for its English dictionary
  (`enable_user_dict: false`), so English words and their frequencies are not learned. See the open question in [phases.md](phases.md).

## Sensitive fields

| Field | How it is recognised | What happens |
|---|---|---|
| Password | Android: the password variations of `inputType`. macOS: Secure Event Input (the system then uses its own keyboard; checked with `IsSecureEventInputEnabled` too) | keys pass through, no engine session, no candidates, no voice |
| No personal learning | Android: `IME_FLAG_NO_PERSONALIZED_LEARNING` (incognito browsing) | Chinese works, nothing is learned, no voice |

Typing without learning needs a schema variant with the user dictionary off, or another switch librime offers. Needs a spike (S4).
