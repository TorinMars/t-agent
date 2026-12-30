# Dictionaries and licences

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Licences below were read from the projects on GitHub on 2026-12-29. This is an engineering reading, not legal advice.

## The choice

**rime-ice (the pinyin schema "Wusong")** as the schema and dictionaries, on librime.

- Simplified Chinese, actively maintained, a large word list, English and mixed Chinese-English words, a ready nine-key schema for later.
- Its costs: GPL-3.0, and it needs librime-lua.

The alternatives:

| Set | Licence | Why not first |
|---|---|---|
| luna_pinyin + essay (Rime's standard) | LGPL-3.0 | Traditional characters converted by OpenCC, older word list, no English. |
| pinyin_simp | Apache-2.0 | Simplified, small and old word list. The fallback if a permissive licence is needed. |
| rime_wanxiang | CC-BY-4.0 | Permissive with attribution and large, but a very big repository and a more complex setup. Worth measuring if rime-ice's licence becomes a problem. |

## Every part and its licence

| Part | Licence |
|---|---|
| librime | BSD-3-Clause |
| librime-lua | BSD-3-Clause |
| librime-octagram, librime-predict (in the Mac download; not shipped in the app) | BSD-3-Clause |
| Lua | MIT |
| Boost | BSL-1.0 |
| LevelDB | BSD-3-Clause |
| marisa-trie | BSD-2-Clause or LGPL-2.1-or-later (we take BSD) |
| OpenCC and its data | Apache-2.0 |
| yaml-cpp | MIT |
| glog (only if logging is built) | BSD-3-Clause |
| AndroidX, Material Components, Kotlin (in the Android app) | Apache-2.0 |
| JUnit (Android tests only, not shipped) | EPL-1.0 |
| rime-ice (schemas, dictionaries, Lua scripts) | GPL-3.0 |
| rime-prelude, luna_pinyin, essay (only if used) | LGPL-3.0 |
| FrequencyWords, `en_50k.txt` (the order of the English suggestions), by Hermit Dave | CC BY-SA 4.0 (content; the code is MIT and not used) |
| Squirrel, Trime | GPL-3.0: read only, nothing copied |

## What this means

This repository and its Releases are public, so what we distribute is bound by these licences.

- **The APK carries no rime-ice file.** The phone downloads the pinned release from rime-ice's own GitHub page, checks its SHA-256 and shows its licence first. The Mac build fetches the same pins on the person's machine; its app is not distributed.
- **The libraries in the APK** (librime, librime-lua, Lua, LevelDB, marisa-trie, OpenCC, yaml-cpp, Boost) have their notices in the keyboard's settings ("Open source notices"), written by `apps/android/rime/native/build.py` from the pinned sources.
- **FrequencyWords** (https://github.com/hermitdave/FrequencyWords, made from OpenSubtitles 2018) is not in the APK and not committed: it is downloaded with the dictionary and checked. CC BY-SA 4.0 asks for attribution: the author, the source, the licence and what was changed are in the keyboard's "Open source notices" and on its settings screen. We change nothing in the file; only its order of words is used. The licence was read from the repository's README on 2026-12-30.
- **Data provenance.** rime-ice compiles word lists from several sources; their own terms were not checked. It matters only if the files are ever bundled.
- Third-party data is **not committed**. `apps/input-shared/fetch.py` fetches the pinned files into the vendor folder. Our changes to the schema are Rime patch files in `apps/input-shared/rime/`, written by us.

## Pins

The pins themselves are `apps/input-shared/pins.json`. The macOS library and rime-ice were downloaded and match (2026-12-29); the deps archive's value is the one
GitHub's release API reports.

| What | Version | SHA-256 |
|---|---|---|
| `rime-1.19.0-macOS-universal.tar.bz2` | librime 1.19.0 | `cf6ab85ebf5b4ac63db1ca227520e4d7c3a149601691f42d8cfa2872da956154` |
| `rime-deps-1.19.0-macOS-universal.tar.bz2` | librime 1.19.0 | `27545ddd36d036b8ca67b2f58f9db09d7e0aba0911c0ac24f7d5b5381d432fd6` |
| rime-ice `full.zip` | 2026.06.30 | `675d23b070be00e1b800f9a6db033ef98f4493cd5b568ed8aa3b3541769c46ac` |
| FrequencyWords `content/2018/en/en_50k.txt` | commit `525f9b560de45753a5ea01069454e72e9aa541c6` | `5351ff405b1126ef555791dd4d9798a48e3e9a501a9fc481a9da957752cfb458` |
| librime source (for Android) | tag 1.19.0, ref `aca772d993f3cf6a5f51e1db03e33cfa1b58cd93` | pinned by commit |

The Android library is built from source. Git pins are verified by their commit, archives by SHA-256 (Boost's matches the value Boost publishes, Lua's
the value on lua.org).

| Android source | Version | Licence |
|---|---|---|
| leveldb, marisa-trie, OpenCC, yaml-cpp | the submodule commits of librime 1.19.0 | see above |
| librime-lua | commit `fdff60e` (2026-12-15, before the 1.19.0 release) | BSD-3-Clause |
| Lua | 5.4.8 | MIT |
| Boost (headers only) | 1.87.0 | BSL-1.0 |

The rime-ice release marked "latest" is a moving `nightly` build; pin a dated release.
