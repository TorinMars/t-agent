'use strict';
// The preload of the browser's own UI window (never of a tab: tabs are untrusted web pages and get no preload at all). It exposes one small,
// explicit object and nothing else: no ipcRenderer, no require. The names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'tabs:event';
const EVENT_NAMES = ['created', 'closed', 'activated', 'title', 'url', 'loading', 'favicon', 'moved'];
const COMMAND_CHANNEL = 'page:command';
const COMMAND_NAMES = ['focusAddress', 'openFind', 'found', 'zoom', 'bookmarksBar'];

const EXTENSION_EVENT_CHANNEL = 'extensions:event';
const EXTENSION_EVENT_NAMES = ['actions', 'changed'];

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
    stop: id => ipcRenderer.invoke('tabs:stop', ids(id)),
    list: () => ipcRenderer.invoke('tabs:list'),
    move: (id, index) => ipcRenderer.invoke('tabs:move', ids(id), Number.isInteger(index) ? index : 0),
    detach: (id, point) => ipcRenderer.invoke('tabs:detach', ids(id), point && typeof point === 'object' && Number.isInteger(point.x) && Number.isInteger(point.y) ? { x: point.x, y: point.y } : null),
    moveToWindow: (id, windowId, index) => ipcRenderer.invoke('tabs:move-to-window', ids(id), ids(windowId), Number.isInteger(index) ? index : null),
    reopenClosed: () => ipcRenderer.invoke('tabs:reopen-closed'),
    windows: () => ipcRenderer.invoke('tabs:windows'),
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
    zoom: () => ipcRenderer.invoke('page:zoom'),
    resetZoom: () => ipcRenderer.invoke('page:reset-zoom'),
    on(name, callback) {
      if (!COMMAND_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown page command: ${String(name)}`);
      const listener = (_event, message) => { if (message && message.name === name) callback(message.payload); };
      ipcRenderer.on(COMMAND_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(COMMAND_CHANNEL, listener); };
    },
  }),
  // The chrome UI's own state (item 1.4).
  chrome: Object.freeze({
    state: () => ipcRenderer.invoke('chrome:state'),
  }),
  // Chrome extension support (item E.1): the toolbar buttons and the Extensions page. The main process answers only our own pages.
  extensions: Object.freeze({
    state: () => ipcRenderer.invoke('extensions:state'),
    setSupport: enabled => ipcRenderer.invoke('extensions:set-support', enabled === true),
    loadUnpacked: () => ipcRenderer.invoke('extensions:load-unpacked'),
    installFile: () => ipcRenderer.invoke('extensions:install-file'),
    setEnabled: (key, enabled) => ipcRenderer.invoke('extensions:set-enabled', String(key ?? ''), enabled === true),
    remove: key => ipcRenderer.invoke('extensions:remove', String(key ?? '')),
    actions: () => ipcRenderer.invoke('extensions:actions'),
    actionClick: (extensionId, anchor) => ipcRenderer.invoke('extensions:action-click', String(extensionId ?? ''), {
      x: Number(anchor && anchor.x) || 0, y: Number(anchor && anchor.y) || 0, width: Number(anchor && anchor.width) || 0, height: Number(anchor && anchor.height) || 0,
    }),
    openManager: () => ipcRenderer.invoke('extensions:open-manager'),
    on(name, callback) {
      if (!EXTENSION_EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown extensions event: ${String(name)}`);
      const listener = (_event, message) => { if (message && message.name === name) callback(message.payload); };
      ipcRenderer.on(EXTENSION_EVENT_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(EXTENSION_EVENT_CHANNEL, listener); };
    },
  }),
}));
