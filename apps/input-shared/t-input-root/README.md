# T-Input

The owner's own input method for macOS and Android phones.

**Status: in development.** Nothing is released yet.

## The first version

- Chinese pinyin and English typing, with [Rime](https://rime.im) (librime) as the typing engine on both platforms.
- Voice input, using the speech service set up in T-Agent.
- The person's own words and their frequencies, synced between devices through T-Agent.

The apps around librime are our own; Squirrel and Trime are not forked.

## What is here

- `mac/` - the macOS input method (InputMethodKit): [mac/README.md](mac/README.md).
- `android/` - the Android keyboard (`InputMethodService`): [android/README.md](android/README.md).
- `shared/` - schema choice, pins and configuration used by both: [shared/README.md](shared/README.md).
- `docs/design/` - the design, indexed in [DESIGN.md](DESIGN.md).
