# Phases, spikes and open questions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Phases

Typing on both platforms is built, and the Android keyboard is in the T-Agent app. What follows is in "Phases" of [app-merge.md](app-merge.md): voice input and clipboard auto-send, then word sync.

## Spikes

| Spike | Question |
|---|---|
| S1 | **Passed** (2026-12-29, `apps/input-macos/scripts/check.sh`): the official macOS librime 1.19.0 loads from Swift, includes librime-lua, runs rime-ice and keeps input out of its log. arm64 needs macOS 11, Intel 10.15. |
| S2 | **Passed** (2026-12-29, `apps/android/rime/native/build.py`): all of it builds with NDK 27.2 into one `librime.so` of 5.1 MB, with librime-lua and Lua. Instrumented tests on the emulator pass. |
| S3 | **Measured on the emulator only** (arm64 on the build Mac): the first start (copy and compile) takes about 4.4 s, the process about 130 to 145 MB (PSS), the data 48 MB and the compiled files 73 MB on disk. Compiled on the device; nothing compiled is shipped. A real phone has not been measured. |
| S4 | **Passed**: librime 1.19's session option `private_mode` stops writing to the user dictionary; no schema variant is needed. |
| S5 | macOS 27: a self-signed input method, its installation, and the microphone permission. |
| S6 | A temporary speech token used from a native client; Chinese and English mixed. |
| S7 | Two installations merging snapshots: counts, deletions, and a round stopped half way. |

## Still open

1. **Company computer:** may a company Mac use T-Input with word sync, only receive words, or not sync at all? (Before word sync.)
2. **Speech provider:** Tencent is built first (the owner's decision, 2026-12-29).
