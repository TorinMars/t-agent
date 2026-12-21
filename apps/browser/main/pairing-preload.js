'use strict';
// The preload of the small pairing window (item 2.2, bridge-host.js): three requests and one event, nothing else. The names match CHANNELS of
// bridge-host.js; the main process answers only this window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tagentPairing', Object.freeze({
  state: () => ipcRenderer.invoke('bridge:state'),
  pair: code => ipcRenderer.invoke('bridge:pair', String(code == null ? '' : code).slice(0, 40)),
  unpair: () => ipcRenderer.invoke('bridge:unpair'),
  onState(callback) {
    if (typeof callback !== 'function') throw new Error('A function is needed');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('bridge:event', listener);
    return () => { ipcRenderer.removeListener('bridge:event', listener); };
  },
}));
