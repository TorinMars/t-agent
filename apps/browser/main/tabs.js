'use strict';
// The tabs of one window: each tab is a WebContentsView stacked over the window's own page (the browser's UI), under the UI's top strip.
// The list, the active tab and the rules for addresses and window.open are the pure logic of tab-model.js; this file is the Electron part:
// creating and destroying views, sizing and stacking them, wiring each tab's events, and handling window.open.
// "Phase 1 in detail" and "Process model" in docs/design/browser-app.md; the pattern of the window.open policy follows min's viewManager.js (read, not copied).
const { WebContentsView } = require('electron');
const { TabList, ABOUT_BLANK, normalizeInput, isAllowedUrl, windowOpenDecision } = require('./tab-model');
const { EVENTS } = require('./ipc-surface');

// A tab is untrusted web content: no Node, isolated from the page's world, sandboxed, and given no preload.
const TAB_WEB_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
});

const POPUP_SIZE = Object.freeze({ width: 520, height: 640 });

// createTabs({ win, session, topInset, emit, onEmpty })
//   win       the BrowserWindow whose contentView holds the tab views
//   session   the profile's session (every tab shares it)
//   topInset  the height in px of the UI strip above the tabs
//   emit      (name, payload) tells the UI; the names are EVENTS of ipc-surface.js
//   onEmpty   called when the last tab closed
function createTabs({ win, session, topInset, emit, onEmpty }) {
  const model = new TabList();
  const views = new Map(); // tab id -> WebContentsView
  let destroyed = false;

  // True when the patch changed something of the tab (an event is sent only then).
  const update = (id, patch) => {
    const changed = model.update(id, patch);
    return Boolean(changed && changed.length);
  };

  const contentsOf = id => {
    const view = views.get(id);
    return view && !view.webContents.isDestroyed() ? view.webContents : null;
  };

  // The tab area: everything of the window below the UI strip.
  function layout() {
    if (destroyed || win.isDestroyed()) return;
    const { width, height } = win.contentView.getBounds();
    const bounds = { x: 0, y: topInset, width, height: Math.max(0, height - topInset) };
    for (const view of views.values()) view.setBounds(bounds);
  }

  // Only the active tab is visible, and it is the topmost child (adding a view again moves it to the top of the stack).
  function stack() {
    const active = views.get(model.activeId);
    for (const [id, view] of views) view.setVisible(id === model.activeId);
    if (active) win.contentView.addChildView(active);
  }

  function pushNavigationState(id) {
    const contents = contentsOf(id);
    if (!contents) return;
    const history = contents.navigationHistory;
    const patch = { url: contents.getURL() || ABOUT_BLANK, canGoBack: history.canGoBack(), canGoForward: history.canGoForward() };
    if (update(id, patch)) emit(EVENTS.url, { id, ...patch });
  }

  function wire(id, contents) {
    contents.on('page-title-updated', (_event, title) => {
      if (update(id, { title })) emit(EVENTS.title, { id, title });
    });
    contents.on('page-favicon-updated', (_event, favicons) => {
      const favicon = favicons && favicons.length ? favicons[0] : null;
      if (update(id, { favicon })) emit(EVENTS.favicon, { id, favicon });
    });
    contents.on('did-start-loading', () => { if (update(id, { loading: true })) emit(EVENTS.loading, { id, loading: true }); });
    contents.on('did-stop-loading', () => {
      if (update(id, { loading: false })) emit(EVENTS.loading, { id, loading: false });
      pushNavigationState(id);
    });
    contents.on('did-navigate', () => pushNavigationState(id));
    contents.on('did-navigate-in-page', () => pushNavigationState(id));
    contents.setWindowOpenHandler(details => handleWindowOpen(id, details));
  }

  // A plain link or window.open(url) becomes a tab next to the opener; window.open with features may open a real popup window.
  function handleWindowOpen(openerId, details) {
    const decision = windowOpenDecision({ url: details.url, features: details.features, disposition: details.disposition });
    if (decision === 'deny') return { action: 'deny' };
    if (decision === 'tab') {
      create(details.url, { afterId: openerId, activate: details.disposition !== 'background-tab' });
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: POPUP_SIZE.width,
        height: POPUP_SIZE.height,
        parent: win,
        autoHideMenuBar: true,
        webPreferences: { ...TAB_WEB_PREFERENCES },
      },
    };
  }

  // Popup windows follow the same rules as a tab: a link inside one opens as a tab of the window that made the popup.
  function adoptPopup(popup, openerId) {
    popup.webContents.setWindowOpenHandler(details => handleWindowOpen(openerId, details));
  }

  // `input` is what the UI sends: a URL, a host or a search; empty opens about:blank. Returns the new tab's snapshot, or null when the
  // text is something a tab must not load.
  function create(input, { afterId = null, activate = true } = {}) {
    if (destroyed) return null;
    let url = ABOUT_BLANK;
    if (input) {
      const target = normalizeInput(input);
      if (!target || target.kind === 'blocked') return null;
      url = target.url;
    }
    const tab = model.add({ url }, { afterId, activate });
    const view = new WebContentsView({ webPreferences: { ...TAB_WEB_PREFERENCES, session } });
    views.set(tab.id, view);
    wire(tab.id, view.webContents);
    view.webContents.on('did-create-window', popup => adoptPopup(popup, tab.id));
    win.contentView.addChildView(view);
    layout();
    emit(EVENTS.created, { tab, index: model.indexOf(tab.id) });
    if (activate || model.activeId === tab.id) setActive(tab.id, { announce: true });
    else stack();
    if (url !== ABOUT_BLANK) view.webContents.loadURL(url).catch(() => {}); // a failed load is reported by did-fail-load, not here
    return tab;
  }

  function setActive(id, { announce = false } = {}) {
    if (!model.has(id)) return false;
    const changed = model.activeId !== id;
    model.activate(id);
    stack();
    const contents = contentsOf(id);
    // A blank tab leaves the focus to the UI (the address field); a page takes it.
    if (contents && model.get(id).url !== ABOUT_BLANK) contents.focus();
    if (changed || announce) emit(EVENTS.activated, { id });
    return true;
  }

  function destroyView(id) {
    const view = views.get(id);
    views.delete(id);
    if (!view) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  function close(id) {
    const result = model.close(id);
    if (!result) return false;
    destroyView(id);
    emit(EVENTS.closed, { id });
    if (result.activeId === null) { if (onEmpty) onEmpty(); } else if (result.activeChanged) setActive(result.activeId);
    return true;
  }

  // Returns the URL that was loaded, or null for text that a tab must not load.
  function navigate(id, input) {
    const contents = contentsOf(id);
    const target = normalizeInput(input);
    if (!contents || !target || target.kind === 'blocked' || !isAllowedUrl(target.url)) return null;
    contents.loadURL(target.url).catch(() => {});
    return target.url;
  }

  const act = (id, run) => {
    const contents = contentsOf(id);
    if (!contents) return false;
    run(contents);
    return true;
  };

  function destroy() {
    destroyed = true;
    for (const id of [...views.keys()]) destroyView(id);
  }

  return {
    create,
    close,
    activate: id => setActive(id),
    navigate,
    back: id => act(id, contents => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); }),
    forward: id => act(id, contents => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); }),
    reload: id => act(id, contents => contents.reload()),
    list: () => model.snapshot(),
    activeContents: () => contentsOf(model.activeId), // the active tab's web contents, for the menu (zoom, find, print, ...)
    layout,
    destroy,
    ownsContents: contents => [...views.values()].some(view => view.webContents === contents),
  };
}

module.exports = { createTabs, TAB_WEB_PREFERENCES };
