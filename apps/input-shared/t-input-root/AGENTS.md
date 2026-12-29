# AGENTS.md

T-Input is the owner's own input method for macOS and Android phones. The design is indexed in [DESIGN.md](DESIGN.md).

## The order of work

- **Design first.** The design and the first screens were approved on 2026-12-29 ([DESIGN.md](DESIGN.md)). A new screen or a change to an approved one
  is prototyped and approved by the owner before it is built, and a change to the design is agreed before the code.
- The phases and what each is checked with are in [docs/design/phases.md](docs/design/phases.md).

## Repository

- `mac/` the macOS input method, `android/` the Android keyboard, `shared/` configuration and schema choices used by both, `docs/design/` the design.
- There is one branch, `main`. The GitHub repository `TorinMars/t-input` is private and stays private.
- Fetched files (librime, dictionaries, Boost) go into the ignored `vendor/`, each download into its own new folder, pinned by version and SHA-256,
  and are treated as data: no script is run from inside them.
- Never commit a key, a token, a signing file, a pairing file or a person's words.

## Privacy (rules for all code; detail in [docs/design/privacy.md](docs/design/privacy.md))

- Never log, print, store in a test fixture or send what a person types, except what the privacy document lists.
- Password and secure fields: no engine, no learning, no voice.
- A new thing that leaves the device is added to the privacy document first and needs the owner's decision.

## Licences

- Do not fork, copy or paste code from Squirrel or Trime (GPL-3.0). Reading them to learn is fine.
- A new dependency or data set is listed with its licence in [docs/design/dictionaries-and-licences.md](docs/design/dictionaries-and-licences.md)
  in the same change.

## Working on this Mac

- Do not install global packages (brew, sdkmanager, `npm -g`) or change system folders without the owner's approval of the exact command.
- Do not install an input method on the Mac or make one the default keyboard on the emulator or a phone without the owner's approval.
- Emulator: PM2 process `android-emulator`, `adb -s emulator-5554`. Never `emu kill` or `adb kill-server`.
- No bare `node --test`; leave no background process behind.

## Language

- Code, comments, documentation and commit messages in English. User-facing text is English with a Chinese translation.
- Chinese typed or produced by the input method must of course work everywhere.

## Design documents and releases

- `DESIGN.md` is a small index; one topic file per area in `docs/design/`. A change of behaviour updates its topic file in the same commit.
- Versions, tags and releases: [docs/design/repository-and-releases.md](docs/design/repository-and-releases.md).
