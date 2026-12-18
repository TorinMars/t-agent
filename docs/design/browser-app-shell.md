# T-Agent Browser: the shell, tabs, windows and menu

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The process model and the IPC surface, the skeleton (item 1.1), the menu bar and shortcuts (item 1.3) and the tab and window model (item 1.2). Overview, decisions and the phase plan: [browser-app.md](browser-app.md).

## Process model

- **Processes.** One Electron main process per running instance (`app.requestSingleInstanceLock()`); one renderer process for the browser's own chrome UI (tab strip, address bar, panels, Settings — all MUI/React, loaded from `app://` or a packaged file, never from a remote URL); one renderer process per tab's `WebContentsView` (Electron's normal per-site-instance process model, unchanged — this app does not turn that off).
- **The browser's own UI stack: React + MUI 9, the project's shared theme.** Built the same way the existing lazy screens are (`scripts/h5-shell/theme.mjs` for palette/typography/shape/overrides and the dark theme; Ant Design icon paths from `scripts/h5-shell/Icons.jsx`, unchanged). **Reason:** the brief requires MD2 through the shared theme and the Ant icon set "as for the page"; a second, divergent tech stack would mean two sources of truth for the look, drifting the first time the theme changes. Bundled with `esbuild` the same way `build:markdown`/`build:notebook`/`build:mindmap` bundle a lazy screen (`scripts/build-browser-ui.js`, new, same shape), shipped inside the `.app` (there is no server to fetch it from).
- **The IPC surface between the chrome UI and the main process** (`apps/browser/main/ipc-surface.js`; `window.tagentBrowser.tabs` in the UI; item 1.4 builds the React UI on exactly this). Requests (all resolve; a tab id is unique in the whole browser, a tab keeps it when it moves, and a request can only name a tab of the window it comes from): `create(input?)`, `close(id)`, `activate(id)`, `navigate(id, input)`, `back(id)`, `forward(id)`, `reload(id)`, `list()` (resolves to `{ tabs, activeId, windowId }`) from item 1.1, and from item 1.2: `move(id, index)` (reorder inside the window; resolves to the new index or null), `detach(id, point?)` (a tab out to a new window at a screen point; resolves to the new window's id, or null, and a window's only tab stays), `moveToWindow(id, windowId, index?)` (true or false), `reopenClosed()` (the closed-tab stack; resolves to the new tab or null) and `windows()` (`[{ windowId, focused, tabCount }]`, for choosing a drop target). Events: `created { tab, index, moved? }`, `closed { id, moved? }` (`moved: true` on both sides of a move between windows: the tab was not closed), `activated`, `title`, `url`, `loading`, `favicon` from 1.1, and `moved { id, index }` (a reorder). The drag itself is the UI's job: it decides the drop and calls `move`, `detach` or `moveToWindow`. **Extension support (item E.1)** adds a second request group `window.tagentBrowser.extensions` (names in `EXTENSION_CHANNELS` of `ipc-surface.js`, all answered only for the main frame of a UI window or of the Extensions page, never for a tab, an extension page or a popup): `state()` (`{ supportEnabled, settingEnabled, restartNeeded, extensions: [{ key, id, name, version, source, enabled, loaded, error }] }`), `setSupport(enabled)`, `loadUnpacked()` and `installFile()` (the folder or file is chosen in a dialog of the main process, so no request carries a path), `setEnabled(key, enabled)`, `remove(key)`, `actions()` (the toolbar buttons of the window's active tab: `[{ id, title, icon, badge, badgeColor }]`), `actionClick(extensionId, anchor)` (opens the popup or sends `onClicked`) and `openManager()`; and the events `actions` and `changed` (`EXTENSION_EVENT_CHANNEL`).
- **Sandboxing and isolation, every surface.** Every `WebContentsView` (tab content) is created with `sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false` — the same flags `min`'s `getDefaultViewWebPreferences` sets, for the same reason: a tab is untrusted web content, exactly like a prototype screen's sandboxed iframe (`docs/design/prototypes.md`'s "Sandbox" section). The chrome renderer is sandboxed too, with a strict preload (`contextBridge.exposeInMainWorld`, a short, explicit IPC allow-list — "open tab", "navigate", "read tab list" — never a raw `ipcRenderer` or `require` reachable from it). **No Node integration anywhere a web page or the chrome UI's own script runs**; only the main process has Node access.
- **Permission prompts.** Camera, microphone, geolocation, notifications: Electron's `session.setPermissionRequestHandler`/`setPermissionCheckHandler`, asked once per origin, remembered per origin in the profile (shown and revocable from the address bar's lock-icon popover, per Phase 1 above) — the same model `min`'s `permissionManager.js` implements, reimplemented against this app's own MUI popover instead of its in-page banner.
- **Downloads, `window.open`, certificate errors, `http` warnings — concrete rules:**
  - `window.open(url)` with no `features` string (an ordinary link click, including target="_blank") is denied by `setWindowOpenHandler` and relayed to the chrome UI as "open this URL as a new tab in this window" — `min`'s own comment on this exact code explains why: a real popup call always sets `features`, so its absence reliably means "this was a link, not `window.open`" (see `main/viewManager.js`'s `setWindowOpenHandler` above, already cited as a pattern worth following).
  - `window.open(url, name, features)` (a real popup) is allowed, created as a new, small, chromeless (or minimally chromed — address bar only, no tab strip) `BrowserWindow`.
  - A TLS certificate error (`contents.on('certificate-error')`): default **deny**, a full-page warning (modelled on Chrome's own interstitial: what's wrong, "Back to safety", "Proceed anyway" behind one more click) — never a silent bypass, and this decision is never delegated to a session (a certificate question is not one of the gate's risk kinds; an agent-driven tab facing one simply fails the navigation, the same outcome a person who clicks "Back to safety" would produce).
  - A plain `http://` page shows an explicit "Not secure" state in the lock-icon slot (Chrome's own convention); mixed content (an `http://` resource loaded by an `https://` page) is blocked by Chromium's own default, unchanged.
  - Downloads: default folder `~/Downloads`, saved without asking per download (Chrome's own default; "ask every time" is a Settings switch, off by default) — covered fully under "Downloads" in Phase 2 above for the agent-visible part.
- **What is not offered in v1, and what Electron really supports:**
  - **Chrome extensions.** Electron's `session.loadExtension()` loads an *unpacked* extension with partial `chrome.*` coverage (enough for `electron-chrome-extensions` to build real support on top, per the "Build or adopt" table); Electron does not talk to the Chrome Web Store itself, and does not support every `chrome.*` API a production extension might use. **Not offered in Phase 1** — no ad blockers, no extension-based password managers, no `.crx` installer. **Changed 2026-12-19:** this is now Phase E of the plan (`electron-chrome-extensions` and `electron-chrome-web-store` as dependencies, not a shim written from scratch).
  - **Sync.** Google sync is not possible in a non-Google Chromium build (decision 3 above); bookmarks are synced between the person's engines through T-Agent's own settings sync, everything else of the profile stays per-computer. Before that decision this read: none, and none needed: this app's profile is explicitly per-computer, per-engine data (see "One experience on every device and engine" below), not something that should sync between TM1's browser and K01's browser.
  - **Widevine / DRM.** Electron does not bundle the Widevine CDM the way Google's own Chrome does (that requires a separate licensing arrangement some third-party Electron forks pursue); **not supported in v1** — a site that requires Widevine (most paid video/music streaming) will not play DRM content in this app. Worth a line in Settings/About so the person is not left guessing why a site complains.

## Spike status (item 1.1, 2026-12-18)

The skeleton of `apps/browser/main/` is built and tested: one `BrowserWindow` whose own page is a
plain-HTML UI (`apps/browser/ui-spike/index.html`, replaced by the React UI in item 1.4), tabs as
stacked `WebContentsView`s (only the active one visible, sized to the area below the UI strip and
resized live), `setWindowOpenHandler` denying a plain link or a `window.open(url)` call with no
`features` by relaying it to the UI as a new tab, and allowing a real popup (`features` set) as its
own small window; back/forward/reload, navigate and tab switching, all driven by the IPC surface
below. Every tab is `sandbox: true, contextIsolation: true, nodeIntegration: false,
nodeIntegrationInSubFrames: false, webviewTag: false` and gets no preload; the UI window is
sandboxed and isolated too, with a strict preload exposing only `window.tagentBrowser.tabs`; every
permission request is denied for now; the profile is a persistent session partition
(`persist:tagent-browser`) under the app's own `userData` folder, never the engine's data home.

The IPC surface (`apps/browser/main/ipc-surface.js`, `window.tagentBrowser.tabs` in the UI):
requests `create`, `close`, `activate`, `navigate`, `back`, `forward`, `reload`, `list`; events
`created`, `closed`, `activated`, `title`, `url`, `loading`, `favicon`.

Verified with the real, packaged-free app (`npx electron apps/browser`), headless
(`TAGENT_BROWSER_HEADLESS=1`) under Playwright's `_electron` launcher
(`test/browser-app-electron.test.js`, an expensive test of `scripts/test-manifest.js`, gated on
`apps/browser/node_modules/electron` and skippable with `TA_SKIP_ELECTRON_BROWSER=1`) and, for a
look at the rendered pixels, by capturing the UI window's and a tab's own page with
`webContents.capturePage()` while headless — a plain screenshot tool needs a real display session,
which a background agent does not have. The pure logic (the address field's rules, the window.open
decision, the tab list) is `apps/browser/main/tab-model.js`, tested without Electron by
`test/browser-app-tab-model.test.js`.

Not yet checked, left to a later item or a person at the machine: the real macOS "set as default
browser" sheet, drag-to-reorder and drag-out-to-a-new-window, session restore and the closed-tab
stack (item 1.2), the Mac menu bar (item 1.3), and Gatekeeper's behaviour towards an ad-hoc-signed
default browser (open question 4, still to test on real hardware once the app is packaged, item
1.7). Nothing in the design turned out wrong for this item; the one addition beyond what "Phase 1
in detail" already asked for is denying `will-attach-webview` (the `<webview>` tag), consistent with
`webviewTag: false` already set on every surface.

## Menu and shortcuts (item 1.3)

The menu bar is `apps/browser/main/menu.js`, in three layers: `buildTemplate()` is the menu as plain data
(id, label, accelerator, and either a standard `role` or an `action` name; no Electron import), `createDispatcher()`
runs an action on the focused window through injected objects (the window's tab operations, its active web contents,
the zoom store, a way to tell the UI), and `installMenu()` builds the `Menu` and sends each click to the dispatcher.
`test/browser-app-menu.test.js` checks every item, the accelerators (unique across the menu), the action names in both
directions and the dispatcher with fakes. Electron gives an item one accelerator, so a second shortcut is a hidden twin
item (`acceleratorWorksWhenHidden`).

| Menu | Items (accelerator) |
| --- | --- |
| T-Agent Browser | About, Settings... (Cmd+, a placeholder), Services, Hide, Hide Others, Show All, Quit |
| File | New Tab (Cmd+T), New Window (Cmd+N), Reopen Closed Tab (Cmd+Shift+T), Open Location (Cmd+L), Close Tab (Cmd+W), Close Window (Cmd+Shift+W), Print (Cmd+P) |
| Edit | Undo, Redo, Cut, Copy, Paste, Paste and Match Style, Delete, Select All (roles); Find (Cmd+F), Find Next (Cmd+G), Find Previous (Cmd+Shift+G); Speech (roles). macOS adds Start Dictation and Emoji & Symbols itself |
| View | Reload (Cmd+R), Force Reload (Cmd+Shift+R), Stop (Cmd+.), Actual Size (Cmd+0), Zoom In (Cmd+= and Cmd+Plus), Zoom Out (Cmd+-), Enter Full Screen (Ctrl+Cmd+F, role `togglefullscreen`), Developer Tools (Alt+Cmd+I, the page's, detached) |
| History | Back (Cmd+[), Forward (Cmd+]), Home (Cmd+Shift+H, a placeholder: loads about:blank) |
| Bookmarks | Bookmark This Page (Cmd+D, does nothing until item 1.5) |
| Window | Minimize, Zoom, Select Next Tab (Ctrl+Tab, Alt+Cmd+Right), Select Previous Tab (Ctrl+Shift+Tab, Alt+Cmd+Left), Cmd+1..8 the first eight tabs, Cmd+9 the last tab, Bring All to Front |
| Help | a placeholder item |

Menu accelerators run before the web page sees the key, as in Chrome; there are no page-specific exceptions.

**Cmd+Left / Cmd+Right** are Back / Forward as in Chrome, but only outside editable fields, so they are not menu
accelerators (an accelerator would take the key from the address field and from text fields in pages: line start /
line end). In a web page, `tabs.js` listens to `before-input-event` of each tab (`historyDirection` in `tab-model.js`
recognises the key: Cmd alone, no repeat), asks the page whether the focused element takes text (an input, textarea,
select, contenteditable, or a frame, looking through shadow roots) and goes back or forward only when it does not; the
page still receives the key. In the browser's own UI page a `keydown` handler does the same, skipping INPUT fields.
Cmd+[ and Cmd+] stay menu accelerators.

**Windows (items 1.2 and 1.3 together).** There is one menu. Every action acts on the window in front
(`browser.frontWindow()` of the window manager; the last window when none has focus, as in a headless run). New Window
(Cmd+N) calls `openWindow`, Reopen Closed Tab (Cmd+Shift+T) calls `reopenClosed`, and zoom, find, print and the rest
work in every window because they use that window's active tab. Zoom levels are per site for the whole profile.

**Zoom** is per site (the host, port left out), remembered in `zoom.json` in the app's `userData` folder
(`{ "version": 1, "hosts": { "example.com": 125 } }`, percent). Levels follow Chrome's ladder (25 33 50 67 75 80 90 100
110 125 150 175 200 250 300 400 500); 100 is not stored. `zoom-store.js` is pure with an injected file system: a
missing or damaged file gives an empty store, bad entries are dropped, writes are atomic (temporary file and rename), a
failed write never throws. `page-actions.js` applies the stored level when a tab navigates (`did-navigate`). Pages with
no host (about:blank) are not zoomed.

**Find in page** uses `webContents.findInPage` / `stopFindInPage`. The UI asks through `window.tagentBrowser.page.find(text,
{ forward, findNext })` and `stopFind()` and hears `focusAddress`, `openFind` and `found` ({ matches, active }) through
`page.on(...)` (`PAGE_CHANNELS`, `COMMANDS` in `ipc-surface.js`). The find bar in `ui-spike/index.html` is deliberately
minimal and sits in the toolbar (the tab views cover everything below it); item 1.4 draws the real one. Escape closes
it, clears the highlights and gives the keyboard back to the tab.

Checked headless (`test/browser-app-electron.test.js`, items triggered by id): the top-level menus, New Tab, Next Tab,
Close Tab, zoom steps and the file, the remembered level after a restart, Find counts and Escape. Not checked without a
display: that a real key press reaches each accelerator, the look of the menu, the full-screen animation, Print's dialog.

## Tab and window model status (item 1.2, 2026-12-19)

Built and tested: more than one window (`apps/browser/main/window.js` is now the window manager; `tabs.js` still holds the tabs of one window), tab ids unique in the whole browser, reordering inside a window, moving a tab to a new window and to another open window (the same `WebContentsView` is taken out of one window and added to the other: the page keeps running with its history and the tab keeps its id), the closed-tab stack, and the session file.

- **Closed-tab stack.** The last 25 closed tabs (blank tabs and addresses a tab must not load are not kept), kept in memory only. A tab the person closes is pushed with its window and place; when a whole window closes, its tabs are pushed from the last to the first, so reopening brings the first tab back first. A reopened tab goes to its old window at its old place when that window is still open, else to the end of the window in front (the newest window when none has focus), else into a new window. Cmd+Shift+T is the File menu's Reopen Closed Tab (`menu.js`, item 1.3), which calls `reopenClosed()` of the window manager.
- **Session restore.** The file is `session.json` in the app's own `userData` folder (never in the engine's data home), mode 0600. Format, version 1: `{ "version": 1, "savedAt": "<ISO time>", "focusedIndex": n, "windows": [ { "bounds": { "x", "y", "width", "height" } | null, "activeIndex": n, "tabs": [ { "url", "title" } ] } ] }`; windows in the order they were opened, only `http`, `https` and `about:blank` addresses, at most 64 windows and 500 tabs per window. The write is crash-safe: the new content goes to `session.json.tmp`, is flushed to the disk, the old file is renamed to `session.json.bak`, then the temporary file is renamed into place; reading tries the file, then the `.bak`, and a damaged or missing file means a normal first window (a bad tab entry or position is dropped, the rest is kept). It is written 400 ms after the last change (windows, tabs, active tab, address, title, window position or size), synchronously as the app quits, and never after that; a state with no window is never written, so the last real session stays when the last window was closed. At start the windows come back with their position (when it still lands on a display), their tabs and their active tab; only the active page loads, the other tabs show their saved title and load when first shown. The start page of `TAGENT_BROWSER_START_URL` (later: a link from another program) joins the front restored window as one more tab.
- **The plain-HTML UI** (`ui-spike/`) only follows the `moved` event; dragging tabs in the strip is left to item 1.4. Tests call `move`, `detach` and `moveToWindow` directly.
- **Not checked** (needs a person at the machine): a real drag with the mouse, the position of a window placed at a screen point on a second display, the visible look of the window cascade, and the accelerator in a window that has focus (the test clicks the menu item, it does not press the keys).
