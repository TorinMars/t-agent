'use strict';
// SPIKE (2026-12-19, "Bitwarden check" in docs/design/browser-app-extensions.md): loads one unpacked Chrome extension into the browser's profile session
// with electron-chrome-extensions, tracks the tabs of the app for chrome.tabs, collects the extension's console output and probes which
// chrome.* APIs exist in its service worker. Started by the hook in main/index.js only when TA_BROWSER_EXTENSIONS_DIR is set.
//   TA_BROWSER_EXTENSIONS_DIR   folder of the unpacked extension (the one with manifest.json)
//   TA_BROWSER_EXTENSIONS_LOG   file that gets one JSON line per event (default: none; the events are also kept in memory)
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, webContents } = require('electron');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');


function install({ session, dir, uiOf }) {
  const events = [];
  const logFile = process.env.TA_BROWSER_EXTENSIONS_LOG || '';
  const note = (kind, data) => {
    const entry = { t: Date.now(), kind, ...data };
    events.push(entry);
    if (logFile) { try { fs.appendFileSync(logFile, JSON.stringify(entry) + '\n'); } catch { /* ignore */ } }
  };

  const tabs = new Set();
  let extensions;
  const mainWindow = () => BrowserWindow.getAllWindows().find(w => !w.getParentWindow()) || BrowserWindow.getAllWindows()[0];

  // A tab = a web contents of the profile's session that is a normal page (not an extension page, not the popup window).
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', details => {
      const url = contents.getURL();
      if (url.startsWith('chrome-extension://') || details.level === 'error' || details.level === 3) {
        note('page-console', { url, level: details.level, message: String(details.message).slice(0, 600), source: details.sourceId, line: details.lineNumber });
      }
    });
    if (contents.session !== session) return;
    const maybeAdd = () => {
      const url = contents.getURL();
      if (tabs.has(contents) || url.startsWith('chrome-extension://')) return;
      const win = mainWindow();
      if (!win) return;
      tabs.add(contents);
      extensions.addTab(contents, win);
      note('tab-added', { id: contents.id, url });
    };
    contents.on('did-start-navigation', maybeAdd);
    contents.on('did-finish-load', () => { maybeAdd(); if (tabs.has(contents)) extensions.selectTab(contents); });
    contents.on('focus', () => { if (tabs.has(contents)) extensions.selectTab(contents); });
    contents.on('destroyed', () => { tabs.delete(contents); });
  });

  extensions = new ElectronChromeExtensions({
    session,
    // chrome.tabs.create: ask the UI window to open a tab, then hand the new web contents back.
    async createTab(details) {
      const win = mainWindow();
      const known = new Set(webContents.getAllWebContents());
      await win.webContents.executeJavaScript(`window.tagentBrowser.tabs.create(${JSON.stringify(details.url || '')})`);
      const created = webContents.getAllWebContents().find(c => !known.has(c) && c.session === session && c.getType() === 'window');
      if (!created) throw new Error('tab was not created');
      if (!tabs.has(created)) { tabs.add(created); extensions.addTab(created, win); note('tab-added', { id: created.id, url: created.getURL() }); }
      return [created, win];
    },
    selectTab(contents) { note('selectTab', { id: contents.id }); },
    removeTab(contents) { note('removeTab', { id: contents.id }); try { contents.close(); } catch { /* ignore */ } },
    createWindow(details) { note('createWindow', { url: details.url }); return new BrowserWindow({ show: false }); },
  });
  ElectronChromeExtensions.handleCRXProtocol(session);

  // The service worker: console output and running state (the chrome.* probe is done by explore.js through the DevTools protocol).
  session.serviceWorkers.on('console-message', (_event, details) => {
    note('sw-console', { level: details.level, message: String(details.message).slice(0, 800), source: details.sourceUrl, line: details.lineNumber });
  });
  session.serviceWorkers.on('running-status-changed', details => { note('sw-status', details) });
  session.serviceWorkers.on('registration-completed', details => note('sw-registered', details));

  // `dir` may name several folders separated by the platform's path delimiter (":" on a Mac); `ready` resolves to the first extension.
  const ready = (async () => {
    const sessionExtensions = session.extensions || session;
    let first;
    for (const one of String(dir).split(path.delimiter).filter(Boolean)) {
      try {
        const extension = await sessionExtensions.loadExtension(path.resolve(one), { allowFileAccess: false });
        note('loaded', { id: extension.id, name: extension.name, version: extension.version });
        first = first || extension;
      } catch (error) {
        note('load-failed', { dir: one, message: String(error && error.message) });
        if (!first) throw error;
      }
    }
    return first;
  })();

  return {
    extensions,
    events,
    ready,
    // Opens the extension's toolbar popup (the click on its button) anchored at the top right of the window.
    async openPopup(extensionId, tabId = -1) {
      const win = mainWindow();
      const [width] = win.getContentSize();
      extensions.api.browserAction.activateClick({ extensionId, tabId, anchorRect: { x: width - 40, y: 40, width: 32, height: 32 }, alignment: 'bottom left' });
      for (let i = 0; i < 100; i++) {
        const popup = extensions.api.browserAction.popup;
        if (popup && popup.browserWindow) { await popup.whenReady().catch(() => {}); return popup.browserWindow.webContents.id; }
        await new Promise(r => setTimeout(r, 50));
      }
      return null;
    },
    tabCount: () => tabs.size,
  };
}

module.exports = { install };
