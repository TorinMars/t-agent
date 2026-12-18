'use strict';
// Chrome extension support (item E.1; "Extension support status (item E.1)" in docs/design/browser-app-extensions.md). This is the Electron part; the lists
// and files of installed extensions are extension-store.js, the switch is browser-settings.js, the clipboard permissions are permissions.js.
//   - The switch is OFF by default. With it off, start() loads nothing (electron-chrome-extensions is not even required) and every request but
//     "turn it on" is refused. Turning it on takes effect at the next start.
//   - electron-chrome-extensions runs on the profile session only (never a private window's, Phase 3.2). It learns tabs and windows from the tab
//     model of item 1.2 (tabs.js reports every tab's web contents through the observer, window.js turns its callbacks into the same calls the
//     person's own actions make), so chrome.tabs / chrome.windows see the real tabs with stable ids, also after a tab moved to another window.
//   - Toolbar: the UI windows draw the browser-action buttons themselves from actions(); a click calls the library's activateClick (popup or onClicked).
//   - chrome.offscreen: Electron's is a stub, so offscreen-preload.js sends the calls here and the document opens as a hidden extension page.
// The library's `ctx` (its store and router) and `api` are TypeScript-private; the few places that use them are marked LIBRARY INTERNAL and the
// version is pinned (package.json) so an upgrade is a deliberate step with the tests as the check.
const path = require('node:path');
const { BrowserWindow, WebContentsView, ipcMain, dialog } = require('electron');
const { EXTENSION_CHANNELS, EXTENSION_EVENT_CHANNEL, EXTENSION_EVENTS } = require('./ipc-surface');

const MANAGER_PAGE = path.join(__dirname, '..', 'ui-spike', 'extensions.html');
const NOT_ON = 'Extension support is off. Turn it on in the Extensions page and restart the browser.';
const POPUP_FALLBACK_SIZE = Object.freeze({ width: 400, height: 500 });
const EXTENSION_URL = id => new RegExp(`^chrome-extension://${id}/`);

// createExtensionHost({ session, browser, store, settings, saveSettings, headless, loadLibrary, popupFallbackMs })
//   session         the profile session (extensions never run in another one)
//   browser         the window manager of window.js (browser.extensionApi, browser.shellOf, browser.allShells)
//   store           an ExtensionStore
//   settings        the loaded settings ({ extensions: { enabled } }); saveSettings(settings) writes them
//   loadLibrary     () => require('electron-chrome-extensions'), called only when the switch is on
//   popupFallbackMs a popup that has not reported a size after this long gets a default size (a window that is not shown never reports one)
function createExtensionHost({ session, browser, store, settings, saveSettings, headless = false, loadLibrary = () => require('electron-chrome-extensions'), popupFallbackMs = 1500 }) {
  const running = settings.extensions.enabled === true; // what this run does; the setting may change meanwhile and applies at the next start
  const sessionExtensions = session.extensions || session;
  const loaded = new Map();      // store key -> Electron's extension object
  const errors = new Map();      // store key -> the message of the last failed load
  const offscreen = new Map();   // extension id -> { view }
  let extensions = null;         // the ElectronChromeExtensions instance (null while off)
  let manager = null;            // the Extensions page window
  let started = false;
  const api = browser.extensionApi;

  const byId = id => [...loaded.values()].find(extension => extension.id === id) || null;
  const manifestPermissions = id => { const extension = byId(id); return extension ? (extension.manifest.permissions || []).filter(item => typeof item === 'string') : null; };

  const sendAll = (channel, message) => {
    const targets = browser.allShells().map(shell => shell.win.webContents);
    if (manager && !manager.isDestroyed()) targets.push(manager.webContents);
    for (const contents of targets) if (!contents.isDestroyed()) contents.send(channel, message);
  };
  const announce = name => sendAll(EXTENSION_EVENT_CHANNEL, { name, payload: {} });
  let actionsQueued = false;
  const announceActions = () => {
    if (actionsQueued) return;
    actionsQueued = true;
    setImmediate(() => { actionsQueued = false; announce(EXTENSION_EVENTS.actions); });
  };

  // ---- the library, wired to the tab model -------------------------------------------------------------------------------------------
  function createLibrary() {
    const { ElectronChromeExtensions } = loadLibrary();
    extensions = new ElectronChromeExtensions({
      session,
      // chrome.tabs.create: a tab of the window with this id (or the window in front), through the same code as New Tab.
      async createTab(details) {
        const result = api.createTab({ windowId: details.windowId, url: details.url, active: details.active !== false, index: details.index });
        if (!result) throw new Error('The tab could not be opened');
        return [result.contents, result.win];
      },
      selectTab(contents) { api.activateTab(contents); },
      removeTab(contents) { api.closeTab(contents); },
      // chrome.windows.create: a window whose first tab is the first address (more addresses are not opened).
      async createWindow(details) {
        const first = Array.isArray(details && details.url) ? details.url[0] : details && details.url;
        return api.createWindow({ url: typeof first === 'string' ? first : '' });
      },
      removeWindow(win) { api.closeWindow(win); },
      // A restored tab's page is not loaded yet: report its saved address and title, and that it is discarded; also the real place in the strip.
      assignTabDetails(details, contents) {
        const tab = api.describeTab(contents);
        if (!tab) return;
        details.index = tab.index;
        details.active = tab.active;
        if (tab.pending) { details.url = tab.url; details.title = tab.title; details.discarded = true; }
      },
    });
    // LIBRARY INTERNAL: the library caches a window's details (with its tab list) when the window is first seen and refreshes them only on a resize,
    // so chrome.windows.getAll({ populate: true }) would show no tabs. Forget the cached details whenever a tab comes or goes.
    const store = extensions.ctx.store;
    store.on('tab-added', () => store.windowDetailsCache.clear());
    store.on('tab-removed', () => store.windowDetailsCache.clear());
    // LIBRARY INTERNAL: when a tab is activated the library marks every other cached tab (of ANY window) as not active. With several windows each
    // window has its own active tab, so the flags (and the window ids) of the cached details are recomputed from the library's own per-window records.
    const tabsApi = extensions.api.tabs;
    const activate = tabsApi.onActivated.bind(tabsApi);
    tabsApi.onActivated = id => { activate(id); refreshTabDetails(); };
    // LIBRARY INTERNAL: a toolbar button changed -> tell the UI windows (the library's own element would do this through an observer preload).
    const action = extensions.api.browserAction;
    const original = action.onUpdate.bind(action);
    action.onUpdate = () => { original(); announceActions(); };
    // A popup that never reports a preferred size (its window is not shown, or its page has no size) would never appear: after a while it gets
    // a default size, and is shown unless the app runs without windows (the test mode).
    extensions.on('browser-action-popup-created', popup => {
      const timer = setTimeout(() => {
        if (popup.isDestroyed() || !popup.hidden) return;
        popup.setSize(POPUP_FALLBACK_SIZE);
        popup.updatePosition();
        if (!headless) popup.show();
      }, popupFallbackMs);
      if (popup.browserWindow) popup.browserWindow.once('closed', () => clearTimeout(timer));
    });
  }

  function refreshTabDetails() {
    const known = extensions.ctx.store; // LIBRARY INTERNAL
    for (const [id, details] of known.tabDetailsCache) {
      const tab = known.getTabById(id);
      const win = tab && known.tabToWindow.get(tab);
      if (!win || win.isDestroyed()) continue;
      details.active = known.windowToActiveTab.get(win) === tab;
      details.windowId = win.id;
    }
  }

  // The tab model tells us about every tab's web contents and about the active tab.
  const observer = {
    added(contents, win) {
      const known = extensions.ctx.store; // LIBRARY INTERNAL
      if (known.tabs.has(contents)) {
        // The tab moved to another window: same web contents, same id, new window.
        if (known.tabToWindow.get(contents) !== win) {
          known.tabToWindow.set(contents, win);
          known.addWindow(win);
          known.tabDetailsCache.delete(contents.id);
          known.windowDetailsCache.clear();
          refreshTabDetails();
        }
        return;
      }
      extensions.addTab(contents, win);
      // The library names its "last focused window" from focus events; a window that never had focus (or one that closed) must not leave it empty.
      if (!known.getWindowById(known.lastFocusedWindowId)) known.lastFocusedWindowId = win.id;
    },
    activated(contents) { if (!contents.isDestroyed()) extensions.selectTab(contents); },
  };

  // ---- chrome.offscreen --------------------------------------------------------------------------------------------------------------
  function closeOffscreen(id) {
    const entry = offscreen.get(id);
    if (!entry) return;
    offscreen.delete(id);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  async function offscreenCall(id, op, arg) {
    const extension = byId(id);
    if (!extension) return { error: 'The extension is not loaded' };
    if (op === 'has') return { value: offscreen.has(id) };
    if (op === 'close') { closeOffscreen(id); return { value: undefined }; }
    if (op !== 'create') return { error: 'Unknown call' };
    if (!(extension.manifest.permissions || []).includes('offscreen')) return { error: 'The extension has no offscreen permission' };
    if (offscreen.has(id)) return { error: 'Only a single offscreen document may be created.' };
    const url = new URL(String(arg && arg.url ? arg.url : ''), `chrome-extension://${id}/`).href;
    if (!EXTENSION_URL(id).test(url)) return { error: 'The offscreen document must be a page of the extension' };
    const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false } });
    const { webContents: contents } = view;
    offscreen.set(id, { view });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, target) => { if (!EXTENSION_URL(id).test(target)) event.preventDefault(); });
    contents.once('destroyed', () => { if (offscreen.get(id) && offscreen.get(id).view === view) offscreen.delete(id); });
    try { await contents.loadURL(url); } catch (error) { closeOffscreen(id); return { error: `The offscreen document did not load: ${error.message}` }; }
    contents.focus(); // a page that is not focused may not copy to the clipboard
    return { value: undefined };
  }

  function watchWorkers() {
    session.registerPreloadScript({ id: 'ta-offscreen', type: 'service-worker', filePath: path.join(__dirname, 'offscreen-preload.js') });
    const seen = new WeakSet();
    session.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
      if (runningStatus !== 'starting') return;
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
      if (!worker || seen.has(worker) || !String(worker.scope).startsWith('chrome-extension://')) return;
      seen.add(worker);
      const id = new URL(worker.scope).host;
      worker.ipc.handle('ta-offscreen', (_event, op, arg) => offscreenCall(id, String(op), arg));
    });
  }

  // ---- loading and unloading ---------------------------------------------------------------------------------------------------------
  async function load(entry) {
    try {
      const extension = await sessionExtensions.loadExtension(store.pathOf(entry.key), { allowFileAccess: false });
      loaded.set(entry.key, extension);
      errors.delete(entry.key);
      store.recordLoaded(entry.key, { id: extension.id, name: extension.name, version: extension.version });
    } catch (error) {
      errors.set(entry.key, String(error && error.message ? error.message : error).slice(0, 300));
    }
  }

  function unload(key) {
    const extension = loaded.get(key);
    if (!extension) return;
    closeOffscreen(extension.id);
    loaded.delete(key);
    try { sessionExtensions.removeExtension(extension.id); } catch { /* already gone */ }
  }

  async function start() {
    if (started) return;
    started = true;
    if (!running) return;
    createLibrary();
    api.setTabObserver(observer);
    watchWorkers();
    for (const entry of store.list()) if (entry.enabled) await load(entry);
  }

  // ---- what the UI asks ----------------------------------------------------------------------------------------------------------------
  const state = () => ({
    supportEnabled: running,
    settingEnabled: settings.extensions.enabled === true,
    restartNeeded: running !== (settings.extensions.enabled === true),
    extensions: store.list().map(entry => ({
      key: entry.key, id: entry.id, name: entry.name, version: entry.version, source: entry.source, enabled: entry.enabled, loaded: loaded.has(entry.key), error: errors.get(entry.key) || null,
    })),
  });

  // Where the file or folder comes from: the dialog. The test mode (the app runs without windows) may name it in TAGENT_BROWSER_EXTENSION_PICK instead.
  async function pick(parent, properties, filters) {
    if (headless && process.env.TAGENT_BROWSER_EXTENSION_PICK) return process.env.TAGENT_BROWSER_EXTENSION_PICK;
    const result = await dialog.showOpenDialog(parent && !parent.isDestroyed() ? parent : undefined, { properties, filters });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  }

  async function install(parent, kind) {
    if (!running) return { error: NOT_ON };
    const chosen = kind === 'folder'
      ? await pick(parent, ['openDirectory'])
      : await pick(parent, ['openFile'], [{ name: 'Chrome extension', extensions: ['crx', 'zip'] }]);
    if (!chosen) return { canceled: true };
    try {
      const entry = kind === 'folder' ? store.installFromFolder(chosen) : store.installFromFile(chosen);
      unload(entry.key);
      if (entry.enabled) await load(entry);
    } catch (error) {
      return { error: String(error && error.message ? error.message : error).slice(0, 300) };
    }
    announce(EXTENSION_EVENTS.changed);
    announceActions();
    return { state: state() };
  }

  async function actionsOf(shell) {
    if (!running || !extensions) return [];
    const active = shell.tabs.activeContents();
    const tabId = active ? active.id : -1;
    const result = [];
    for (const action of extensions.api.browserAction.getState().actions) { // LIBRARY INTERNAL
      const extension = byId(action.id);
      if (!extension) continue;
      const over = (action.tabs && action.tabs[tabId]) || {};
      let icon = null;
      try {
        const response = await extensions.api.browserAction.handleCRXRequest({ url: `crx://extension-icon/${action.id}/32/2?tabId=${tabId}` });
        if (response.status === 200) icon = `data:image/png;base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
      } catch { /* a button without an icon shows the first letter */ }
      result.push({
        id: action.id,
        title: String(over.title ?? action.title ?? extension.name).slice(0, 200),
        icon,
        badge: String(over.text ?? action.text ?? '').slice(0, 8),
        badgeColor: typeof (over.color ?? action.color) === 'string' ? (over.color ?? action.color) : null,
      });
    }
    return result;
  }

  function actionClick(shell, extensionId, anchor) {
    if (!running || !extensions || !byId(extensionId)) return false;
    const active = shell.tabs.activeContents();
    if (!active) return false;
    const number = value => (Number.isFinite(value) ? Math.max(0, Math.min(10000, Math.floor(value))) : 0);
    extensions.api.browserAction.activateClick({ // LIBRARY INTERNAL
      eventType: 'click',
      extensionId,
      tabId: active.id,
      anchorRect: { x: number(anchor.x), y: number(anchor.y), width: number(anchor.width), height: number(anchor.height) },
      alignment: 'bottom left',
    });
    return true;
  }

  function openManager() {
    if (manager && !manager.isDestroyed()) { if (!headless) { manager.show(); manager.focus(); } return true; }
    manager = new BrowserWindow({
      width: 720,
      height: 560,
      minWidth: 480,
      minHeight: 320,
      show: !headless,
      title: 'Extensions',
      backgroundColor: '#202124',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false },
    });
    manager.webContents.on('will-navigate', event => event.preventDefault());
    manager.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    manager.on('closed', () => { manager = null; });
    manager.loadFile(MANAGER_PAGE);
    return true;
  }

  // A request counts only from the main frame of one of our own pages: a UI window or the Extensions page (never a tab, an extension page or a popup).
  const fromShell = event => browser.shellOf(event);
  const fromOurPage = event => Boolean(fromShell(event)) || Boolean(manager && !manager.isDestroyed() && event.sender === manager.webContents && event.senderFrame === event.sender.mainFrame);

  function registerIpc() {
    const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      if (!fromOurPage(event)) throw new Error('Not allowed');
      return run(event, ...args);
    });
    const parentOf = event => { const shell = fromShell(event); return shell ? shell.win : manager; };
    const isKey = value => typeof value === 'string' && value.length <= 40;
    handle(EXTENSION_CHANNELS.state, () => state());
    handle(EXTENSION_CHANNELS.setSupport, (_event, enabled) => {
      settings.extensions.enabled = enabled === true;
      saveSettings(settings);
      return state();
    });
    handle(EXTENSION_CHANNELS.loadUnpacked, event => install(parentOf(event), 'folder'));
    handle(EXTENSION_CHANNELS.installFile, event => install(parentOf(event), 'file'));
    handle(EXTENSION_CHANNELS.setEnabled, async (_event, key, enabled) => {
      if (!running) return { error: NOT_ON };
      if (!isKey(key) || typeof enabled !== 'boolean') return { error: 'Unknown extension' };
      try {
        const entry = store.setEnabled(key, enabled);
        if (enabled) await load(entry); else unload(key);
      } catch (error) { return { error: error.message }; }
      announce(EXTENSION_EVENTS.changed);
      announceActions();
      return { state: state() };
    });
    handle(EXTENSION_CHANNELS.remove, (_event, key) => {
      if (!running) return { error: NOT_ON };
      if (!isKey(key)) return { error: 'Unknown extension' };
      try { unload(key); store.remove(key); errors.delete(key); } catch (error) { return { error: error.message }; }
      announce(EXTENSION_EVENTS.changed);
      announceActions();
      return { state: state() };
    });
    handle(EXTENSION_CHANNELS.actions, event => { const shell = fromShell(event); return shell ? actionsOf(shell) : []; });
    handle(EXTENSION_CHANNELS.actionClick, (event, extensionId, anchor) => {
      const shell = fromShell(event);
      return Boolean(shell) && typeof extensionId === 'string' && Boolean(anchor) && actionClick(shell, extensionId, anchor);
    });
    handle(EXTENSION_CHANNELS.openManager, () => openManager());
  }

  return {
    start,
    registerIpc,
    openManager,
    state,
    // The clipboard permissions of the profile session ask this (permissions.js).
    manifestPermissions,
    isRunning: () => running,
    // For tests and the Extensions page: the web contents of the open popup, if any.
    popupContents: () => {
      const popup = extensions && extensions.api.browserAction.popup;
      return popup && !popup.isDestroyed() && popup.browserWindow ? popup.browserWindow.webContents : null;
    },
  };
}

module.exports = { createExtensionHost };
