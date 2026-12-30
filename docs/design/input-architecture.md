# Architecture

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Decisions of the owner (2026-12-29)

- The typing engine is Rime (librime) on both platforms.
- The first version has Chinese pinyin and English typing; voice input and sync of the person's own words come after.
- The code is part of T-Agent's public repository, and the Android keyboard is part of the T-Agent app ([app-merge.md](app-merge.md)). This replaces the private repository, the separate app and the pairing of the first design.
- The app shells are our own. Squirrel and Trime (GPL) are not forked.

## The parts

```
  macOS                                Android
  T-Input.app (InputMethodKit, Swift)  keyboard app (InputMethodService, Kotlin)
        |  C API (rime_api.h)                |  JNI, then the same C API
     librime + schemas + user dictionary  librime + schemas + user dictionary
        |                                    |
        +------------- T-Agent (the owner's main engine) -------------+
                       pairing, speech token, word snapshots
        |                                    |
        +--------- audio, only while speaking ---------> speech service (Alibaba or Tencent)
```

- **Typing works with no network and without T-Agent.** T-Agent adds voice input and word sync only.
- **No server of our own.** T-Input has no backend beyond routes added to T-Agent.
- **Shared between the platforms:** the engine version, the schema files and their settings (`shared/`), and the T-Agent contract. The app code is not
  shared: Swift on the Mac, Kotlin on Android, each calling the C API. A shared C++ layer is not planned; the C API already is that layer.

## Data on a device

| Data | What it is | Where |
|---|---|---|
| Shared data | schemas and dictionaries of the pinned version | inside the app, read only |
| Built data | the dictionaries compiled by librime ("deployment") | the app's private folder, rebuilt after an update |
| User dictionary | the words the person committed, with counts | the app's private folder (`*.userdb`, LevelDB) |
| Custom phrases | the person's own short forms | the app's private folder |
| Pairing | the T-Agent address and device token | Keychain or a 0600 file (Mac), Android Keystore (Android) |

On the Mac the app's folder is `~/Library/Application Support/T-Input/`. It does not use Squirrel's `~/Library/Rime`, so both can be installed side by
side. On Android it is the app's internal storage, excluded from Android backup (`allowBackup=false`).

## Screens

The candidate window, the keyboard, the settings and the voice states were prototyped separately and approved by the owner (2026-12-29; the Mac
prototype is `pr-wkqa0dul7d`). The Mac windows are dark only; the phone keyboard speaks while its space bar is held (the prototype had a microphone key; moved on 2026-12-30).
This design only fixes what the engine offers them: the composing text, a page of candidates with comments, paging, choosing, deleting a learned word,
switching Chinese and English, and the voice states (idle, listening, finishing, failed).
