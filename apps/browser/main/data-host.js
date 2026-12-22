'use strict';
// The browser's data (item 1.5) put together: the three stores (bookmarks.js, history.js, downloads.js), the requests of the UI windows and of the
// browser's own pages (DATA_CHANNELS of ipc-surface.js), the history recording of every top-level navigation, the downloads of the profile, the
// address suggestions, the menu items History / Downloads / Bookmark Manager / Bookmark This Page, and the bookmarks bar flag in the settings file.
// Two layers: createDataApi() is plain logic (one function per channel; tested with real stores in test/browser-app-data.test.js), and
// createDataHost() is the Electron wiring around it. "Data host" in docs/design/browser-app-data.md.
const fs = require('node:fs');
const { DATA_CHANNELS, DATA_EVENT_CHANNEL, DATA_EVENTS, CHROME_CHANNELS, SETTINGS_CHANNELS } = require('./ipc-surface');
const { changeSearch, normalizeSearch } = require('./search-engines');
const { createBookmarkStore, BAR } = require('./bookmarks');
const { createHistory, historyFile } = require('./history');
const { createDownloadList, watchDownloads } = require('./downloads');
const { suggestions } = require('./suggest');
const { createChromeImporter, chromeDir } = require('./import-chrome');
const { clearBrowsingData } = require('./clear-data');
const { SITE_CHANNELS } = require('./ipc-surface');
const { isInternalPage, internalPageName, internalPageUrl, ABOUT_BLANK } = require('./tab-model');

const str = (value, max = 8192) => (typeof value === 'string' ? value.slice(0, max) : '');
const optionalId = value => (typeof value === 'string' && value ? value.slice(0, 80) : undefined);
const optionalIndex = value => (Number.isInteger(value) ? value : null);

// The functions behind the channels. Input comes from a page and is checked here; nothing throws on bad input, it answers false / null / [].
function createDataApi({ bookmarks, history, downloads, control, chrome = null, exists = () => true }) {
  const target = value => ({ parentId: optionalId(value && value.parentId) || BAR, index: optionalIndex(value && value.index) });
  return {
    [DATA_CHANNELS.bookmarksTree]: () => bookmarks.tree(),
    [DATA_CHANNELS.bookmarksBar]: () => bookmarks.children(BAR),
    [DATA_CHANNELS.bookmarksState]: url => { const found = bookmarks.findByUrl(str(url)); return { bookmarked: Boolean(found), id: found ? found.id : null }; },
    [DATA_CHANNELS.bookmarksToggle]: (url, title) => bookmarks.toggle({ url: str(url), title: str(title, 512) }),
    [DATA_CHANNELS.bookmarksAdd]: item => bookmarks.add({ title: str(item && item.title, 512), url: str(item && item.url), ...target(item) }),
    [DATA_CHANNELS.bookmarksAddFolder]: item => bookmarks.addFolder({ title: str(item && item.title, 512), ...target(item) }),
    [DATA_CHANNELS.bookmarksUpdate]: (id, patch) => bookmarks.update(str(id, 80), {
      title: typeof (patch && patch.title) === 'string' ? patch.title : undefined, url: typeof (patch && patch.url) === 'string' ? patch.url : undefined,
    }),
    [DATA_CHANNELS.bookmarksMove]: (id, place) => (optionalId(place && place.parentId) ? bookmarks.move(str(id, 80), { parentId: place.parentId, index: optionalIndex(place.index) }) : null),
    [DATA_CHANNELS.bookmarksRemove]: id => bookmarks.remove(str(id, 80)),
    [DATA_CHANNELS.bookmarksRestore]: ids => bookmarks.restore(Array.isArray(ids) ? ids.slice(0, 5000).map(id => str(id, 80)) : []),
    [DATA_CHANNELS.bookmarksSearch]: text => bookmarks.search(str(text, 200)),
    [DATA_CHANNELS.importProfiles]: () => (chrome ? chrome.profiles() : []),
    [DATA_CHANNELS.importRun]: options => (chrome ? chrome.run({ profile: str(options && options.profile, 80), bookmarks: Boolean(options && options.bookmarks), history: Boolean(options && options.history) }) : null),
    [DATA_CHANNELS.historyQuery]: options => history.query({ text: str(options && options.text, 200), limit: Number.isInteger(options && options.limit) ? options.limit : undefined, before: Number.isInteger(options && options.before) ? options.before : null }),
    [DATA_CHANNELS.historyRemove]: id => history.removeVisit(id),
    [DATA_CHANNELS.historyClear]: range => history.clear(str(range, 20)),
    [DATA_CHANNELS.downloadsList]: () => downloads.list(exists),
    [DATA_CHANNELS.downloadsPause]: id => control.pause(str(id, 80)),
    [DATA_CHANNELS.downloadsResume]: id => control.resume(str(id, 80)),
    [DATA_CHANNELS.downloadsCancel]: id => control.cancel(str(id, 80)),
    [DATA_CHANNELS.downloadsRetry]: id => control.retry(str(id, 80)),
    [DATA_CHANNELS.downloadsShow]: id => control.showInFolder(str(id, 80)),
    [DATA_CHANNELS.downloadsRemove]: id => downloads.remove(str(id, 80)),
    [DATA_CHANNELS.downloadsClearFinished]: () => downloads.clearFinished(),
  };
}

// The functions behind SETTINGS_CHANNELS. `settings` is the object of browser-settings.js that the whole app shares, so a change counts at once
// for every window; a refused request, or one that cannot be written, leaves the previous choice.
function createSettingsApi({ settings, saveSettings, changed = () => {} }) {
  const state = () => ({ search: normalizeSearch(settings.search) });
  return {
    [SETTINGS_CHANNELS.state]: state,
    [SETTINGS_CHANNELS.setSearch]: request => {
      const result = changeSearch(settings.search, request);
      if (!result.ok) return { ok: false, error: result.error, ...state() };
      const previous = settings.search;
      settings.search = result.search;
      try { saveSettings(settings); } catch {
        settings.search = previous;
        return { ok: false, error: 'The setting could not be saved', ...state() };
      }
      changed();
      return { ok: true, ...state() };
    },
  };
}

// Several changes within a moment (the progress of a download) become one event.
function createNotifier(send, delayMs = 120) {
  const timers = new Map();
  return name => {
    if (timers.has(name)) return;
    timers.set(name, setTimeout(() => { timers.delete(name); send(name); }, delayMs));
  };
}

// The tab to show for a menu item that opens one of the browser's own pages: the tab that already shows it, else the blank tab in front, else a new tab.
function openInternal(browser, name) {
  const url = internalPageUrl(name);
  const shell = browser.frontWindow();
  if (!shell) { browser.openWindow({ startUrl: url }); return true; }
  const { tabs, activeId } = shell.tabs.list();
  const same = tabs.find(tab => internalPageName(tab.url) === name);
  if (same) return shell.tabs.activate(same.id);
  const active = tabs.find(tab => tab.id === activeId);
  if (active && (!active.url || active.url === ABOUT_BLANK)) return Boolean(shell.tabs.navigate(active.id, url));
  return Boolean(shell.tabs.create(url));
}

// createDataHost({ electron, session, browser, userData, settings, saveSettings, headless })
//   electron       { app, ipcMain, webContents, shell, Notification }
//   session        the profile's session (history and downloads are the profile's)
//   browser        the window manager (window.js)
//   settings       the object of browser-settings.js; its `bookmarksBar` and `search` are read and written here
// Returns { menuHandlers, stores, flush, stop }; menuHandlers go into createDispatcher({ handlers }).
function createDataHost({ electron, session, browser, userData, settings, saveSettings, headless = false, now = Date.now, extensionIds = () => [] }) {
  const { app, ipcMain, webContents, shell, Notification } = electron;
  const { installInternalPages } = require('./internal-pages');

  // Every window of the UI and every page of the browser's own that is open hears "ask again".
  const listeners = () => {
    const out = [];
    for (const each of browser.allShells()) if (!each.win.isDestroyed() && !each.win.webContents.isDestroyed()) out.push(each.win.webContents);
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed() && contents.session === session && isInternalPage(contents.getURL())) out.push(contents);
    }
    return out;
  };
  const notify = createNotifier(name => { for (const contents of listeners()) contents.send(DATA_EVENT_CHANNEL, { name, payload: {} }); });

  const bookmarkListeners = new Set(); // the sync with the engine (bookmark-sync.js, through bridge-host.js)
  const bookmarks = createBookmarkStore({ dir: userData, fs, onChange: () => { notify(DATA_EVENTS.bookmarks); for (const listener of bookmarkListeners) listener(); } });
  const history = createHistory({ file: historyFile(userData), onChange: () => notify(DATA_EVENTS.history) });
  const downloads = createDownloadList({ dir: userData, fs, onChange: () => notify(DATA_EVENTS.downloads) });

  installInternalPages(session);

  const front = () => browser.frontWindow();
  const control = watchDownloads({
    session,
    list: downloads,
    folder: () => app.getPath('downloads'),
    fs,
    shell,
    Notification: headless ? null : Notification,
    dock: app.dock || null,
    // The person is not looking at the tab that started it: no window has the focus, or another tab is in front.
    shouldNotify: contents => {
      const each = front();
      return !each || !each.win.isFocused() || each.tabs.activeContents() !== contents;
    },
  });

  // The history: every top-level navigation of a tab of the profile. The title arrives after the navigation and is stored on the address.
  const lastVisit = new Map(); // webContents id -> { url, time }
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== session) return;
    const owned = () => [...browser.allShells()].some(each => each.tabs.ownsContents(contents));
    const visit = url => {
      if (!owned()) return;
      const last = lastVisit.get(contents.id);
      const time = now();
      if (last && last.url === url && time - last.time < 3000) return; // a reload or a double event
      lastVisit.set(contents.id, { url, time });
      history.addVisit(url, '', time);
    };
    contents.on('did-navigate', (_navigation, url) => visit(url));
    contents.on('did-navigate-in-page', (_navigation, url, isMainFrame) => { if (isMainFrame) visit(url); });
    contents.on('page-title-updated', (_titleEvent, title) => { if (owned() && !contents.taErrorPage) history.setTitle(contents.getURL(), title); });
    contents.once('destroyed', () => lastVisit.delete(contents.id));
  });

  // The bookmarks bar: one profile-wide flag, kept in the settings file.
  browser.setBookmarksBar(settings.bookmarksBar === true);
  browser.onBookmarksBarChange(visible => { settings.bookmarksBar = visible; saveSettings(settings); });

  const chrome = createChromeImporter({ dir: chromeDir({ env: process.env }), bookmarks, history });
  const api = createDataApi({ bookmarks, history, downloads, control, chrome, exists: file => fs.existsSync(file) });

  // A request counts when it comes from a UI window, or from the main frame of a tab that shows one of the browser's own pages.
  const internalPageOf = event => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || event.sender.session !== session) return null;
    return internalPageName(frame.url);
  };
  const fromInternalPage = event => internalPageOf(event) !== null;
  const settingsApi = createSettingsApi({ settings, saveSettings, changed: () => notify(DATA_EVENTS.settings) });
  function registerIpc() {
    for (const [channel, run] of Object.entries(api)) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!browser.shellOf(event) && !fromInternalPage(event)) throw new Error('Not allowed');
        return run(...args);
      });
    }
    for (const [channel, run] of Object.entries(settingsApi)) {
      ipcMain.handle(channel, (event, ...args) => {
        if (internalPageOf(event) !== 'settings') throw new Error('Not allowed');
        return run(...args);
      });
    }
    ipcMain.handle(SITE_CHANNELS.clear, (event, options) => {
      if (internalPageOf(event) !== 'history') throw new Error('Not allowed');
      return clearBrowsingData(options && typeof options === 'object' ? options : {}, { history, downloads, session, extensionIds, now });
    });
    // UI windows only: the suggestions and the overlay switch.
    ipcMain.handle(CHROME_CHANNELS.suggest, (event, text) => {
      if (!browser.shellOf(event)) throw new Error('Not allowed');
      return suggestions({ text: str(text, 200), bookmarks, history });
    });
    ipcMain.handle(CHROME_CHANNELS.overlay, (event, open) => {
      const each = browser.shellOf(event);
      if (!each) throw new Error('Not allowed');
      each.tabs.setCovered(open === true);
      return true;
    });
  }
  registerIpc();

  const menuHandlers = {
    openSettings: () => { openInternal(browser, 'settings'); },
    openHistory: () => { openInternal(browser, 'history'); },
    openDownloads: () => { openInternal(browser, 'downloads'); },
    openBookmarks: () => { openInternal(browser, 'bookmarks'); },
    openImport: () => { openInternal(browser, 'import'); },
    // Cmd+D: bookmarks the page in front (it does nothing when it is bookmarked already, as in Chrome the bubble only edits).
    bookmarkThisPage: () => {
      const each = front();
      if (!each) return;
      const { tabs, activeId } = each.tabs.list();
      const tab = tabs.find(item => item.id === activeId);
      if (tab && !bookmarks.findByUrl(tab.url)) bookmarks.add({ title: tab.title, url: tab.url, parentId: BAR });
    },
  };

  return {
    menuHandlers,
    stores: { bookmarks, history, downloads },
    onBookmarksChange: listener => { bookmarkListeners.add(listener); },
    control,
    flush: () => { downloads.flush(); },
    stop: () => { history.close(); },
  };
}

module.exports = { createDataApi, createSettingsApi, createNotifier, openInternal, createDataHost };
