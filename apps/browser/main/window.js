'use strict';
// The browser's windows. One window = a BrowserWindow whose own page is the browser's UI (the strip with the tabs and the address field,
// sandboxed, with the strict preload) and whose tabs are WebContentsViews stacked below that strip (tabs.js). This file is the window
// manager: it knows every window, so a tab can move between windows, it keeps the closed-tab stack and writes the session file, and it
// answers the IPC requests (ipc-surface.js) of the UI windows.
// Item 1.4: the UI is the React page built by scripts/build-browser-ui.js (apps/browser/ui/dist/); this file only adds the bookmarks bar's height.
// "Phase 1 in detail" (windows and tabs) in docs/design/browser-app.md and "Process model" in docs/design/browser-app-shell.md.
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, ipcMain, screen } = require('electron');
const { createTabs } = require('./tabs');
const { titleBarOptions, windowButtonsInStrip } = require('./title-bar');
const { CHANNELS, EVENT_CHANNEL, EVENTS, CHROME_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { ClosedTabStack, resolveReopen, buildSnapshot, boundsOnScreen, SessionStore, createSaver } = require('./session-restore');

// The height of the UI strip (tab strip 40 + toolbar 40) in px, and of the bookmarks bar under it when shown. apps/browser/ui/ draws exactly this much.
const TOP_INSET = 80;
const BOOKMARKS_BAR_HEIGHT = 32;
const UI_PAGE = path.join(__dirname, '..', 'ui', 'dist', 'index.html');
const SESSION_FILE = 'session.json';
const WINDOW_SIZE = Object.freeze({ width: 1200, height: 800 });
// A window that is not placed anywhere starts this far below and to the right of the one in front.
const CASCADE = 24;

const isId = value => Number.isInteger(value);
const isPoint = value => Boolean(value) && Number.isInteger(value.x) && Number.isInteger(value.y);

// createBrowser({ session, userDataDir, headless, saveDelayMs })
//   session      the profile's session (every tab of every window shares it)
//   userDataDir  where session.json is written (the app's own folder, never the T-Agent engine's)
//   searchUrl    () => the address with %s that typed words are searched with, asked at each search (search-engines.js)
// Returns the window manager: openWindow, restoreSession, reopenClosed, registerIpc, flushSession, stopSession and a few readers.
function createBrowser({ session, userDataDir, headless = false, saveDelayMs = 400, searchUrl }) {
  const shells = new Map(); // the UI webContents id -> { id, win, tabs }
  const tabIds = { next: 1 };
  const allocateId = () => tabIds.next++;
  let nextWindowId = 1;
  // Whether the bookmarks bar is shown: one choice for every window of the profile (item 1.5 saves it in the settings file through onBookmarksBarChange).
  let bookmarksBar = false;
  let bookmarksBarListener = () => {};
  const insetNow = () => TOP_INSET + (bookmarksBar ? BOOKMARKS_BAR_HEIGHT : 0);
  const closedTabs = new ClosedTabStack();
  // The extension host (item E.1) hears about every tab's web contents through this; null while extension support is off.
  let tabObserver = null;
  let pageMenu = null; // context-menu.js: (tabId, contents, params) of a right click in a tab's page
  let closedListener = () => {}; // menu.js rebuilds the History menu when the closed-tab stack changes
  const tabListeners = new Set(); // item 2.5: the gate hears about tabs that close, move or come to the front
  const observer = { added: (contents, win) => { if (tabObserver) tabObserver.added(contents, win); }, activated: contents => { if (tabObserver) tabObserver.activated(contents); } };

  const store = new SessionStore({ fs, file: path.join(userDataDir, SESSION_FILE) });
  const orderedShells = () => [...shells.values()].filter(shell => !shell.win.isDestroyed()).sort((a, b) => a.id - b.id);
  const focusedShell = () => {
    const focused = BrowserWindow.getFocusedWindow();
    return orderedShells().find(shell => shell.win === focused) || null;
  };
  // The browser window in front: the focused one, else (a window that is not the browser's has the focus, such as an extension's popup) the
  // one focused last, else the newest.
  let lastFocused = null;
  const browserFront = () => focusedShell() || (lastFocused && !lastFocused.win.isDestroyed() ? lastFocused : null) || orderedShells().pop() || null;
  const shellById = id => orderedShells().find(shell => shell.id === id) || null;

  // The session file: written a moment after the last change (windows, tabs, active tab, addresses, titles, window positions).
  const saver = createSaver({
    store,
    delayMs: saveDelayMs,
    collect: () => {
      const list = orderedShells();
      const front = focusedShell();
      return buildSnapshot({
        windows: list.map(shell => ({ bounds: shell.win.getNormalBounds(), ...shell.tabs.sessionState() })),
        focusedIndex: front ? list.indexOf(front) : list.length - 1,
      });
    },
  });
  const CHANGES = new Set([EVENTS.created, EVENTS.closed, EVENTS.activated, EVENTS.url, EVENTS.title, EVENTS.moved]);

  // A new window with no place of its own opens a little below and to the right of the one in front, so it does not hide it completely.
  function cascadeFromFront() {
    const front = focusedShell() || orderedShells().pop();
    if (!front) return {};
    const { x, y } = front.win.getBounds();
    const area = screen.getDisplayMatching(front.win.getBounds()).workArea;
    const nextX = x + CASCADE;
    const nextY = y + CASCADE;
    return nextX + 200 < area.x + area.width && nextY + 200 < area.y + area.height ? { x: nextX, y: nextY } : {};
  }

  // openWindow({ startUrl, restore, adopt, bounds, point })
  //   startUrl  the page of its first tab ('' = a blank tab); with `restore` it is one more tab after the restored ones
  //   restore   { tabs: [{ url, title }], activeIndex }: tabs of a saved session or a reopened tab (their pages load when first shown)
  //   adopt     { tab, view, pending }: a tab released by another window's tabs.release(): this window shows it as its only tab
  //   bounds    a saved position and size ({ x, y, width, height }), used only when it still lies on a display
  //   point     { x, y }: the screen point where the window's top left goes (a tab dragged out there)
  //   extensionPage  the start page is an extension's own page (the extension host only)
  // The returned shell has `ready`, resolved once the window's first tabs exist (or the window closed before that).
  function openWindow({ startUrl = '', restore = null, adopt = null, bounds = null, point = null, inactive = false, extensionPage = false } = {}) {
    const windowId = nextWindowId++;
    const placed = boundsOnScreen(bounds, screen.getAllDisplays().map(display => display.workArea));
    let place = WINDOW_SIZE;
    if (placed) place = placed;
    else if (point) place = { ...WINDOW_SIZE, x: point.x, y: point.y };
    else place = { ...WINDOW_SIZE, ...cascadeFromFront() };
    const win = new BrowserWindow({
      ...place,
      minWidth: 480,
      minHeight: 320,
      show: !headless && !inactive,
      title: 'T-Agent Browser',
      ...titleBarOptions(process.platform),
      backgroundColor: '#121212',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
      },
    });
    const uiId = win.webContents.id;

    const emit = (name, payload) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(EVENT_CHANNEL, { name, payload });
      if (CHANGES.has(name)) saver.schedule();
      for (const listener of tabListeners) listener(name, payload);
    };
    const tabs = createTabs({
      win,
      session,
      topInset: insetNow(),
      emit,
      allocateId,
      windowId,
      onTabClosed: entry => { closedTabs.push(entry); closedListener(); },
      observer,
      pageMenu: (id, contents, params) => { if (pageMenu) pageMenu(id, contents, params); },
      searchUrl,
      onNewWindow: url => { openWindow({ startUrl: url }); },
      onEmpty: () => { if (!win.isDestroyed()) win.close(); },
    });
    let tabsReady;
    const shell = { id: windowId, win, tabs, ready: new Promise(resolve => { tabsReady = resolve; }) };
    win.on('focus', () => { lastFocused = shell; });
    // A window that is to stay behind: shown without the focus.
    if (inactive && !headless) win.showInactive();
    shells.set(uiId, shell);

    // The UI page is our own file and never leaves it, and it never opens windows.
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('resize', () => { tabs.layout(); saver.schedule(); });
    win.on('move', () => saver.schedule());
    // Full screen hides the traffic lights: the strip is told to give up, or take back, their room.
    const tellWindowButtons = fullScreen => {
      if (!win.webContents.isDestroyed()) win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.windowButtons, payload: { visible: windowButtonsInStrip(process.platform, fullScreen) } });
    };
    win.on('enter-full-screen', () => tellWindowButtons(true));
    win.on('leave-full-screen', () => tellWindowButtons(false));
    // The tabs of a window that is closed go on the closed-tab stack.
    // (A close held back to ask about unsaved changes, site-host.js, is not a close yet.)
    win.on('close', event => { if (event.defaultPrevented) return; for (const entry of tabs.closedEntries()) closedTabs.push(entry); closedListener(); });
    win.on('closed', () => { shells.delete(uiId); tabs.destroy(); saver.schedule(); tabsReady(); });
    win.webContents.once('did-finish-load', () => {
      if (adopt) {
        tabs.adopt(adopt, { activate: true });
      } else if (restore && restore.tabs.length) {
        // The active tab first (so no other tab takes over by being first), then the others at their places; only the active page loads.
        const open = (tab, index, active) => tabs.create(tab.url, { title: tab.title, index, lazy: !active, activate: active, pinned: tab.pinned === true });
        open(restore.tabs[restore.activeIndex], restore.activeIndex, true);
        restore.tabs.forEach((tab, index) => { if (index !== restore.activeIndex) open(tab, index, false); });
        if (startUrl) tabs.create(startUrl);
      } else {
        tabs.create(startUrl, { extensionPage });
      }
      tabsReady();
    });
    win.loadFile(UI_PAGE);
    saver.schedule();
    return shell;
  }

  // Cmd+Shift+B: shows or hides the bookmarks bar in every window; each UI is told, and the tab areas move at once.
  function setBookmarksBar(visible) {
    bookmarksBar = visible === true;
    for (const shell of orderedShells()) {
      shell.tabs.setTopInset(insetNow());
      if (!shell.win.webContents.isDestroyed()) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.bookmarksBar, payload: { visible: bookmarksBar } });
    }
    return bookmarksBar;
  }
  function toggleBookmarksBar() {
    setBookmarksBar(!bookmarksBar);
    bookmarksBarListener(bookmarksBar); // item 1.5 keeps the choice in the settings file
    return bookmarksBar;
  }

  // Opens the windows of the saved session. Returns true when there was one to restore.
  // `startUrl` (the environment's start page, or a link another program opened) joins the front restored window as a new tab.
  function restoreSession({ startUrl = '' } = {}) {
    const snapshot = store.load();
    if (!snapshot) return false;
    snapshot.windows.forEach((entry, index) => {
      // A saved empty tab comes back as a New Tab page (tabs.js loads it for no address).
      entry.tabs = entry.tabs.map(tab => (tab.url === 'about:blank' ? { ...tab, url: '' } : tab));
      openWindow({ restore: entry, bounds: entry.bounds, startUrl: index === snapshot.focusedIndex ? startUrl : '' });
    });
    return true;
  }

  // Cmd+Shift+T: the newest closed tab comes back in its old window at its old place when that window is still open, else in the window
  // in front (at the end), else in a new window. Returns the new tab's snapshot, or null when nothing was closed.
  // `back` picks an older entry (0 = the newest), for the History menu's list of closed tabs.
  function reopenClosed(back = 0) {
    const [entry] = back > 0 && back < closedTabs.entries.length ? closedTabs.entries.splice(closedTabs.entries.length - 1 - back, 1) : [closedTabs.pop()];
    if (!entry) return null;
    closedListener();
    const open = orderedShells();
    const front = focusedShell();
    const target = resolveReopen(entry, { windowIds: open.map(shell => shell.id), focusedId: front ? front.id : null });
    if (target.windowId === null) {
      openWindow({ restore: { tabs: [{ url: entry.url, title: entry.title, pinned: entry.pinned }], activeIndex: 0 } });
      return { url: entry.url, title: entry.title };
    }
    const shell = shellById(target.windowId);
    return shell.tabs.create(entry.url, { index: target.index, activate: true, pinned: entry.pinned === true });
  }

  // Moves a tab of `from` into another open window.
  function moveToWindow(from, id, windowId, index) {
    const target = shellById(windowId);
    if (!target || target === from || !from.tabs.has(id)) return false;
    const released = from.tabs.release(id);
    if (!released) return false;
    return target.tabs.adopt(released, { index: Number.isInteger(index) ? index : null, activate: true });
  }

  // Moves a tab into a new window; returns the new window's id. A window's only tab stays (there would be nothing left behind).
  function detach(from, id, point) {
    if (!from.tabs.has(id) || from.tabs.count() < 2) return null;
    const released = from.tabs.release(id);
    if (!released) return null;
    return openWindow({ adopt: released, point }).id;
  }

  // A request counts only when it comes from the main frame of one of our UI windows (never from a tab, never from a subframe).
  function shellOf(event) {
    const shell = shells.get(event.sender.id);
    return shell && event.senderFrame === event.sender.mainFrame ? shell : null;
  }

  // For the extension host (extensions.js, item E.1): everything chrome.tabs and chrome.windows need goes through the same tabs and windows as the
  // person's own actions, so the tab list, the session file and the closed-tab stack stay right.
  const shellOfWindow = win => orderedShells().find(shell => shell.win === win) || null;
  const shellOfContents = contents => orderedShells().find(shell => shell.tabs.tabOf(contents)) || null;
  const extensionApi = {
    setTabObserver(next) { tabObserver = next; },
    // chrome.tabs.create: a tab in the window with this BrowserWindow id (or the window in front). Resolves to { contents, win } or null.
    createTab({ windowId, url, active = true, index = null }) {
      const shell = orderedShells().find(item => item.win.id === windowId) || browserFront();
      if (!shell) return null;
      const tab = shell.tabs.create(url || '', { activate: active, index: Number.isInteger(index) && index >= 0 ? index : null, extensionPage: true });
      const contents = tab && shell.tabs.contentsFor(tab.id);
      return contents ? { contents, win: shell.win } : null;
    },
    activateTab(contents) { const shell = shellOfContents(contents); const tab = shell && shell.tabs.tabOf(contents); return Boolean(tab) && shell.tabs.activate(tab.id); },
    closeTab(contents) { const shell = shellOfContents(contents); const tab = shell && shell.tabs.tabOf(contents); return Boolean(tab) && shell.tabs.close(tab.id); },
    // chrome.windows.create: a new window whose first tab is `url`. Returns the BrowserWindow.
    createWindow({ url = '' } = {}) { return openWindow({ startUrl: url }).win; },
    // The same for a page of the calling extension; resolves once that tab exists, with its web contents (null when the window closed first).
    async createExtensionPageWindow(url) {
      const shell = openWindow({ startUrl: url, extensionPage: true });
      await shell.ready;
      return { win: shell.win, contents: shell.win.isDestroyed() ? null : shell.tabs.activeContents() };
    },
    frontWindow: () => { const shell = browserFront(); return shell ? shell.win : null; },
    closeWindow(win) { if (win && !win.isDestroyed()) win.close(); },
    // What the extension API reports for a tab: its model address and title (the page of a restored tab is not loaded yet), its place and window.
    describeTab(contents) {
      const shell = shellOfContents(contents);
      return shell ? { ...shell.tabs.tabOf(contents), win: shell.win } : null;
    },
    windowOf: shellOfWindow,
  };
  function registerIpc() {
    const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      const shell = shellOf(event);
      if (!shell) throw new Error('Not allowed');
      return run(shell, ...args);
    });
    handle(CHANNELS.create, (shell, input) => shell.tabs.create(typeof input === 'string' ? input : ''));
    handle(CHANNELS.close, (shell, id) => isId(id) && shell.tabs.close(id, { ask: true }));
    handle(CHANNELS.activate, (shell, id) => isId(id) && shell.tabs.activate(id));
    handle(CHANNELS.navigate, (shell, id, input) => (isId(id) && typeof input === 'string' ? shell.tabs.navigate(id, input) : null));
    handle(CHANNELS.back, (shell, id) => isId(id) && shell.tabs.back(id));
    handle(CHANNELS.forward, (shell, id) => isId(id) && shell.tabs.forward(id));
    handle(CHANNELS.reload, (shell, id) => isId(id) && shell.tabs.reload(id));
    handle(CHANNELS.stop, (shell, id) => {
      const contents = isId(id) ? shell.tabs.contentsFor(id) : null;
      if (contents) contents.stop();
      return Boolean(contents);
    });
    handle(CHROME_CHANNELS.state, shell => ({ bookmarksBar, windowButtons: windowButtonsInStrip(process.platform, shell.win.isFullScreen()) }));
    handle(CHANNELS.list, shell => shell.tabs.list());
    handle(CHANNELS.move, (shell, id, index) => (isId(id) && isId(index) ? shell.tabs.move(id, index) : null));
    handle(CHANNELS.detach, (shell, id, point) => (isId(id) ? detach(shell, id, isPoint(point) ? point : null) : null));
    handle(CHANNELS.moveToWindow, (shell, id, windowId, index) => isId(id) && isId(windowId) && moveToWindow(shell, id, windowId, index));
    handle(CHANNELS.reopenClosed, () => reopenClosed());
    handle(CHANNELS.windows, () => {
      const front = focusedShell();
      return orderedShells().map(shell => ({ windowId: shell.id, focused: shell === front, tabCount: shell.tabs.count() }));
    });
  }

  return {
    openWindow,
    restoreSession,
    reopenClosed,
    // Menus (context-menu.js, tab-menus.js): the right click of a page, "Move Tab to New Window", and the closed tabs, newest first.
    setPageMenu: listener => { pageMenu = listener; },
    detachTab: (shell, id) => detach(shell, id, null),
    closedList: (limit = 10) => closedTabs.entries.slice(-limit).reverse().map(entry => ({ ...entry })),
    onClosedChange: listener => { closedListener = listener; },
    toggleBookmarksBar,
    setBookmarksBar,
    onBookmarksBarChange: listener => { bookmarksBarListener = typeof listener === 'function' ? listener : () => {}; },
    registerIpc,
    // Writes the session now (the app is about to quit) and writes nothing after that: windows that close during the quit must not
    // replace the session with an empty one.
    flushSession: () => saver.flush(),
    stopSession: () => saver.stop(),
    windowCount: () => orderedShells().length,
    frontWindow: browserFront,
    // For the menu and page tools (menu.js, page-actions.js): the window of an IPC event, and every open window.
    shellOf,
    allShells: orderedShells,
    onTabEvent: listener => { tabListeners.add(listener); },
    extensionApi,
  };
}

module.exports = { createBrowser, TOP_INSET, BOOKMARKS_BAR_HEIGHT };
