# Machine tools without a page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Tools whose pages were removed in 2.88.0 and whose routes stay (environment check, agent config, bookmarks); the frp, SSH tunnel, PM2, App list, file sync and workspace tools were deleted later.

The pages of these tools were removed with the PC page in 2.88.0. The frp tunnel, the SSH reverse tunnel, the PM2 management, the App list, the file sync, the workspace import and clean-up and `/api/local-ip` were removed later with their routes, services, `/v1` twins and remote proxies ("Removed headless features" in "G. The page" of [architecture-features-and-page.md](architecture-features-and-page.md)); what is left is below.

- **Environment check**: `GET /api/environment/check` (`routes/environment.js`, `services/environment-check.js`, `lib/find-program.js`): read-only checks of the machine (programs, agents, network, storage, data source), each with its own time limit. `test/environment-i18n.test.js` checks that every text it can show has a Chinese translation. Its tools list (`GET /api/environment/tools`) feeds Settings → Connection → Environment ([environment-compare.md](environment-compare.md)).
- **Agent config, bookmarks**: see "C. Server modules".
