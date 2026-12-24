'use strict';
// The preload of the browser's own pages (tagent-browser://downloads, history, bookmarks, settings, extensions; item 1.5). It is registered on the profile's session
// (internal-pages.js) so it runs in every tab, and it does nothing unless the page is the top frame of the tagent-browser: scheme: a web page
// gets no object at all. The main process checks the same thing again for every request (data-host.js), so a missing check here is not the only
// door. Exposes the data groups of preload.js (and the extension group on the Extensions page) and nothing else: no tabs, no ipcRenderer. Names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

if (window.location.protocol === 'tagent-browser:' && window === window.top) {
  // The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
  const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
  applyLanguage(ipcRenderer.sendSync('i18n:language'));
  const DATA_EVENT_CHANNEL = 'data:event';
  const DATA_EVENT_NAMES = ['downloads', 'history', 'bookmarks', 'settings'];
  const ids = value => (Number.isInteger(value) ? value : -1);
  const text = value => String(value ?? '');
  const index = value => (Number.isInteger(value) ? value : null);
  const place = value => ({ parentId: typeof (value && value.parentId) === 'string' ? value.parentId : undefined, index: index(value && value.index) });

  // The Extensions page gets its own group and no other page does; the main process checks the address of every request.
  const key = value => text(value).slice(0, 40);
  const extensions = window.location.hostname !== 'extensions' ? undefined : Object.freeze({
    state: () => ipcRenderer.invoke('extensions:state'),
    setSupport: enabled => ipcRenderer.invoke('extensions:set-support', enabled === true),
    loadUnpacked: () => ipcRenderer.invoke('extensions:load-unpacked'),
    installFile: () => ipcRenderer.invoke('extensions:install-file'),
    setEnabled: (entry, enabled) => ipcRenderer.invoke('extensions:set-enabled', key(entry), enabled === true),
    remove: entry => ipcRenderer.invoke('extensions:remove', key(entry)),
    openStore: () => ipcRenderer.invoke('extensions:open-store'),
    checkUpdates: () => ipcRenderer.invoke('extensions:check-updates'),
    reviewUpdate: entry => ipcRenderer.invoke('extensions:review-update', key(entry)),
    onChanged(callback) {
      if (typeof callback !== 'function') throw new Error('A function is needed');
      const listener = (_event, message) => { if (message && message.name === 'changed') callback(); };
      ipcRenderer.on('extensions:event', listener);
      return () => { ipcRenderer.removeListener('extensions:event', listener); };
    },
  });

  // The Site settings page gets its own group and no other page does; the main process checks the address of every request.
  const siteSettings = window.location.hostname !== 'site-settings' ? undefined : Object.freeze({
    list: () => ipcRenderer.invoke('site:list'),
    set: (origin, kind, value) => ipcRenderer.invoke('site:set', text(origin), text(kind), text(value)),
    remove: origin => ipcRenderer.invoke('site:remove', text(origin)),
    reset: () => ipcRenderer.invoke('site:reset'),
  });
  // Clearing browsing data, for the History page only.
  const clearing = window.location.hostname !== 'history' ? undefined : options => ipcRenderer.invoke('data:clear', {
    range: text(options && options.range), history: Boolean(options && options.history), cookies: Boolean(options && options.cookies),
    cache: Boolean(options && options.cache), downloads: Boolean(options && options.downloads),
  });

  // The New Tab page gets its own small group and nothing else: none of the data groups.
  if (window.location.hostname === 'newtab') {
    contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
      newtab: Object.freeze({
        state: () => ipcRenderer.invoke('newtab:state'),
        remove: host => ipcRenderer.invoke('newtab:remove', text(host)),
        suggest: query => ipcRenderer.invoke('newtab:suggest', text(query)),
        go: query => ipcRenderer.invoke('newtab:go', text(query)),
      }),
    }));
  } else contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
    ...(extensions ? { extensions } : {}),
    ...(siteSettings ? { siteSettings } : {}),
    ...(clearing ? { clearData: clearing } : {}),
    bookmarks: Object.freeze({
      tree: () => ipcRenderer.invoke('bookmarks:tree'),
      bar: () => ipcRenderer.invoke('bookmarks:bar'),
      state: url => ipcRenderer.invoke('bookmarks:state', text(url)),
      toggle: (url, title) => ipcRenderer.invoke('bookmarks:toggle', text(url), text(title)),
      add: item => ipcRenderer.invoke('bookmarks:add', { title: text(item && item.title), url: text(item && item.url), ...place(item) }),
      addFolder: item => ipcRenderer.invoke('bookmarks:add-folder', { title: text(item && item.title), ...place(item) }),
      update: (id, patch) => ipcRenderer.invoke('bookmarks:update', text(id), {
        title: typeof (patch && patch.title) === 'string' ? patch.title : undefined, url: typeof (patch && patch.url) === 'string' ? patch.url : undefined,
      }),
      move: (id, target) => ipcRenderer.invoke('bookmarks:move', text(id), place(target)),
      remove: id => ipcRenderer.invoke('bookmarks:remove', text(id)),
      restore: list => ipcRenderer.invoke('bookmarks:restore', Array.isArray(list) ? list.map(text) : []),
      search: query => ipcRenderer.invoke('bookmarks:search', text(query)),
    }),
    importChrome: Object.freeze({
      profiles: () => ipcRenderer.invoke('import:profiles'),
      run: options => ipcRenderer.invoke('import:run', {
        profile: text(options && options.profile), bookmarks: Boolean(options && options.bookmarks), history: Boolean(options && options.history),
      }),
    }),
    history: Object.freeze({
      query: options => ipcRenderer.invoke('history:query', { text: text(options && options.text), limit: index(options && options.limit), before: index(options && options.before) }),
      remove: id => ipcRenderer.invoke('history:remove', ids(id)),
      clear: range => ipcRenderer.invoke('history:clear', text(range)),
    }),
    downloads: Object.freeze({
      list: () => ipcRenderer.invoke('downloads:list'),
      pause: id => ipcRenderer.invoke('downloads:pause', text(id)),
      resume: id => ipcRenderer.invoke('downloads:resume', text(id)),
      cancel: id => ipcRenderer.invoke('downloads:cancel', text(id)),
      retry: id => ipcRenderer.invoke('downloads:retry', text(id)),
      show: id => ipcRenderer.invoke('downloads:show', text(id)),
      open: id => ipcRenderer.invoke('downloads:open', text(id)),
      remove: id => ipcRenderer.invoke('downloads:remove', text(id)),
      clearFinished: () => ipcRenderer.invoke('downloads:clear-finished'),
    }),
    settings: Object.freeze({
      state: () => ipcRenderer.invoke('settings:state'),
      setSearch: choice => ipcRenderer.invoke('settings:set-search', {
        engine: text(choice && choice.engine), customUrl: typeof (choice && choice.customUrl) === 'string' ? choice.customUrl : undefined,
      }),
      set: (name, value) => ipcRenderer.invoke('settings:set', text(name), typeof value === 'boolean' || typeof value === 'number' ? value : text(value)),
      chooseFolder: () => ipcRenderer.invoke('settings:choose-folder'),
      resetFolder: () => ipcRenderer.invoke('settings:reset-folder'),
      makeDefault: () => ipcRenderer.invoke('settings:make-default'),
      openPairing: () => ipcRenderer.invoke('settings:open-pairing'),
      copyDebugLog: () => ipcRenderer.invoke('settings:copy-debug-log'),
      showDebugLog: () => ipcRenderer.invoke('settings:show-debug-log'),
    }),
    data: Object.freeze({
      on(name, callback) {
        if (!DATA_EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown data event: ${String(name)}`);
        const listener = (_event, message) => { if (message && message.name === name) callback(message.payload); };
        ipcRenderer.on(DATA_EVENT_CHANNEL, listener);
        return () => { ipcRenderer.removeListener(DATA_EVENT_CHANNEL, listener); };
      },
    }),
  }));
}
