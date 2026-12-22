'use strict';
// The Electron side of item 1.3 that is not the menu itself: the find bar's IPC, the matches sent back to the UI, and the per-site zoom applied
// to a tab when it navigates. The logic lives in menu.js (the dispatcher) and zoom-store.js; this file only connects them to Electron.
const { app, ipcMain } = require('electron');
const { PAGE_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { hostOf } = require('./zoom-store');

// A window as the dispatcher sees it (menu.js, createDispatcher): the tab operations plus the few things of the BrowserWindow it needs.
function windowFacade(shell) {
  if (!shell) return null;
  const send = (name, payload) => {
    if (shell.win.isDestroyed() || shell.win.webContents.isDestroyed()) return;
    // Cmd+L and Cmd+F while a page has the keyboard: the field is in the UI's page, which has to take the focus first.
    if (name === COMMANDS.focusAddress || name === COMMANDS.openFind) shell.win.webContents.focus();
    shell.win.webContents.send(COMMAND_CHANNEL, { name, payload });
  };
  // The facade is made again on every menu click, but the dispatcher keeps the last search text per window, so it needs one stable key: the shell.
  if (!shell.facade) {
    shell.facade = {
      tabs: shell.tabs,
      contents: () => shell.tabs.activeContents(),
      send,
      close: () => { if (!shell.win.isDestroyed()) shell.win.close(); },
    };
  }
  return shell.facade;
}

function registerPageIpc({ dispatcher, shellOf }) {
  const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    const shell = shellOf(event);
    if (!shell) throw new Error('Not allowed');
    return run(windowFacade(shell), ...args);
  });
  handle(PAGE_CHANNELS.find, (win, text, options) => dispatcher.find(win, typeof text === 'string' ? text : '', {
    forward: !(options && options.forward === false),
    findNext: Boolean(options && options.findNext),
  }));
  handle(PAGE_CHANNELS.stopFind, win => dispatcher.stopFind(win));
  handle(PAGE_CHANNELS.zoom, win => dispatcher.zoomPercent(win));
  handle(PAGE_CHANNELS.resetZoom, win => dispatcher.resetZoom(win));
}

// Tabs of the profile: apply the remembered zoom of a site when a page of it loads, and report find results to the window of the tab.
function watchTabs({ session, zoom, shells }) {
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== session) return;
    contents.on('did-navigate', () => {
      const host = hostOf(contents.getURL());
      if (host) contents.setZoomFactor(zoom.get(host) / 100);
      // The UI's zoom indicator follows the active tab of the window that owns this page.
      const shell = [...shells()].find(candidate => candidate.tabs.ownsContents(contents));
      if (shell && shell.tabs.activeContents() === contents) windowFacade(shell).send(COMMANDS.zoom, { percent: Math.round(contents.getZoomFactor() * 100) });
    });
    contents.on('found-in-page', (_found, result) => {
      const shell = [...shells()].find(candidate => candidate.tabs.ownsContents(contents));
      if (shell && shell.tabs.activeContents() === contents) windowFacade(shell).send(COMMANDS.found, { matches: result.matches, active: result.activeMatchOrdinal });
    });
  });
}

// The default zoom changed: every open site takes its level again.
function applyZoom({ zoom, shells }) {
  for (const shell of shells()) {
    for (const tab of shell.tabs.list().tabs) {
      const contents = shell.tabs.contentsFor(tab.id);
      const host = contents ? hostOf(contents.getURL()) : '';
      if (host) contents.setZoomFactor(zoom.get(host) / 100);
    }
    const active = shell.tabs.activeContents();
    if (active) windowFacade(shell).send(COMMANDS.zoom, { percent: Math.round(active.getZoomFactor() * 100) });
  }
}

module.exports = { windowFacade, registerPageIpc, watchTabs, applyZoom };
