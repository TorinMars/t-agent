# input-shared

What both platforms of T-Input build the engine from.

| File | What it is |
|---|---|
| `pins.json` | Every third-party download: version, URL and SHA-256 (or git commit), licence. |
| `fetch.py` | Fetches pins into `~/.local/share/t-agent/input-vendor/<name>/<version>/` (`T_INPUT_VENDOR` overrides it): `python3 -I apps/input-shared/fetch.py [name ...]`. |
| `assemble.py` | Builds the data the Mac app ships: `python3 -I apps/input-shared/assemble.py <new folder>`. The Android app downloads the dictionary itself. |
| `rime/` | T-Input's Rime patches (`*.custom.yaml`), written by us. |

The schema is `rime_ice`. librime reads patches only in the user data folder, so each app copies `rime/` there before deploying. Chinese and English switching is the app's: in English mode keys do not reach the engine. rime-ice turns learning off for its English dictionary, so English words are not learned.

A new dependency is added to `pins.json` and to [input-dictionaries-and-licences.md](../../docs/design/input-dictionaries-and-licences.md) in the same change. A download is data: nothing is run from inside it. `fetch.py` checks the SHA-256 before it unpacks and refuses paths that leave their folder.
