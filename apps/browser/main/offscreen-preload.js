'use strict';
// A preload of the extensions' service workers (item E.1, "The clipboard" in docs/design/browser-app-extensions.md). Electron's chrome.offscreen is a stub: createDocument()
// resolves but the document's script never runs, and extensions such as Bitwarden copy to the clipboard that way. This file replaces the three
// methods of chrome.offscreen by calls to the main process (extensions.js), which opens the document as a hidden extension page of the profile
// session. It runs in the worker's preload world and reaches the worker's own world only through contextBridge. It has no other effect.
const { contextBridge, ipcRenderer } = require('electron');

if (process.type === 'service-worker' && location.protocol === 'chrome-extension:') {
  contextBridge.exposeInMainWorld('__taOffscreen', { call: (op, arg) => ipcRenderer.invoke('ta-offscreen', op, arg) });
  contextBridge.executeInMainWorld({
    func: () => {
      const call = globalThis.__taOffscreen.call;
      delete globalThis.__taOffscreen;
      const api = globalThis.chrome && globalThis.chrome.offscreen;
      if (!api) return;
      const wrap = op => (...args) => {
        const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null;
        const promise = call(op, args[0]).then(result => {
          if (result && result.error) throw new Error(result.error);
          return result ? result.value : undefined;
        });
        if (!callback) return promise;
        promise.then(value => callback(value), () => callback());
        return undefined;
      };
      for (const [name, op] of [['createDocument', 'create'], ['closeDocument', 'close'], ['hasDocument', 'has']]) {
        try { Object.defineProperty(api, name, { value: wrap(op), configurable: true, writable: true, enumerable: true }); } catch { /* keep the stub */ }
      }
    },
  });
}
