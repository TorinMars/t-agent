'use strict';
// The preload of the update dialog (update-host.js): what to show, and the person's choice. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
applyLanguage(ipcRenderer.sendSync('i18n:language'));

contextBridge.exposeInMainWorld('tagentUpdate', Object.freeze({
  info: () => ipcRenderer.invoke('update:info'),
  action: name => ipcRenderer.invoke('update:action', ['later', 'restart', 'cancel'].includes(name) ? name : ''),
  on(callback) {
    if (typeof callback !== 'function') throw new Error('A function is needed');
    ipcRenderer.on('update:model', (_event, model) => callback(model));
  },
}));
