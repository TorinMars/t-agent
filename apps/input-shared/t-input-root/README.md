# T-Input

The owner's own input method for macOS and Android phones.

**Status: design only.** Nothing can be installed yet.

## The first version

- Chinese pinyin and English typing, with [Rime](https://rime.im) (librime) as the typing engine on both platforms.
- Voice input, using the speech service set up in T-Agent.
- The person's own words and their frequencies, synced between devices through T-Agent.

The apps around librime are our own; Squirrel and Trime are not forked.

## What is here

- `mac/` - the macOS input method (InputMethodKit). Empty until the design is approved.
- `android/` - the Android keyboard (`InputMethodService`). Empty until the design is approved.
- `shared/` - schema choice, pins and configuration used by both. Empty until the design is approved.
- `docs/design/` - the design, indexed in [DESIGN.md](DESIGN.md).
