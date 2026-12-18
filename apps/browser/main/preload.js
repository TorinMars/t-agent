'use strict';
// The preload of the browser's own UI window (never of a tab: tabs are untrusted web pages and get no preload at all). It exposes one small,
// explicit object and nothing else: no ipcRenderer, no require. The names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'tabs:event';
const EVENT_NAMES = ['created', 'closed', 'activated', 'title', 'url', 'loading', 'favicon'];
const COMMAND_CHANNEL = 'page:command';
const COMMAND_NAMES = ['focusAddress', 'openFind', 'found'];

const ids = value => (Number.isInteger(value) ? value : -1);

contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
  tabs: Object.freeze({
    create: input => ipcRenderer.invoke('tabs:create', typeof input === 'string' ? input : ''),
    close: id => ipcRenderer.invoke('tabs:close', ids(id)),
    activate: id => ipcRenderer.invoke('tabs:activate', ids(id)),
    navigate: (id, input) => ipcRenderer.invoke('tabs:navigate', ids(id), String(input ?? '')),
    back: id => ipcRenderer.invoke('tabs:back', ids(id)),
    forward: id => ipcRenderer.invoke('tabs:forward', ids(id)),
    reload: id => ipcRenderer.invoke('tabs:reload', ids(id)),
    list: () => ipcRenderer.invoke('tabs:list'),
    // on('title', callback) -> a function that stops listening. The callback gets the payload only, never the IPC event.
    on(name, callback) {
      if (!EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown tab event: ${String(name)}`);
      const listener = (_event, message) => { if (message && message.name === name) callback(message.payload); };
      ipcRenderer.on(EVENT_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(EVENT_CHANNEL, listener); };
    },
  }),
  // Page tools: the find bar's requests and what the menu asks the UI to do.
  page: Object.freeze({
    find: (text, options) => ipcRenderer.invoke('page:find', String(text ?? ''), {
      forward: !(options && options.forward === false),
      findNext: Boolean(options && options.findNext),
    }),
    stopFind: () => ipcRenderer.invoke('page:stopFind'),
    on(name, callback) {
      if (!COMMAND_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown page command: ${String(name)}`);
      const listener = (_event, message) => { if (message && message.name === name) callback(message.payload); };
      ipcRenderer.on(COMMAND_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(COMMAND_CHANNEL, listener); };
    },
  }),
}));
