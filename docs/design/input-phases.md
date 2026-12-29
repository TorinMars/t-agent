# Phases, spikes and open questions

> Part of the T-Input design. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Phases

Each phase ends with something the owner can check.

| Phase | Delivers | Checked by |
|---|---|---|
| 0. Foundation | this repository and design | the owner reads and approves it |
| 1. Screens | prototypes of the candidate window, keyboard, voice and settings (separate work) | the owner approves them |
| 2. Engine spikes | S1 to S4: librime on both platforms | `nihao` gives 你好 in a Mac command-line check and in an Android instrumented test on the emulator |
| 3. Mac typing | the input method with pinyin and English | unit tests of the key handling; then, with approval, installed and used by the owner |
| 4. Android typing | the keyboard with pinyin and English | unit and instrumented tests; screenshots from the emulator; the owner's phone |
| 5. Pairing and voice | T-Agent changes 1, 2, 4; voice on both | tests against a test T-Agent with a fake speech service; one real sentence on each device by the owner |
| 6. Word sync | T-Agent change 3; sync and deletions on both | two-device tests (add, use, delete, offline); the owner types a new word on one device and finds it on the other |
| 7. Releases and updates | signed builds, tags, a way to update both | installing version n+1 over n keeps the words and the pairing |

Phases 3 and 4 can run side by side. Each phase may be approved and released on its own.

## Spikes

| Spike | Question |
|---|---|
| S1 | **Passed** (2026-12-29, `mac/scripts/check.sh`): the official macOS librime 1.19.0 loads from Swift, includes librime-lua, runs rime-ice and keeps input out of its log. arm64 needs macOS 11, Intel 10.15. |
| S2 | **Passed** (2026-12-29, `android/native/build.py`): all of it builds with NDK 27.2 into one `librime.so` of 5.1 MB, with librime-lua and Lua. Instrumented tests on the emulator pass. |
| S3 | **Measured on the emulator only** (arm64 on the build Mac): the first start (copy and compile) takes about 4.4 s, the process about 130 to 145 MB (PSS), the data 48 MB and the compiled files 73 MB on disk. Compiled on the device; nothing compiled is shipped. A real phone has not been measured. |
| S4 | **Passed**: librime 1.19's session option `private_mode` stops writing to the user dictionary; no schema variant is needed. |
| S5 | macOS 27: a self-signed input method, its installation, and the microphone permission. |
| S6 | A temporary speech token used from a native client; Chinese and English mixed. |
| S7 | Two installations merging snapshots: counts, deletions, and a round stopped half way. |

## Questions answered by the owner (2026-12-29)

1. Dictionaries: rime-ice.
2. English words are not learned.
3. T-Agent only over HTTPS or the private network; no plain HTTP on the home network.
4. Simplified full pinyin on a 26-key layout is enough for the first version.
5. No CI at first.

## Still open

1. **Company computer:** may a company Mac use T-Input with word sync, only receive words, or not sync at all? (Before phase 6.)
2. **Speech provider:** which one is used in T-Agent now? The first build implements that one. (Before phase 5.)
