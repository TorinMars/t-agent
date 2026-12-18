'use strict';
// T-Agent Browser, main process: the skeleton of item 1.1 (docs/design/browser-app.md, "Phase plan").
// Run it with `npm start` in apps/browser (see README.md). Environment variables, all optional:
//   TAGENT_BROWSER_USER_DATA   the folder of the profile (default: ~/Library/Application Support/T-Agent Browser), used by tests
//   TAGENT_BROWSER_START_URL   the page of the first tab (default: a blank page)
//   TAGENT_BROWSER_HEADLESS=1  show no window and no Dock icon (the Playwright smoke test)
const path = require('node:path');
const { app, session, BrowserWindow } = require('electron');
const { createShellWindow, registerIpc, shellOf, focusedShell, allShells } = require('./window');
const { createDispatcher, installMenu } = require('./menu');
const { createZoomStore } = require('./zoom-store');
const { windowFacade, registerPageIpc, watchTabs } = require('./page-actions');
const { isAllowedUrl } = require('./tab-model');

// The profile lives in the app's own folder, never in the folders of the T-Agent engine (its data home): userData is
// ~/Library/Application Support/T-Agent Browser (the productName), and the profile's cookies and storage are in its "Default" folder.
if (process.env.TAGENT_BROWSER_USER_DATA) app.setPath('userData', path.resolve(process.env.TAGENT_BROWSER_USER_DATA));
app.setPath('sessionData', path.join(app.getPath('userData'), 'Default'));

const PROFILE_PARTITION = 'persist:tagent-browser';
const headless = process.env.TAGENT_BROWSER_HEADLESS === '1';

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

app.whenReady().then(() => {
  if (headless && app.dock) app.dock.hide();
  denyPermissions(session.defaultSession);
  const profile = session.fromPartition(PROFILE_PARTITION);
  denyPermissions(profile);
  registerIpc();
  const open = () => createShellWindow({ session: profile, startUrl: startUrlFromEnvironment(), headless });
  // The menu bar, find and per-site zoom (item 1.3).
  const zoom = createZoomStore({ dir: app.getPath('userData'), fs: require('node:fs') });
  const dispatcher = createDispatcher({ current: () => windowFacade(focusedShell()), zoom, openWindow: open });
  registerPageIpc({ dispatcher, shellOf });
  watchTabs({ session: profile, zoom, shells: allShells });
  installMenu(dispatcher);
  open();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) open(); });
});

// A Mac browser stays running without windows; elsewhere the app quits with its last window.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
