'use strict';
// The Electron side of the restart for an update: the dialog window, the toolbar's requests, the restart itself and the notice after it.
// The rules are in update-controller.js. "Asking to restart, with progress" in docs/design/browser-app-updates.md.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createUpdateController } = require('./update-controller');
const restartFiles = require('./update-restart');
const os = require('node:os');
const { createUpdateExchange } = require('./update-exchange');
const { CHROME_CHANNELS, UPDATE_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');

const PAGE = path.join(__dirname, '..', 'ui', 'dist', 'update.html');

// createUpdateHost({ electron, browser, userData, headless, env, downloads, confirmLeave })
//   downloads() the running downloads; confirmLeave() resolves false when a page with unsaved changes stays
function createUpdateHost({ electron, browser, userData, headless = false, env = process.env, downloads, confirmLeave }) {
  const { app, BrowserWindow, ipcMain } = electron;
  // Only the installed app is updated, so only it takes part: the packaged bundle in <home>/Applications. A test run (its own profile) takes
  // part only with a home of its own (TA_BROWSER_APP_HOME), where the bundle is a made-up one; it may also name the opener.
  const test = Boolean(env.TAGENT_BROWSER_USER_DATA);
  const home = env.TA_BROWSER_APP_HOME || (test ? null : os.homedir());
  const installed = home ? path.join(home, 'Applications', 'T-Agent Browser.app') : null;
  const real = file => { try { return fs.realpathSync(file); } catch { return null; } };
  const own = app.isPackaged ? restartFiles.bundleOf(app.getPath('exe')) : null;
  let bundle = null;
  if (test) bundle = installed;
  else if (own && installed && real(own) && real(own) === real(installed)) bundle = installed;
  const opener = (test && env.TAGENT_BROWSER_UPDATE_OPENER) || '/usr/bin/open';
  const flag = restartFiles.takeFlag({ fs, dir: userData });
  const ownHash = bundle ? restartFiles.infoHash({ fs, bundle }) : null;
  let win = null;
  let model = null;
  let appQuitting = false;
  const listeners = new Set();
  app.on('before-quit', () => { appQuitting = true; });
  app.on('will-quit', () => { if (exchange) exchange.stop(); });

  function show(next) {
    model = next;
    if (win && !win.isDestroyed()) {
      win.webContents.send(UPDATE_CHANNELS.model, model);
      if (!headless) win.show();
      return;
    }
    const parent = browser.frontWindow()?.win || null;
    win = new BrowserWindow({
      width: 420, height: 232, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
      parent: parent || undefined, modal: Boolean(parent), title: 'Update T-Agent Browser', backgroundColor: '#1e1e1e',
      webPreferences: { preload: path.join(__dirname, 'update-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false },
    });
    const made = win;
    const { webContents: contents } = made;
    const own = event => event.senderFrame === contents.mainFrame;
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.ipc.handle(UPDATE_CHANNELS.info, event => (own(event) ? model : null));
    contents.ipc.handle(UPDATE_CHANNELS.action, (event, name) => {
      if (!own(event)) return false;
      if (name === 'later') controller.later();
      else if (name === 'restart') void controller.restartNow();
      else if (name === 'cancel') void controller.cancel();
      return true;
    });
    // The progress view cannot be closed; closing the question or the failure is "Later".
    made.on('close', event => {
      if (appQuitting || !model) return;
      if (model.view === 'progress') event.preventDefault(); else controller.later();
    });
    made.once('closed', () => { if (win === made) win = null; });
    if (!headless) made.once('ready-to-show', () => made.show());
    made.loadFile(PAGE);
  }
  function close() {
    model = null;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  function tell() {
    const state = controller.state();
    for (const each of browser.allShells()) {
      if (!each.win.webContents.isDestroyed()) each.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.update, payload: state });
    }
    for (const listener of listeners) listener(state);
  }

  let exchange = null;
  const controller = createUpdateController({
    send: (action, hash) => { if (exchange) exchange.request(action, hash); },
    ownHash,
    view: { show, close },
    blocked: () => !browser.frontWindow() || browser.allShells().some(each => each.tabs.isPageFullScreen()),
    downloads,
    restart: {
      confirm: confirmLeave,
      run({ hash, version }) {
        restartFiles.writeFlag({ fs, dir: userData, hash, version });
        restartFiles.startWaiter({ spawn: childProcess.spawn, bundle, hash, opener, pid: process.pid });
        app.quit();
      },
    },
    onChange: tell,
  });
  if (bundle) exchange = createUpdateExchange({ fs, home, onState: state => controller.pushed(state) });

  const fromUi = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    if (!browser.shellOf(event)) throw new Error('Not allowed');
    return run(...args);
  });
  fromUi(CHROME_CHANNELS.update, () => controller.state());
  fromUi(CHROME_CHANNELS.updateOpen, what => { if (what === 'notice') controller.openNotice(); else controller.open(); return true; });

  return {
    controller,
    // True when this start follows a restart for an update: the windows come back whatever the start setting says.
    restoreAlways: Boolean(flag),
    // Once the first windows are there: the notice of a restart, then the service's state (which may bring the dialog up).
    started() {
      if (flag) controller.restarted({ ok: ownHash === flag.hash, version: flag.version });
      if (exchange) exchange.start();
    },
    open: () => controller.open(),
    waiting: () => controller.state().waiting,
    onChange: listener => { listeners.add(listener); },
  };
}

module.exports = { createUpdateHost };
