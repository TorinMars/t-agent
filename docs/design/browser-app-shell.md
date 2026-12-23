# T-Agent Browser: the shell, tabs, windows and menu

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The process model and the IPC surface, the skeleton (item 1.1), the menu bar and shortcuts (item 1.3) and the tab and window model (item 1.2). Overview, decisions and the phase plan: [browser-app.md](browser-app.md).

## Process model

- **Processes.** One Electron main process per running instance (`app.requestSingleInstanceLock()`); one renderer process for the browser's own chrome UI (tab strip, address bar, panels, Settings — all MUI/React, loaded from `app://` or a packaged file, never from a remote URL); one renderer process per tab's `WebContentsView` (Electron's normal per-site-instance process model, unchanged — this app does not turn that off).
- **The browser's own UI stack: React + MUI 9, the project's shared theme.** Built the same way the existing lazy screens are (`scripts/h5-shell/theme.mjs` for palette/typography/shape/overrides and the dark theme; Ant Design icon paths from `scripts/h5-shell/Icons.jsx`, unchanged). **Reason:** the brief requires MD2 through the shared theme and the Ant icon set "as for the page"; a second, divergent tech stack would mean two sources of truth for the look, drifting the first time the theme changes. Bundled with `esbuild` the same way `build:markdown`/`build:notebook`/`build:mindmap` bundle a lazy screen (`scripts/build-browser-ui.js`, new, same shape), shipped inside the `.app` (there is no server to fetch it from).
- **The IPC surface between the chrome UI and the main process** (`apps/browser/main/ipc-surface.js`; `window.tagentBrowser.tabs` in the UI; item 1.4 builds the React UI on exactly this). Requests (all resolve; a tab id is unique in the whole browser, a tab keeps it when it moves, and a request can only name a tab of the window it comes from): `create(input?)`, `close(id)`, `activate(id)`, `navigate(id, input)`, `back(id)`, `forward(id)`, `reload(id)`, `list()` (resolves to `{ tabs, activeId, windowId }`) from item 1.1, and from item 1.2: `move(id, index)` (reorder inside the window; resolves to the new index or null), `detach(id, point?)` (a tab out to a new window at a screen point; resolves to the new window's id, or null, and a window's only tab stays), `moveToWindow(id, windowId, index?)` (true or false), `reopenClosed()` (the closed-tab stack; resolves to the new tab or null) and `windows()` (`[{ windowId, focused, tabCount }]`, for choosing a drop target). Events: `created { tab, index, moved? }`, `closed { id, moved? }` (`moved: true` on both sides of a move between windows: the tab was not closed), `activated`, `title`, `url`, `loading`, `favicon` from 1.1, and `moved { id, index }` (a reorder). Item 2.2 adds the event `agent { id, agent }` (an agent session is working in the tab; the strip draws a dot). The drag itself is the UI's job: it decides the drop and calls `move`, `detach` or `moveToWindow`. **Extension support (item E.1)** adds a second request group `window.tagentBrowser.extensions` (names in `EXTENSION_CHANNELS` of `ipc-surface.js`, all answered only for the main frame of a UI window or of the Extensions page, never for a tab, an extension page or a popup): `state()` (`{ supportEnabled, settingEnabled, restartNeeded, extensions: [{ key, id, name, version, source, enabled, loaded, error }] }`), `setSupport(enabled)`, `loadUnpacked()` and `installFile()` (the folder or file is chosen in a dialog of the main process, so no request carries a path), `setEnabled(key, enabled)`, `remove(key)`, `actions()` (the toolbar buttons of the window's active tab: `[{ id, title, icon, badge, badgeColor }]`), `actionClick(extensionId, anchor)` (opens the popup or sends `onClicked`) and `openManager()`; and the events `actions` and `changed` (`EXTENSION_EVENT_CHANNEL`).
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
plain-HTML UI (`apps/browser/ui-spike/index.html`, since item 1.4 the React UI of `apps/browser/ui/`), tabs as
stacked `WebContentsView`s (only the active one visible, sized to the area below the UI strip and
resized live), `setWindowOpenHandler` denying a plain link or a `window.open(url)` call with no
`features` by relaying it to the UI as a new tab, and allowing a real popup (`features` set) as its
own small window; back/forward/reload, navigate and tab switching, all driven by the IPC surface
below. Every tab is `sandbox: true, contextIsolation: true, nodeIntegration: false,
nodeIntegrationInSubFrames: false, webviewTag: false` and gets no preload; the UI window is
sandboxed and isolated too, with a strict preload exposing only `window.tagentBrowser.tabs`; every
permission request is denied for now (since then: [browser-app-sites.md](browser-app-sites.md)); the profile is a persistent session partition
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
| T-Agent Browser | About, Settings... (Cmd+,, the Settings page), Make T-Agent Browser the Default Browser... (item 1.6), Services, Hide, Hide Others, Show All, Quit |
| File | New Tab (Cmd+T), New Window (Cmd+N), Reopen Closed Tab (Cmd+Shift+T), Open Location (Cmd+L), Close Tab (Cmd+W), Close Window (Cmd+Shift+W), Print (Cmd+P) |
| Edit | Undo, Redo, Cut, Copy, Paste, Paste and Match Style, Delete, Select All (roles); Find (Cmd+F), Find Next (Cmd+G), Find Previous (Cmd+Shift+G); Speech (roles). macOS adds Start Dictation and Emoji & Symbols itself |
| View | Reload (Cmd+R), Force Reload (Cmd+Shift+R), Stop (Cmd+.), Actual Size (Cmd+0), Zoom In (Cmd+= and Cmd+Plus), Zoom Out (Cmd+-), Enter Full Screen (Ctrl+Cmd+F, role `togglefullscreen`), Developer Tools (Alt+Cmd+I, the page's, detached) |
| History | Back (Cmd+[), Forward (Cmd+]), Home (Cmd+Shift+H, the New Tab page), Show Full History (Cmd+Y) |
| Bookmarks | Bookmark This Page (Cmd+D), Bookmark Manager (Alt+Cmd+B), Show Bookmarks Bar (Cmd+Shift+B) (item 1.5, [browser-app-data.md](browser-app-data.md)) |
| Window | Minimize, Zoom, Select Next Tab (Ctrl+Tab, Alt+Cmd+Right), Select Previous Tab (Ctrl+Shift+Tab, Alt+Cmd+Left), Cmd+1..8 the first eight tabs, Cmd+9 the last tab, Downloads (Cmd+Shift+J), Extensions, Bring All to Front |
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
`page.on(...)` (`PAGE_CHANNELS`, `COMMANDS` in `ipc-surface.js`). The find bar (first in `ui-spike/index.html`, now `FindBar` in `ui/Toolbar.jsx`) is deliberately
minimal and sits in the toolbar (the tab views cover everything below it); item 1.4 draws the real one. Escape closes
it, clears the highlights and gives the keyboard back to the tab.

Checked headless (`test/browser-app-electron.test.js`, items triggered by id): the top-level menus, New Tab, Next Tab,
Close Tab, zoom steps and the file, the remembered level after a restart, Find counts and Escape. Not checked without a
display: that a real key press reaches each accelerator, the look of the menu, the full-screen animation, Print's dialog.

## Tab and window model status (item 1.2, 2026-12-19)

Built and tested: more than one window (`apps/browser/main/window.js` is now the window manager; `tabs.js` still holds the tabs of one window), tab ids unique in the whole browser, reordering inside a window, moving a tab to a new window and to another open window (the same `WebContentsView` is taken out of one window and added to the other: the page keeps running with its history and the tab keeps its id), the closed-tab stack, and the session file.

- **Closed-tab stack.** The last 25 closed tabs (blank tabs and addresses a tab must not load are not kept), kept in memory only. A tab the person closes is pushed with its window and place; when a whole window closes, its tabs are pushed from the last to the first, so reopening brings the first tab back first. A reopened tab goes to its old window at its old place when that window is still open, else to the end of the window in front (the newest window when none has focus), else into a new window. Cmd+Shift+T is the File menu's Reopen Closed Tab (`menu.js`, item 1.3), which calls `reopenClosed()` of the window manager.
- **Session restore.** The file is `session.json` in the app's own `userData` folder (never in the engine's data home), mode 0600. Format, version 1: `{ "version": 1, "savedAt": "<ISO time>", "focusedIndex": n, "windows": [ { "bounds": { "x", "y", "width", "height" } | null, "activeIndex": n, "tabs": [ { "url", "title" } ] } ] }`; windows in the order they were opened, only `http`, `https` and `about:blank` addresses, at most 64 windows and 500 tabs per window. The write is crash-safe: the new content goes to `session.json.tmp`, is flushed to the disk, the old file is renamed to `session.json.bak`, then the temporary file is renamed into place; reading tries the file, then the `.bak`, and a damaged or missing file means a normal first window (a bad tab entry or position is dropped, the rest is kept). It is written 400 ms after the last change (windows, tabs, active tab, address, title, window position or size), synchronously as the app quits, and never after that; a state with no window is never written, so the last real session stays when the last window was closed. At start the windows come back with their position (when it still lands on a display), their tabs and their active tab; only the active page loads, the other tabs show their saved title and load when first shown. The start page of `TAGENT_BROWSER_START_URL` (later: a link from another program) joins the front restored window as one more tab.
- **The plain-HTML UI** (replaced in item 1.4) only followed the `moved` event; the drag is now done by `ui/TabStrip.jsx`. Tests call `move`, `detach` and `moveToWindow` directly.
- **Not checked** (needs a person at the machine): a real drag with the mouse, the position of a window placed at a screen point on a second display, the visible look of the window cascade, and the accelerator in a window that has focus (the test clicks the menu item, it does not press the keys).

## Chrome UI status (item 1.4, 2026-12-21)

Built: the browser's own page is now React + MUI 9 in the project's shared dark theme (`PageTheme` and `scripts/h5-shell/theme.mjs`, icons from `scripts/h5-shell/Icons.jsx`), in `apps/browser/ui/` (`App.jsx`, `TabStrip.jsx`, `Toolbar.jsx`, `BookmarksBar.jsx`, `entry.jsx`, and `model.mjs` for the pure logic). `scripts/build-browser-ui.js` (`npm run build:browser-ui`; `--check` fails when stale) bundles it with esbuild into `apps/browser/ui/dist/` (`ui.js`, `i18n.js` = `local-keys.js` + `i18n.js` + `i18n-zh-ui.js` written with `\u` escapes, `index.html`); the output is committed, as the page bundles are, so the app runs with no build step. `main/window.js` loads `ui/dist/index.html`; `ui-spike/index.html` is gone, `ui-spike/extensions.html` (the Extensions page of item E.1) stays.

- **Layout (8px grid, MD2 dark).** Tab strip 40px, toolbar 40px (the same 80px `TOP_INSET` as before), bookmarks bar 32px when shown (inset 112). The tab strip is the `background.default`; the active tab and the toolbar are the 4dp surface; the address field is a 32px outlined pill. Native `title` attributes carry the tooltips, because a MUI tooltip or popover cannot leave the UI strip (the tab views cover everything below it); a popover that must overlap the page (the lock's permissions, suggestions, the extension pin menu) needs a larger UI area or its own small window, and is left to the items that need it.
- **Tabs.** (The strip is also the title bar: "Title bar" below.) Favicon (a spinner while loading, else a letter), title, close button (always on the active tab, on hover for the others once there are eight or more), middle click closes, `+` opens a tab. Drag to reorder uses HTML5 drag and drop: the drop calls `move(id, index)` (`dropIndex` in `model.mjs`); a drop that no element accepts, away from the strip, calls `detach(id, point)` (`shouldDetach`). Dropping a tab on another window's strip is not done ("Menus, pinned tabs, sound and many tabs"); `moveToWindow` stays in the contract.
- **Address field.** Shows the tab's address (empty for a blank page), takes the keyboard on a blank tab and on Cmd+L, Enter calls `navigate` (the main process decides URL or search), Escape restores the address. The lock slot follows the scheme only (`lockState`): https a padlock, http the warning icon "Not secure", `about:` / `tagent-browser:` / `chrome-extension:` / `file:` an information icon. Not done: the certificate state in this slot (the tab model has `certificateError`) and the permissions popover ([browser-app-sites.md](browser-app-sites.md) has the site settings page).
- **Toolbar.** Back, Forward, Reload (Stop while the tab loads), a thin progress line under the toolbar while loading, the zoom indicator (a chip with the level, shown only when it is not 100 %; pressing it is Actual Size), a bookmark star (item 1.5: filled when the page is bookmarked, see [browser-app-data.md](browser-app-data.md)), the find bar (`#find`, in the toolbar for the same reason as before) and one button per extension action with its badge (`#actions`).
- **Bookmarks bar (Cmd+Shift+B).** The menu's new Bookmarks > Show Bookmarks Bar item calls `toggleBookmarksBar` of the window manager, which flips one profile-wide flag (item 1.5 keeps it in `browser-settings.json`), moves every window's tab area (`tabs.setTopInset`) and tells each UI. The bar shows the hint "Bookmarks you add are shown here". If the preload ever offers `window.tagentBrowser.bookmarks.list()` (resolving to `[{ id, title, url }]`; the name is provisional and item 1.5 decides it), the entries are drawn and open in the tab in front.
- **IPC changes (all documented in `ipc-surface.js`, repeated in `preload.js`, checked by `test/browser-app-tab-model.test.js`).** Requests: `tabs:stop` (`tabs.stop(id)`), `page:zoom` (`page.zoom()`, the active tab's level in percent), `page:reset-zoom` (`page.resetZoom()`), `chrome:state` (`chrome.state()`, `{ bookmarksBar }`). Commands to the UI (`page.on`): `zoom { percent }` (after a zoom menu action and after a navigation of the active tab) and `bookmarksBar { visible }`. The menu has the new action `toggleBookmarksBar`.
- **Event subscriptions of the preload.** `preload.js` keeps one `ipcRenderer` listener per event channel (`tabs:event`, `page:command`, `data:event`, `extensions:event`, `gate:event`) and fans out to the subscribers itself (`channelHub`): an EventEmitter warns of a leak at the eleventh listener, and the UI alone follows eleven tab events. The listener is added with the first subscriber and removed with the last; every `on` returns the function that ends its subscription, and a component calls it when it unmounts. A new event or channel goes through the hub, and `setMaxListeners` is not used. `test/browser-app-preload-listeners.test.js` counts the listeners; `test/browser-app-electron.test.js` checks that the real UI prints no warning. The other preloads have at most one subscriber per channel.
- **Language.** See "Language" below.
- **Tests.** `scripts/test-browser-ui-browser.cjs` (area `browser-app-ui`) drives the bundled UI in Chromium with a fake `window.tagentBrowser`: freshness of `dist/`, tabs (select, close, middle click, new, reorder by drag, moved), the address field, the locks, Back/Forward/Reload/Stop, Cmd+Left, zoom, the bookmarks bar, find, the extension button and badge, Chinese texts, the 40px bands. `test/browser-app-ui.test.js` covers `model.mjs`. `test/browser-app-electron.test.js` now finds the UI window by `ui/dist/index.html` (not run here: no Electron binary on this machine).
- **Not done / not checked.** The real Electron window (a person at the machine: the look inside the macOS window, a real drag between windows, Cmd+Shift+B), the lock's popover, the React Extensions page, private windows.

## Menus, pinned tabs, sound and many tabs (2026-12-23)

All menus are native (`Menu.popup`), because an HTML menu cannot be drawn over a web view. Each kind has a pure function that returns the template from the event's parameters (`pageMenuTemplate` in `main/context-menu.js`, `tabMenuTemplate` and `tabListTemplate` in `main/tab-menus.js`, the bookmark templates in `main/bookmark-menus.js`); `main/popup-menu.js` translates the labels through the window's own UI page (`I18n`, so the language is the UI's), builds and shows the menu. A tab's or a bookmark's title is the person's text and is never translated. In a test run (`TAGENT_BROWSER_HEADLESS=1`) no menu pops up: the built menu is kept in `globalThis.__taMenus` for the test.

| Menu | Shown on | Items |
| --- | --- | --- |
| Page: a link | a right click on a link | Open Link in New Tab (background, beside the tab), Open Link in New Window, Copy Link Address, Save Link As... (only Copy for an address a tab may not load, such as `mailto:`) |
| Page: an image, video or audio | a right click on one | Open ... in New Tab, Save ... As..., Copy Image (images), Copy ... Address; Loop and Show Controls for media when Electron's `mediaFlags` allow them |
| Page: selected text | a selection | Copy, Search {engine} for "..." (the chosen search engine, a new tab; the text is cut at 30 characters in the label), Look Up "..." (macOS) |
| Page: an editable field | a field | spelling suggestions and Add to Dictionary for a misspelled word, Undo, Redo, Cut, Copy, Paste, Paste and Match Style, Select All (enabled by `editFlags`), then the search items for a selection |
| Page: nothing else under the pointer | the page | Back, Forward, Reload, Save Page As... (HTML, complete), Print..., View Page Source |
| Every page menu | | Inspect, last (the developer tools at that element) |
| The browser's own pages | a field of a `tagent-browser://` page | the editing group and Inspect (the menu bar opens the tools there too); nothing elsewhere |
| Tab | a right click on a tab | New Tab to the Right, Reload, Duplicate, Pin / Unpin, Mute Tab / Unmute Tab, Move Tab to New Window, Close, Close Other Tabs, Close Tabs to the Right, Reopen Closed Tab |
| Tab list | the arrow button that appears when the tabs scroll | every tab of the window, the one in front checked, with "(muted)", "(playing sound)", "(agent session)" |
| Menu bar | | File: Save Page As... (Cmd+S); View: View Source (Cmd+Alt+U); Window: Duplicate Tab, Pin or Unpin Tab, Mute or Unmute Tab; History: Recently Closed (the last 10; choosing one reopens it) beside Reopen Closed Tab |

- **Agent sessions.** A tab an agent session holds (`bridge-host.js` `holds`: the gate covers it, or the agent's own input is arriving) has no page menu, so an agent's right click through the bridge never pops a menu on the person's screen; its tab menu offers only New Tab to the Right and Reopen Closed Tab, and the menu bar items above do nothing for it. After Take over (or while recording) the menus are back. No bridge command was added.
- **Save As.** The person picks the file in a dialog first; the download then goes through the existing downloads list (`chosenPaths` in `main/downloads.js`). The default name is taken from the address.
- **View Page Source.** `view-source:` of an `http(s)` page only, opened only by this item and the menu bar (`create({ viewSource: true })`). `tabMayLoad`, the address field, pages and the bridge refuse it as before. Such a tab is not saved in the session.
- **Pinned tabs** stay first, icon only (favicon, else the first letter), with no close button. A pinned tab is reordered only among the pinned ones (`TabList.clampPlace`), Close Other Tabs and Close Tabs to the Right keep them, Cmd+W and a middle click close them as in Chrome, and the session file and the closed-tab stack keep the pin.
- **Duplicate** copies the back and forward list (`navigationHistory.getAllEntries` / `restore`); a tab that is not loaded yet, or has an entry a tab may not load, is copied by its address only. A copy of a pinned tab is pinned.
- **Sound.** A tab that plays sound has a speaker icon, a muted tab a crossed one (`audio-state-changed`, `setAudioMuted`); a click on it mutes or unmutes that tab (per tab, not per site; not kept across a restart).
- **Many tabs.** Unpinned tabs shrink to 40px (the active one to 96px) and then scroll sideways with the wheel or trackpad; the active tab is brought into view; the list button appears while they scroll.
- **Not built.** Menu items of extensions (their place is `extensionItems` in `context-menu.js`), a menu in popup windows, muting a whole site, and dragging a tab onto another window's strip (the empty strip of the other window is a window drag region, which gets no drag events, and a drag between windows cannot be tested here; Move Tab to New Window covers leaving).

## Language

The Settings page's Language (`language`: System, English, Chinese). System follows `app.getLocale()`: Chinese for `zh*`. `main/i18n.js` holds the language of the run; `t(text)` translates what the main process shows (menu bar, native menus, dialogs, notifications) with the dictionary the pages load (`ui/dist/i18n.js`, read in a bare `vm` context), and `onLanguageChange(listener)` rebuilds the menu bar. Every preload of our pages (UI, internal pages, gate overlay, confirmation window) asks `i18n:language` and stores it as `ta-lang` before the page's scripts run; a change reloads those pages, so it needs no restart. The pairing window stays English.

## Trackpad

- **Pinch zoom**: `setVisualZoomLevelLimits(1, 3)` on every page of the profile (`gestures.js`, after each load).
- **Two-finger swipe** for Back and Forward: Electron 45 has no event for it on macOS (`BrowserWindow`'s `swipe` is the three-finger setting only), so `swipe-preload.js`, a session preload in the isolated world, watches trusted `wheel` events of the top document. A run of events (ended by 150 ms of quiet) is a swipe when it is mostly sideways, at its start nothing under the pointer can scroll that way, the page did not `preventDefault` it, and it reaches 220 px; reversing before the end cancels it. A round arrow at the window's edge follows (`transform` and `opacity`). The main process navigates only for the tab in front, never one an agent session works in, and only while macOS's "Swipe between pages" is on. Limits: no swipe with the pointer over a frame; the end of the gesture is judged by quiet, so momentum delays it a little.

## Keyboard, windows and the toolbar

- Cmd+L and Cmd+F give the UI page the keyboard before they send their command (`windowFacade.send`), and a new empty tab leaves it there.
- Shift+click on a link (a `new-window` disposition without features) opens a browser window (`windowOpenDecision` answers `window`).
- Home (Cmd+Shift+H) loads the New Tab page.
- The toolbar's suggestions, completion, menus, lock and download button: "The chrome UI parts" and "Downloads" in browser-app-data.md.

## Title bar

The main windows on macOS have no title bar, as Chrome's: the tab strip is the top of the window and the traffic lights sit at its left end (`main/title-bar.js`: `titleBarStyle: 'hidden'`, `trafficLightPosition` centred in the 40px strip). Other platforms keep their frame, and popups, the extensions manager and the pairing window keep their title bar. The window still has its `title` (Window menu, Mission Control).

- **Room for the lights.** The strip has 80px of left padding. In full screen macOS hides the lights and the padding is the normal 8px: the UI asks `chrome.state()` (`windowButtons`) and hears the page command `windowButtons { visible }` on `enter-full-screen` / `leave-full-screen`. The strip's height and `TOP_INSET` are unchanged.
- **Drag region.** The empty strip is `-webkit-app-region: drag` (a double click does what the macOS setting says); tabs and the New tab button are `no-drag`. At least 40px stays empty at the right end: tabs shrink, and from 12 tabs on the inactive ones give up most of their padding and then scroll ("Menus, pinned tabs, sound and many tabs").
- **Dragging a tab.** A drag region gets no DOM drag events, so the whole strip is `no-drag` while one of its tabs is dragged. A drop on the empty strip moves the tab to the end, a drop left of the first tab to the start; neither detaches it.

## Data, internal pages and the star (item 1.5, 2026-12-21)

Built: bookmarks, history (SQLite), downloads, the `tagent-browser://downloads | history | bookmarks` pages, the star, the bookmarks bar from the store and the address suggestions; all in [browser-app-data.md](browser-app-data.md). What changed in the shell:

- **IPC.** `ipc-surface.js` gained `DATA_CHANNELS` (bookmarks, history and downloads requests), `DATA_EVENT_CHANNEL` / `DATA_EVENTS` and, in `CHROME_CHANNELS`, `overlay` and `suggest`. `preload.js` exposes the groups `bookmarks`, `history`, `downloads`, `data` and `chrome.setOverlay` / `chrome.suggest` (the provisional `bookmarks.list()` of item 1.4 is replaced by `bookmarks.bar()`). The pages of the browser get the data groups from their own `internal-preload.js`.
- **Process model.** A tab still has no preload of its own, but the profile's session now registers `internal-preload.js`, which is silent unless the top frame is on `tagent-browser:`. Tabs may load `tagent-browser://` pages (`tabMayLoad`); a web page cannot navigate to one. `chrome:overlay` hides the active tab's page while the suggestions are open (`tabs.setCovered`).
- **Window manager.** `window.js` has `setBookmarksBar` and `onBookmarksBarChange` (the data host persists the flag); the hooks in `index.js` are `registerInternalScheme()` at load, `createDataHost(...)` and `...data.menuHandlers` in the dispatcher.
- **Settings file.** `browser-settings.json` also holds `bookmarksBar` and `search` ("Search engine" in browser-app-data.md).
