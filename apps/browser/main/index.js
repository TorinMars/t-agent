'use strict';
// T-Agent Browser, main process: the skeleton of item 1.1 (docs/design/browser-app.md, "Phase plan").
// Run it with `npm start` in apps/browser (see README.md). Environment variables, all optional:
//   TAGENT_BROWSER_USER_DATA   the folder of the profile (default: ~/Library/Application Support/T-Agent Browser), used by tests
//   TAGENT_BROWSER_START_URL   the page of the first tab (default: a blank page)
//   TAGENT_BROWSER_HEADLESS=1  show no window and no Dock icon (the Playwright smoke test)
// The flag --self-test (scripts/build-browser-app.js runs the packaged app with it): start as usual, check that a window exists, print one
// "T-Agent Browser self-test: ok" line and quit. Use it with TAGENT_BROWSER_USER_DATA pointing at a scratch folder.
const path = require('node:path');
const { app, session, dialog } = require('electron');
const { createBrowser } = require('./window');
const { createDispatcher, installMenu } = require('./menu');
const { createZoomStore } = require('./zoom-store');
const { windowFacade, registerPageIpc, watchTabs } = require('./page-actions');
const { isAllowedUrl } = require('./tab-model');
const { loadSettings, saveSettings } = require('./browser-settings');
const { searchTemplate } = require('./search-engines');
const { ExtensionStore, LIST_FILE } = require('./extension-store');
const { createPermissionPolicy } = require('./permissions');
const { createExtensionHost } = require('./extensions');
const { registerInternalScheme } = require('./internal-pages');
const { createDataHost, openInternal } = require('./data-host');
const { createBridgeHost } = require('./bridge-host'); // item 2.2
const { createUpdateHost } = require('./update-host');
const { createDiagnostics } = require('./diag-host');
const { createDebugLog } = require('./debug-log-host');
const { createPopup } = require('./popup-menu');
const { createPageMenu } = require('./context-menu');
const { createTabMenus, tabMenuHandlers } = require('./tab-menus');
const { createBookmarkMenus } = require('./bookmark-menus');
const { chosenPaths } = require('./downloads');

registerInternalScheme(); // item 1.5: tagent-browser:// must be declared before the app is ready

// The profile lives in the app's own folder, never in the folders of the T-Agent engine (its data home): userData is
// ~/Library/Application Support/T-Agent Browser (the productName), and the profile's cookies and storage are in its "Default" folder.
if (process.env.TAGENT_BROWSER_USER_DATA) app.setPath('userData', path.resolve(process.env.TAGENT_BROWSER_USER_DATA));
app.setPath('sessionData', path.join(app.getPath('userData'), 'Default'));

const PROFILE_PARTITION = 'persist:tagent-browser';
const headless = process.env.TAGENT_BROWSER_HEADLESS === '1';
const selfTest = process.argv.includes('--self-test');
// Item 1.6 (links.js): one instance per profile; a second launch hands its links to this one and exits. The self-test takes no lock.
const linkInbox = require('./links').createLinkInbox({ app, argv: process.argv.slice(1), takeLock: !selfTest });

// The browser's own errors and the extensions' are recorded and go to the main engine (diag-host.js; the switch is on the Settings page). Made
// before the app is ready, so an error of the start is in the record too; only by the instance that has the profile.
const diagnostics = linkInbox.owner ? createDiagnostics({
  app, userData: app.getPath('userData'), enabled: loadSettings({ fs: require('node:fs'), dir: app.getPath('userData') }).diagnostics.enabled,
}) : null;

// For now every permission request of a page (camera, microphone, location, notifications, ...) is denied. The per-origin prompt comes in a later item.
function denyPermissions(target) {
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  target.setPermissionCheckHandler(() => false);
  target.setDevicePermissionHandler(() => false);
}

function startUrlFromEnvironment() {
  const url = process.env.TAGENT_BROWSER_START_URL || '';
  return isAllowedUrl(url) ? url : '';
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});

app.whenReady().then(async () => {
  if (!linkInbox.owner) return; // item 1.6: another instance runs
  if (headless && app.dock) app.dock.hide();
  const userData = app.getPath('userData');
  denyPermissions(session.defaultSession);
  const profile = session.fromPartition(PROFILE_PARTITION);
  diagnostics.watchSession(profile);
  // A web page is asked about or refused by the site host below (site-host.js); the pages of an installed extension get the clipboard permissions
  // their manifest asks for (permissions.js).
  let extensionHost = null;
  let siteHost = null;
  let bridgeRef = null;
  createPermissionPolicy({
    permissionsOf: id => (extensionHost ? extensionHost.manifestPermissions(id) : null),
    web: {
      request: (contents, permission, callback, details) => { if (siteHost) siteHost.request(contents, permission, callback, details); else callback(false); },
      check: (...args) => Boolean(siteHost) && siteHost.check(...args),
    },
  }).install(profile);
  // One settings object for the whole run: what the Settings page changes counts at once in every window.
  const settings = loadSettings({ fs: require('node:fs'), dir: userData });
  const browser = createBrowser({ session: profile, userDataDir: userData, headless, searchUrl: () => searchTemplate(settings.search) });
  browser.registerIpc();
  siteHost = require('./site-host').createSiteHost({
    electron: require('electron'), session: profile, browser, userData, headless,
    agent: {
      state: contents => (bridgeRef ? bridgeRef.agentState(contents) : { held: false, covered: false }),
      note: (contents, sentence) => { if (bridgeRef) bridgeRef.agentNote(contents, sentence); },
    },
    text: sentence => i18n.t(sentence),
  });
  siteHost.registerIpc();
  // Chrome extension support (item E.1): off unless the setting says so; the list of installed extensions lives in the app's own folder.
  const extensionStore = new ExtensionStore({ fs: require('node:fs'), file: path.join(userData, LIST_FILE), root: path.join(app.getPath('sessionData'), 'Extensions') });
  extensionHost = createExtensionHost({
    session: profile,
    browser,
    store: extensionStore,
    settings,
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    headless,
    openPage: () => { openInternal(browser, 'extensions'); },
  });
  extensionHost.registerIpc();
  // The Language setting, before the menu and the pages are made.
  const i18n = require('./i18n');
  i18n.setLanguage(i18n.effectiveLanguage(settings.language, app.getLocale()));
  require('./language-host').installLanguage({ electron: require('electron'), i18n });
  require('./gestures').installGestures({ electron: require('electron'), session: profile, browser, headless });
  const makeDefault = () => require('./default-browser').makeDefaultBrowser({ execFile: require('node:child_process').execFile, showError: (title, message) => dialog.showErrorBox(i18n.t(title), i18n.t(message)) });
  let bridge = null; // made below; the data host asks it at the moment of a request
  let zoom = null;
  // The person's debug log (debug-log-host.js): off unless switched on, local files only, off again after 24 hours.
  let data = null; // made below
  const debugLog = createDebugLog({
    electron: require('electron'), session: profile, browser, userData, settings, diagnostics, headless,
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    changed: () => data?.settingsChanged(),
  });
  // Item 1.5: bookmarks, history, downloads, the browser's own pages (tagent-browser://) and the menu items that open them.
  data = createDataHost({
    electron: require('electron'), session: profile, browser, userData, settings, headless,
    holds: contents => Boolean(bridge) && bridge.holdsContents(contents),
    isAgentDownload: (item, contents) => Boolean(bridge) && bridge.isAgentDownload(item, contents),
    hooks: {
      makeDefault,
      openPairing: () => { if (bridge) bridge.openPairing(); },
      zoomChanged: () => { if (zoom) require('./page-actions').applyZoom({ zoom, shells: browser.allShells }); },
      diagnosticsChanged: on => diagnostics.setEnabled(on),
      debugLogChanged: () => debugLog.apply(),
      debugLogPath: () => debugLog.path(),
      copyDebugLog: () => debugLog.copy(),
      showDebugLog: () => debugLog.show(),
    },
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    extensionIds: () => extensionStore.list().map(entry => entry.id),
  });
  // Item 2.2: the bridge to the T-Agent engine (agent sessions drive this browser) and its small pairing window; off in a test run.
  let updates = null; // the restart for a waiting update (update-host.js), made just below
  bridge = createBridgeHost({ electron: require('electron'), browser, userData, headless, version: app.getVersion(), session: profile, bookmarks: data.stores.bookmarks });
  updates = createUpdateHost({
    electron: require('electron'), browser, userData, headless,
    downloads: () => data.control.status().active, confirmLeave: () => siteHost.confirmQuit(),
  });
  bridgeRef = bridge; // the site host asks which tabs a session holds
  diagnostics.connect(bridge.diagnosticsPipe);
  data.onBookmarksChange(() => bridge.bookmarksChanged()); // item E.2: the change goes to the engine
  // The right click menus of pages, tabs and the bookmarks bar (context-menu.js, tab-menus.js, bookmark-menus.js). No menu for a tab an agent session holds.
  const popup = createPopup({ electron: require('electron'), headless });
  const holds = (tabId, contents) => bridge.holds(tabId, contents);
  const pageMenu = createPageMenu({
    electron: require('electron'), browser, popup, settings, holds, savePaths: chosenPaths, headless, downloadsFolder: () => app.getPath('downloads'),
  });
  browser.setPageMenu(pageMenu);
  const tabActions = createTabMenus({ electron: require('electron'), browser, popup, holds });
  createBookmarkMenus({ electron: require('electron'), browser, popup, store: data.stores.bookmarks });
  // The menu bar, find and per-site zoom (item 1.3). Every action acts on the window in front.
  zoom = createZoomStore({ dir: app.getPath('userData'), fs: require('node:fs'), defaultPercent: () => settings.defaultZoom });
  const dispatcher = createDispatcher({
    current: () => windowFacade(browser.frontWindow()),
    zoom,
    openWindow: () => browser.openWindow({}),
    handlers: { makeDefaultBrowser: () => { makeDefault(); }, newWindow: () => { browser.openWindow({}); }, reopenClosed: () => { browser.reopenClosed(); }, openExtensions: () => { extensionHost.openManager(); }, toggleBookmarksBar: () => { browser.toggleBookmarksBar(); }, ...bridge.menuHandlers, ...data.menuHandlers, ...tabMenuHandlers({ browser, actions: tabActions, pages: pageMenu }), ...siteHost.menuHandlers, restartToUpdate: () => { updates.open(); } },
  });
  registerPageIpc({ dispatcher, shellOf: browser.shellOf });
  watchTabs({ session: profile, zoom, shells: browser.allShells });
  const appMenu = () => installMenu(dispatcher, { closedTabs: browser.closedList(10), updateWaiting: updates.waiting() !== null });
  appMenu();
  browser.onClosedChange(() => setImmediate(appMenu));
  let menuWaiting = false;
  updates.onChange(state => { if ((state.waiting !== null) !== menuWaiting) { menuWaiting = state.waiting !== null; appMenu(); } });
  i18n.onLanguageChange(appMenu); // the Language setting: the menu bar is built again
  // The last session comes back (windows, tabs, the active tab); the start page of the environment joins it as one more tab.
  const open = () => {
    const startUrl = startUrlFromEnvironment();
    // "On startup": the last session, or the New Tab page. After a restart for an update, always the last session.
    if ((settings.startup === 'newtab' && !updates.restoreAlways) || !browser.restoreSession({ startUrl })) browser.openWindow({ startUrl });
  };
  // Extensions load before the first window so their content scripts see the restored tabs; a failure here must not stop the browser.
  try { await extensionHost.start(); } catch (error) { console.error('Extension support did not start:', error && error.message); }
  diagnostics.watchExtensions(extensionHost);
  open();
  updates.started();
  if (selfTest) {
    const ok = browser.windowCount() > 0;
    console.log(ok ? `T-Agent Browser self-test: ok (app ${app.getVersion()}, electron ${process.versions.electron}, chrome ${process.versions.chrome})` : 'T-Agent Browser self-test: FAILED, no window');
    app.exit(ok ? 0 : 1);
    return;
  }
  linkInbox.attach(url => require('./links').openLinkInFront(browser, url)); // item 1.6: links from other programs, queued until now
  app.on('activate', () => { if (!browser.windowCount()) browser.openWindow({}); });
  bridge.start();
  // The session is written one last time as the app quits, and never again: the windows that close during the quit must not empty it.
  app.on('before-quit', () => { browser.flushSession(); browser.stopSession(); data.flush(); data.stop(); bridge.stop(); diagnostics.stop(); debugLog.stop(); });
});

// A Mac browser stays running without windows; elsewhere the app quits with its last window.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
