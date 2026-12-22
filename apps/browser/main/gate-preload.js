'use strict';
// Item 2.5: the preload of the overlay view above a tab an agent session has (ui/overlay.html). Only the gate's requests; the names match ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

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
