'use strict';
// The IPC surface between the browser's own UI and the main process: the only things the UI can ask for and hear about.
// preload.js (a sandboxed preload cannot require this file) repeats these names, and test/browser-app-tab-model.test.js checks that both lists match.
// The React UI of item 1.4 is built on exactly this surface: window.tagentBrowser.tabs in the UI, "Process model" in docs/design/browser-app.md.

// Requests, answered through ipcRenderer.invoke / ipcMain.handle. The first argument of each is described next to it.
const CHANNELS = Object.freeze({
  create: 'tabs:create',      // (input?: string)         opens a tab and activates it; resolves to the new tab's snapshot
  close: 'tabs:close',        // (id)
  activate: 'tabs:activate',  // (id)
  navigate: 'tabs:navigate',  // (id, input: string)      the address field's text: a URL, a host or a search
  back: 'tabs:back',          // (id)
  forward: 'tabs:forward',    // (id)
  reload: 'tabs:reload',      // (id)
  list: 'tabs:list',          // ()                       resolves to { tabs: [...], activeId }
});

// What the main process tells the UI, one channel carrying { name, payload }.
const EVENT_CHANNEL = 'tabs:event';
const EVENTS = Object.freeze({
  created: 'created',      // { tab, index }
  closed: 'closed',        // { id }
  activated: 'activated',  // { id }
  title: 'title',          // { id, title }
  url: 'url',              // { id, url, canGoBack, canGoForward }
  loading: 'loading',      // { id, loading }
  favicon: 'favicon',      // { id, favicon }   a URL, or null
});

module.exports = { CHANNELS, EVENT_CHANNEL, EVENTS };
