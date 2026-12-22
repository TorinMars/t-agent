'use strict';
// Item 2.5: the preload of the overlay view above a tab an agent session has (ui/overlay.html). Only the gate's requests; the names match ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
applyLanguage(ipcRenderer.sendSync('i18n:language'));

contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
  gate: Object.freeze({
    state: () => ipcRenderer.invoke('gate:state'),
    action: (name, args) => ipcRenderer.invoke('gate:action', String(name ?? ''), args && typeof args === 'object' ? { ...args } : {}),
    on(callback) {
      if (typeof callback !== 'function') throw new Error('A function is needed');
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('gate:event', listener);
      return () => { ipcRenderer.removeListener('gate:event', listener); };
    },
  }),
}));
