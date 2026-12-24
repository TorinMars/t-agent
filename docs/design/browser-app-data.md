# T-Agent Browser: downloads, history and bookmarks

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Item 1.5 of the phase plan (built 2026-12-21). Overview, decisions and the plan: [browser-app.md](browser-app.md); the process model, the IPC surface of the tabs, the menu and the chrome UI: [browser-app-shell.md](browser-app-shell.md). Code: `apps/browser/main/` (`bookmarks.js`, `import-chrome.js`, `bookmark-sync.js`, `history.js`, `downloads.js`, `suggest.js`, `internal-pages.js`, `internal-preload.js`, `data-host.js`) and `apps/browser/ui/` (`internal-entry.jsx`, `InternalApp.jsx`, `PageShell.jsx`, `Downloads.jsx`, `History.jsx`, `Bookmarks.jsx`, `internal-model.mjs`, and the star, suggestions and bar in `Toolbar.jsx` / `BookmarksBar.jsx`).

All data lives in the app's own `userData` folder (`~/Library/Application Support/T-Agent Browser`), never in the engine's folders, and none of it leaves the computer (history and suggestions included: the typed text goes to two local stores only).

## Files

| File | What | Written |
| --- | --- | --- |
| `bookmarks.json` | `{ version: 1, records: [...] }` | atomically (temporary file, rename), mode 600, after every change |
| `history.sqlite` | SQLite, tables `urls` and `visits` | by SQLite (WAL) |
| `downloads.json` | `{ version: 1, entries: [...] }`, newest first | atomically, when a download starts, changes state or ends (progress is not written) |
| `browser-settings.json` | gained `bookmarksBar: boolean` and `search: { engine, customUrl }` | when Cmd+Shift+B is pressed or the search engine is chosen |

## Bookmarks

`createBookmarkStore` (pure, injected `fs`). The two top folders `bar` ("Bookmarks bar") and `other` ("Other bookmarks") are fixed and not stored. Everything else is one **record**: `{ id, kind: 'bookmark' | 'folder', parentId, position, title, url?, addedAt, updatedAt, deleted? }`.

What the merge between engines uses ("Bookmark sync" below):

- A stable id per record (`bk_<uuid>`, made where the record is created), `addedAt` and `updatedAt` in milliseconds (an update always moves `updatedAt` forward, even within one millisecond).
- `position` is a number among the siblings; a record placed between two others takes the number in the middle, so a move changes one record only.
- A deletion keeps the record with `deleted: true` and a newer `updatedAt` (a tombstone, dropped after 180 days when the file is read). A folder deletion tombstones everything in it; `restore(ids)` undoes it (a record whose folder is gone goes to "Other bookmarks").
- `merge(remoteRecords)` applies "the newer `updatedAt` wins per record; a tie goes to the larger JSON text", which gives the same result on every engine in any order of merges (tested both ways); `exportRecords()` gives the records. A record whose folder is gone for good goes to "Other bookmarks". Two folders moved into each other on two engines would make a circle: the one with the smallest id goes to "Other bookmarks".
- Only web addresses and the browser's own pages can be bookmarked (`bookmarkableUrl`: no `javascript:`, `data:`, `file:`, `about:blank`).
- `toggle({ url, title })` is the star: it removes the bookmark of that address, or adds one to the bookmarks bar. Cmd+D (Bookmarks > Bookmark This Page) only adds (Chrome's bubble edits; there is no bubble here).
- Limits: 50,000 records, 512-character titles, 8,192-character addresses.

## Import from Chrome

Item E.2 (`import-chrome.js`, `ui/ImportChrome.jsx`): the page `tagent-browser://import`, opened by "Import from Chrome..." in the app menu and by the button in the bookmark manager.

- **Profiles** come from `info_cache` of Chrome's `Local State` (`~/Library/Application Support/Google/Chrome`); only those with a `Bookmarks` or `History` file are offered. The page sends a profile's folder name, checked against that list; it never sends a path.
- **Files are copied** into a temporary folder, read there and removed (Chrome holds a lock on the live files).
- **Bookmarks** (`bookmarks.importTree`): Chrome's bar goes into our bar, "Other bookmarks" into ours, "Mobile bookmarks" becomes a folder of "Other bookmarks". A folder with the same name in the same place is reused; the same address in the same folder is skipped. An imported record's id comes from its place and address (or name), so two engines that import the same profile hold one copy after the sync. The file is written once.
- **History** (`history.importVisits`): the newest 100,000 visits of `http(s)` addresses, without visits inside frames; a visit already there (same address and time) is skipped. History is not synced.
- **Result**: counts of bookmarks and folders added, duplicates, addresses that cannot be bookmarked, visits added; one part that cannot be read is reported and the other still imported.
- **Passwords are not imported** (the owner's decision, 2026-12-22): neither `Login Data` nor the Keychain is read. The page says to export them from Chrome as CSV (chrome://password-manager/settings, Export), import the file into Bitwarden and delete it.
- A test run of the app (`TAGENT_BROWSER_USER_DATA`) reads only the folder `TAGENT_BROWSER_CHROME_DIR` names, never the person's Chrome.

## Bookmark sync

The app syncs with the engine of its own computer, and settings sync carries the set to the other engines.

- **App and engine** (`bookmark-sync.js`, started by `bridge-host.js`; off when the bridge is off): `POST /api/browser-ext/bookmarks` with the pairing token of item 2.2 (`Authorization: Bearer`, kind `app`, this machine only, no web Origin; mounted before the session gates like pairing). A plain request and not a socket message, because a socket request is limited to 64 KB. The app sends every record, deletions included; the engine merges and answers `{ records, skipped }`, which the app merges. It runs 3 seconds after a change, when the bridge connects, and every 2 minutes (that is how a change from another engine arrives). An app that is not paired, or an older engine, is left alone.
- **Engine** (`services/browser-bookmarks.js`): the `system_state` row `browser_bookmarks_v1`; settings sync group `browser-bookmarks` (shared, not core, merged per record, `aheadOfSync` sends the union back). The merge rule is the app's own (`cleanRecord`, `newerRecord` of `bookmarks.js`, loaded from the copy in `lib/browser-app-contract/`).
- **Size limit.** The app can grow the engine's set to 2 MB (about 7,000 bookmarks), so that it fits a settings sync envelope. New records over that stay on that computer only (`skipped`, a line in the app's log; the page does not show it). Changes and deletions of records already held always go through.

## History

`createHistory` on `node:sqlite` (`DatabaseSync`).

**The SQLite choice.** `node:sqlite` is built into Node 22.5+ and into Electron 45's Node 24 (checked in the real app, and the tests run it in plain Node 24, as the CI does). It needs no install and no native add-on, so there is no `electron-rebuild` step: `better-sqlite3`, which the T-Agent server uses, is compiled against Node's ABI and would have to be rebuilt for each Electron version (and for the packaged app in item 1.7). The cost: the module is marked experimental in Node 24 (an `ExperimentalWarning` once at the first open; the API used here, `exec`, `prepare`, `run`, `get`, `all`, is the stable part). If a later Electron drops it, only `openDatabase` in `history.js` changes.

Tables: `urls(id, url unique, title, visit_count, last_visit)` and `visits(id, url_id, visit_time)`, with indexes on the visit time, the url and the last visit. A visit is added for every top-level navigation of a tab of the profile that ends on an `http(s)` address (`did-navigate` and, for a single-page app, `did-navigate-in-page` of the main frame; the same address within 3 seconds counts once). The title arrives later (`page-title-updated`) and is stored on the address. The browser's own pages, `about:blank`, `file:` and extension pages are not history. A history that cannot be opened (damaged file, no disk) turns itself off: every method answers empty and nothing throws.

- `query({ text, limit, before })`: visits, newest first, `text` filters on address and title (every word, `%` and `_` literal), paged by the id of the last visit (`more` says there is another page).
- `suggest(text)`: addresses ranked by visits, then recency.
- `removeVisit(id)`, `removeUrl(url)` and `clear('hour' | 'day' | 'week' | 'month' | 'all' | { from, to })`; afterwards addresses without visits go and the counters follow the rest.
- Private windows (not built) must not call `addVisit`.

## Downloads

`createDownloadList` (the persistent list) and `watchDownloads` (the wiring of `session.on('will-download')`, all of Electron injected).

- A download is saved into the folder of the Settings page (`downloads.folder`; empty, or a folder that is gone, means `app.getPath('downloads')`) with a safe name (`safeName`: no folders, control characters or leading dots) that never replaces a file (`name (1).ext`). With "Ask where to save each file" (`downloads.askEachTime`) the native save dialog chooses instead (a headless test run uses `dialog.showSaveDialogSync`, which tests replace).
- **Agent sessions** never get a dialog and always save into the Downloads folder: `bridge.isAgentDownload` (the tab is held by a session, or the bridge's download list would attribute it to one). The bridge's own `will-download` listener is unchanged.
- Entry: `{ id, url, filename, path, mime, totalBytes, receivedBytes, state, startTime, endTime }`, state `progressing | paused | completed | cancelled | interrupted`. A download that was running when the app quit comes back `interrupted` (marked `restarted`: the page says it cannot be resumed; Retry starts a new download of the address). The list is cut at 1,000 entries (the oldest finished go first). The page also gets `missing` for a finished download whose file is gone.
- Pause, resume, cancel act on the running `DownloadItem`; Retry is `session.downloadURL(url)`; "Show in Finder" is `shell.showItemInFolder`.
- **Open** (`downloads:open`, `shell.openPath`) only for a finished file whose type does not run code: `main/download-types.js` lists the applications, installers, scripts, disk images, profiles, macro documents and archives that are only shown in the Finder; a file without an extension too. A tab an agent session holds may not ask.
- **The toolbar button** appears once something was downloaded in this run: a ring while one runs, a dot when one finished unseen. A click opens a native menu with the last five (a click opens a finished file, or shows it when its type is not opened) and "Show all downloads".
- A download that ends while no browser window has the focus, or another tab than the one that started it is in front, raises a Mac notification ("Download complete", the file name; a click shows the file) and bounces the Dock's download stack (`app.dock.downloadFinished`). Headless runs show no notification.
- Updates of a running download reach the pages at most every 250 ms (store) and the pages' events are joined within 120 ms.

## The browser's own pages

`tagent-browser://downloads`, `://history`, `://bookmarks`, `://import`, `://settings`, `://site-settings` (and `?folder=<id>` on bookmarks). One React bundle (`ui/dist/internal.js`, `internal.html`) in MD2 with the shared MUI theme; the host name picks the page. A 56 px app bar (title, a 40 px search pill, the page's buttons), a centred column of at most 960 px (the bookmark manager 1,200 px with a folder list on the left). Library icons, plus the self-drawn `starFilled`.

- **Serving.** `internal-pages.js`: the scheme is registered privileged (standard, secure) before the app is ready and served by `session.protocol.handle` on the profile's session from three files only (`/`, `/internal.js`, `/i18n.js`) for these host names; every other path or host is 404. The page's CSP is `default-src 'none'; script-src tagent-browser:; style-src 'unsafe-inline'; img-src data:`: it can fetch nothing and load no remote image (favicons are letters, not fetched).
- **Who may open them.** `tab-model.js`: `internalPageName`, `isInternalPage`, `tabMayLoad` (the address field, the menu and session restore may load them; the closed-tab stack and `session.json` keep them). A tab on a web page cannot navigate to one (a link, a redirect or a script: `guardNavigation` in `tabs.js` refuses unless the tab is on an internal page already), and `window.open` of one is denied.
- **The bridge.** The profile session gets one preload (`registerPreloadScript`, id `ta-internal-pages`, `internal-preload.js`) that does nothing unless `location.protocol === 'tagent-browser:'` and the frame is the top one; there it exposes `bookmarks`, `history`, `downloads`, `importChrome`, `settings` and `data.on` only. A web page gets no object at all (tested in the real app). This replaces the earlier rule "a tab has no preload": a tab still has none of its own; the session preload is silent off our scheme.
- **The requests.** The main process answers a data channel only for a UI window or for the main frame of a tab of the profile whose frame URL is an internal page (`fromInternalPage` in `data-host.js`); everything else throws "Not allowed". The two UI-only channels (`suggest:query`, `chrome:overlay`) refuse the internal pages.
- **Language.** The same `i18n.js` and Chinese dictionary as the chrome UI (`public/js/i18n-zh-ui.js`), by the Language setting ("Language" in browser-app-shell.md).
- **Downloads page.** Rows with name, status line (`12.5 KB of 50 KB (25%)`, `Paused, ...`, size, `Cancelled`, `Interrupted`, `File moved or deleted`), host, a progress bar while running, buttons per state (`actionsOf`: pause and cancel, resume and cancel, Show in Finder and Remove, Retry and Remove); a filter; "Clear finished".
- **History page.** Groups by local day ("Today - Monday, December 21, 2026", "Yesterday - ..."), time, letter, title (a link, opens in the same tab; a middle click opens a new one), host, a remove button; search (150 ms after typing); "Show more" (100 visits a page); "Clear browsing data" opens a dialog with the five ranges, the kinds to clear and a confirmation in the error colour (it cannot be undone; see [browser-app-sites.md](browser-app-sites.md)).
- **Bookmarks page.** The two top folders and their folders on the left, the selected folder's content on the right, a breadcrumb, search over every bookmark, "New bookmark" / "New folder", edit (name, address, folder: this is also how a record is moved), delete. A deletion runs at once and an Undo snackbar restores it (MD2's snackbar is used here: the project's own notice look belongs to the T-Agent page, not to this app).

## The chrome UI parts

- **The star** (`BookmarkStar` in `Toolbar.jsx`): disabled for a page that cannot be bookmarked, filled (`starFilled`, primary colour, `aria-pressed`) when the address is bookmarked; it asks `bookmarks.state(url)` on every address change and on the `bookmarks` data event, and toggles with `bookmarks.toggle(url, title)`.
- **The bookmarks bar** (`BookmarksBar.jsx`, `main/bookmark-menus.js`): `bookmarks.bar()`; a bookmark opens in the tab in front (Cmd+click or a middle click: a new background tab). A folder, and "Other bookmarks" at the right end, opens a native menu: "Open All (N)" (all bookmarks under it, background tabs, at most 100), its bookmarks (Cmd+click: background tab; a native menu reports no middle click) and sub-folders as sub-menus. Items that do not fit go behind a "»" button with the same kind of menu. A right click on an item or the bar gives Open in New Tab, Open in New Window, Open All, Edit... (the manager opens that record's dialog, `?folder=<id>&edit=<id>`), Delete, Add Page... and Add Folder... (the manager's dialog, `&add=bookmark|folder`), and Show Bookmarks Bar. Delete runs at once; the bar offers "Undo delete" for 8 seconds (`bookmarks.restore`). Drag and drop to arrange is not built. Shown or hidden with Cmd+Shift+B; the choice is `bookmarksBar` in `browser-settings.json` and applies at the next start too.
- **Address suggestions** (`Suggestions` in `Toolbar.jsx`, `suggest.js`): up to six rows from the bookmarks and the history that match what is typed (host start first, then address, then title; a bookmark before a history entry of the same rank; an address once), asked 60 ms after the last key. Arrow keys move through the rows and back to the typed text, Enter opens the highlighted row or the typed text, Escape closes the list first, a click on a row opens it. The rows come first from the computer; the search engine's follow (below).
  **Known limitation.** The tab views are native views stacked over the UI window, so a list cannot be drawn over a web page. While the list is open the main process hides the page in front (`chrome:overlay`, `tabs.setCovered`) and the list is drawn on the window beneath; the page comes back when the list closes. A separate overlay view is the real fix.

- **Inline completion** (`inlineCompletion` in `ui/model.mjs`): the first history or bookmark row whose host or address starts with the typed text completes the field, the rest selected. While only a host is typed, the completion is the host and Enter goes to its front page; with a path typed it is the row's address. `www.` and the scheme are left out unless typed. It happens only after text was typed at the end: Backspace removes it and it stays away until more is typed, and nothing is completed or asked while an input method composes.
- **Search engine suggestions** (`suggest.js`, `toolbar-host.js`): setting `searchSuggestions`, **on by default**; the Settings row says "What you type in the address bar is sent to the search engine to get suggestions." Up to four rows below the local ones, asked 200 ms after the last key with a 1.5 s limit, from `suggestqueries.google.com`, `api.bing.com/osjson.aspx`, `suggestion.baidu.com/su` or `duckduckgo.com/ac` (a custom engine has none). Sent: the trimmed text only, in a separate in-memory session (`tagent-suggest`, `credentials: 'omit'`): no cookies of the tabs, no added header. Never sent (`mayAskEngine`): more than 200 characters, anything with `://` or `@`, a scheme (`file:`, `about:`, `tagent-browser:`), a file path, a host with a path, `localhost`, an IP address or a private-network name. A private window, when there is one, must not ask. A headless test run asks only the address in `TAGENT_BROWSER_SUGGEST_URL`.
- **Right click in the field** (native menu): Cut, Copy, Paste, Paste and Go / Paste and Search, Select All.
- **Back and Forward**: a long press or a right click shows the tab's history as a native menu (`navigationHistory`).
- **The lock**: a click opens the site settings of the page when the app has them (`chrome.siteSettings`, browser-app-sites.md); a tab the model marks `certificateError` shows "Not secure".

## New Tab page

A new tab loads `tagent-browser://newtab` (`ui/NewTab.jsx`): a search field with the same suggestions and navigation, and up to eight most visited sites (one tile per host, the sum of its visits; `most-visited.js`; a letter, no favicon is fetched). A removed tile is kept in `newTab.hidden`. Nothing comes from the network. **The tab model says `about:blank` for it** (`pushNavigationState`, no title), so the address bar is empty and focused, and session restore, "Reopen Closed Tab", `openInternal` and the agents' `tabs.list` treat it as an empty tab, and agents cannot run anything on it (not an http page). A tab that asks for `about:blank` itself stays really blank. The page has its own preload group `newtab` (`state`, `remove`, `suggest`, `go`) and none of the data groups; the main process answers only that page's main frame, never for a tab an agent session holds.

## Settings

`tagent-browser://settings` (Cmd+,). One schema, `FIELDS` in `main/browser-settings.js` (default and validation per key), in `browser-settings.json`, local to this install. Switches and choices take effect at once. Requests from a tab an agent session holds are refused.

| Section | Setting | Key | Default |
| --- | --- | --- | --- |
| General | Language: System, English, Chinese | `language` | `system` |
| General | On startup: continue, or the New Tab page | `startup` | `continue` |
| General | Show the bookmarks bar (kept in step with Cmd+Shift+B) | `bookmarksBar` | off |
| General | Default browser: state and "Make default" | (macOS) | |
| Search engine | the engine, custom address | `search` | Google |
| Search engine | Show search suggestions | `searchSuggestions` | on |
| Downloads | Download folder (native dialog), "Use Downloads" | `downloads.folder` | empty |
| Downloads | Ask where to save each file | `downloads.askEachTime` | off |
| Appearance | Page zoom of sites without their own | `defaultZoom` | 100 |
| Privacy and sites | Site settings (when that page exists), Clear browsing data (`history/?clear=1`) | | |
| Extensions and connection | Extensions, T-Agent Connection | | |
| (not a row) | extension support; removed New Tab tiles | `extensions.enabled`, `newTab.hidden` | off, none |

## Search engine

`main/search-engines.js` (pure, also bundled into the Settings page) holds the engines, in this order: Google (default), Bing, Baidu, DuckDuckGo, and Custom. The words are put in with `encodeURIComponent` for every `%s` of the address. The one place that turns typed text into a search is `tabs.js` (`create` and `navigate`, through `normalizeInput`); it asks for the chosen address each time, so a change counts at once in every window. The engine's suggestions use the same choice.

- **Stored** in `browser-settings.json` as `search: { engine, customUrl }`; a file without it, or with an invalid value, gives Google. It is local to this install of the app and not synced, because the app works without an engine.
- **Custom address:** `http` or `https`, `%s` in the path, the query or the fragment (not in the site name), no user name or password, at most 2,000 characters. The form checks it and the main process checks it again; a refused address leaves the previous choice in effect. The saved address is kept while another engine is chosen.
- **Settings page** ("Settings" above, `ui/Settings.jsx`): its search section of radio rows that take effect at once; Custom shows the address field with a Save button (without a saved address the previous engine stays until Save).
- **Requests** (`SETTINGS_CHANNELS`: `settings:state`, `settings:set-search`; `window.tagentBrowser.settings.state()` / `.setSearch({ engine, customUrl? })`) are answered only for the main frame of a tab on the Settings page. A change sends the data event `settings`.

## Menu

History > Show Full History (Cmd+Y), Bookmarks > Bookmark This Page (Cmd+D, now real) and Bookmark Manager (Alt+Cmd+B), Window > Downloads (Cmd+Shift+J), "Import from Chrome..." and "Settings..." (Cmd+,) in the app menu. Each opens the page in a tab: the one that shows it already, else the blank tab in front, else a new tab (`openInternal`).

## IPC

All names are in `ipc-surface.js` (`DATA_CHANNELS`, `DATA_EVENT_CHANNEL`, `DATA_EVENTS`, `CHROME_CHANNELS.overlay` / `.suggest`), repeated in `preload.js` (UI windows: all of them) and `internal-preload.js` (the pages: the data groups only); `test/browser-app-data.test.js` checks both against the list. Groups on `window.tagentBrowser`:

- `bookmarks`: `tree()`, `bar()`, `state(url)`, `toggle(url, title)`, `add({ title, url, parentId?, index? })`, `addFolder({ title, parentId?, index? })`, `update(id, { title?, url? })`, `move(id, { parentId, index? })`, `remove(id)` (the deleted ids), `restore(ids)`, `search(text)`.
- `history`: `query({ text?, limit?, before? })`, `remove(visitId)`, `clear(range)`.
- `importChrome`: `profiles()`, `run({ profile, bookmarks, history })`.
- `downloads`: `list()`, `pause(id)`, `resume(id)`, `cancel(id)`, `retry(id)`, `show(id)`, `remove(id)`, `clearFinished()`.
- `data.on('downloads' | 'history' | 'bookmarks' | 'settings', callback)`: "ask again" events (payload `{}`).
- UI windows only: `chrome.setOverlay(open)`, `chrome.suggest(text)`.

Every handler checks its input and answers `false` / `null` / `[]` on bad input (tested with hostile arguments on every channel).

## Tests

`test/browser-app-import-chrome.test.js` (the import from fixture files, the sync between two engines, the app's route), `test/browser-app-data.test.js` (stores, merge, queries, downloads with a fake item, suggestions, the request layer, the page handler, menu, settings, the IPC lists), `test/browser-app-ui.test.js` (the model functions), `scripts/test-browser-ui-browser.cjs` (star, suggestions, bar: fake IPC), `scripts/test-browser-pages-browser.cjs` (the three pages in Chromium with a fake IPC, Chinese texts; `BROWSER_PAGES_SHOT=<dir>` saves screenshots), `test/browser-app-electron.test.js` (the real app: history recording, the star and the bar flag, the pages in a tab with their bridge and without one on a web page, a real download into a scratch folder, a restart).

## Not done

Drag and drop in the bookmark manager (order is changed by editing the folder, new records go last, the store supports `index`); a real overlay for the suggestions; resuming a download across a restart; favicons on the New Tab tiles; a message in the app when bookmarks do not fit the sync; an import from a real Chrome profile has not been tried by a person; private windows; a bookmark bubble on Cmd+D; History menu entries for recently visited pages (the closed tabs are listed) and "Bookmark All Tabs"; drag and drop on the bookmarks bar; the look inside the real macOS window has not been checked by a person.
