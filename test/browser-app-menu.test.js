// T-Agent Browser, item 1.3: the menu template (every item, its role or action and its accelerator), the dispatcher that turns an action into
// work on the focused window (with fakes, no Electron), the per-site zoom store and the page-tool IPC surface. "Menu and shortcuts" in docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ACTIONS, buildTemplate, flattenTemplate, createDispatcher, toElectronItems } = require('../apps/browser/main/menu');
const { ZOOM_LEVELS, hostOf, stepZoom, createZoomStore } = require('../apps/browser/main/zoom-store');
const { historyDirection } = require('../apps/browser/main/tab-model');
const { PAGE_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('../apps/browser/main/ipc-surface');

const template = buildTemplate();
const items = flattenTemplate(template).filter(item => item.type !== 'separator');
const byId = id => items.find(item => item.id === id);
const withAccelerator = items.filter(item => item.accelerator);

test('the top-level menus, in the usual Mac order', () => {
  assert.deepEqual(template.map(menu => menu.label), ['T-Agent Browser', 'File', 'Edit', 'View', 'History', 'Bookmarks', 'Window', 'Help']);
});

test('every item has a unique id and either a role, an action, or a submenu; labels are English', () => {
  const ids = flattenTemplate(template).map(item => item.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const item of items) {
    assert.ok(item.role || item.action || item.submenu, `${item.id} does something`);
    assert.ok(!(item.role && item.action), `${item.id} has a role or an action, not both`);
    assert.ok(typeof item.label === 'string' && item.label.length > 0, `${item.id} has a label`);
    assert.ok(!/[^\u0000-\u2026]/.test(item.label), `${item.id} label is plain English text`);
  }
});

test('the app menu has About, Settings (Cmd+,), Make Default Browser (item 1.6), Services, Hide, Hide Others, Show All and Quit', () => {
  const app = template[0].submenu.filter(item => item.type !== 'separator');
  assert.deepEqual(app.map(item => item.role || item.action), ['about', 'restartToUpdate', 'openSettings', 'siteSettings', 'makeDefaultBrowser', 'openImport', 'services', 'hide', 'hideOthers', 'unhide', 'quit']);
  assert.equal(byId('settings').accelerator, 'CmdOrCtrl+,');
  // "Restart to update" shows only while a new version waits (main/update-host.js).
  assert.equal(byId('restartToUpdate').hidden, true);
  assert.ok(!buildTemplate({ updateWaiting: true })[0].submenu.find(item => item.id === 'restartToUpdate').hidden);
});

test('File, Edit, View, History, Bookmarks and Window carry the requested accelerators', () => {
  const expected = {
    newTab: 'CmdOrCtrl+T', newWindow: 'CmdOrCtrl+N', reopenClosed: 'CmdOrCtrl+Shift+T', openLocation: 'CmdOrCtrl+L',
    closeTab: 'CmdOrCtrl+W', closeWindow: 'CmdOrCtrl+Shift+W', print: 'CmdOrCtrl+P',
    find: 'CmdOrCtrl+F', findNext: 'CmdOrCtrl+G', findPrevious: 'CmdOrCtrl+Shift+G',
    reload: 'CmdOrCtrl+R', forceReload: 'CmdOrCtrl+Shift+R', stop: 'CmdOrCtrl+.', actualSize: 'CmdOrCtrl+0',
    zoomIn: 'CmdOrCtrl+=', zoomInPlus: 'CmdOrCtrl+Plus', zoomOut: 'CmdOrCtrl+-', fullScreen: 'Ctrl+CmdOrCtrl+F', devTools: 'Alt+CmdOrCtrl+I',
    back: 'CmdOrCtrl+[', forward: 'CmdOrCtrl+]', home: 'CmdOrCtrl+Shift+H',
    bookmarkThisPage: 'CmdOrCtrl+D', toggleBookmarksBar: 'CmdOrCtrl+Shift+B',
    selectNextTab: 'Ctrl+Tab', selectNextTabArrow: 'Alt+CmdOrCtrl+Right', selectPreviousTab: 'Ctrl+Shift+Tab', selectPreviousTabArrow: 'Alt+CmdOrCtrl+Left',
  };
  for (const [id, accelerator] of Object.entries(expected)) assert.equal(byId(id) && byId(id).accelerator, accelerator, id);
  for (let n = 1; n <= 8; n += 1) {
    const item = byId(`selectTab${n}`);
    assert.equal(item.accelerator, `CmdOrCtrl+${n}`);
    assert.deepEqual([item.action, item.args], ['selectTab', [n - 1]]);
  }
  assert.deepEqual([byId('selectLastTab').accelerator, byId('selectLastTab').action], ['CmdOrCtrl+9', 'selectLastTab']);
});

test('the standard roles are used where Electron has them', () => {
  const roles = items.filter(item => item.role).map(item => item.role);
  for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll', 'startSpeaking', 'stopSpeaking',
    'togglefullscreen', 'minimize', 'zoom', 'front', 'window', 'help']) assert.ok(roles.includes(role), role);
  assert.equal(byId('fullScreen').role, 'togglefullscreen');
});

test('accelerators are unique across the whole menu, and a second shortcut is a hidden twin of a visible item', () => {
  const seen = new Map();
  for (const item of withAccelerator) {
    const key = item.accelerator.toLowerCase();
    assert.ok(!seen.has(key), `${item.accelerator} is on both ${seen.get(key)} and ${item.id}`);
    seen.set(key, item.id);
  }
  for (const item of withAccelerator.filter(item => item.hidden)) {
    const visible = items.find(other => !other.hidden && other.action === item.action && JSON.stringify(other.args) === JSON.stringify(item.args));
    assert.ok(visible || /^selectTab\d$/.test(item.id) || item.id === 'selectLastTab', `${item.id} twins a visible item`);
  }
});

test('every action of an item is a known action, and every known action is used by an item', () => {
  const used = new Set(items.filter(item => item.action).map(item => item.action));
  for (const action of used) assert.ok(ACTIONS.includes(action), `${action} is in ACTIONS`);
  for (const action of ACTIONS) assert.ok(used.has(action), `${action} has a menu item`);
});

test('toElectronItems: roles and accelerators pass through, hidden items keep working, an action becomes a click', () => {
  const calls = [];
  const converted = toElectronItems(template, (action, ...args) => calls.push([action, ...args]));
  const flat = flattenTemplate(converted);
  const get = id => flat.find(item => item.id === id);
  assert.equal(get('copy').role, 'copy');
  assert.equal(get('zoomInPlus').visible, false);
  assert.equal(get('zoomInPlus').acceleratorWorksWhenHidden, true);
  assert.equal(get('zoomIn').visible, undefined);
  get('selectTab3').click();
  get('newTab').click();
  assert.deepEqual(calls, [['selectTab', 2], ['newTab']]);
});

test('page tool IPC names: the preload repeats them and window.js / page-actions.js use them', () => {
  const dir = path.join(__dirname, '..', 'apps', 'browser', 'main');
  const preload = fs.readFileSync(path.join(dir, 'preload.js'), 'utf8');
  for (const channel of [...Object.values(PAGE_CHANNELS), COMMAND_CHANNEL]) assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
  const names = /const COMMAND_NAMES = \[([^\]]*)\]/.exec(preload)[1].split(',').map(part => part.trim().replace(/'/g, ''));
  assert.deepEqual(names.sort(), Object.values(COMMANDS).sort());
  assert.ok(/page: Object\.freeze/.test(preload) && (preload.match(/exposeInMainWorld/g) || []).length === 1);
  const actions = fs.readFileSync(path.join(dir, 'page-actions.js'), 'utf8');
  for (const key of Object.keys(PAGE_CHANNELS)) assert.ok(actions.includes(`PAGE_CHANNELS.${key}`), `page-actions.js does not handle ${key}`);
});

// ---- the dispatcher, with fakes ----

function fakeWindow({ urls = ['https://example.com/a', 'https://example.org/'], active = 0 } = {}) {
  const log = [];
  let activeIndex = active;
  const tabs = urls.map((url, i) => ({ id: 10 + i, url }));
  const contentsLog = [];
  let zoomFactor = 1;
  let devTools = false;
  const win = {
    log, contentsLog,
    tabs: {
      create: input => log.push(['create', input]),
      close: id => log.push(['close', id]),
      activate: id => { activeIndex = tabs.findIndex(tab => tab.id === id); log.push(['activate', id]); return true; },
      navigate: (id, input) => log.push(['navigate', id, input]),
      back: id => log.push(['back', id]),
      forward: id => log.push(['forward', id]),
      reload: id => log.push(['reload', id]),
      list: () => ({ tabs, activeId: tabs[activeIndex].id }),
    },
    contents: () => ({
      getURL: () => tabs[activeIndex].url,
      setZoomFactor: factor => { zoomFactor = factor; contentsLog.push(['zoom', factor]); },
      print: () => contentsLog.push(['print']),
      stop: () => contentsLog.push(['stop']),
      reloadIgnoringCache: () => contentsLog.push(['forceReload']),
      findInPage: (text, options) => contentsLog.push(['find', text, options]),
      stopFindInPage: how => contentsLog.push(['stopFind', how]),
      focus: () => contentsLog.push(['focus']),
      isDevToolsOpened: () => devTools,
      openDevTools: options => { devTools = true; contentsLog.push(['openDevTools', options.mode]); },
      closeDevTools: () => { devTools = false; contentsLog.push(['closeDevTools']); },
    }),
    send: (name, payload) => log.push(['send', name, payload]),
    close: () => log.push(['closeWindow']),
    get zoomFactor() { return zoomFactor; },
  };
  return win;
}

function memoryFs(initial = {}) {
  const files = { ...initial };
  return {
    files,
    readFileSync: file => { if (!(file in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[file]; },
    writeFileSync: (file, text) => { files[file] = String(text); },
    renameSync: (from, to) => { files[to] = files[from]; delete files[from]; },
    mkdirSync: () => {},
  };
}

function setup(options) {
  const win = fakeWindow(options);
  const memory = memoryFs();
  const zoom = createZoomStore({ dir: '/profile', fs: memory });
  let opened = 0;
  const dispatcher = createDispatcher({ current: () => win, zoom, openWindow: () => { opened += 1; } });
  return { win, zoom, memory, dispatcher, opened: () => opened };
}

test('dispatch: tab operations of item 1.1 are called by name on the active tab', () => {
  const { win, dispatcher } = setup();
  for (const action of ['newTab', 'closeTab', 'back', 'forward', 'reload', 'closeWindow']) dispatcher.dispatch(action);
  assert.deepEqual(win.log, [['create', ''], ['close', 10], ['back', 10], ['forward', 10], ['reload', 10], ['closeWindow']]);
});

test('dispatch: tab selection by number, last tab, next and previous with wrap-around, and a number past the end does nothing', () => {
  const { win, dispatcher } = setup({ urls: ['https://a.test/', 'https://b.test/', 'https://c.test/'] });
  dispatcher.dispatch('selectTab', 1);
  dispatcher.dispatch('selectTab', 7);
  dispatcher.dispatch('selectLastTab');
  dispatcher.dispatch('selectNextTab');
  dispatcher.dispatch('selectPreviousTab');
  dispatcher.dispatch('selectPreviousTab');
  assert.deepEqual(win.log, [['activate', 11], ['activate', 12], ['activate', 10], ['activate', 12], ['activate', 11]]);
});

test('dispatch: one tab, Next and Previous do nothing', () => {
  const { win, dispatcher } = setup({ urls: ['https://a.test/'] });
  dispatcher.dispatch('selectNextTab');
  dispatcher.dispatch('selectPreviousTab');
  assert.deepEqual(win.log, []);
});

test('dispatch: Open Location asks the UI to focus the address field; Home loads the New Tab page', () => {
  const { win, dispatcher } = setup();
  dispatcher.dispatch('openLocation');
  dispatcher.dispatch('home');
  assert.deepEqual(win.log, [['send', 'focusAddress', {}], ['navigate', 10, 'tagent-browser://newtab/']]);
});

test('dispatch: Print, Stop, Force Reload and Developer Tools act on the active tab\'s page', () => {
  const { win, dispatcher } = setup();
  for (const action of ['print', 'stop', 'forceReload', 'devTools', 'devTools']) dispatcher.dispatch(action);
  assert.deepEqual(win.contentsLog, [['print'], ['stop'], ['forceReload'], ['openDevTools', 'detach'], ['closeDevTools']]);
});

test('dispatch: zoom steps along the ladder per host, is remembered, and Actual Size forgets it', () => {
  const { win, zoom, memory, dispatcher } = setup();
  dispatcher.dispatch('zoomIn');
  dispatcher.dispatch('zoomIn');
  assert.equal(zoom.get('example.com'), 125);
  assert.equal(win.zoomFactor, 1.25);
  assert.equal(zoom.get('example.org'), 100, 'another site is not affected');
  dispatcher.dispatch('zoomOut');
  assert.equal(zoom.get('example.com'), 110);
  assert.deepEqual(JSON.parse(memory.files['/profile/zoom.json']).hosts, { 'example.com': 110 });
  dispatcher.dispatch('actualSize');
  assert.equal(win.zoomFactor, 1);
  assert.deepEqual(JSON.parse(memory.files['/profile/zoom.json']).hosts, {});
});

test('dispatch: a page without a site (about:blank) is not zoomed', () => {
  const { win, dispatcher } = setup({ urls: ['about:blank'] });
  dispatcher.dispatch('zoomIn');
  assert.deepEqual(win.contentsLog, []);
});

test('dispatch: Find shows the bar; Find Next and Previous repeat the last search and show the bar; Escape stops it', () => {
  const { win, dispatcher } = setup();
  dispatcher.dispatch('find');
  dispatcher.dispatch('findNext'); // nothing searched yet: only the bar
  assert.deepEqual(win.contentsLog, []);
  dispatcher.find(win, 'needle', { forward: true });
  dispatcher.dispatch('findNext');
  dispatcher.dispatch('findPrevious');
  assert.deepEqual(win.contentsLog, [
    ['find', 'needle', { forward: true, findNext: false }],
    ['find', 'needle', { forward: true, findNext: true }],
    ['find', 'needle', { forward: false, findNext: true }],
  ]);
  assert.deepEqual(win.log.filter(entry => entry[1] === 'openFind').map(entry => entry[2]),
    [{ text: '', search: false }, { text: '', search: false }, { text: 'needle', search: false }, { text: 'needle', search: false }]);
  dispatcher.find(win, '');
  dispatcher.stopFind(win);
  assert.deepEqual(win.contentsLog.slice(-3), [['stopFind', 'clearSelection'], ['stopFind', 'clearSelection'], ['focus']]);
});

test('dispatch: with no browser window, window actions do nothing and New Tab opens a window; unknown actions throw', () => {
  const zoom = createZoomStore({ dir: '/profile', fs: memoryFs() });
  let opened = 0;
  const dispatcher = createDispatcher({ current: () => null, zoom, openWindow: () => { opened += 1; } });
  for (const action of ACTIONS) if (action !== 'newTab') assert.doesNotThrow(() => dispatcher.dispatch(action, 0));
  dispatcher.dispatch('newTab');
  assert.equal(opened, 1);
  assert.throws(() => dispatcher.dispatch('formatDisk'), /Unknown menu action/);
});

test('item 1.2 hooks: newWindow and reopenClosed do nothing until handlers are passed in', () => {
  const { win, dispatcher } = setup();
  assert.equal(dispatcher.dispatch('newWindow'), undefined);
  assert.equal(dispatcher.dispatch('reopenClosed'), undefined);
  assert.deepEqual(win.log, []);
  const calls = [];
  const replaced = createDispatcher({ current: () => win, zoom: createZoomStore({ dir: '/p', fs: memoryFs() }),
    handlers: { newWindow: () => calls.push('newWindow'), reopenClosed: () => calls.push('reopenClosed') } });
  replaced.dispatch('newWindow');
  replaced.dispatch('reopenClosed');
  assert.deepEqual(calls, ['newWindow', 'reopenClosed']);
});

// ---- the zoom store ----

test('hostOf: http and https pages have a host, anything else has none', () => {
  assert.equal(hostOf('https://Example.com:8443/a?b#c'), 'example.com');
  assert.equal(hostOf('http://127.0.0.1:3000/'), '127.0.0.1');
  for (const url of ['about:blank', 'file:///etc/hosts', 'javascript:1', '', null, undefined, 'not a url']) assert.equal(hostOf(url), '');
});

test('stepZoom: the ladder, its ends, and an odd value steps from the nearest level', () => {
  assert.equal(stepZoom(100, 1), 110);
  assert.equal(stepZoom(100, -1), 90);
  assert.equal(stepZoom(500, 1), 500);
  assert.equal(stepZoom(25, -1), 25);
  assert.equal(stepZoom(105, 1), 110);
  assert.equal(stepZoom(105, -1), 100);
  assert.equal(stepZoom('x', 1), 110);
  assert.deepEqual([...ZOOM_LEVELS].sort((a, b) => a - b), [...ZOOM_LEVELS]);
});

test('zoom store: set, step and reset round trip through a file, and a new store reads it back', () => {
  const memory = memoryFs();
  const first = createZoomStore({ dir: '/profile', fs: memory });
  assert.equal(first.get('example.com'), 100);
  first.set('example.com', 150);
  first.step('docs.test', -1);
  assert.deepEqual(JSON.parse(memory.files['/profile/zoom.json']), { version: 1, hosts: { 'example.com': 150, 'docs.test': 90 } });
  assert.ok(!Object.keys(memory.files).some(name => name.endsWith('.tmp')), 'the temporary file is renamed away');
  const second = createZoomStore({ dir: '/profile', fs: memory });
  assert.equal(second.get('example.com'), 150);
  assert.equal(second.get('docs.test'), 90);
  second.reset('example.com');
  assert.equal(createZoomStore({ dir: '/profile', fs: memory }).get('example.com'), 100);
  assert.equal(first.set('', 150), 100, 'no host, no zoom');
  assert.equal(first.set('example.com', 9999), 100, 'a level outside the ladder is refused');
});

test('zoom store: a missing, damaged or wrongly shaped file gives an empty store, bad entries are dropped, and the next write repairs the file', () => {
  const file = '/profile/zoom.json';
  for (const text of ['{ not json', '', 'null', '[]', '{"hosts":[1,2]}', '{"hosts":"x"}', '42']) {
    const store = createZoomStore({ dir: '/profile', fs: memoryFs({ [file]: text }) });
    assert.deepEqual(store.entries(), {}, JSON.stringify(text));
  }
  assert.deepEqual(createZoomStore({ dir: '/profile', fs: memoryFs() }).entries(), {});
  const memory = memoryFs({ [file]: JSON.stringify({ hosts: { 'good.test': 125, 'low.test': 3, 'high.test': 1e9, 'text.test': '150', 'nan.test': null, 'plain.test': 100 } }) });
  const store = createZoomStore({ dir: '/profile', fs: memory });
  assert.deepEqual(store.entries(), { 'good.test': 125 });
  store.set('other.test', 200);
  assert.deepEqual(JSON.parse(memory.files[file]).hosts, { 'good.test': 125, 'other.test': 200 });
});

test('zoom store: a failing disk never throws', () => {
  const memory = memoryFs();
  memory.writeFileSync = () => { throw new Error('disk full'); };
  const store = createZoomStore({ dir: '/profile', fs: memory });
  assert.equal(store.set('example.com', 125), 125);
  assert.equal(store.get('example.com'), 125, 'the level still holds for this run');
});

test('zoom store on the real file system: a round trip in a temporary folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-zoom-'));
  try {
    createZoomStore({ dir: path.join(dir, 'nested'), fs }).set('example.com', 175);
    assert.equal(createZoomStore({ dir: path.join(dir, 'nested'), fs }).get('example.com'), 175);
    fs.writeFileSync(path.join(dir, 'nested', 'zoom.json'), '{broken');
    assert.equal(createZoomStore({ dir: path.join(dir, 'nested'), fs }).get('example.com'), 100);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Cmd+Left and Cmd+Right are not menu accelerators (they would take the key from text fields); historyDirection recognises them', () => {
  assert.ok(!withAccelerator.some(item => /\+(Left|Right)$/.test(item.accelerator) && !/^Alt\+/.test(item.accelerator)), 'no plain Cmd+arrow accelerator');
  const key = (name, extra = {}) => ({ type: 'keyDown', key: name, meta: true, alt: false, shift: false, control: false, isAutoRepeat: false, ...extra });
  assert.equal(historyDirection(key('ArrowLeft')), 'back');
  assert.equal(historyDirection(key('ArrowRight')), 'forward');
  for (const other of [key('ArrowLeft', { alt: true }), key('ArrowLeft', { shift: true }), key('ArrowLeft', { control: true }), key('ArrowLeft', { meta: false }),
    key('ArrowLeft', { isAutoRepeat: true }), key('ArrowLeft', { type: 'keyUp' }), key('ArrowUp'), null]) assert.equal(historyDirection(other), null);
});
