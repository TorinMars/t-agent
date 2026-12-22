// The pure logic of T-Agent Browser's toolbar and daily use: the settings schema, the language choice, inline completion, what may be sent for
// search suggestions, the parsers of the engines' answers, the file types that are not opened, the most visited sites, the native menus and the
// downloads that show a dialog or not. No Electron, no network. docs/design/browser-app-shell.md and browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const main = file => require(`../apps/browser/main/${file}`);
const { FIELDS, DEFAULTS, normalizeSettings, loadSettings, saveSettings, FILE } = main('browser-settings');
const i18n = main('i18n');
const { mayAskEngine, parseEngineSuggestions, decodeAnswer, fetchEngineSuggestions, ENDPOINTS } = main('suggest');
const { suggestEndpoint } = main('toolbar-host');
const { mayOpen, NEVER_OPENED } = main('download-types');
const { mostVisited } = main('most-visited');
const { addressMenuItems, historyMenuEntries, downloadLabel } = main('toolbar-menus');
const { createDownloadList, watchDownloads } = main('downloads');
const { createZoomStore } = main('zoom-store');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-toolbar-'));

test('settings: one schema with defaults; only valid values are kept', () => {
  assert.equal(DEFAULTS.language, 'system');
  assert.equal(DEFAULTS.startup, 'continue');
  assert.equal(DEFAULTS.searchSuggestions, true, 'on by default');
  assert.deepEqual(DEFAULTS.downloads, { folder: '', askEachTime: false });
  assert.equal(DEFAULTS.defaultZoom, 100);
  assert.equal(new Set(FIELDS.map(field => field.key)).size, FIELDS.length);
  const bad = normalizeSettings({ language: 'fr', startup: 7, searchSuggestions: 'no', downloads: { folder: 'relative/dir', askEachTime: 1 }, defaultZoom: 101, newTab: { hidden: 'x' } });
  assert.deepEqual(bad, DEFAULTS);
  const good = normalizeSettings({ language: 'zh', startup: 'newtab', searchSuggestions: false, downloads: { folder: '/tmp/x', askEachTime: true }, defaultZoom: 125, newTab: { hidden: ['a.test', 'a.test', 5] } });
  assert.deepEqual([good.language, good.startup, good.searchSuggestions, good.downloads.folder, good.downloads.askEachTime, good.defaultZoom, good.newTab.hidden], ['zh', 'newtab', false, '/tmp/x', true, 125, ['a.test']]);
  const dir = temp();
  saveSettings({ fs, dir }, good);
  assert.deepEqual(loadSettings({ fs, dir }), good);
  fs.writeFileSync(path.join(dir, FILE), '{broken');
  assert.deepEqual(loadSettings({ fs, dir }), DEFAULTS);
});

test('language: System follows the computer, and the main process translates with the UI dictionary', () => {
  assert.equal(i18n.effectiveLanguage('system', 'zh-CN'), 'zh');
  assert.equal(i18n.effectiveLanguage('system', 'zh'), 'zh');
  assert.equal(i18n.effectiveLanguage('system', 'en-US'), 'en');
  assert.equal(i18n.effectiveLanguage('en', 'zh-CN'), 'en');
  assert.equal(i18n.effectiveLanguage('zh', 'en-US'), 'zh');
  const heard = [];
  const stop = i18n.onLanguageChange(language => heard.push(language));
  assert.equal(i18n.t('Settings\u2026'), 'Settings\u2026');
  i18n.setLanguage('zh');
  i18n.setLanguage('zh');
  assert.equal(i18n.t('Settings\u2026'), '\u8bbe\u7f6e\u2026');
  assert.equal(i18n.t('A text with no entry at all'), 'A text with no entry at all');
  i18n.setLanguage('en');
  stop();
  assert.deepEqual(heard, ['zh', 'en']);
  // every label of the menu bar has its Chinese text
  const { buildTemplate, flattenTemplate } = main('menu');
  i18n.setLanguage('zh');
  const missing = flattenTemplate(buildTemplate()).filter(item => item.label && !item.hidden && item.id !== 'app' && i18n.t(item.label) === item.label).map(item => item.label);
  i18n.setLanguage('en');
  assert.deepEqual(missing, []);
});

test('inline completion: hosts with and without www., paths, case, no match', async () => {
  const { inlineCompletion } = await import('../apps/browser/ui/model.mjs');
  const rows = [
    { kind: 'history', url: 'https://www.github.com/torin/repo' },
    { kind: 'bookmark', url: 'http://docs.test/guide/intro' },
    { kind: 'search', url: 'https://gizmo.test/?q=g' },
  ];
  assert.deepEqual(inlineCompletion('git', rows), { text: 'github.com', target: 'https://www.github.com/' });
  assert.deepEqual(inlineCompletion('www.git', rows), { text: 'www.github.com', target: 'https://www.github.com/' });
  assert.deepEqual(inlineCompletion('GitH', rows), { text: 'GitHub.com', target: 'https://www.github.com/' });
  assert.deepEqual(inlineCompletion('github.com/to', rows), { text: 'github.com/torin/repo', target: 'https://www.github.com/torin/repo' });
  assert.deepEqual(inlineCompletion('docs', rows), { text: 'docs.test', target: 'http://docs.test/' });
  assert.deepEqual(inlineCompletion('http://docs.test/g', rows), { text: 'http://docs.test/guide/intro', target: 'http://docs.test/guide/intro' });
  for (const none of ['', 'hub', 'giz', 'git hub', 'github.com', 'www.', 'https://', 'zzz']) assert.equal(inlineCompletion(none, rows), null, none);
});

test('suggestions: what may be sent to the search engine', () => {
  for (const yes of ['weather', 'how to cook rice', '\u5929\u6c14', 'node.js', 'example.com', 'what is 1/2 of 3', 'error: not found', 'c++']) assert.equal(mayAskEngine(yes), true, yes);
  for (const no of ['', '   ', 'x'.repeat(201), 'https://example.com', 'see http://a.test/x', 'file:///etc/hosts', 'file:x', 'tagent-browser://settings', 'about:blank', 'data:text/html,x',
    'example.com/path', 'example.com/?token=1', 'user:pass@example.com', 'me@example.com', 'localhost', 'localhost:3000', 'nas.local', 'wiki.corp', 'db.internal',
    '192.168.1.1', '10.0.0.1:8080', '[::1]', '/Users/me/file', '~/notes', 'a\u0000b']) assert.equal(mayAskEngine(no), false, no);
});

test('suggestions: the answer of each engine, and the fetch', async () => {
  // Recorded shapes of the four endpoints.
  const google = '["rust",["rust lang","rust book","rust game"],[],{"google:suggestsubtypes":[[512],[512],[512]]}]';
  const bing = '["rust",["rust programming","rust download"]]';
  const baidu = '["rust",["rust\u8bed\u8a00","rust\u5b98\u7f51"]]';
  const duck = '["rust",["rust programming language","rustup"]]';
  const duckObjects = '[{"phrase":"rustfmt"},{"phrase":"rustc"}]';
  assert.deepEqual(parseEngineSuggestions(google), ['rust lang', 'rust book', 'rust game']);
  assert.deepEqual(parseEngineSuggestions(bing), ['rust programming', 'rust download']);
  assert.deepEqual(parseEngineSuggestions(baidu), ['rust\u8bed\u8a00', 'rust\u5b98\u7f51']);
  assert.deepEqual(parseEngineSuggestions(duck), ['rust programming language', 'rustup']);
  assert.deepEqual(parseEngineSuggestions(duckObjects), ['rustfmt', 'rustc']);
  for (const bad of ['', 'nonsense', '{}', 'null', '["q"]', '["q",[1,{}]]']) assert.deepEqual(parseEngineSuggestions(bad), [], bad);
  assert.equal(decodeAnswer(Buffer.from([0xd6, 0xd0]), 'text/plain; charset=gbk'), '\u4e2d');
  assert.deepEqual(Object.keys(ENDPOINTS).sort(), ['baidu', 'bing', 'duckduckgo', 'google']);

  const asked = [];
  const fetch = async (url, options) => { asked.push([url, options.credentials]); return { ok: true, arrayBuffer: async () => new TextEncoder().encode('["a b",["a b","a b c","d","e","f","g"]]').buffer, headers: { get: () => 'application/json' } }; };
  assert.deepEqual(await fetchEngineSuggestions({ text: ' a b ', endpoint: 'http://s.test/?q=%s', fetch }), ['a b c', 'd', 'e', 'f']);
  assert.deepEqual(asked, [['http://s.test/?q=a%20b', 'omit']]);
  assert.deepEqual(await fetchEngineSuggestions({ text: 'https://secret.test/x', endpoint: 'http://s.test/?q=%s', fetch }), []);
  assert.deepEqual(await fetchEngineSuggestions({ text: 'a', endpoint: '', fetch }), []);
  assert.equal(asked.length, 1, 'nothing is asked for refused text or an engine without suggestions');
  assert.deepEqual(await fetchEngineSuggestions({ text: 'a', endpoint: 'http://s.test/?q=%s', fetch: async () => { throw new Error('offline'); } }), []);
  // a test run never reaches the internet
  assert.equal(suggestEndpoint({ engine: 'google', headless: true, env: {} }), '');
  assert.equal(suggestEndpoint({ engine: 'google', headless: true, env: { TAGENT_BROWSER_SUGGEST_URL: 'http://127.0.0.1/?q=%s' } }), 'http://127.0.0.1/?q=%s');
  assert.equal(suggestEndpoint({ engine: 'google', headless: false, env: { TAGENT_BROWSER_SUGGEST_URL: 'http://127.0.0.1/?q=%s' } }), ENDPOINTS.google);
  assert.equal(suggestEndpoint({ engine: 'custom', headless: false }), '');
});

test('downloads: types that run code are never opened', () => {
  for (const yes of ['a.txt', 'report.PDF', 'photo.jpg', 'song.mp3', 'sheet.xlsx', 'page.html', 'x.y.csv']) assert.equal(mayOpen(yes), true, yes);
  for (const no of ['run.sh', 'a.command', 'App.app', 'setup.pkg', 'disk.DMG', 'x.zip', 'x.tar.gz', 'script.py', 'a.js', 'a.scpt', 'x.webloc', 'p.mobileconfig', 'macro.docm', 'a.txt.sh', 'program', '.hidden', 'trailing.', 'run.sh ', '']) assert.equal(mayOpen(no), false, no);
  assert.equal(new Set(NEVER_OPENED).size, NEVER_OPENED.length);
});

test('downloads: the folder, the dialog, and no dialog for an agent session', () => {
  const session = new EventEmitter();
  const list = createDownloadList({ dir: temp(), fs });
  const person = temp();
  const agent = temp();
  const asked = [];
  let ask = false;
  const opened = [];
  const shell = { openPath: file => opened.push(file), showItemInFolder() {} };
  const control = watchDownloads({
    session, list, fs, shell, folder: () => person, agentFolder: () => agent, isAgent: item => item.agent === true, askEachTime: () => ask,
    ask: (item, defaultPath) => { asked.push(defaultPath); item.savePath = path.join(person, 'chosen.txt'); },
  });
  const item = (name, extra = {}) => Object.assign(new EventEmitter(), {
    savePath: '', setSavePath(file) { this.savePath = file; }, getSavePath() { return this.savePath; }, getFilename: () => name, getURL: () => `http://x.test/${name}`,
    getMimeType: () => 'text/plain', getTotalBytes: () => 2, getReceivedBytes: () => 2, isPaused: () => false, ...extra,
  });
  const start = download => { session.emit('will-download', {}, download, null); return download; };
  const plain = start(item('a.txt'));
  assert.equal(plain.savePath, path.join(person, 'a.txt'));
  assert.deepEqual(control.status(), { visible: true, active: 1, percent: 0, unseen: false });
  ask = true;
  const chosen = start(item('b.txt'));
  assert.deepEqual(asked, [path.join(person, 'b.txt')]);
  const byAgent = start(item('c.txt', { agent: true }));
  assert.equal(byAgent.savePath, path.join(agent, 'c.txt'), 'no dialog for an agent session, and the usual folder');
  assert.equal(asked.length, 1);
  fs.writeFileSync(chosen.savePath, 'ok');
  chosen.emit('done', {}, 'completed');
  assert.equal(control.status().unseen, true);
  const entry = control.recent().find(each => each.url.endsWith('b.txt'));
  assert.equal(entry.path, path.join(person, 'chosen.txt'), 'the place chosen in the dialog');
  assert.equal(entry.filename, 'chosen.txt');
  assert.equal(control.open(entry.id), true);
  assert.deepEqual(opened, [chosen.savePath]);
  const script = start(item('d.sh', { agent: true }));
  fs.writeFileSync(script.savePath, 'ok');
  script.emit('done', {}, 'completed');
  assert.equal(control.open(control.recent()[0].id), false, 'a script is not opened');
  assert.equal(control.seen(), true);
  assert.equal(control.seen(), false);
});

test('downloads: one that was running when the app quit says that it cannot be resumed', async () => {
  const dir = temp();
  createDownloadList({ dir, fs }).add({ url: 'http://x.test/a', filename: 'a', path: '/x/a' });
  const [entry] = createDownloadList({ dir, fs }).list();
  assert.deepEqual([entry.state, entry.restarted], ['interrupted', true]);
  const { statusOf, actionsOf } = await import('../apps/browser/ui/internal-model.mjs');
  assert.equal(statusOf(entry).kind, 'restarted');
  assert.deepEqual(actionsOf(entry), ['retry', 'remove']);
});

test('most visited: one tile per site, removed ones gone, at most eight', () => {
  const rows = [
    { url: 'https://www.a.test/deep', title: 'Deep', visits: 3 }, { url: 'https://a.test/', title: 'A home', visits: 1 },
    { url: 'https://b.test/x', title: 'B page', visits: 9 }, { url: 'tagent-browser://history/', title: 'History', visits: 99 }, { url: 'bad', title: '', visits: 50 },
    ...Array.from({ length: 10 }, (_, n) => ({ url: `https://s${n}.test/`, title: `S${n}`, visits: 1 })),
  ];
  const tiles = mostVisited(rows, ['s0.test']);
  assert.equal(tiles.length, 8);
  assert.deepEqual(tiles.slice(0, 2), [{ host: 'b.test', url: 'https://b.test/', title: 'b.test' }, { host: 'a.test', url: 'https://a.test/', title: 'A home' }]);
  assert.ok(!tiles.some(tile => tile.host === 's0.test'));
});

test('native menus: the address field, the history of Back and Forward, a download', () => {
  const labels = items => items.map(item => item.label || item.type);
  assert.deepEqual(labels(addressMenuItems({ canCopy: true, kind: 'url' })), ['Cut', 'Copy', 'Paste', 'Paste and Go', 'separator', 'Select All']);
  assert.equal(addressMenuItems({ canCopy: false, kind: 'search' })[3].label, 'Paste and Search');
  assert.equal(addressMenuItems({ canCopy: false, kind: '' })[3].enabled, false);
  assert.equal(addressMenuItems({ canCopy: false, kind: '' })[0].enabled, false);
  const entries = [{ url: 'tagent-browser://newtab/', title: '' }, { url: 'https://a.test/', title: 'A' }, { url: 'https://b.test/', title: '' }, { url: 'https://c.test/', title: 'x'.repeat(90) }];
  assert.deepEqual(historyMenuEntries(entries, 2, 'back'), [{ index: 1, label: 'A' }, { index: 0, label: 'New Tab' }]);
  assert.equal(historyMenuEntries(entries, 2, 'forward')[0].label.length, 60);
  assert.deepEqual(historyMenuEntries(entries, 0, 'back'), []);
  assert.equal(historyMenuEntries(Array.from({ length: 30 }, () => ({ url: 'u' })), 29, 'back').length, 12);
  assert.equal(downloadLabel({ filename: 'a.txt', state: 'completed' }), 'a.txt');
  assert.equal(downloadLabel({ filename: 'a.txt', state: 'progressing', receivedBytes: 1, totalBytes: 4 }), 'a.txt  (Downloading 25%)');
});

test('zoom: a site without its own level takes the default of the Settings page', () => {
  let fallback = 125;
  const store = createZoomStore({ dir: temp(), fs, defaultPercent: () => fallback });
  assert.equal(store.get('a.test'), 125);
  store.set('a.test', 150);
  assert.equal(store.reset('a.test'), 125);
  fallback = 90;
  assert.equal(store.get('a.test'), 90);
});
