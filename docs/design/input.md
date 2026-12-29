# T-Input: design

State: **approved by the owner** (2026-12-29, "as proposed"), with the screens. Development has started.

## Approved choices (2026-12-29)

- Dictionaries: rime-ice (GPL-3.0).
- Simplified Chinese, full pinyin, 26-key layout.
- The microphone key is in the bottom row of the phone keyboard.
- The Mac windows are dark only.
- T-Agent is reached only over HTTPS or the private network (or loopback).
- No CI at first.
- English words are not learned.
- Screens: the Mac prototype `pr-wkqa0dul7d` and the Android prototype, both in T-Agent's Prototypes.

| Document | What it covers |
|---|---|
| [architecture.md](docs/design/architecture.md) | Decisions, the parts and how they talk, the data on a device. |
| [engine.md](docs/design/engine.md) | librime on macOS and on Android, the app shells, learning, sensitive fields. |
| [dictionaries-and-licences.md](docs/design/dictionaries-and-licences.md) | Schema and dictionary choice, every licence and what it means here, version pins. |
| [privacy.md](docs/design/privacy.md) | What stays on the device, what may go to T-Agent or a speech service, and nothing else. |
| [t-agent.md](docs/design/t-agent.md) | Pairing, voice input, word sync, and the changes T-Agent needs. |
| [phases.md](docs/design/phases.md) | The phases, what each delivers and how it is checked, the spikes, open questions. |
| [tools.md](docs/design/tools.md) | What this Mac has and lacks for building. |
| [repository-and-releases.md](docs/design/repository-and-releases.md) | The repository, versions and releases. |

"Needs a spike (Sn)" in these documents means the statement is not yet confirmed by running it; the list is in [phases.md](docs/design/phases.md).

## Recent versions

No release yet.
