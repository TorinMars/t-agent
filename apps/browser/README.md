# T-Agent Browser

An independent macOS browser, one per engine, built with Electron. The design is
`docs/design/browser-app.md`; this folder holds item 1.1's skeleton of the phase plan there, not a
finished app.

## What is here

- `main/index.js` — the Electron entry point: the persistent profile partition, denied permission
  requests, the app's own window-all-closed/activate lifecycle.
- `main/window.js` — one `BrowserWindow` whose own page is the browser's UI (currently the plain
  HTML of `ui-spike/`), wired to the tabs through IPC (`main/ipc-surface.js`).
- `main/tabs.js` — tab creation, sizing and stacking (`WebContentsView`), the `window.open` policy,
  navigation events.
- `main/tab-model.js` — the pure logic (no Electron import): the tab list and ordering, the address
  field's rules (a phrase searches, a host becomes a URL), the window-open decision. Tested by
  `test/browser-app-tab-model.test.js` from the root of the repository.
- `main/window.js` also is the window manager since item 1.2: several windows, moving a tab between them, the closed-tab stack
  and the session file.
- `main/session-restore.js` — the pure logic of the closed-tab stack and `session.json` (no Electron import), tested by
  `test/browser-app-tabs.test.js`.
- `main/ipc-surface.js` — the IPC channel and event names shared by `main/window.js` and
  `main/preload.js`.
- `main/menu.js` — the Mac menu bar: the template as plain data, the dispatcher that runs each action on
  the focused window, and the thin Electron part that installs it. `main/zoom-store.js` — the per-site
  zoom file (pure, injected file system). `main/page-actions.js` — the Electron wiring for find, zoom
  on navigation and the page IPC. Tested by `test/browser-app-menu.test.js`.
- `main/preload.js` — the strict preload of the UI window: exposes only `window.tagentBrowser.tabs`.
- `ui-spike/index.html` — a throwaway plain-HTML UI (tab strip, address bar, back/forward/reload).
  Item 1.4 replaces it with the React + MUI 9 chrome; nothing in `main/` needs to change for that.

## Running it

```sh
cd apps/browser
npm install        # downloads Electron; behind a proxy, see below
npm start          # or: npx electron .
```

Environment variables (all optional):

- `TAGENT_BROWSER_USER_DATA` — the profile folder (default: `~/Library/Application Support/T-Agent
  Browser`). Point it at a temporary folder for a throwaway run.
- `TAGENT_BROWSER_START_URL` — the URL of the first tab (default: a blank page).
- `TAGENT_BROWSER_HEADLESS=1` — show no window and no Dock icon (used by the Playwright smoke
  test).
- `TAGENT_BROWSER_EXTENSION_PICK` — only with `TAGENT_BROWSER_HEADLESS=1`: the path that "Load
  unpacked..." / "Install from file..." use instead of opening a dialog (the tests set it).

## Chrome extensions (item E.1)

Off by default. To turn it on, use Window > Extensions and press "Turn on", then restart (or write
`{"version":1,"extensions":{"enabled":true}}` into `browser-settings.json` in the profile folder). Then the same page installs an
extension from an unpacked folder or from a `.crx` / `.zip` file (copied into the profile's `Default/Extensions/`), and enables,
disables and removes it; the enabled ones load at every start and show a button in the toolbar (the popup opens under it).
Not done yet: installing from the Chrome Web Store, the React screen, private windows. The package signature of a `.crx` is not
verified. Details and limits: "Extension support status (item E.1)" in `docs/design/browser-app-extensions.md`. `main/extensions.js` is the Electron
part; `extension-store.js`, `crx.js`, `browser-settings.js` and `permissions.js` are pure and tested without Electron
(`test/browser-app-extensions.test.js`); `offscreen-preload.js` makes `chrome.offscreen` work for the clipboard.
`spikes/extensions/` is the reference code of the Bitwarden check, not part of the app.

If `npm install` cannot reach Electron's release server behind a proxy, set
`ELECTRON_GET_USE_PROXY=1` and a `GLOBAL_AGENT_HTTPS_PROXY`/`GLOBAL_AGENT_HTTP_PROXY` pointing at
it before running `npm install` (or re-run `node node_modules/electron/install.js` with those set).

`apps/browser/node_modules` is its own install, git-ignored like every other `node_modules` of this
repository; it is not part of the root `npm install`.

## Packaging

`npm run build:browser-app` (at the root of the repository) builds `dist/T-Agent Browser.app`; add `-- --install` to copy it to `~/Applications`.
It signs with the local certificate "T-Agent Browser Local Signing" when the login keychain has it (made once with
`node scripts/browser-app-cert.js --create`), ad hoc otherwise, and runs `T-Agent Browser --self-test` (headless, scratch profile). See
"Packaging status (item 1.7)" in `docs/design/browser-app.md`.

## Tests

- `test/browser-app-tab-model.test.js` (at the root of the repository): the pure logic, runs
  everywhere, no Electron needed.
- `test/browser-app-tabs.test.js`: the pure tab/window logic of item 1.2 (reorder, moves between windows, the closed-tab
  stack, the session file's round trip and its damaged states).
- `test/browser-app-extensions.test.js`: the pure parts of extension support (settings, CRX and zip reading, the store, the
  permission policy). Our own test extension is in `test/fixtures/browser-extensions/`; no third-party extension is committed.
- `test/browser-app-build.test.js`: the packaging script, with injected tools everywhere and one real ad-hoc build on a Mac (an expensive test).
- `test/browser-app-electron.test.js`: launches the real app headless with Playwright's Electron
  launcher and drives it. An expensive test of `scripts/test-manifest.js`; it needs
  `apps/browser/node_modules/electron` installed and skips itself with a message when that, or a
  display session, is missing. Set `TA_SKIP_ELECTRON_BROWSER=1` to skip it on a Mac too.
