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

None has been run. All need the design approved first.

| Spike | Question |
|---|---|
| S1 | Does the official macOS librime 1.19.0 load from Swift, include librime-lua, run rime-ice and keep input out of its log? Which macOS versions? |
| S2 | Do librime, its dependencies and librime-lua build for Android arm64 with NDK 27.2? How large is the library? |
| S3 | How long does deployment take on a phone; ship compiled dictionaries or compile on the device? Memory in use. |
| S4 | How to type without learning (schema variant or option)? |
| S5 | macOS 27: a self-signed input method, its installation, and the microphone permission. |
| S6 | A temporary speech token used from a native client; Chinese and English mixed. |
| S7 | Two installations merging snapshots: counts, deletions, and a round stopped half way. |

## Open questions for the owner

1. **Dictionaries:** rime-ice (GPL-3.0, proposed) or a permissive set, in case you may one day give the app to someone?
2. **English learning:** in the first version only Chinese words are learned. Should English words and frequencies be learned and synced too?
3. **Plain HTTP:** require HTTPS or the private network for T-Agent (proposed), or also allow plain HTTP on the home network?
4. **Company computer:** may a company Mac use T-Input with word sync, only receive words, or not sync at all?
5. **Speech provider:** which one do you use in T-Agent now? The first build implements that one.
6. **Simplified and traditional, double pinyin, nine-key:** is simplified full pinyin on a 26-key layout enough for the first version (proposed)?
7. **CI:** none at first, since a private repository is billed for macOS minutes. Is that right?
