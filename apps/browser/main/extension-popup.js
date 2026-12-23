'use strict';
// The small windows an extension opens with its own page: chrome.windows.create({ type: 'popup' | 'panel' }). A popup window shows that one page,
// with no tab strip and no address field, and is not a window of the browser: it is not in window.js, so it is never saved in the session, never
// in "recently closed" and never the window a new tab goes to. Its page is sandboxed, has no Node and cannot leave the extension's origin.
// "Windows an extension opens" in docs/design/browser-app-extensions.md.

const DEFAULT_SIZE = Object.freeze({ width: 400, height: 600 });
const MIN_SIZE = 100;

const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));

// The bounds of a popup: the requested size and place, kept inside the work area. Without a place it is centred over `near` (or the work area).
function popupBounds(details, area, near = null) {
  const size = (value, fallback, most) => clamp(Number.isFinite(value) ? value : fallback, Math.min(MIN_SIZE, most), most);
  const width = size(details.width, DEFAULT_SIZE.width, area.width);
  const height = size(details.height, DEFAULT_SIZE.height, area.height);
  const over = near || area;
  const x = clamp(Number.isFinite(details.left) ? details.left : over.x + (over.width - width) / 2, area.x, area.x + area.width - width);
  const y = clamp(Number.isFinite(details.top) ? details.top : over.y + (over.height - height) / 2, area.y, area.y + area.height - height);
  return { x, y, width, height };
}

// createPopupWindows({ session, electron, headless, openUrl })
//   openUrl  (url) => opens a web address the popup asked for as a tab of a browser window
function createPopupWindows({ session, electron, headless = false, openUrl }) {
  const { BrowserWindow, screen } = electron;
  const popups = new Map(); // BrowserWindow -> extension id
  const areaFor = bounds => screen.getDisplayMatching(bounds).workArea;

  function open({ extensionId, url, details, near = null }) {
    const nearBounds = near && !near.isDestroyed() ? near.getBounds() : null;
    const asked = { x: details.left, y: details.top };
    const reference = Number.isFinite(asked.x) && Number.isFinite(asked.y)
      ? { ...asked, width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height }
      : nearBounds || screen.getPrimaryDisplay().workArea;
    const bounds = popupBounds(details, areaFor(reference), nearBounds);
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      minimizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      backgroundColor: '#121212',
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false },
    });
    const contents = win.webContents;
    popups.set(win, extensionId);
    win.once('closed', () => popups.delete(win));
    const own = target => String(target).startsWith(`chrome-extension://${extensionId}/`);
    const refuse = (event, target) => { if (!own(target)) event.preventDefault(); };
    contents.on('will-navigate', (event, target) => refuse(event, target));
    contents.on('will-redirect', (event, target) => refuse(event, target));
    contents.on('will-frame-navigate', event => { if (event.isMainFrame) refuse(event, event.url); });
    contents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:/i.test(target)) setImmediate(() => openUrl(target));
      return { action: 'deny' };
    });
    // chrome.tabs.update loads the address itself, past the events above.
    const loadURL = contents.loadURL.bind(contents);
    contents.loadURL = (target, options) => (own(target) ? loadURL(target, options) : Promise.reject(new Error(`This address cannot be opened in this window: ${String(target).slice(0, 80)}`)));
    // Cmd+W closes this window; the menu's Close Tab would close a tab of a browser window.
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !(input.meta || input.control) || input.alt || String(input.key).toLowerCase() !== 'w') return;
      event.preventDefault();
      win.close();
    });
    if (!headless) { if (details.focused === false) win.showInactive(); else win.show(); }
    const loaded = contents.loadURL(url).catch(() => {});
    return { win, loaded };
  }

  // chrome.windows.update of a popup: place, size and focus (the state is the library's own job).
  function update(win, properties) {
    const current = win.getBounds();
    if (['left', 'top', 'width', 'height'].some(key => Number.isFinite(properties[key]))) {
      const wanted = { left: current.x, top: current.y, width: current.width, height: current.height };
      for (const key of Object.keys(wanted)) if (Number.isFinite(properties[key])) wanted[key] = properties[key];
      win.setBounds(popupBounds(wanted, areaFor({ x: wanted.left, y: wanted.top, width: wanted.width, height: wanted.height })));
    }
    if (properties.focused === true && !headless) { win.show(); win.focus(); }
  }

  return {
    open,
    update,
    has: win => popups.has(win),
    ofContents: contents => [...popups.keys()].find(win => !win.isDestroyed() && win.webContents === contents) || null,
    closeOf(extensionId) { for (const [win, id] of [...popups]) if (id === extensionId && !win.isDestroyed()) win.destroy(); },
  };
}

module.exports = { createPopupWindows, popupBounds, DEFAULT_SIZE };
