# The engine on each platform

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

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

Built (phase 3); how to build and check it is in [mac/README.md](../../apps/input-macos/README.md). Not yet installed on any Mac.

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
  Some applications seem to deliver each modifier change twice (likely the Chromium ones: VS Code, T-Browser's address bar; not yet observed with the
  trace). A repeated press keeps the tap with its first time, a press with the same key and event time never starts a second tap, and both Shifts
  cancel until no Shift is held (`ShiftTap.swift`). The right Option key of voice input treats a repeated press the same way (`VoiceKey`), so it does
  not arm while left Option is already held. To read the real order, switch on the `traceShift` trace (apps/input-macos/README.md).
- A newly started T-Input types **English**, as the Android keyboard does by default (the owner's decision, 2026-12-31). The mode goes back to
  English at every switch of app or text field (the owner's decision, 2026-12-31): a switch by Shift or the menu holds until then, and is not stored.
  There is no setting for it on the Mac. The signal is InputMethodKit's `activateServer`, one controller per field; the same controller activated again
  less than 0.5 s after it was left, or without having been left, keeps the mode, since some apps leave and enter a field at once
  (`FieldReset` in `TInputKit`).
  One refinement, so that a choice made from the menu bar is not lost: a mode chosen through `InputMenu.choose` (T-Agent.app's command, a click on
  T-Input's own item, its menu) while no field is active (none entered yet, or the last one left) is kept by the next activation, once. With a field
  active nothing changes. A Shift tap and the system's input menu are not affected.
- A Command shortcut while composing inserts the typed letters first. In a secure field the composing text is dropped and keys pass through.
- The candidate window is our own dark panel (`IMKCandidates` offers too little control), below the line, above it where there is no room.
- A small label under the text cursor says the mode all the time a field is typed in, in apps that report their cursor ("The mode under the cursor" in [input.md](input.md)).
- A menu bar icon that shows the mode while T-Input is the selected source, its own only while T-Agent.app does not run ("The mode in the menu bar" in [input.md](input.md)). The system's input menu has
  Pinyin and English, voice input and the word entries, and so has T-Agent.app's menu while it runs. A left click on the icon switches the mode ("The mode in the menu bar" in [input.md](input.md)).
- **Signing.** This Mac has no code-signing identity, so the build signs ad hoc. An ad-hoc signature changes with every build, and macOS may then ask
  for permissions again. A self-signed certificate made once, as t-browser does, is the proposal (needs the owner's approval). Whether macOS 27
  accepts such an input method is spike S5, not run.
- **Microphone.** Whether an input method process can ask for and keep the microphone permission is not confirmed (S5). If it cannot, a small helper
  app inside the bundle records and hands the text back.
- Installing copies the bundle to `~/Library/Input Methods/` and the person adds it in System Settings. No build or test does this without the
  owner's approval.

## Android

Built (phase 4); how to build and test it is in [android/README.md](../../apps/android/keyboard/README.md). Not yet used on a phone.

- One app: the keyboard service (`InputMethodService`), a settings screen, and a library module `engine` with librime and the JNI layer. Kotlin,
  `minSdk 26`, `targetSdk 35`, arm64-v8a only. No permissions at all, no backup, nothing logged.
- librime publishes no Android binaries, so `native/build.py` builds it from the pinned source with NDK 27.2 and CMake 3.31.6, with leveldb,
  marisa-trie, yaml-cpp, OpenCC (library only), librime-lua and Lua into one `librime.so` of 5.1 MB, `ENABLE_LOGGING=OFF`. Boost is used for headers
  only.
- OpenCC's compiled data files are not built: they need a host tool and only the traditional Chinese conversion reads them, which is not offered.
  rime-ice's emoji table is plain text and works.
- The JNI layer is thin: keys go down; the composing text, candidates and commit come back. Text crosses JNI as UTF-8 bytes, because JNI's "modified
  UTF-8" breaks characters outside the basic plane (rare hanzi, emoji).
- The shipped data is copied to the app's private storage after an install or update and compiled there on a background thread (S3). Until it is done
  the keyboard types plain letters.
- Behaviour is in `KeyboardController`, apart from the views and the engine, and unit tested. The composing pinyin is shown above the candidate bar,
  not in the text field. The candidate grid gives a long phrase more than one cell. Voice input is held on the space bar ([input.md](input.md)). A field for numbers or phone numbers opens on the numbers page. The choice of Chinese or English is kept on the device.
- The microphone permission is asked for by the settings activity when voice input is built; a keyboard service cannot ask for it itself.

## Chinese, English, and learning

- Schema `rime_ice` (full pinyin) mixes English words into the candidates through its `melt_eng` dictionary. English mode is Rime's ASCII mode:
  keys go straight through. Whether the English keyboard on a phone needs word suggestions is a question for the screen design; it would use the same
  English dictionary.
- **What Rime learns.** Chinese words the person commits go into the user dictionary. rime-ice turns learning **off** for its English dictionary
  (`enable_user_dict: false`), so English words and their frequencies are not learned. See the open question in [phases.md](input-phases.md).

## Sensitive fields

| Field | How it is recognised | What happens |
|---|---|---|
| Password | Android: the password variations of `inputType`. macOS: Secure Event Input (the system then uses its own keyboard; checked with `IsSecureEventInputEnabled` too) | keys pass through, no engine session, no candidates, no voice |
| No personal learning | Android: `IME_FLAG_NO_PERSONALIZED_LEARNING` (incognito browsing) | Chinese works, nothing is learned, no voice |

Typing without learning uses librime's session option `private_mode`: nothing is written to the user dictionary while it is on (S4, checked on
Android).
