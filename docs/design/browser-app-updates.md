# T-Agent Browser: automatic rebuild after an update

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Automatic rebuild after an update

> Code: `services/browser-app-autobuild.js` (`createBrowserAppAutobuild`), `lib/browser-app-source.js` (the hash and the lists the build uses), `scripts/build-browser-app.js` (`--install-only`, `--stage-only`, `--finish-only`), `server.js` (created at load, `start()` after listen, `stop()` at exit), `scripts/h5-shell/BrowserAppSettings.jsx` (the line on the card). Tests: `test/browser-app-autobuild.test.js`, `test/browser-app-build.test.js`, `test/browser-ext-model.test.js`, `scripts/test-h5-browser-app-settings-browser.cjs`.

Item 3.3 of the plan in [browser-app.md](browser-app.md), built 2026-12-23: an installed T-Agent Browser is updated together with T-Agent. The shape is the Mac app's ("Automatic rebuild after an update" in [mac-app.md](mac-app.md)). There is no setting for it.

- **Trigger.** At every server start on macOS, without blocking the start and without throwing. Every input below is outside `public/`, `docs/` and `test/`, so an update that changes one restarts the server (`lib/update-impact.js`).
- **Which app.** Only `<home>/Applications/T-Agent Browser.app` with the bundle id `local.t-agent.browser` (`TA_BROWSER_APP_HOME` replaces the home folder, tests only). An app that is not installed stays not installed. One in `/Applications`, or a bundle with another id, is left alone (`skipped`, with the reason).
- **Source hash** (`lib/browser-app-source.js`, `TAgentBrowserSourceHash` in Info.plist, written through packager's `extendInfo` by every build, manual or automatic). SHA-256 over every file of `apps/browser` that goes into the package (all but `spikes/`, the README, `node_modules` and `.DS_Store`; `package-lock.json` stands for the dependencies and the Electron version), the helper's source in `apps/browser/mac`, what the build adds from outside (`lib/browser-shared`, `extensions/chrome/page.js`), `scripts/build-browser-app.js`, `scripts/browser-app/` and the module itself; per file its path, length and bytes, sorted by path. Not the app version, so most releases need no build. The build takes its `ignore` list and the shared copies from the same module. A bundle without the key counts as different once.
- **Build tools.** `apps/browser/node_modules` are that folder's own dev dependencies, which the server's update does not install. When the folder is missing, or `node_modules/.package-lock.json` does not list the versions of `package-lock.json`, `npm ci --include=dev` runs there first (15 minutes at most). Its failure says how to do it by hand: `cd apps/browser && npm install`.
- **How.** The service waits 90 s (an unref'd timer), looks again, takes the lock `<data home>/browser-app-autobuild.lock` (the Mac app's stale rule), then runs `/usr/bin/nice -n 10 <node> scripts/build-browser-app.js --arch <host>` (no `--install`) as its own process group, 20 minutes at most (SIGKILL to the group; the server's shutdown sends SIGTERM). The environment holds only `PATH` (with node's folder and the system folders), `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TMPDIR`, `DEVELOPER_DIR`, `TA_BROWSER_APP_HOME` and the proxy variables the server has (with `ELECTRON_GET_USE_PROXY=1` when a proxy is set); no token of the server.
- **Leftovers.** A killed build cannot remove its staging folder `dist/.build-browser-<pid>` (a few hundred MB). Before a build, with the lock held, the service removes those whose pid is not a live process, and the ended build's own folder after the time limit or at the shutdown. Only real folders of exactly that name, directly in `dist`; links are left alone.
- **The signature does not get weaker.** Saved passwords and cookies are tied to it. `codesign -dvv` of the installed app and of the new bundle are compared after the build and again before the install: an app signed with a certificate (the local "T-Agent Browser Local Signing") is replaced only by a bundle with the same authority and identifier. When the service cannot use the key and the build fell back to ad hoc, nothing is installed; the state is `failed` and asks to run `npm run build:browser-app -- --install` in a terminal once. An ad-hoc app may be replaced by an ad-hoc or a certificate build. An installed signature that cannot be read stops the install.
- **Never while the app runs.** An Electron app keeps loading files from its bundle (a running app may ask to restart for the update, below). The new bundle waits in `dist/` (state `ready`) and `pgrep -f` on the installed executable looks every 60 s; only "no process" (exit code 1) counts as closed. Then `build-browser-app.js --install-only --only-if-closed --expect-hash <hash> --install-dir <home>/Applications` checks the bundle (hash, `codesign --verify`), copies it next to the installed app, looks once more right before the rename (exit code 3: running, keep waiting) and renames. The installed Info.plist must then carry the new hash. A waiting bundle survives a restart: a `dist/` bundle with the wanted hash, this Mac's architecture and an acceptable signature is installed without building again.
- **Failures.** Saved in `<data home>/browser-app-autobuild.json` (mode 0600) with the source hash; not tried again in that run or at a later start with the same hash (the failure is shown again); another hash tries once more. The reason and the log tail name no folder outside the install and data folders (home as `~`, the temporary folder as `<tmp>`, no terminal escapes).
- **State.** `{ state: 'idle'|'waiting'|'installing_tools'|'building'|'ready'|'installing'|'updated'|'failed'|'skipped', at, version, reason, step?, percent?, log_tail?, install_dir? }`, null off macOS, in `GET /api/browser-ext` as `app_update`. The card "T-Agent Browser data" shows one line for it when the app is installed and the state is not `idle`, reads it again every 5 s while it can still change, and after a failure shows the command with a Copy button.
- **Off.** Never with `NODE_ENV=test`, `TA_BROWSER_APP_AUTOBUILD=0` (also `false` / `off`), `CI` set, or in a server started by hand in a T-Agent terminal (`TA_PEER_TASK` or `TA_HOOK_TOKEN` without `pm_id`). Test servers set `TA_BROWSER_APP_AUTOBUILD=0` (`serverEnv()` of `test-support/agent-homes.js`).

## Asking to restart, with progress

> Code: `services/browser-app-update-link.js`, `services/browser-app-autobuild.js` (`startUpdate`, `cancelUpdate`, `quitting`), `scripts/build-browser-app.js` (`stageApp`, `finishApp`), and in `apps/browser/main`: `update-exchange.js`, `update-controller.js`, `update-host.js`, `update-restart.js`, `update-preload.js`; the dialog is `apps/browser/ui/Update.jsx`. Tests: `test/browser-app-update.test.js`, `test/browser-app-autobuild.test.js`, `test/browser-app-build.test.js`, `test/browser-app-electron.test.js`.

Built 2026-12-24 (the owner's request): a browser that is never quit stayed on the old version without saying so. The 60 s check above stays for an app that is closed.

**The hand-over is two files, not the bridge.** It works for an app that is not paired with a T-Agent, on the same Mac and user, with no secret and no network. The folder is `~/Library/Application Support/T-Agent Browser Updates/` (0700; `TA_BROWSER_APP_HOME` replaces the home in tests).

- `state.json` (0600, written by the service with a temporary file and a rename at every state change): `{ state, version, source_hash, step, percent, reason, at }`. No log, no folder names.
- `request.json` (0600, written by the app): `{ action: 'install' | 'cancel' | 'quitting', source_hash, at }`.

Each side watches the folder and also looks every 2 s. The service reads a request only when it is a regular file of the same user (no link is followed), at most 4 KB, for the waiting source hash, not older than the state it answers and not older than a minute; the file is removed whatever it holds. A refused request is answered by the state file with a `reason`. A server that never runs the rebuild (off, test mode, started by hand) leaves the files alone.

**Who takes part.** Only the packaged app that runs from `~/Applications/T-Agent Browser.app`. A development run or a copy elsewhere reads nothing. A state that names the running app's own source hash is not an update.

**The dialog** (its own modal window on the window in front; not closable while it works): "Update T-Agent Browser", "Version <v> is ready. The browser restarts and your tabs come back.", a line about downloads that will stop, "Later" and "Restart and update". It comes up once per version and run, not while a page is in full screen (it waits) and not without a window. After "Later", or unanswered, the toolbar has an update button (`sync` icon) and the app menu "Restart to update…", both opening it. The browser has no private windows.

**Two phases** while the app is open:

1. Stage (`--stage-only`, the lock held, the 60 s look off): the signature comparison, `codesign --verify` and the hash of the bundle in `dist/`, `ditto` to `~/Applications/.T-Agent Browser.app.staged`, the same checks on the copy (the service compares its signature too). The script prints `progress {json}` lines; the copied bytes are the size of the copy so far. The dialog shows "Checking the new version" and "Copying (NN%)" with a determinate bar, and "Cancel". The installed app is not touched.
2. Finish. The state becomes `installing` / `restarting`. The app asks once about pages with unsaved changes (before anything is torn down), writes `quitting`, the one-time flag `<profile>/update-restart.json` and starts the waiter, then quits. The service looks every 300 ms for the process to end (30 s, counted again from `quitting`), then runs `--finish-only --only-if-closed`: the staged copy takes the place by two renames, the installed hash is checked, the state is `updated`.

**Who opens it again.** The app, not the server: before it quits it starts a detached `/bin/sh` with a fixed script; the paths, the hash, the process id and the program that opens are arguments. It waits until the old process is gone and the installed `Info.plist` carries the new hash (or the staged copy is gone, which means it was given up), 60 s at most, then runs `open`. So the browser comes back also after a failed finish. That one start restores the windows and tabs whatever "On startup" says, then the toolbar says "Updated to <v>" for 10 s, or keeps "The update could not be installed", which opens the reason.

**Failures.**

| What happens | Result |
| --- | --- |
| Copy or check fails, takes too long | The staged copy is removed, state `ready` with the reason, the dialog shows it with "Close"; the app keeps running |
| The signature would get weaker | State `failed` (as for the closed app), nothing replaced |
| Cancel | The copy ends and is removed, state `ready` |
| The person stays on a page with unsaved changes | Cancelled, nothing replaced |
| The app does not end in 30 s, or is opened again first | The copy is removed, state `ready` with the reason |
| The server stops or is killed | The copy is removed at the stop, else at the next start; the app says the service did not answer (10 s after a request, 2 min without progress), or the waiter opens the old app after 60 s |

**Not covered.** A real installed app replaced by a real build and signature; two T-Agent servers with different data homes on one Mac writing the same files (only a PM2 or app-started server with the rebuild on does); an installed app too old to have this code is updated only when it is closed.

## The app's source from a pinned t-browser release

> Built, but not used until the switch: there is no pin file yet, and nothing outside the tests requires the service. The automatic rebuild above still builds from `apps/browser`. Code: `services/browser-app-fetch.js`, `lib/source-tar.js`, `lib/browser-app-archives.js`, `services/update-source.js` (`browserArchive`), `routes/update-source.js`. Tests: `test/browser-app-fetch.test.js`.

The app has its own repository, `TorinMars/t-browser`. After the switch t-agent keeps only a pin naming one of its releases, and each Mac engine builds from that release's source archive.

**The pin** (`validatePin`), exactly these fields: `repository` (`owner/name`), `version` (`X.Y.Z`), `tag` (`v<version>`), `commit` (40 hex), `asset` (`t-browser-<version>-src.tar.gz`), `size` (at most 64 MiB), `sha256` and `source_hash` (64 hex). Anything else, an unknown field included, is `PIN_INVALID`. `source_hash` is t-browser's source hash of the unpacked archive; it is passed on, not computed here.

**Folders.** `<data home>/browser-app/archives/<sha256>.tar.gz` and `<data home>/browser-app/src/<version>-<first 12 of sha256>/`, folders 0700.

**The archive** (`ensureArchive`). A file that is there with the pinned size and SHA-256 is used. Else it is downloaded from `https://github.com/<repository>/releases/download/<tag>/<asset>` to a temporary name (`.part-<pid>`), with redirects only to the HTTPS hosts of GitHub's release downloads and through the engine's proxy settings (the request of `services/vpn-core-binary.js`). Reading stops as soon as more than the pinned size arrives. Only a file with the pinned size and SHA-256 takes the archive's name.

**The second source.** When GitHub does not give the pinned file (no answer, another status, a wrong size or checksum), the main engine is asked by the SHA-256, if one is marked, is another engine, is linked and reachable, lists `update:source`, and "Get updates from" is not "GitHub". Its copy passes the same check. When it cannot give it either, the error is GitHub's. A main engine without the route answers 404, which is such a case. After a failure the same error is given again without a download until a pause is over (1 min, doubling, at most 6 h; `retry_at` on the error); nothing is scheduled here.

**The main engine's side.** `GET /v1/update-source/browser-app/:sha256[/info]` (the guards of the other routes there: link tokens, `files:read`, only on the main engine). It serves only a regular file held under exactly that name and checks the 64-hex pattern before it builds a path. It does not download on demand; that comes with the pin, in the switch.

**Unpacking** (`ensureSource`, `lib/source-tar.js`). The archive is read by our own tar reader, not unpacked by `tar`: the listing of `tar` differs between systems, and here what is written is exactly what was checked. All entries are checked before the first file is written. Accepted: regular files and folders below the one top folder `t-browser-<version>/`. Refused, and with it the whole archive (`ARCHIVE_UNSAFE`): an absolute path, an empty, `.` or `..` part, a backslash, a path outside the top folder, a symbolic or hard link, a device or any other type, an extended header that renames a link or changes a size, a broken header, more than 10,000 entries, more than 200 MiB of files, and two files with one name (also when they differ only in case on this disk). `package.json` and `main/index.js` must be there (`SOURCE_INCOMPLETE`). The files are written into `.<name>.partial-<pid>` and the folder is renamed when it is whole, so a half-written folder is never taken for a complete one; leftovers of a process that is gone are removed at the next run.

**Cleaning up** (`prune(pins)`). Keeps the archives and source folders of the given pins (the current and the previous one), removes everything else under `browser-app/`, follows no link and leaves the temporary names of running processes.

**Errors** carry a code (`PIN_INVALID`, `DOWNLOAD_FAILED`, `SIZE_MISMATCH`, `CHECKSUM_MISMATCH`, `ARCHIVE_UNSAFE`, `SOURCE_INCOMPLETE`, `STORE_FAILED`) and a constant English sentence without paths. No page shows them yet, so they have no Chinese text.
