'use strict';
// Runs AFTER the preload of electron-chrome-extensions (extensions.js registers it second), in extension service workers and extension pages.
// The library's events cannot be removed: addListener registers a wrapper with ipcRenderer and removeListener looks for the original function.
// So every event object of the library is replaced here by one that keeps the listeners itself (add, remove, has as in Chrome) and subscribes to
// the library's router only while it has a listener. This uses two library internals, its event class name and its IPC channels
// (crx-add-listener, crx-remove-listener, crx-<event name>); the library version is pinned and the tests fail when they change.
// Also puts back the native chrome.webRequest.onHeadersReceived. "Events of the library" in docs/design/browser-app-extensions.md.
const { contextBridge, ipcRenderer } = require('electron');

// In the worker or page itself. `subscribe(extensionId, name, dispatch)` returns the function that ends the subscription.
function replaceEvents(subscribe) {
  const chrome = globalThis.chrome;
  const extensionId = chrome && chrome.runtime && chrome.runtime.id;
  if (!extensionId) return;

  const createEvent = name => {
    const listeners = [];
    let stop = null;
    const dispatch = (...args) => {
      for (const listener of listeners.slice()) {
        try { listener(...args); } catch (error) { console.error(`Error in event handler for ${name}:`, error); }
      }
    };
    return {
      addListener(callback) {
        if (typeof callback !== 'function') throw new TypeError(`${name}.addListener: the listener is not a function`);
        if (listeners.includes(callback)) return;
        listeners.push(callback);
        if (!stop) stop = subscribe(extensionId, name, dispatch);
      },
      removeListener(callback) {
        const index = listeners.indexOf(callback);
        if (index < 0) return;
        listeners.splice(index, 1);
        if (!listeners.length && stop) { stop(); stop = null; }
      },
      hasListener: callback => listeners.includes(callback),
      hasListeners: () => listeners.length > 0,
    };
  };

  for (const key of Object.keys(chrome)) {
    const api = chrome[key];
    if (!api || typeof api !== 'object') continue;
    for (const property of Object.keys(api)) {
      if (!/^on[A-Z]/.test(property)) continue;
      const event = api[property];
      if (event && event.constructor && event.constructor.name === 'ExtensionEvent' && typeof event.name === 'string') api[property] = createEvent(event.name);
    }
  }

  const stash = Symbol.for('ta.nativeHeadersReceived');
  if (globalThis[stash] && chrome.webRequest) chrome.webRequest.onHeadersReceived = globalThis[stash];
  delete globalThis[stash];
}

if (process.type === 'service-worker' || location.protocol === 'chrome-extension:') {
  const subscribe = (extensionId, name, dispatch) => {
    const channel = `crx-${name}`;
    const receive = (_event, ...args) => dispatch(...args);
    ipcRenderer.on(channel, receive);
    ipcRenderer.send('crx-add-listener', extensionId, name);
    return () => {
      ipcRenderer.removeListener(channel, receive);
      ipcRenderer.send('crx-remove-listener', extensionId, name);
    };
  };
  contextBridge.executeInMainWorld({ func: replaceEvents, args: [subscribe] });
}
