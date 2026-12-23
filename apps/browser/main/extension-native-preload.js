'use strict';
// Runs BEFORE the preload of electron-chrome-extensions (extensions.js registers it first). The library replaces chrome.webRequest.onHeadersReceived
// by an event of its own that nothing ever fires, so the native event is kept aside here and extension-events-preload.js puts it back.
// "Events of the library" in docs/design/browser-app-extensions.md.
const { contextBridge } = require('electron');

if (process.type === 'service-worker' || location.protocol === 'chrome-extension:') {
  contextBridge.executeInMainWorld({
    func: () => {
      const native = globalThis.chrome && globalThis.chrome.webRequest && globalThis.chrome.webRequest.onHeadersReceived;
      if (native) Object.defineProperty(globalThis, Symbol.for('ta.nativeHeadersReceived'), { value: native, configurable: true });
    },
  });
}
