'use strict';
// Chrome extension support (item E.1; "Extension support status (item E.1)" in docs/design/browser-app-extensions.md). This is the Electron part; the lists
// and files of installed extensions are extension-store.js, the switch is browser-settings.js, the clipboard permissions are permissions.js.
//   - The switch is OFF by default. With it off, start() loads nothing (electron-chrome-extensions is not even required) and every request but
//     "turn it on" is refused. Turning it on takes effect at the next start.
//   - electron-chrome-extensions runs on the profile session only (never a private window's, Phase 3.2). It learns tabs and windows from the tab
//     model of item 1.2 (tabs.js reports every tab's web contents through the observer, window.js turns its callbacks into the same calls the
//     person's own actions make), so chrome.tabs / chrome.windows see the real tabs with stable ids, also after a tab moved to another window.
//   - Toolbar: the UI windows draw the browser-action buttons themselves from actions(); a click calls the library's activateClick (popup or onClicked).
//   - The Chrome Web Store: webstore.js downloads and verifies, extension-access.js words what an extension asks for, confirm-window.js asks the
//     person, and updates are looked for after the start and about every 6 hours. An update that wants more access waits for the person.
//   - chrome.windows.create with the extension's own page: a popup window of extension-popup.js, or a browser window with that page as a tab.
//   - The library's events cannot be removed and it hides one native event: two preloads around the library's own put that right.
//   - chrome.offscreen: Electron's is a stub, so offscreen-preload.js sends the calls here and the document opens as a hidden extension page.
// The library's `ctx` (its store and router) and `api` are TypeScript-private; the few places that use them are marked LIBRARY INTERNAL and the
// version is pinned (package.json) so an upgrade is a deliberate step with the tests as the check.
const path = require('node:path');
const { app, WebContentsView, ipcMain, dialog, webContents } = require('electron');
const { EXTENSION_CHANNELS, EXTENSION_EVENT_CHANNEL, EXTENSION_EVENTS } = require('./ipc-surface');
const { internalPageName } = require('./tab-model');
const webstore = require('./webstore');
const { accessOf, widened, isWider, describeAccess, unsupportedOf, localizedName } = require('./extension-access');
const { askConfirmation } = require('./confirm-window');
const { createPopupWindows } = require('./extension-popup');

const NOT_ON = 'Extension support is off. Turn it on in the Extensions page and restart the browser.';
const POPUP_FALLBACK_SIZE = Object.freeze({ width: 400, height: 500 });
const EXTENSION_URL = id => new RegExp(`^chrome-extension://${id}/`);

// createExtensionHost({ session, browser, store, settings, saveSettings, headless, loadLibrary, popupFallbackMs })
//   session         the profile session (extensions never run in another one)
//   browser         the window manager of window.js (browser.extensionApi, browser.shellOf, browser.allShells)
//   store           an ExtensionStore
//   settings        the loaded settings ({ extensions: { enabled } }); saveSettings(settings) writes them
//   loadLibrary     () => require('electron-chrome-extensions'), called only when the switch is on
//   openPage        shows the Extensions page in a tab
//   popupFallbackMs a popup that has not reported a size after this long gets a default size (a window that is not shown never reports one)
function createExtensionHost({ session, browser, store, settings, saveSettings, headless = false, loadLibrary = () => require('electron-chrome-extensions'), popupFallbackMs = 1500, openPage }) {
  const running = settings.extensions.enabled === true; // what this run does; the setting may change meanwhile and applies at the next start
  const sessionExtensions = session.extensions || session;
  const loaded = new Map();      // store key -> Electron's extension object
  const errors = new Map();      // store key -> the message of the last failed load
  const offscreen = new Map();   // extension id -> { view }
  let extensions = null;         // the ElectronChromeExtensions instance (null while off)
  let started = false;
  const api = browser.extensionApi;
  const popups = createPopupWindows({ session, electron: require('electron'), headless, openUrl: url => api.createTab({ url }) });
  const installing = new Set();  // store ids being added right now
  let checking = null;           // the running update check
  let updateError = null;        // why the last check or update failed
  let queue = Promise.resolve(); // changes of the installed extensions happen one at a time
  const serial = run => { const next = queue.then(run, run); queue = next.catch(() => {}); return next; };
  const message = error => String(error && error.message ? error.message : error).slice(0, 300);
  // Without cookies, account or identifiers, through the profile session so the system proxy applies.
  const store_ = webstore.createWebStore({
    prodVersion: process.versions.chrome,
    fetch: url => session.fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(300000) }),
  });
  const schedule = webstore.createUpdateSchedule({ run: () => checkUpdates() });

  const byId = id => [...loaded.values()].find(extension => extension.id === id) || null;
  const manifestPermissions = id => { const extension = byId(id); return extension ? (extension.manifest.permissions || []).filter(item => typeof item === 'string') : null; };

  const sendAll = (channel, message) => {
    const targets = browser.allShells().map(shell => shell.win.webContents);
    for (const contents of webContents.getAllWebContents()) if (!contents.isDestroyed() && contents.session === session && internalPageName(contents.getURL()) === 'extensions') targets.push(contents);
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
    // Preloads run in the order of their registration, and the library registers its own in the constructor.
    registerPreload('ta-ext-native', 'extension-native-preload.js');
    extensions = new ElectronChromeExtensions({
      session,
      // chrome.tabs.create: a tab of the window with this id (or the window in front), through the same code as New Tab.
      async createTab(details) {
        const result = api.createTab({ windowId: details.windowId, url: details.url, active: details.active !== false, index: details.index });
        if (!result) throw new Error('The tab could not be opened');
        return [result.contents, result.win];
      },
      selectTab(contents) { api.activateTab(contents); },
      removeTab(contents) { const popup = popups.ofContents(contents); if (popup) popup.close(); else api.closeTab(contents); },
      // chrome.windows.create: a window whose first tab is the first address (more addresses are not opened).
      async createWindow(details) {
        const first = Array.isArray(details && details.url) ? details.url[0] : details && details.url;
        return api.createWindow({ url: typeof first === 'string' ? first : '' });
      },
      removeWindow(win) { api.closeWindow(win); },
      // A restored tab's page is not loaded yet: report its saved address and title, and that it is discarded; also the real place in the strip.
      assignTabDetails(details, contents) {
        if (popups.ofContents(contents)) { details.index = 0; details.active = true; return; }
        const tab = api.describeTab(contents);
        if (!tab) return;
        details.index = tab.index;
        details.active = tab.active;
        if (tab.pending) { details.url = tab.url; details.title = tab.title; details.discarded = true; }
      },
    });
    registerPreload('ta-ext-events', 'extension-events-preload.js');
    patchWindows();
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

  function registerPreload(id, file) {
    for (const type of ['frame', 'service-worker']) session.registerPreloadScript({ id: `${id}-${type}`, type, filePath: path.join(__dirname, file) });
  }

  // chrome.windows.create: a page of the calling extension is opened here, everything else is the library's own create (which resolves relative
  // addresses and refuses chrome: and javascript:). A file: address and another extension's page are refused.
  async function createWindowCall(event, details = {}) {
    const windows = extensions.api.windows; // LIBRARY INTERNAL
    const first = Array.isArray(details.url) ? details.url[0] : details.url;
    if (typeof first !== 'string' || !first) return windows.create(event, details);
    const target = new URL(first, event.extension.url);
    const own = target.protocol === 'chrome-extension:' && target.host === event.extension.id;
    if (!own) {
      if (target.protocol === 'chrome-extension:' || target.protocol === 'file:') throw new Error('This address cannot be opened by the extension');
      return windows.create(event, details);
    }
    const known = extensions.ctx.store; // LIBRARY INTERNAL
    if (details.type !== 'popup' && details.type !== 'panel') {
      const { win, contents } = await api.createExtensionPageWindow(target.href);
      if (!contents) throw new Error('The window was closed');
      known.addWindow(win);
      await pageLoaded(contents);
      extensions.api.tabs.onUpdated(contents.id); // LIBRARY INTERNAL: the address and title of the loaded page
      known.windowDetailsCache.clear();
      return windows.getWindowDetails(win);
    }
    const { win, loaded } = popups.open({ extensionId: event.extension.id, url: target.href, details, near: api.frontWindow() });
    const contents = win.webContents;
    extensions.addTab(contents, win);
    await loaded;
    if (win.isDestroyed()) throw new Error('The window was closed');
    extensions.api.tabs.onUpdated(contents.id); // LIBRARY INTERNAL: the address and title of the loaded page
    return windows.getWindowDetails(win);
  }

  const pageLoaded = contents => new Promise(resolve => {
    if (contents.isDestroyed() || !contents.isLoading()) { resolve(); return; }
    contents.once('did-stop-loading', () => resolve());
    contents.once('destroyed', () => resolve());
  });

  // LIBRARY INTERNAL: what the library's windows and tabs calls get wrong for the windows above.
  function patchWindows() {
    const { windows, tabs } = extensions.api;
    const { router } = extensions.ctx;
    const create = windows.createWindowDetails.bind(windows);
    windows.createWindowDetails = win => {
      const details = create(win);
      if (popups.has(win)) details.type = 'popup';
      return details;
    };
    // The cached details of a popup would keep its first size, address and focus.
    const cached = windows.getWindowDetails.bind(windows);
    windows.getWindowDetails = win => (popups.has(win) ? windows.createWindowDetails(win) : cached(win));
    // A window or tab closed by an extension is reported twice (by the call and by the close): once is enough.
    for (const part of [windows, tabs]) {
      const removed = new Set();
      const onRemoved = part.onRemoved.bind(part);
      part.onRemoved = id => { if (!removed.has(id)) { removed.add(id); onRemoved(id); } };
    }
    router.handle('windows.create', createWindowCall);
    // In a popup "the current window" and "the current tab" are its own, not the window focused last.
    const popupOf = event => (event.type === 'frame' ? popups.ofContents(event.sender) : null);
    router.handle('windows.getCurrent', event => { const win = popupOf(event); return win ? windows.getWindowDetails(win) : windows.getLastFocused(event); });
    router.handle('tabs.getCurrent', event => (popupOf(event) ? tabs.getTabDetails(event.sender) : tabs.getCurrent(event)));
    router.handle('windows.update', async (event, windowId, properties = {}) => {
      const result = await windows.update(event, windowId, properties);
      const win = windows.getWindowFromId(windowId);
      if (!win || !popups.has(win)) return result;
      popups.update(win, properties);
      return windows.createWindowDetails(win);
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
    popups.closeOf(extension.id);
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
    schedule.start();
    app.once('will-quit', () => schedule.stop());
  }

  // ---- the Chrome Web Store ----------------------------------------------------------------------------------------------------------
  const frontWindow = () => { const shell = browser.frontWindow(); return shell ? shell.win : null; };
  const ask = info => askConfirmation(info, { parent: frontWindow(), headless });
  const say = (title, text) => ask({ title, sections: [], notes: [text], confirm: null, cancel: 'Close' });
  const changed = () => { announce(EXTENSION_EVENTS.changed); announceActions(); };

  const notesFor = manifest => {
    const notes = [];
    const missing = unsupportedOf(manifest);
    if (missing.length) notes.push(`Some features may not work in this browser: ${missing.join(', ')}`);
    if (manifest.manifest_version === 2) notes.push('This extension uses an old format and may stop working');
    return notes;
  };

  // Puts a verified package in place and loads it; the previous version comes back when the new one does not load.
  const apply = (pkg, name) => serial(async () => {
    if (store.list().some(entry => entry.source !== 'webstore' && entry.id === pkg.id)) throw new Error('Remove the copy of this extension that was installed from a file first');
    const previous = store.storeEntry(pkg.id);
    if (previous && webstore.compareVersions(pkg.manifest.version, previous.version) <= 0) throw new Error('A newer version is installed already');
    const put = store.putWebStore({ storeId: pkg.id, name, version: pkg.manifest.version, files: pkg.files, access: accessOf(pkg.manifest) });
    const { key } = put.entry;
    if (!put.entry.enabled) { put.commit(); return; }
    unload(key);
    await load(put.entry);
    const failure = errors.get(key);
    if (!failure && loaded.get(key).id === pkg.id) { put.commit(); return; }
    unload(key);
    put.rollback();
    errors.delete(key);
    if (previous) await load(store.get(key));
    throw new Error(`The extension did not load: ${failure || 'its id does not match'}`);
  });

  async function enableSupport() {
    const yes = await ask({ title: 'Turn on extensions?', sections: [], notes: ['Extensions are turned off. Turn them on and restart the browser to add this one.'], confirm: 'Turn on and restart', cancel: 'Cancel' });
    if (!yes) return { canceled: true };
    settings.extensions.enabled = true;
    saveSettings(settings);
    changed();
    if (!headless) { app.relaunch(); app.quit(); }
    return { restart: true };
  }

  // The toolbar button of a store page: the id comes from the window's own active tab, never from a request.
  const storeIdOf = shell => { const active = shell.tabs.activeContents(); return active ? webstore.storeExtensionId(active.getURL()) : null; };
  function storePage(shell) {
    const id = storeIdOf(shell);
    if (!id) return null;
    if (!running) return { state: 'off' };
    if (installing.has(id)) return { state: 'adding' };
    return { state: store.storeEntry(id) ? 'added' : 'add' };
  }

  async function storeInstall(shell) {
    const id = storeIdOf(shell);
    if (!id) return { error: 'This is not an extension page of the Chrome Web Store' };
    if (!running) return enableSupport();
    if (installing.has(id) || store.storeEntry(id)) return { canceled: true };
    installing.add(id);
    changed();
    try {
      const pkg = await store_.download(id);
      const name = localizedName(pkg.manifest, pkg.files);
      const yes = await ask({ title: 'Add this extension?', name, version: pkg.manifest.version, sections: describeAccess(accessOf(pkg.manifest)), notes: notesFor(pkg.manifest), confirm: 'Add extension', cancel: 'Cancel' });
      if (!yes) return { canceled: true };
      await apply(pkg, name);
      return { ok: true };
    } catch (error) {
      await say('The extension was not added', message(error));
      return { error: message(error) };
    } finally {
      installing.delete(id);
      changed();
    }
  }

  async function runCheck() {
    const entries = store.list().filter(entry => entry.source === 'webstore');
    updateError = null;
    if (!entries.length) { store.setLastUpdateCheck(Date.now()); return; }
    const offers = await store_.check(entries.map(entry => ({ id: entry.storeId, version: entry.version })));
    for (const entry of entries) {
      const offer = offers.get(entry.storeId);
      if (!store.get(entry.key) || !offer) continue;
      store.setUpdateState(entry.key, { unavailable: !offer.available });
      if (!offer.version || webstore.compareVersions(offer.version, entry.version) <= 0) { if (offer.available) store.setUpdateState(entry.key, { pending: null }); continue; }
      if (entry.pending && entry.pending.version === offer.version) continue; // it waits for the person already
      try {
        const pkg = await store_.download(entry.storeId, offer.codebase);
        if (webstore.compareVersions(pkg.manifest.version, entry.version) <= 0 || !store.get(entry.key)) continue;
        const more = widened(entry.access, accessOf(pkg.manifest));
        if (isWider(more)) store.setUpdateState(entry.key, { pending: { version: pkg.manifest.version, ...more } });
        else await apply(pkg, localizedName(pkg.manifest, pkg.files));
      } catch (error) { updateError = `${entry.name}: ${message(error)}`; }
    }
    store.setLastUpdateCheck(Date.now());
  }

  // One check at a time; a second request joins the running one.
  function checkUpdates() {
    if (!running) return Promise.resolve();
    if (!checking) {
      checking = runCheck()
        .catch(error => { updateError = message(error); })
        .finally(() => { checking = null; changed(); });
      changed();
    }
    return checking;
  }

  // An update that wants more access: downloaded and verified again, shown to the person, applied only on their yes.
  async function reviewUpdate(key) {
    const entry = store.get(key);
    if (!entry || !entry.pending) return { error: 'Unknown extension' };
    if (installing.has(entry.storeId)) return { canceled: true };
    installing.add(entry.storeId);
    try {
      const pkg = await store_.download(entry.storeId);
      if (webstore.compareVersions(pkg.manifest.version, entry.version) <= 0) { store.setUpdateState(key, { pending: null }); return { ok: true }; }
      const name = localizedName(pkg.manifest, pkg.files);
      const more = widened(entry.access, accessOf(pkg.manifest));
      const yes = await ask({ title: 'Update this extension?', name, version: pkg.manifest.version, sections: describeAccess(more), notes: ['The new version asks for more than you approved before', ...notesFor(pkg.manifest)], confirm: 'Update', cancel: 'Cancel' });
      if (!yes) return { canceled: true };
      await apply(pkg, name);
      return { ok: true };
    } catch (error) {
      await say('The extension was not updated', message(error));
      return { error: message(error) };
    } finally {
      installing.delete(entry.storeId);
      changed();
    }
  }

  // ---- what the UI asks ----------------------------------------------------------------------------------------------------------------
  const state = () => ({
    supportEnabled: running,
    settingEnabled: settings.extensions.enabled === true,
    restartNeeded: running !== (settings.extensions.enabled === true),
    lastUpdateCheck: store.lastUpdateCheck || null,
    checking: Boolean(checking),
    updateError,
    extensions: store.list().map(entry => ({
      key: entry.key, id: entry.id, name: entry.name, version: entry.version, source: entry.source, enabled: entry.enabled, loaded: loaded.has(entry.key), error: errors.get(entry.key) || null,
      pendingVersion: entry.pending ? entry.pending.version : null, unavailable: entry.unavailable === true,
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
      await serial(async () => {
        const entry = kind === 'folder' ? store.installFromFolder(chosen) : store.installFromFile(chosen);
        unload(entry.key);
        if (entry.enabled) await load(entry);
      });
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

  function openManager() { openPage(); return true; }

  // A request counts only from the main frame of a UI window, or of a tab that shows the Extensions page (never a web page, an extension page
  // or a popup).
  const fromShell = event => browser.shellOf(event);
  const fromExtensionsPage = event => Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame && event.sender.session === session
    && internalPageName(event.senderFrame.url) === 'extensions';

  function registerIpc() {
    const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      if (!fromShell(event) && !fromExtensionsPage(event)) throw new Error('Not allowed');
      return run(event, ...args);
    });
    // The toolbar's requests: a UI window only.
    const toolbar = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      const shell = fromShell(event);
      if (!shell) throw new Error('Not allowed');
      return run(shell, ...args);
    });
    const parentOf = event => { const shell = fromShell(event); return shell ? shell.win : frontWindow(); };
    const isKey = value => typeof value === 'string' && value.length <= 40;
    handle(EXTENSION_CHANNELS.state, () => state());
    handle(EXTENSION_CHANNELS.setSupport, (_event, enabled) => {
      settings.extensions.enabled = enabled === true;
      saveSettings(settings);
      changed();
      return state();
    });
    handle(EXTENSION_CHANNELS.loadUnpacked, event => install(parentOf(event), 'folder'));
    handle(EXTENSION_CHANNELS.installFile, event => install(parentOf(event), 'file'));
    handle(EXTENSION_CHANNELS.setEnabled, (_event, key, enabled) => serial(async () => {
      if (!running) return { error: NOT_ON };
      if (!isKey(key) || typeof enabled !== 'boolean') return { error: 'Unknown extension' };
      try {
        const entry = store.setEnabled(key, enabled);
        if (enabled) await load(entry); else unload(key);
      } catch (error) { return { error: error.message }; }
      changed();
      return { state: state() };
    }));
    handle(EXTENSION_CHANNELS.remove, (_event, key) => serial(() => {
      if (!running) return { error: NOT_ON };
      if (!isKey(key)) return { error: 'Unknown extension' };
      try { unload(key); store.remove(key); errors.delete(key); } catch (error) { return { error: error.message }; }
      changed();
      return { state: state() };
    }));
    handle(EXTENSION_CHANNELS.openStore, () => { api.createTab({ url: webstore.STORE_HOME }); return true; });
    handle(EXTENSION_CHANNELS.checkUpdates, async () => { await checkUpdates(); return state(); });
    handle(EXTENSION_CHANNELS.reviewUpdate, async (_event, key) => {
      if (!running) return { error: NOT_ON };
      if (!isKey(key)) return { error: 'Unknown extension' };
      return reviewUpdate(key);
    });
    handle(EXTENSION_CHANNELS.openManager, () => openManager());
    toolbar(EXTENSION_CHANNELS.actions, shell => actionsOf(shell));
    toolbar(EXTENSION_CHANNELS.actionClick, (shell, extensionId, anchor) => typeof extensionId === 'string' && Boolean(anchor) && actionClick(shell, extensionId, anchor));
    toolbar(EXTENSION_CHANNELS.storePage, shell => storePage(shell));
    toolbar(EXTENSION_CHANNELS.storeInstall, shell => storeInstall(shell));
  }

  return {
    start,
    registerIpc,
    openManager,
    state,
    checkUpdates,
    // The clipboard permissions of the profile session ask this (permissions.js).
    manifestPermissions,
    isRunning: () => running,
    router: () => (extensions ? extensions.ctx.router : null), // LIBRARY INTERNAL: diag-host.js records the calls that fail
    // For tests and the Extensions page: the web contents of the open popup, if any.
    popupContents: () => {
      const popup = extensions && extensions.api.browserAction.popup;
      return popup && !popup.isDestroyed() && popup.browserWindow ? popup.browserWindow.webContents : null;
    },
  };
}

module.exports = { createExtensionHost };
