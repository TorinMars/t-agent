# Repository and releases

> Part of the T-Input design. The index of all parts is [DESIGN.md](../../DESIGN.md).

- `TorinMars/t-input` on GitHub, **private**. One branch, `main`.
- It builds, tests and releases itself. It holds no copy of t-agent files at first; the T-Agent contract is written in [t-agent.md](t-agent.md), and
  the server side lives in t-agent.
- English code, comments, documents and commit messages. Commit messages are plain English sentences.

## Versions (from the first code)

- One version `X.Y.Z` for both platforms, starting at `0.1.0`, kept in one file that both builds read. Android's `versionCode` is
  `major * 1000000 + minor * 1000 + patch`, as in t-agent.
- A release is a commit that raises the version and adds one line to "Recent versions" (the last section of [DESIGN.md](../../DESIGN.md)), with the
  message `<the main change> in vX.Y.Z`; the annotated tag `vX.Y.Z`; and a GitHub Release with that line. A release script is written with the
  first release, as t-browser's.
- Tests of what changed pass before a release.
- Signing keys stay outside the repository.
- A document change alone is not a release.

## Updating the apps

Not designed yet (phase 7). The repository being private, a phone cannot fetch a release without a credential; serving the files through T-Agent's
release store is one way.
