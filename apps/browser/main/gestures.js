'use strict';
// Trackpad gestures of the tabs: pinch zoom (1x to 3x, on every page of the profile) and the two-finger swipe for Back and Forward. The swipe is
// seen by swipe-preload.js (the page's wheel events, when nothing under the pointer can scroll that way); this file answers what it may do and
// navigates. macOS's "Swipe between pages" preference is respected. "Trackpad" in docs/design/browser-app-shell.md.
const path = require('node:path');

const PINCH = Object.freeze({ min: 1, max: 3 });
const CHANNELS = Object.freeze({ state: 'gesture:state', swipe: 'gesture:swipe' });

function installGestures({ electron, session, browser, headless = false }) {
  const { app, ipcMain, systemPreferences } = electron;
  const limit = contents => { contents.setVisualZoomLevelLimits(PINCH.min, PINCH.max).catch(() => {}); };
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== session) return;
    contents.on('did-finish-load', () => limit(contents)); // a new renderer process starts without the limits
  });
  session.registerPreloadScript({ id: 'ta-swipe', type: 'frame', filePath: path.join(__dirname, 'swipe-preload.js') });

  const enabled = () => headless || (process.platform === 'darwin' && systemPreferences.isSwipeTrackingFromScrollEventsEnabled());
  // Only the main frame of the tab in front; never a tab an agent session works in (its scrolling would look like a swipe).
  const tabOf = event => {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    for (const shell of browser.allShells()) {
      const tab = shell.tabs.tabOf(event.sender);
      if (!tab) continue;
      const agent = shell.tabs.list().tabs.some(item => item.id === tab.id && item.agent === true);
      return tab.active && !agent ? { shell, tab } : null;
    }
    return null;
  };
  ipcMain.handle(CHANNELS.state, event => {
    const found = enabled() ? tabOf(event) : null;
    if (!found) return { back: false, forward: false };
    const history = event.sender.navigationHistory;
    return { back: history.canGoBack(), forward: history.canGoForward() };
  });
  ipcMain.on(CHANNELS.swipe, (event, direction) => {
    const found = enabled() ? tabOf(event) : null;
    if (!found) return;
    if (direction === 'back') found.shell.tabs.back(found.tab.id);
    else if (direction === 'forward') found.shell.tabs.forward(found.tab.id);
  });
}

module.exports = { installGestures, PINCH, CHANNELS };
