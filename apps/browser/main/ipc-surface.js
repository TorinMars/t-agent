'use strict';
// The IPC surface between the browser's own UI and the main process: the only things the UI can ask for and hear about.
// preload.js (a sandboxed preload cannot require this file) repeats these names, and test/browser-app-tab-model.test.js checks that both lists match.
// The React UI of item 1.4 is built on exactly this surface: window.tagentBrowser.tabs in the UI, "Process model" in docs/design/browser-app-shell.md.

// Requests, answered through ipcRenderer.invoke / ipcMain.handle. The first argument of each is described next to it.
const CHANNELS = Object.freeze({
  create: 'tabs:create',      // (input?: string)         opens a tab and activates it; resolves to the new tab's snapshot
  close: 'tabs:close',        // (id)
  activate: 'tabs:activate',  // (id)
  navigate: 'tabs:navigate',  // (id, input: string)      the address field's text: a URL, a host or a search
  back: 'tabs:back',          // (id)
  forward: 'tabs:forward',    // (id)
  reload: 'tabs:reload',      // (id)
  stop: 'tabs:stop',          // (id)                     item 1.4: stops loading the tab's page
  list: 'tabs:list',          // ()                       resolves to { tabs: [...], activeId, windowId }
  // Item 1.2. Tab ids are unique in the whole browser (a tab keeps its id when it moves to another window); a request names a tab of the
  // window it comes from.
  move: 'tabs:move',                    // (id, index)              reorders inside the window; resolves to the new index, or null
  detach: 'tabs:detach',                // (id, point?: { x, y })   moves the tab into a new window (at that screen point); resolves to the new window's id, or null (a window's only tab stays)
  moveToWindow: 'tabs:move-to-window',  // (id, windowId, index?)   moves the tab into another open window; resolves to true or false
  reopenClosed: 'tabs:reopen-closed',   // ()                       the closed-tab stack's newest entry; resolves to the new tab's snapshot, or null
  windows: 'tabs:windows',              // ()                       resolves to [{ windowId, focused, tabCount }] of every open window
});

// Tab flags and the native menus of the UI windows (tab-menus.js, bookmark-menus.js). A UI window only; a menu is built by the main process.
const MENU_CHANNELS = Object.freeze({
  setMuted: 'menu:set-muted',           // (id, muted: boolean)        the sound icon of a tab
  tab: 'menu:tab',                      // (id)                        the right click menu of a tab
  tabList: 'menu:tab-list',             // ()                          every tab of the window, to jump to one
  bookmarkFolder: 'menu:bookmark-folder', // (folderId, point?)        a folder of the bookmarks bar
  bookmarkOverflow: 'menu:bookmark-overflow', // (ids, point?)         the items of the bar that do not fit
  bookmarkItem: 'menu:bookmark-item',   // (id | null, point?)         the right click menu of an item (null: of the bar)
});

// What the main process tells the UI, one channel carrying { name, payload }.
const EVENT_CHANNEL = 'tabs:event';
const EVENTS = Object.freeze({
  created: 'created',      // { tab, index, moved? }   moved: true when the tab came from another window (it keeps its id)
  closed: 'closed',        // { id, moved? }           moved: true when the tab left for another window (it is not closed)
  activated: 'activated',  // { id }
  title: 'title',          // { id, title }
  url: 'url',              // { id, url, canGoBack, canGoForward }
  loading: 'loading',      // { id, loading }
  favicon: 'favicon',      // { id, favicon }   a URL, or null
  moved: 'moved',          // { id, index }     the tab was reordered inside this window (also sent to the UI that did it)
  flags: 'flags',          // { id, pinned, muted, audible }   a tab was pinned or unpinned, muted, or began or stopped playing sound
  agent: 'agent',          // { id, agent }     item 2.2: an agent session is working in the tab (true) or has stopped (false); the strip marks the tab
  security: 'security',    // { id, certificateError }  the page is shown despite a certificate problem, or its warning is shown ("Not secure")
});

// Page tools (item 1.3): the find bar's requests, and what the menu tells the UI to do (focus the address field, show the find bar, the matches).
const PAGE_CHANNELS = Object.freeze({
  find: 'page:find',          // (text: string, { forward?: boolean, findNext?: boolean })  searches the active tab
  stopFind: 'page:stopFind',  // ()                                                        clears the highlights, the tab takes the keyboard
  zoom: 'page:zoom',          // ()  item 1.4: resolves to the active tab's zoom level in percent (100 when it has no site)
  resetZoom: 'page:reset-zoom', // ()  item 1.4: the zoom indicator was pressed: Actual Size for the active tab; resolves to the level
});
const COMMAND_CHANNEL = 'page:command';
const COMMANDS = Object.freeze({
  focusAddress: 'focusAddress',  // {}                              Open Location (Cmd+L)
  openFind: 'openFind',          // { text, search }                 show the find bar with this text; search: run it now
  found: 'found',                // { matches, active }              the result of the search in the active tab
  zoom: 'zoom',                  // { percent }                      item 1.4: the active tab's zoom level changed (menu, a navigation)
  bookmarksBar: 'bookmarksBar',  // { visible }                      item 1.4: Show / Hide Bookmarks Bar (Cmd+Shift+B); the tab area has moved with it
  bookmarkDeleted: 'bookmarkDeleted',  // { ids, title }               a menu of the bar deleted a bookmark or folder: the bar offers Undo
  windowButtons: 'windowButtons',  // { visible }                  the macOS traffic lights came over the tab strip, or left it (full screen)
  addressDone: 'addressDone',    // {}                               "Paste and Go" navigated: the address field lets go
  update: 'update',              // { waiting, notice }              a new version waits, or the restart for one just happened (update-host.js)
});

// The chrome UI's own state (item 1.4): what the main process decides and the UI only draws.
const CHROME_CHANNELS = Object.freeze({
  state: 'chrome:state',  // ()  resolves to { bookmarksBar, windowButtons }: whether the bookmarks bar is shown (the tab area starts below it) and the traffic lights lie over the tab strip
  overlay: 'chrome:overlay',  // (open: boolean)  item 1.5: the address suggestions are open: the active tab's page is hidden so the UI beneath shows the list; false shows it again
  suggest: 'suggest:query',   // (text)           item 1.5: [{ kind: 'bookmark' | 'history', url, title }] for the address field (local only); a UI window only
  // The toolbar (toolbar-host.js); a UI window only.
  suggestEngine: 'suggest:engine',       // (text)                [{ kind: 'search', title, url }] of the chosen search engine; [] when off or refused
  addressMenu: 'chrome:address-menu',    // ({ canCopy })         the address field's right-click menu (native)
  historyMenu: 'chrome:history-menu',    // (id, 'back'|'forward') the tab's history list as a native menu; resolves to the number of entries
  downloadsState: 'chrome:downloads',    // ()                    { visible, active, percent, unseen } for the download button
  downloadsMenu: 'chrome:downloads-menu', // ()                   the last downloads of this run as a native menu
  update: 'chrome:update',               // ()                    { waiting: version | null, notice: { ok, version, reason } | null }
  updateOpen: 'chrome:update-open',      // ('dialog'|'notice')   the update button, or the notice that the update failed
});

// The New Tab page (tagent-browser://newtab); requests count only from the main frame of a tab that shows it and that no agent session has.
const NEWTAB_CHANNELS = Object.freeze({
  state: 'newtab:state',      // ()      { tiles: [{ host, url, title }], engine }
  remove: 'newtab:remove',    // (host)  takes a tile away for good; resolves to the new state
  suggest: 'newtab:suggest',  // (text)  the same suggestions as the address field
  go: 'newtab:go',            // (text)  the same navigation as the address field, in this tab
});

// Item 1.5: the browser's data. Requests come from a UI window or from one of the browser's own pages (tagent-browser://downloads, history,
// bookmarks: the main frame of a tab on one of those addresses), never from another page. Ids of bookmarks are strings (`bar` and `other` are
// the two top folders); ids of downloads are strings; ids of history visits are integers. Nothing here takes a file path.
const DATA_CHANNELS = Object.freeze({
  bookmarksTree: 'bookmarks:tree',          // ()                              [{ id, title, kind: 'folder', root: true, children: [...] }]: the two top folders with everything in them
  bookmarksBar: 'bookmarks:bar',            // ()                              [{ id, kind, title, url? }]: the items of the bookmarks bar, in order
  bookmarksState: 'bookmarks:state',        // (url)                           { bookmarked: boolean, id: string | null }: for the star
  bookmarksToggle: 'bookmarks:toggle',      // (url, title)                    the star: { bookmarked, removed: [ids], bookmark }
  bookmarksAdd: 'bookmarks:add',            // ({ title, url, parentId?, index? })        the new record, or null
  bookmarksAddFolder: 'bookmarks:add-folder', // ({ title, parentId?, index? })   the new folder, or null
  bookmarksUpdate: 'bookmarks:update',      // (id, { title?, url? })          the record, or null
  bookmarksMove: 'bookmarks:move',          // (id, { parentId, index? })      the record, or null
  bookmarksRemove: 'bookmarks:remove',      // (id)                            the ids that were deleted (a folder takes its content), for restore
  bookmarksRestore: 'bookmarks:restore',    // (ids)                           how many came back
  bookmarksSearch: 'bookmarks:search',      // (text)                          [records]
  importProfiles: 'import:profiles',        // ()                              item E.2: Chrome's profiles on this computer: [{ id, name }]
  importRun: 'import:run',                  // ({ profile, bookmarks?, history? })  { bookmarks?, history?, error? }: counts of what was imported
  historyQuery: 'history:query',            // ({ text?, limit?, before? })    { entries: [{ id, time, url, title }], more }: visits, newest first; before = the last id of the previous page
  historyRemove: 'history:remove',          // (visitId)                       boolean
  historyClear: 'history:clear',            // (range: 'hour' | 'day' | 'week' | 'month' | 'all')  the number of visits removed
  downloadsList: 'downloads:list',          // ()                              [{ id, url, filename, path, mime, totalBytes, receivedBytes, state, startTime, endTime, missing }], newest first
  downloadsPause: 'downloads:pause',        // (id)
  downloadsResume: 'downloads:resume',      // (id)
  downloadsCancel: 'downloads:cancel',      // (id)
  downloadsRetry: 'downloads:retry',        // (id)                            a new download of the same address
  downloadsShow: 'downloads:show',          // (id)                            Show in Finder
  downloadsOpen: 'downloads:open',          // (id)                            opens a finished file whose type does not run code
  downloadsRemove: 'downloads:remove',      // (id)                            takes the entry out of the list (the file stays)
  downloadsClearFinished: 'downloads:clear-finished', // ()                    the number of entries removed
});
// What the main process tells those pages: one channel carrying { name, payload }; the payload is {} and means "ask again".
const DATA_EVENT_CHANNEL = 'data:event';
const DATA_EVENTS = Object.freeze({
  downloads: 'downloads',  // a download started, moved on or ended, or the list changed
  history: 'history',      // a visit was added or removed
  bookmarks: 'bookmarks',  // a bookmark or folder changed
  settings: 'settings',    // the search engine was changed
});

// The Settings page (tagent-browser://settings). Requests count only from the main frame of a tab that shows that page: not from a UI window,
// not from another page of the browser and not from a web page.
const SETTINGS_CHANNELS = Object.freeze({
  state: 'settings:state',          // ()                        { search: { engine, customUrl } }
  setSearch: 'settings:set-search', // ({ engine, customUrl? })  { ok, search, error? }: the choice in effect afterwards; a refused request changes nothing
  set: 'settings:set',              // (key, value)             one of language, startup, searchSuggestions, downloads.askEachTime, defaultZoom, bookmarksBar, diagnostics.enabled, debugLog.enabled
  chooseFolder: 'settings:choose-folder', // ()                  the native folder dialog for downloads
  resetFolder: 'settings:reset-folder',   // ()                  back to the Downloads folder
  makeDefault: 'settings:make-default',   // ()                  "Make T-Agent Browser the default browser"
  openPairing: 'settings:open-pairing',   // ()                  the T-Agent Connection window
  copyDebugLog: 'settings:copy-debug-log', // ()                 { ok, copied }: the last 200 lines of the debug log to the clipboard
  showDebugLog: 'settings:show-debug-log', // ()                 shows the log's file in Finder
});

// Chrome extension support (item E.1 and the Chrome Web Store): the toolbar of the UI windows and the Extensions page
// (tagent-browser://extensions). Requests come only from a UI window or from the main frame of a tab that shows the Extensions page, never from a
// web page, an extension page or a popup; the toolbar requests only from a UI window. Nothing here takes a file path or an address: the folder or
// file is chosen in a dialog of the main process, and the store page is read from the window's own active tab.
const EXTENSION_CHANNELS = Object.freeze({
  state: 'extensions:state',                // ()                       { supportEnabled, extensions: [{ key, id, name, version, enabled, loaded, error }] }
  setSupport: 'extensions:set-support',     // (enabled: boolean)       writes the setting; it takes effect at the next start; resolves to the state
  loadUnpacked: 'extensions:load-unpacked', // ()                       asks for a folder, installs it; resolves to { state } or { canceled } or { error }
  installFile: 'extensions:install-file',   // ()                       asks for a .crx or .zip file, installs it; same result
  setEnabled: 'extensions:set-enabled',     // (key, enabled: boolean)  resolves to the state
  remove: 'extensions:remove',              // (key)                    unloads the extension and deletes its files; resolves to the state
  actions: 'extensions:actions',            // ()                       the toolbar buttons for the window's active tab: [{ id, title, icon, badge, badgeColor }]
  actionClick: 'extensions:action-click',   // (extensionId, anchor: { x, y, width, height })  the button was pressed: opens its popup or sends onClicked
  openManager: 'extensions:open-manager',   // ()                       shows the Extensions page
  openStore: 'extensions:open-store',       // ()                       opens the Chrome Web Store in a tab
  checkUpdates: 'extensions:check-updates', // ()                       looks for updates now; resolves to the state
  reviewUpdate: 'extensions:review-update', // (key)                    asks the person about an update that wants more access
  storePage: 'extensions:store-page',       // ()                       UI only: { state: 'add' | 'adding' | 'added' | 'off' } for the active tab, or null
  storeInstall: 'extensions:store-install', // ()                       UI only: asks to add the extension of the active tab's store page
});
// The confirmation window of the extension host (confirm-window.js): only that window's own page.
const CONFIRM_CHANNELS = Object.freeze({
  info: 'confirm:info',     // ()                  what to show
  answer: 'confirm:answer', // (yes: boolean)      the person's choice; the window closes
});
const EXTENSION_EVENT_CHANNEL = 'extensions:event';
const EXTENSION_EVENTS = Object.freeze({
  actions: 'actions',  // {}  a toolbar button changed (icon, badge, title) or the active tab changed: ask for actions() again
  changed: 'changed',  // {}  the list of installed extensions changed: ask for state() again
});

// Item 2.5: the permission gate's screens (overlay.js). Requests come from a UI window or from its overlay view above a tab.
const GATE_CHANNELS = Object.freeze({
  state: 'gate:state',    // ()              { view, panelOpen, canAsk } of the window's active tab (view: gate-control.js `view`, or null)
  action: 'gate:action',  // (name, args)    answer, crossing, pause, takeOver, resume, takeBack, mode, interrupt, sessions, handOver, show, panel; resolves to { ok, ... }
});
const GATE_EVENT_CHANNEL = 'gate:event'; // the same object as gate:state, sent whenever it may have changed

// Site permissions and the data that can be cleared (site-host.js, data-host.js). The site channels count only from the main frame of a tab on
// tagent-browser://site-settings; `open` only from a UI window (the address bar's lock); `clear` only from tagent-browser://history.
const SITE_CHANNELS = Object.freeze({
  list: 'site:list',      // ()                        { kinds, sites: [{ origin, permissions: { kind: 'allow' | 'block' } }] }
  set: 'site:set',        // (origin, kind, value)     value 'ask' | 'allow' | 'block'; resolves to the list
  remove: 'site:remove',  // (origin)                  forgets a site; resolves to the list
  reset: 'site:reset',    // ()                        forgets every site; resolves to the list
  open: 'chrome:site-settings', // ()                  UI only: opens the site settings page at the site of the window's active tab
  clear: 'data:clear',    // ({ range, history, cookies, cache, downloads })  { ok, history, downloads }
});
// What the observer of a page saw of one passkey call (webauthn-preload.js to debug-log-host.js): a fixed one-way message of tabs.
const PASSKEY_CHANNEL = 'passkeys:observed';
// The update dialog (update-host.js): only that window's own page. `model` goes from the main process to it.
const UPDATE_CHANNELS = Object.freeze({
  info: 'update:info',     // ()                              what to show: { view: 'ask' | 'progress' | 'failed', ... }
  action: 'update:action', // ('later' | 'restart' | 'cancel')
  model: 'update:model',   // (model)                         the view changed
});
// The sign-in window (signin-window.js): only that window's own page.
const SIGNIN_CHANNELS = Object.freeze({
  info: 'signin:info',     // ()                              { host, realm, proxy }
  answer: 'signin:answer', // ({ username, password } | null)  the window closes
});

module.exports = { PASSKEY_CHANNEL, UPDATE_CHANNELS, SITE_CHANNELS, SIGNIN_CHANNELS, MENU_CHANNELS, NEWTAB_CHANNELS, GATE_CHANNELS, GATE_EVENT_CHANNEL, CHANNELS, EVENT_CHANNEL, EVENTS, PAGE_CHANNELS, COMMAND_CHANNEL, COMMANDS, CHROME_CHANNELS, DATA_CHANNELS, DATA_EVENT_CHANNEL, DATA_EVENTS, SETTINGS_CHANNELS, EXTENSION_CHANNELS, CONFIRM_CHANNELS, EXTENSION_EVENT_CHANNEL, EXTENSION_EVENTS };
