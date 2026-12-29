# shared

What both platforms build the engine from.

| File | What it is |
|---|---|
| `pins.json` | Every third-party download: version, URL and SHA-256 (or git commit), licence. |
| `fetch.py` | Fetches pins into the ignored `vendor/<name>/<version>/`: `python3 -I shared/fetch.py [name ...]`. |
| `assemble.py` | Builds the data the apps ship: `python3 -I shared/assemble.py <new folder>`. |
| `rime/` | T-Input's Rime patches (`*.custom.yaml`), written by us. |

## For an app's build

1. `python3 -I shared/fetch.py rime-ice <the engine pin of the platform>`.
2. `python3 -I shared/assemble.py <new folder>` gives `shared/` (librime's `shared_data_dir`, read only) and `user/`.
3. Before deploying, the app copies the files of `user/` into its `user_data_dir`, over the old ones. librime reads patches only there.

The schema is `rime_ice`. Chinese and English switching is the app's: in English mode keys do not reach the engine. rime-ice turns learning off for its
English dictionary, so English words are not learned.

A new dependency is added to `pins.json` and to
[../docs/design/dictionaries-and-licences.md](../docs/design/dictionaries-and-licences.md) in the same change. A download is data: nothing is run from
inside it. `fetch.py` checks the SHA-256 before it unpacks and refuses paths that leave their folder.
