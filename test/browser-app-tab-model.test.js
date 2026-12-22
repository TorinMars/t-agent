// The pure logic of T-Agent Browser's tabs (apps/browser/main/tab-model.js): the address field, the window.open decision and the tab list.
// It has no Electron import, so it runs everywhere. The IPC surface and the process-model flags are checked against the source text of the
// Electron files, which only load inside Electron (test/browser-app-electron.test.js runs the real app). "Phase plan" 1.1 in docs/design/browser-app.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_SEARCH_URL, isAllowedUrl, normalizeInput, windowOpenDecision, TabList } = require('../apps/browser/main/tab-model');
const { CHANNELS, EVENT_CHANNEL, EVENTS } = require('../apps/browser/main/ipc-surface');

const MAIN = path.join(__dirname, '..', 'apps', 'browser', 'main');
const read = name => fs.readFileSync(path.join(MAIN, name), 'utf8');
const search = text => DEFAULT_SEARCH_URL.replace('%s', encodeURIComponent(text));

test('the address field: a typed word or phrase becomes a search', () => {
  assert.deepEqual(normalizeInput('hello'), { kind: 'search', url: search('hello') });
  assert.deepEqual(normalizeInput('  weather in paris  '), { kind: 'search', url: search('weather in paris') });
  assert.deepEqual(normalizeInput('what is 2+2?'), { kind: 'search', url: search('what is 2+2?') });
  assert.deepEqual(normalizeInput('note: buy milk'), { kind: 'search', url: search('note: buy milk') }, 'a colon in a phrase is not a scheme');
  assert.deepEqual(normalizeInput('user@example.com'), { kind: 'search', url: search('user@example.com') });
  assert.deepEqual(normalizeInput('example.com/a b'), { kind: 'search', url: search('example.com/a b') }, 'a space makes it a phrase');
  assert.deepEqual(normalizeInput('1.2.3'), { kind: 'search', url: search('1.2.3') });
  assert.deepEqual(normalizeInput('999.1.1.1'), { kind: 'search', url: search('999.1.1.1') }, 'not an IP address');
  assert.deepEqual(normalizeInput('example.com:99999'), { kind: 'search', url: search('example.com:99999') }, 'not a port');
  // Chinese text (written with escapes) is user content: it searches, percent-encoded, with no trouble.
  const chinese = '\u4eca\u5929\u5929\u6c14';
  assert.deepEqual(normalizeInput(chinese), { kind: 'search', url: search(chinese) });
  assert.ok(search(chinese).startsWith('https://www.google.com/search?q=%E4%BB%8A'));
});

test('the address field: a host becomes https, a local address http, a full URL stays', () => {
  assert.deepEqual(normalizeInput('example.com'), { kind: 'url', url: 'https://example.com/' });
  assert.deepEqual(normalizeInput('Example.COM/Path?x=1#top'), { kind: 'url', url: 'https://example.com/Path?x=1#top' });
  assert.deepEqual(normalizeInput('www.example.co.uk:8443/a'), { kind: 'url', url: 'https://www.example.co.uk:8443/a' });
  assert.deepEqual(normalizeInput('localhost'), { kind: 'url', url: 'http://localhost/' });
  assert.deepEqual(normalizeInput('localhost:3000/app'), { kind: 'url', url: 'http://localhost:3000/app' });
  assert.deepEqual(normalizeInput('127.0.0.1:8080'), { kind: 'url', url: 'http://127.0.0.1:8080/' });
  assert.deepEqual(normalizeInput('192.168.1.57'), { kind: 'url', url: 'http://192.168.1.57/' });
  assert.deepEqual(normalizeInput('[::1]:3000/x'), { kind: 'url', url: 'http://[::1]:3000/x' });
  assert.deepEqual(normalizeInput('http://example.com'), { kind: 'url', url: 'http://example.com/' });
  assert.deepEqual(normalizeInput('HTTPS://example.com/a?b=c'), { kind: 'url', url: 'https://example.com/a?b=c' });
  // An internationalised host name is a host too.
  const idn = normalizeInput('\u4f8b\u3048.jp');
  assert.equal(idn.kind, 'url');
  assert.match(idn.url, /^https:\/\/xn--[a-z0-9-]+\.jp\/$/);
});

test('the address field: schemes a tab must not load are blocked, and unusable input does nothing', () => {
  for (const text of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://example.com', 'about:config', 'tagent-browser://other', 'tagent-browser://downloads/x/y', 'mailto:a@example.com']) {
    assert.deepEqual(normalizeInput(text), { kind: 'blocked', url: null }, text);
  }
  assert.deepEqual(normalizeInput('about:blank'), { kind: 'url', url: 'about:blank' });
  assert.equal(normalizeInput(''), null);
  assert.equal(normalizeInput('   '), null);
  assert.equal(normalizeInput(undefined), null);
  assert.equal(normalizeInput('exa\u0000mple.com'), null, 'control characters');
  assert.equal(normalizeInput('x'.repeat(9000)), null, 'too long');
  assert.deepEqual(normalizeInput('cats', { searchUrl: 'https://search.example/?q=%s&k=1' }), { kind: 'search', url: 'https://search.example/?q=cats&k=1' });
});

test('isAllowedUrl accepts http, https and about:blank only', () => {
  for (const url of ['http://a.com/', 'https://a.com', 'about:blank']) assert.equal(isAllowedUrl(url), true, url);
  for (const url of ['', 'a.com', 'javascript:1', 'data:text/plain,x', 'file:///x', 'blob:https://a.com/1', 'about:srcdoc', null, undefined]) assert.equal(isAllowedUrl(url), false, String(url));
});

test('window.open: a link or a call without features becomes a tab, a call with features a popup, other schemes are denied', () => {
  const decide = (url, features = '', disposition = 'foreground-tab') => windowOpenDecision({ url, features, disposition });
  assert.equal(decide('https://a.com/x'), 'tab', 'target="_blank" and window.open(url)');
  assert.equal(decide('https://a.com/x', '', 'background-tab'), 'tab');
  assert.equal(decide('https://a.com/x', '', 'new-window'), 'window', 'Shift+click opens a window');
  assert.equal(decide('https://a.com/x', 'width=400,height=300', 'new-window'), 'popup');
  assert.equal(decide('https://a.com/x', 'popup'), 'popup');
  assert.equal(decide('', ''), 'popup', 'window.open() fills the new window by script');
  assert.equal(decide('about:blank', ''), 'popup');
  assert.equal(decide('javascript:alert(1)', 'width=1'), 'deny');
  assert.equal(decide('file:///etc/passwd'), 'deny');
  assert.equal(decide('data:text/html,hi', 'width=1'), 'deny');
  assert.equal(decide('https://a.com/f.zip', '', 'save-to-disk'), 'deny');
  assert.equal(windowOpenDecision(), 'popup');
});

test('the tab list: ids, order, the first tab is active and a new tab goes to the end or next to its opener', () => {
  const list = new TabList();
  const a = list.add({ url: 'https://a.com/' });
  assert.equal(a.id, 1);
  assert.equal(list.activeId, 1);
  const b = list.add({ url: 'https://b.com/' }, { activate: false });
  assert.equal(list.activeId, 1, 'a background tab does not take over');
  const c = list.add({ url: 'https://c.com/' }, { afterId: a.id });
  assert.equal(list.activeId, c.id, 'a foreground tab is activated');
  assert.deepEqual(list.snapshot().tabs.map(tab => tab.url), ['https://a.com/', 'https://c.com/', 'https://b.com/']);
  assert.deepEqual(list.snapshot().tabs.map(tab => tab.id), [1, 3, 2]);
  const d = list.add({}, { afterId: 999 });
  assert.equal(list.indexOf(d.id), 3, 'an unknown opener puts the tab at the end');
  assert.equal(d.url, 'about:blank');
  assert.equal(d.loading, false);
  assert.equal(b.title, '');
});

test('the tab list: closing the active tab activates the right neighbour, else the left, else nothing', () => {
  const list = new TabList();
  for (let i = 0; i < 4; i += 1) list.add({ url: `https://t${i}.com/` }, { activate: false });
  assert.equal(list.activeId, 1);
  list.activate(2);
  assert.deepEqual(list.close(2), {
    closed: { id: 2, url: 'https://t1.com/', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false, pinned: false, muted: false, audible: false },
    index: 1, activeId: 3, activeChanged: true,
  });
  assert.deepEqual(list.snapshot().tabs.map(tab => tab.id), [1, 3, 4]);
  list.activate(4);
  assert.equal(list.close(4).activeId, 3, 'the last tab closes: the left neighbour');
  const idle = list.close(1);
  assert.equal(idle.activeChanged, false, 'closing a tab that is not active keeps the active one');
  assert.equal(list.activeId, 3);
  assert.equal(list.close(3).activeId, null, 'the last tab');
  assert.equal(list.snapshot().tabs.length, 0);
  assert.equal(list.close(3), null, 'an unknown id');
  assert.equal(list.add({}).id, 5, 'ids are never reused');
});

test('the tab list: activate, move and update', () => {
  const list = new TabList();
  for (let i = 0; i < 4; i += 1) list.add({});
  assert.equal(list.activate(2), true);
  assert.equal(list.activate(42), false);
  assert.equal(list.activeId, 2);
  assert.equal(list.move(1, 2), 2);
  assert.deepEqual(list.snapshot().tabs.map(tab => tab.id), [2, 3, 1, 4]);
  assert.equal(list.move(4, -5), 0, 'the place is clamped');
  assert.equal(list.move(4, 99), 3);
  assert.equal(list.move(42, 0), -1);
  assert.deepEqual(list.snapshot().tabs.map(tab => tab.id), [2, 3, 1, 4]);
  assert.equal(list.activeId, 2, 'moving does not change the active tab');

  assert.deepEqual(list.update(3, { title: 'Hello', loading: true, id: 99, evil: 1 }), ['title', 'loading'], 'only known fields, and only what changed');
  assert.deepEqual(list.update(3, { title: 'Hello' }), []);
  assert.equal(list.update(42, { title: 'x' }), null);
  assert.equal(list.get(3).title, 'Hello');
  assert.equal(list.get(3).id, 3);
  assert.equal(list.get(42), null);
  const copy = list.get(3);
  copy.title = 'changed outside';
  assert.equal(list.get(3).title, 'Hello', 'a snapshot is a copy');
});

test('the IPC surface: preload.js repeats exactly the channels and events of ipc-surface.js, and exposes no raw ipcRenderer', () => {
  const preload = read('preload.js');
  for (const channel of Object.values(CHANNELS)) assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
  assert.deepEqual(Object.keys(CHANNELS).sort(), ['activate', 'back', 'close', 'create', 'detach', 'forward', 'list', 'move', 'moveToWindow', 'navigate', 'reload', 'reopenClosed', 'stop', 'windows']);
  assert.ok(preload.includes(`'${EVENT_CHANNEL}'`));
  const names = /const EVENT_NAMES = \[([^\]]*)\]/.exec(preload)[1].split(',').map(part => part.trim().replace(/'/g, ''));
  assert.deepEqual(names.sort(), Object.values(EVENTS).sort());
  assert.deepEqual(Object.keys(EVENTS).sort(), ['activated', 'agent', 'closed', 'created', 'favicon', 'flags', 'loading', 'moved', 'security', 'title', 'url']);
  assert.equal((preload.match(/exposeInMainWorld/g) || []).length, 1, 'one exposed object');
  assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(preload.replace(/\n/g, ' ')));
  // The main process handles every request channel.
  const windowSource = read('window.js');
  const { CHROME_CHANNELS, PAGE_CHANNELS, COMMANDS } = require('../apps/browser/main/ipc-surface');
  for (const channel of [...Object.values(CHROME_CHANNELS), ...Object.values(PAGE_CHANNELS)]) assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
  const commandNames = /const COMMAND_NAMES = \[([^\]]*)\]/.exec(preload)[1].split(',').map(part => part.trim().replace(/'/g, ''));
  assert.deepEqual(commandNames.sort(), Object.values(COMMANDS).sort());
  assert.ok(windowSource.includes('CHROME_CHANNELS.state'));
  const { MENU_CHANNELS } = require('../apps/browser/main/ipc-surface');
  const menuSources = read('tab-menus.js') + read('bookmark-menus.js');
  for (const [key, channel] of Object.entries(MENU_CHANNELS)) {
    assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
    assert.ok(menuSources.includes(`MENU_CHANNELS.${key}`), `no menu file handles ${key}`);
  }
  for (const key of Object.keys(CHANNELS)) assert.ok(windowSource.includes(`CHANNELS.${key}`), `window.js does not handle ${key}`);
});

test('the title bar: hidden on macOS with the traffic lights centred in the tab strip, the normal frame elsewhere, no room for them in full screen', () => {
  const { titleBarOptions, windowButtonsInStrip } = require('../apps/browser/main/title-bar');
  assert.deepEqual(titleBarOptions('darwin'), { titleBarStyle: 'hidden', trafficLightPosition: { x: 13, y: 13 } });
  assert.deepEqual(titleBarOptions('linux'), {});
  assert.deepEqual(titleBarOptions('win32'), {});
  assert.equal(windowButtonsInStrip('darwin', false), true);
  assert.equal(windowButtonsInStrip('darwin', true), false);
  assert.equal(windowButtonsInStrip('linux', false), false);
  // Only the main windows ask for it: popups and the other windows keep their title bar.
  assert.ok(read('window.js').includes('...titleBarOptions(process.platform),'));
  for (const file of ['tabs.js', 'extensions.js', 'pairing.js']) assert.ok(!read(file).includes('titleBar'), file);
});

test('the process model: tabs and the UI window are sandboxed and isolated, tabs get no preload, and permission requests are denied', () => {
  const tabs = read('tabs.js');
  const win = read('window.js');
  const index = read('index.js');
  for (const source of [tabs, win]) {
    for (const flag of ['sandbox: true', 'contextIsolation: true', 'nodeIntegration: false', 'nodeIntegrationInSubFrames: false', 'webviewTag: false']) assert.ok(source.includes(flag), flag);
  }
  assert.ok(!/preload\s*:/.test(tabs), 'a tab is untrusted web content and gets no preload');
  assert.ok(win.includes("preload: path.join(__dirname, 'preload.js')"));
  assert.ok(index.includes('setPermissionRequestHandler((_contents, _permission, callback) => callback(false))'));
  assert.ok(index.includes('setPermissionCheckHandler(() => false)'));
  assert.ok(index.includes("'persist:tagent-browser'"), 'a persistent profile partition');
  assert.ok(!/\.tagent|T_AGENT|TAGENT_HOME/.test(index), "the profile never uses the T-Agent engine's folders");
});
