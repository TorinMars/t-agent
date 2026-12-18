'use strict';
// One browser window: a BrowserWindow whose own page is the browser's UI (the strip with the tabs and the address field, sandboxed, with the
// strict preload) and whose tabs are WebContentsViews stacked below that strip (tabs.js). Also the IPC handlers that connect the two.
// Item 1.4 replaces the plain-HTML UI of ui-spike/ with the React UI; this file does not change for that.
const path = require('node:path');
const { BrowserWindow, ipcMain } = require('electron');
const { createTabs } = require('./tabs');
const { CHANNELS, EVENT_CHANNEL } = require('./ipc-surface');

// The height of the UI strip (tab strip 36 + toolbar 44) in px. ui-spike/index.html draws exactly this much.
const TOP_INSET = 80;
const UI_PAGE = path.join(__dirname, '..', 'ui-spike', 'index.html');

const shells = new Map(); // the UI webContents id -> { win, tabs }

function createShellWindow({ session, startUrl = '', headless = false } = {}) {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 480,
    minHeight: 320,
    show: !headless,
    title: 'T-Agent Browser',
    backgroundColor: '#202124',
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
  };
  const tabs = createTabs({ win, session, topInset: TOP_INSET, emit, onEmpty: () => { if (!win.isDestroyed()) win.close(); } });
  const shell = { win, tabs };
  shells.set(uiId, shell);

  // The UI page is our own file and never leaves it, and it never opens windows.
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('resize', () => tabs.layout());
  win.on('closed', () => { shells.delete(uiId); tabs.destroy(); });
  win.webContents.once('did-finish-load', () => { tabs.create(startUrl); });
  win.loadFile(UI_PAGE);
  return shell;
}

// A request counts only when it comes from the main frame of one of our UI windows (never from a tab, never from a subframe).
function shellOf(event) {
  const shell = shells.get(event.sender.id);
  return shell && event.senderFrame === event.sender.mainFrame ? shell : null;
}

const isId = value => Number.isInteger(value);

function registerIpc() {
  const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    const shell = shellOf(event);
    if (!shell) throw new Error('Not allowed');
    return run(shell.tabs, ...args);
  });
  handle(CHANNELS.create, (tabs, input) => tabs.create(typeof input === 'string' ? input : ''));
  handle(CHANNELS.close, (tabs, id) => isId(id) && tabs.close(id));
  handle(CHANNELS.activate, (tabs, id) => isId(id) && tabs.activate(id));
  handle(CHANNELS.navigate, (tabs, id, input) => (isId(id) && typeof input === 'string' ? tabs.navigate(id, input) : null));
  handle(CHANNELS.back, (tabs, id) => isId(id) && tabs.back(id));
  handle(CHANNELS.forward, (tabs, id) => isId(id) && tabs.forward(id));
  handle(CHANNELS.reload, (tabs, id) => isId(id) && tabs.reload(id));
  handle(CHANNELS.list, tabs => tabs.list());
}

// For the menu (menu.js): the shell of a BrowserWindow, and the one that has the keyboard.
const shellOfWindow = win => (win ? [...shells.values()].find(shell => shell.win === win) || null : null);
// With no focused window (a headless run, or the app active with its windows behind others) a menu action goes to the first window, if any.
const focusedShell = () => shellOfWindow(BrowserWindow.getFocusedWindow()) || shells.values().next().value || null;
const allShells = () => shells.values();

module.exports = { createShellWindow, registerIpc, shellOf, focusedShell, allShells, TOP_INSET };
