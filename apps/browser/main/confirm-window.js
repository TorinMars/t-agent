'use strict';
// The confirmation of the extension host: a small modal window of the browser's own, drawn outside every web page (apps/browser/ui/Confirm.jsx).
// It answers true only when the person presses the confirming button; closing it any other way is "no".
// "Chrome Web Store install and updates" in docs/design/browser-app-extensions.md.
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { CONFIRM_CHANNELS } = require('./ipc-surface');

const PAGE = path.join(__dirname, '..', 'ui', 'dist', 'confirm.html');

// askConfirmation(info, { parent, headless }) -> Promise<boolean>
//   info  { title, name?, version?, sections: [{ title, items, verbatim }], notes: [string], confirm: string | null, cancel: string }
function askConfirmation(info, { parent = null, headless = false } = {}) {
  return new Promise(resolve => {
    const owner = parent && !parent.isDestroyed() ? parent : null;
    const win = new BrowserWindow({
      width: 480,
      height: info.sections && info.sections.length ? 560 : 260,
      useContentSize: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      parent: owner || undefined,
      modal: Boolean(owner),
      title: info.title,
      backgroundColor: '#1e1e1e',
      webPreferences: { preload: path.join(__dirname, 'confirm-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false },
    });
    let answer = false;
    const { webContents: contents } = win;
    const own = event => event.senderFrame === contents.mainFrame;
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.ipc.handle(CONFIRM_CHANNELS.info, event => (own(event) ? info : null));
    contents.ipc.handle(CONFIRM_CHANNELS.answer, (event, yes) => {
      if (!own(event)) return false;
      answer = yes === true;
      setImmediate(() => { if (!win.isDestroyed()) win.close(); });
      return true;
    });
    win.once('closed', () => resolve(answer));
    if (!headless) win.once('ready-to-show', () => win.show());
    win.loadFile(PAGE);
  });
}

module.exports = { askConfirmation };
