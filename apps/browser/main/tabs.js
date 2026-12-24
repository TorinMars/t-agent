'use strict';
// The tabs of one window: each tab is a WebContentsView stacked over the window's own page (the browser's UI), under the UI's top strip.
// The list, the active tab and the rules for addresses and window.open are the pure logic of tab-model.js; this file is the Electron part:
// creating and destroying views, sizing and stacking them, wiring each tab's events, and handling window.open.
// "Phase 1 in detail" in docs/design/browser-app.md and "Process model" in docs/design/browser-app-shell.md; the pattern of the window.open policy follows min's viewManager.js (read, not copied).
const { WebContentsView } = require('electron');
const { TabList, historyDirection, ABOUT_BLANK, normalizeInput, windowOpenDecision, tabMayLoad, isInternalPage, internalPageName, NEW_TAB_URL, EXTENSION_PAGE, viewSourceUrl, isViewSourceUrl } = require('./tab-model');
const { EVENTS } = require('./ipc-surface');

// A tab is untrusted web content: no Node, isolated from the page's world, sandboxed, and given no preload.
const TAB_WEB_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
});

// Runs in the page: true when the focused element takes text (so Cmd+Left / Cmd+Right belong to it). A focused frame counts as editable
// because its content cannot be inspected from here; the safe answer is to leave the key alone.
const FOCUS_IS_EDITABLE = function focusIsEditable() {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'IFRAME' || tag === 'EMBED' || el.isContentEditable;
}.toString();

const POPUP_SIZE = Object.freeze({ width: 520, height: 640 });

// createTabs({ win, session, topInset, emit, onEmpty, allocateId, windowId, onTabClosed })
//   win          the BrowserWindow whose contentView holds the tab views
//   session      the profile's session (every tab shares it)
//   topInset     the height in px of the UI strip above the tabs
//   emit         (name, payload) tells the UI; the names are EVENTS of ipc-surface.js
//   onEmpty      called when the last tab closed or left for another window
//   allocateId   one counter for every window of the browser, so a tab keeps its id when it moves (item 1.2)
//   windowId     this window's id in the window manager (window.js)
//   onTabClosed  ({ url, title, windowId, index }) is called for a tab the person closed, for the closed-tab stack
//   observer     optional { added(contents, win), activated(contents) } for the extension host (item E.1): it hears about every tab's web contents
//                (also one that moved here from another window, and a restored tab that is not loaded yet) and about the active tab
//   onNewWindow  optional (url) => opens a browser window with this address (Shift+click on a link)
//   searchUrl    optional () => the address with %s for a search (the person's search engine), asked each time typed text is read
//   pageMenu     optional (tabId, contents, params) for the context-menu event of a tab's page (context-menu.js)
function createTabs({ win, session, topInset, emit, onEmpty, allocateId, windowId = null, onTabClosed = null, observer = null, searchUrl = null, pageMenu = null, onNewWindow = null }) {
  // What typed text means: an address, or a search with the engine chosen now.
  const typedTarget = input => normalizeInput(input, searchUrl ? { searchUrl: searchUrl() } : undefined);

  const model = new TabList({ allocateId });
  const views = new Map(); // tab id -> WebContentsView
  const unwires = new Map(); // tab id -> a function that removes the listeners wire() put on the tab's contents
  const pending = new Set(); // ids of restored tabs whose page is not loaded yet (it loads when the tab is first shown)
  const sourceTabs = new Set(); // ids of "view source" tabs (the only tabs that may load a view-source: address)
  const agentTabs = new Set(); // item 2.2: ids of tabs an agent session is working in now (the strip marks them; the flag is not saved)
  const covers = new Map(); // tab id -> a view drawn over that tab's page (a crashed tab, site-host.js)
  let fullScreenId = null; // the tab whose page is in full screen: it takes the whole window
  let destroyed = false;
  let covered = false; // item 1.5: the address suggestions are open, so the page in front is hidden and the UI beneath shows the list
  let banner = 0; // item 2.5: the height of the session banner above the page
  let rightInset = 0; // item 2.5: the width of the session panel beside the page
  let overlay = null; // item 2.5: the gate's view above the page in front (overlay.js)

  // True when the patch changed something of the tab (an event is sent only then).
  const update = (id, patch) => {
    const changed = model.update(id, patch);
    return Boolean(changed && changed.length);
  };

  const contentsOf = id => {
    const view = views.get(id);
    // (A view whose contents are gone has no webContents at all.)
    return view?.webContents && !view.webContents.isDestroyed() ? view.webContents : null;
  };

  // The tab area: everything of the window below the UI strip.
  function layout() {
    if (destroyed || win.isDestroyed()) return;
    const { width, height } = win.contentView.getBounds();
    const top = topInset + banner;
    const bounds = { x: 0, y: top, width: Math.max(0, width - rightInset), height: Math.max(0, height - top) };
    const whole = { x: 0, y: 0, width, height };
    for (const [id, view] of views) view.setBounds(id === fullScreenId ? whole : bounds);
    for (const [id, view] of covers) view.setBounds(id === fullScreenId ? whole : bounds);
    if (overlay) overlay.setBounds(bounds);
  }

  // Full screen is left when the tab is no longer in front, or when something of the window has to lie over the page.
  function leaveFullScreen() {
    const contents = fullScreenId === null ? null : contentsOf(fullScreenId);
    if (contents) contents.executeJavaScript('document.exitFullscreen().catch(() => {})').catch(() => {});
  }

  // Only the active tab is visible, and it is the topmost child (adding a view again moves it to the top of the stack).
  function stack() {
    // (A page that is gone may still be listed for a moment, while closes finish one after the other; its view cannot be added again.)
    const active = contentsOf(model.activeId) ? views.get(model.activeId) : null;
    for (const [id, view] of views) view.setVisible(id === model.activeId && !covered);
    if (active) win.contentView.addChildView(active);
    for (const [id, view] of covers) { view.setVisible(id === model.activeId && !covered); if (id === model.activeId) win.contentView.addChildView(view); }
    // Item 2.5: the gate's overlay lies above the page in front.
    if (overlay) { overlay.setVisible(Boolean(active) && !covered); win.contentView.addChildView(overlay); }
  }

  function pushNavigationState(id) {
    const contents = contentsOf(id);
    if (!contents) return;
    const history = contents.navigationHistory;
    const raw = contents.getURL();
    const patch = { url: (internalPageName(raw) === 'newtab' ? '' : raw) || ABOUT_BLANK, canGoBack: history.canGoBack(), canGoForward: history.canGoForward() };
    if (update(id, patch)) emit(EVENTS.url, { id, ...patch });
  }

  // Cmd+Left / Cmd+Right go Back / Forward unless the keyboard is in an editable field (there they mean line start / line end, as in Chrome).
  // They are not menu accelerators for that reason: an accelerator would take the key from the field. The page still gets the key.
  // Electron cannot decide synchronously, so the page is asked and the navigation follows the answer.
  function historyKey(id, contents, input) {
    const direction = historyDirection(input);
    if (!direction) return;
    contents.executeJavaScript(`(${FOCUS_IS_EDITABLE})()`, true).then(editable => {
      if (editable || id !== model.activeId) return;
      if (direction === 'back') { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); }
      else if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
    }).catch(() => {});
  }

  // No path may send a tab's main frame to an address tabMayLoad() refuses (file:, javascript:, ...): not a page, not a redirect, and not code
  // that calls loadURL itself, such as the extension library's chrome.tabs.update. One place, the rule of tab-model.js.
  function guardNavigation(contents, source = false) {
    const loadURL = contents.loadURL.bind(contents);
    contents.loadURL = (url, options) => (tabMayLoad(url) || (source && isViewSourceUrl(url)) ? loadURL(url, options) : Promise.reject(new Error(`This address cannot be opened in a tab: ${String(url).slice(0, 80)}`)));
    // A page, a redirect or a script may not send a tab to one of the browser's own pages (tagent-browser://), unless the tab is on one already.
    const refuse = (event, url) => { if (!tabMayLoad(url) || (isInternalPage(url) && !isInternalPage(contents.getURL()))) event.preventDefault(); };
    contents.on('will-navigate', (event, url) => refuse(event, url));
    contents.on('will-redirect', (event, url) => refuse(event, url));
    contents.on('will-frame-navigate', event => { if (event.isMainFrame) refuse(event, event.url); });
  }

  // Pinned, muted and playing sound: one event with all three.
  function flags(id, patch) {
    if (!update(id, patch)) return false;
    const tab = model.get(id);
    emit(EVENTS.flags, { id, pinned: tab.pinned, muted: tab.muted, audible: tab.audible });
    return true;
  }

  // Pins or unpins: a pinned tab moves to the end of the pinned ones, an unpinned one to the start of the others.
  function setPinned(id, pinned) {
    const from = model.indexOf(id);
    if (from < 0 || model.get(id).pinned === (pinned === true)) return false;
    const to = model.setPinned(id, pinned === true);
    const tab = model.get(id);
    emit(EVENTS.flags, { id, pinned: tab.pinned, muted: tab.muted, audible: tab.audible });
    if (to !== from) emit(EVENTS.moved, { id, index: to });
    return true;
  }

  function setMuted(id, muted) {
    const contents = contentsOf(id);
    if (!contents) return false;
    contents.setAudioMuted(muted === true);
    flags(id, { muted: muted === true });
    return true;
  }

  // Returns a function that removes every listener again: a tab that moves to another window is wired anew by that window.
  function wire(id, contents) {
    const handlers = [];
    const on = (event, listener) => { contents.on(event, listener); handlers.push([event, listener]); };
    on('page-title-updated', (_event, title) => {
      if (internalPageName(contents.getURL()) === 'newtab') return; // an empty tab has no title
      if (update(id, { title })) emit(EVENTS.title, { id, title });
    });
    on('page-favicon-updated', (_event, favicons) => {
      const favicon = favicons && favicons.length ? favicons[0] : null;
      if (update(id, { favicon })) emit(EVENTS.favicon, { id, favicon });
    });
    on('did-start-loading', () => { if (update(id, { loading: true })) emit(EVENTS.loading, { id, loading: true }); });
    on('did-stop-loading', () => {
      if (update(id, { loading: false })) emit(EVENTS.loading, { id, loading: false });
      pushNavigationState(id);
    });
    on('did-navigate', () => pushNavigationState(id));
    on('did-navigate-in-page', () => pushNavigationState(id));
    on('did-create-window', popup => adoptPopup(popup, id));
    on('enter-html-full-screen', () => { fullScreenId = id; layout(); });
    on('leave-html-full-screen', () => { if (fullScreenId === id) fullScreenId = null; layout(); });
    on('before-input-event', (event, input) => { if (input.type === 'keyDown' && input.key === 'Escape' && fullScreenId === id) { event.preventDefault(); leaveFullScreen(); } });
    contents.setWindowOpenHandler(details => handleWindowOpen(id, details));
    on('audio-state-changed', event => flags(id, { audible: Boolean(event && event.audible) }));
    if (pageMenu) on('context-menu', (_event, params) => pageMenu(id, contents, params));
    on('before-input-event', (_event, input) => historyKey(id, contents, input));
    return () => {
      if (contents.isDestroyed()) return;
      for (const [event, listener] of handlers) contents.removeListener(event, listener);
    };
  }

  // A plain link or window.open(url) becomes a tab next to the opener; window.open with features may open a real popup window.
  function handleWindowOpen(openerId, details) {
    const decision = windowOpenDecision({ url: details.url, features: details.features, disposition: details.disposition });
    if (decision === 'deny') {
      contentsOf(openerId)?.emit('ta-refused-open', details.url); // site-host.js: a link for another application
      return { action: 'deny' };
    }
    if (decision === 'window' && onNewWindow) {
      setImmediate(() => onNewWindow(details.url));
      return { action: 'deny' };
    }
    if (decision === 'tab' || decision === 'window') {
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
  // text is something a tab must not load. Options: `afterId` / `index` place it, `activate: false` opens it in the background, and
  // `lazy: true` (session restore) keeps the page unloaded until the tab is first shown, with `title` as the title meanwhile.
  //   `extensionPage: true` (only for the extension host, item E.1) also accepts the address of an extension's own page (chrome-extension://<id>/...).
  //   `pinned` makes a pinned tab. `viewSource: true` (menu items only) opens view-source: of an http(s) address. `internal: true` keeps the
  //   query of one of the browser's own pages. `history: { entries, index }` (Duplicate) loads a copied back and forward list instead.
  function create(input, { afterId = null, index = null, activate = true, lazy = false, title = '', extensionPage = false, pinned = false, viewSource = false, internal = false, history = null } = {}) {
    if (destroyed) return null;
    let url = ABOUT_BLANK;
    if (extensionPage && EXTENSION_PAGE.test(String(input))) {
      url = String(input);
    } else if (viewSource) {
      url = viewSourceUrl(input);
      if (!url) return null;
    } else if (internal && isInternalPage(input)) {
      url = String(input);
    } else if (input) {
      const target = typedTarget(input);
      if (!target || target.kind === 'blocked') return null;
      url = target.url;
    }
    const tab = model.add({ url, title, pinned }, { afterId, index, activate });
    const view = new WebContentsView({ webPreferences: { ...TAB_WEB_PREFERENCES, session } });
    guardNavigation(view.webContents, viewSource);
    if (viewSource) sourceTabs.add(tab.id);
    views.set(tab.id, view);
    unwires.set(tab.id, wire(tab.id, view.webContents));
    win.contentView.addChildView(view);
    layout();
    if (observer) observer.added(view.webContents, win);
    emit(EVENTS.created, { tab, index: model.indexOf(tab.id) });
    if (lazy && url !== ABOUT_BLANK) pending.add(tab.id);
    if (activate || model.activeId === tab.id) setActive(tab.id, { announce: true });
    else stack();
    if (history) view.webContents.navigationHistory.restore(history).catch(() => {});
    else if (url !== ABOUT_BLANK && !lazy) view.webContents.loadURL(url).catch(() => {}); // a failed load is reported by did-fail-load, not here
    // Nothing asked for: the New Tab page. A tab asked to show about:blank stays really blank.
    if (!input && !history) view.webContents.loadURL(NEW_TAB_URL).catch(() => {});
    return tab;
  }

  // A restored tab's page loads the first time it is shown (a session of fifty tabs does not load fifty pages at the start).
  function loadPending(id) {
    if (!pending.delete(id)) return;
    const contents = contentsOf(id);
    const tab = model.get(id);
    if (contents && tab) contents.loadURL(tab.url).catch(() => {});
  }

  function setActive(id, { announce = false } = {}) {
    if (!model.has(id)) return false;
    const changed = model.activeId !== id;
    if (changed && fullScreenId !== null && fullScreenId !== id) leaveFullScreen();
    model.activate(id);
    stack();
    loadPending(id);
    const contents = contentsOf(id);
    if (observer && contents) observer.activated(contents);
    // A blank tab leaves the focus to the UI (the address field); a page takes it.
    if (contents && model.get(id).url !== ABOUT_BLANK) contents.focus();
    else if ((changed || announce) && !win.isDestroyed()) win.webContents.focus(); // Cmd+T while a page has the keyboard
    if (changed || announce) emit(EVENTS.activated, { id });
    return true;
  }

  function setCover(id, view) {
    const old = covers.get(id);
    if (old === view || !model.has(id) && view) return;
    if (old) {
      covers.delete(id);
      if (!win.isDestroyed()) win.contentView.removeChildView(old);
      if (old.webContents && !old.webContents.isDestroyed()) old.webContents.close();
    }
    if (view) { covers.set(id, view); win.contentView.addChildView(view); layout(); }
    stack();
  }

  function destroyView(id) {
    if (fullScreenId === id) fullScreenId = null;
    const gone = covers.get(id);
    if (gone) {
      covers.delete(id);
      if (!win.isDestroyed()) win.contentView.removeChildView(gone);
      if (gone.webContents && !gone.webContents.isDestroyed()) gone.webContents.close();
    }
    const view = views.get(id);
    views.delete(id);
    pending.delete(id);
    agentTabs.delete(id);
    sourceTabs.delete(id);
    unwires.delete(id);
    if (!view) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
  }

  // After a tab left the list (closed or moved away): tell the UI, and pick the next active tab or report that the window is empty.
  function afterRemoval(id, result, eventPayload) {
    emit(EVENTS.closed, { id, ...eventPayload });
    if (result.activeId === null) { if (onEmpty) onEmpty(); } else if (result.activeChanged) setActive(result.activeId, { announce: true }); // the UI forgot the active tab with the closed one
  }

  // A close of the person's own: a page that asked to be told (beforeunload) gets the chance to ask (site-host.js draws the question).
  function close(id, { ask = false } = {}) {
    const contents = ask && !pending.has(id) ? contentsOf(id) : null;
    if (contents && /^https?:/i.test(contents.getURL()) && !contents.isCrashed()) {
      // A page that does not answer at all must not keep its tab open for good. (The question itself is a modal dialog that holds this
      // process, and its answer is emitted before a timer can run.)
      const stuck = setTimeout(() => { if (!destroyed && views.has(id) && contentsOf(id) === contents) close(id); }, 3000);
      const answered = () => clearTimeout(stuck);
      contents.once('ta-leave-answered', answered);
      contents.once('destroyed', () => { clearTimeout(stuck); setImmediate(() => { if (!destroyed) close(id); }); });
      contents.taPersonClose = true;
      contents.close({ waitForBeforeUnload: true });
      return true;
    }
    const tab = model.get(id);
    const result = model.close(id);
    if (!result) return false;
    if (onTabClosed) onTabClosed({ url: tab.url, title: tab.title, windowId, index: result.index, pinned: tab.pinned });
    destroyView(id);
    afterRemoval(id, result, {});
    return true;
  }

  // Reorders inside this window. Returns the new place, or null for an unknown tab.
  function move(id, toIndex) {
    const from = model.indexOf(id);
    const to = model.move(id, toIndex);
    if (to < 0) return null;
    if (to !== from) emit(EVENTS.moved, { id, index: to });
    return to;
  }

  // Takes a tab out of this window without closing it: its view stays alive (the page keeps running, with its history) and the caller hands
  // it to another window's adopt(). Returns { tab, view, pending } or null for an unknown tab. This window closes when it was its only tab.
  function release(id) {
    const view = views.get(id);
    if (!view) return null;
    const unwire = unwires.get(id);
    if (unwire) unwire();
    const wasPending = pending.has(id);
    const cover = covers.get(id) || null;
    if (cover) { covers.delete(id); if (!win.isDestroyed()) win.contentView.removeChildView(cover); }
    if (fullScreenId === id) { leaveFullScreen(); fullScreenId = null; }
    const result = model.close(id);
    views.delete(id);
    unwires.delete(id);
    pending.delete(id);
    agentTabs.delete(id);
    const wasSource = sourceTabs.delete(id);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    afterRemoval(id, result, { moved: true });
    return { tab: result.closed, view, pending: wasPending, source: wasSource, cover };
  }

  // The other half of release(): a tab (with its view) from another window joins this one at a place of the list.
  function adopt({ tab, view, pending: wasPending = false, source = false, cover = null }, { index = null, activate = true } = {}) {
    if (destroyed || view.webContents.isDestroyed()) return false;
    const place = model.insert(tab, index, { activate });
    if (place < 0) return false;
    if (source) sourceTabs.add(tab.id);
    views.set(tab.id, view);
    unwires.set(tab.id, wire(tab.id, view.webContents));
    if (wasPending) pending.add(tab.id);
    win.contentView.addChildView(view);
    if (cover) { covers.set(tab.id, cover); win.contentView.addChildView(cover); }
    layout();
    if (observer) observer.added(view.webContents, win);
    emit(EVENTS.created, { tab: model.get(tab.id), index: place, moved: true });
    if (activate || model.activeId === tab.id) setActive(tab.id, { announce: true });
    else stack();
    return true;
  }

  // Returns the URL that was loaded, or null for text that a tab must not load.
  function navigate(id, input) {
    const contents = contentsOf(id);
    const target = typedTarget(input);
    if (!contents || !target || target.kind === 'blocked' || !tabMayLoad(target.url)) return null;
    pending.delete(id);
    contents.loadURL(target.url).catch(() => {});
    return target.url;
  }

  const act = (id, run) => {
    const contents = contentsOf(id);
    if (!contents) return false;
    run(contents);
    return true;
  };

  function reload(id) {
    if (pending.has(id)) { loadPending(id); return contentsOf(id) !== null; }
    return act(id, contents => contents.reload());
  }

  // What the session file keeps of this window: the tabs in order (address and title) and the place of the active one.
  function sessionState() {
    const { tabs, activeId } = model.snapshot();
    return { tabs: tabs.map(tab => ({ url: tab.url, title: tab.title, ...(tab.pinned ? { pinned: true } : {}) })), activeIndex: Math.max(0, tabs.findIndex(tab => tab.id === activeId)) };
  }

  // The tabs for the closed-tab stack when the whole window is closed, from the last tab to the first, so that reopening them one after
  // the other brings the first one back first.
  function closedEntries() {
    return model.snapshot().tabs.map((tab, index) => ({ url: tab.url, title: tab.title, windowId, index, pinned: tab.pinned })).reverse();
  }

  function destroy() {
    destroyed = true;
    overlay = null;
    for (const id of [...views.keys()]) destroyView(id);
  }

  return {
    create,
    close,
    activate: id => setActive(id),
    navigate,
    back: id => act(id, contents => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); }),
    forward: id => act(id, contents => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); }),
    reload,
    move,
    setPinned,
    setMuted,
    // The back and forward list of a tab's page, or null when it cannot be copied (not loaded yet, or an address a tab may not load).
    historyOf(id) {
      const contents = contentsOf(id);
      if (!contents || pending.has(id)) return null;
      const nav = contents.navigationHistory;
      const entries = nav.getAllEntries();
      return entries.length && entries.every(entry => tabMayLoad(entry.url)) ? { entries, index: nav.getActiveIndex() } : null;
    },
    release,
    setCover,
    // The loaded web pages of this window (site-host.js asks them before the window closes).
    unloadCandidates: () => [...views.keys()].filter(id => !pending.has(id)).map(id => ({ id, contents: contentsOf(id) }))
      .filter(item => item.contents && /^https?:/i.test(item.contents.getURL()) && !item.contents.isCrashed()),
    setCertificateError(id, on) {
      if (!model.has(id) || !update(id, { certificateError: on === true })) return false;
      emit(EVENTS.security, { id, certificateError: on === true });
      return true;
    },
    adopt,
    list: () => { const snapshot = model.snapshot(); return { ...snapshot, tabs: snapshot.tabs.map(tab => (agentTabs.has(tab.id) ? { ...tab, agent: true } : tab)), windowId }; },
    // Item 2.2 (bridge-host.js): marks or unmarks the tab an agent session is working in.
    setAgent(id, on) {
      if (!model.has(id) || agentTabs.has(id) === (on === true)) return false;
      if (on === true) agentTabs.add(id); else agentTabs.delete(id);
      emit(EVENTS.agent, { id, agent: on === true });
      return true;
    },
    has: id => model.has(id),
    count: () => model.tabs.length,
    sessionState,
    closedEntries,
    activeContents: () => contentsOf(model.activeId), // the active tab's web contents, for the menu (zoom, find, print, ...)
    // For the extension host (item E.1): the web contents of a tab, the tab of a web contents (with its place and whether its page is not loaded yet).
    contentsFor: contentsOf,
    tabOf: contents => {
      const id = [...views].find(([, view]) => view.webContents === contents);
      if (!id) return null;
      const tab = model.get(id[0]);
      return tab ? { ...tab, index: model.indexOf(id[0]), active: model.activeId === id[0], pending: pending.has(id[0]) } : null;
    },
    layout,
    isPageFullScreen: () => fullScreenId !== null, // a video in full screen: no dialog comes up over it (update-host.js)
    // Item 1.4: the UI strip grows or shrinks (the bookmarks bar); the tab views follow at once.
    setTopInset(value) { topInset = value; layout(); },
    // Item 1.5: hides the active tab's page while the address suggestions are open (a web view cannot be drawn over); false shows it again.
    setCovered(value) { covered = value === true; stack(); },
    // Item 2.5 (overlay.js): the banner and the panel take room from the page; the overlay view goes above the page in front.
    setBannerHeight(value) { if (banner !== value) { if (value) leaveFullScreen(); banner = value; layout(); } },
    setRightInset(value) { if (rightInset !== value) { rightInset = value; layout(); } },
    setOverlayView(view) {
      if (overlay === view) return;
      if (view) leaveFullScreen();
      if (overlay && !win.isDestroyed()) win.contentView.removeChildView(overlay);
      overlay = view;
      if (overlay) { win.contentView.addChildView(overlay); layout(); }
      stack();
    },
    destroy,
    ownsContents: contents => [...views.values()].some(view => view.webContents === contents),
  };
}

module.exports = { createTabs, TAB_WEB_PREFERENCES };
