# T-Browser: installing and updating

> The app itself is documented in t-browser (`TorinMars/t-browser`, `docs/design/`). Part of the T-Agent design document; the index of all parts is [DESIGN.md](../../DESIGN.md).

T-Browser was named "T-Agent Browser" until version 3.9.5. Its profile folder, bundle id and signing certificate keep the old name, so nothing of the person is lost.

An engine does nothing about the app: it has no copy of its source, does not build or install it and does not update it. It uses a paired T-Browser as it uses a paired Chrome extension ([browser-app-engine-connection.md](browser-app-engine-connection.md)).

The app is installed and updated by hand from a t-browser checkout on the Mac: `git pull && npm ci && npm run build:browser-app -- --install`. The T-Browser data part of Settings says so, with the link to the repository.

An app installed by an earlier version of T-Agent keeps working at its version. What the earlier automatic rebuild left behind (its state file in the data home, `apps/browser/` leftovers in the install folder, `~/Library/Application Support/T-Agent Browser Updates`) is not used and not removed.
