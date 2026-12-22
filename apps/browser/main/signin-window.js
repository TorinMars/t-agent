'use strict';
// The sign-in a site or a proxy asks for (HTTP basic and proxy authentication): a small modal window of the browser's own (apps/browser/ui/SignIn.jsx).
// What is typed goes to the request and is not stored by the browser. "Sign-in" in docs/design/browser-app-sites.md.
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { SIGNIN_CHANNELS } = require('./ipc-surface');

const PAGE = path.join(__dirname, '..', 'ui', 'dist', 'signin.html');

// askSignIn({ host, realm, proxy }, { parent, headless }) -> Promise<{ username, password } | null>
function askSignIn(info, { parent = null, headless = false } = {}) {
  return new Promise(resolve => {
    const owner = parent && !parent.isDestroyed() ? parent : null;
    const win = new BrowserWindow({
      width: 420, height: 340, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
      parent: owner || undefined, modal: Boolean(owner), title: 'Sign in', backgroundColor: '#1e1e1e',
      webPreferences: { preload: path.join(__dirname, 'signin-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false },
    });
    let answer = null;
    const { webContents: contents } = win;
    const own = event => event.senderFrame === contents.mainFrame;
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.ipc.handle(SIGNIN_CHANNELS.info, event => (own(event) ? { host: String(info.host).slice(0, 300), realm: String(info.realm).slice(0, 200), proxy: info.proxy === true } : null));
    contents.ipc.handle(SIGNIN_CHANNELS.answer, (event, value) => {
      if (!own(event)) return false;
      answer = value && typeof value.username === 'string' && typeof value.password === 'string' ? { username: value.username, password: value.password } : null;
      setImmediate(() => { if (!win.isDestroyed()) win.close(); });
      return true;
    });
    win.once('closed', () => resolve(answer));
    if (!headless) win.once('ready-to-show', () => win.show());
    win.loadFile(PAGE);
  });
}

module.exports = { askSignIn };
