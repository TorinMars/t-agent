// The search engine of T-Agent Browser's address field (apps/browser/main/search-engines.js): the list, the check of a custom address, the
// address of a search, the settings file and the requests of the Settings page. No Electron. "Search engine" in docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENGINES, ERRORS, checkCustomUrl, normalizeSearch, changeSearch, searchTemplate, searchAddress } = require('../apps/browser/main/search-engines');
const { loadSettings, saveSettings, FILE, DEFAULTS } = require('../apps/browser/main/browser-settings');
const { normalizeInput } = require('../apps/browser/main/tab-model');
const { createSettingsApi } = require('../apps/browser/main/data-host');
const { createDispatcher } = require('../apps/browser/main/menu');
const { SETTINGS_CHANNELS } = require('../apps/browser/main/ipc-surface');
const { internalPageName, internalPageUrl } = require('../apps/browser/main/tab-model');
const { respond } = require('../apps/browser/main/internal-pages');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-search-'));
const GOOGLE = { engine: 'google', customUrl: '' };
const CUSTOM = 'https://find.example/s?q=%s';

test('the engines, in order, with Google first and as the default', () => {
  assert.deepEqual(ENGINES.map(engine => [engine.id, engine.url]), [
    ['google', 'https://www.google.com/search?q=%s'],
    ['bing', 'https://www.bing.com/search?q=%s'],
    ['baidu', 'https://www.baidu.com/s?wd=%s'],
    ['duckduckgo', 'https://duckduckgo.com/?q=%s'],
  ]);
  assert.equal(searchTemplate(undefined), ENGINES[0].url);
  assert.equal(normalizeInput('two words').url, 'https://www.google.com/search?q=two%20words');
});

test('the words arrive as typed: Chinese, &, #, +, %, $& and half a surrogate pair', () => {
  for (const words of ['\u5929\u6c14 \u9884\u62a5', 'a&b=c', '#1 + 2', '100% %s', "$& $' $1", 'x?y/z']) {
    for (const engine of ENGINES) {
      const url = new URL(searchAddress(engine.url, words));
      assert.equal(url.searchParams.get(engine.id === 'baidu' ? 'wd' : 'q'), words, `${engine.id}: ${words}`);
    }
  }
  assert.equal(searchAddress(CUSTOM, 'a\ud800'), 'https://find.example/s?q=a%EF%BF%BD');
  assert.equal(searchAddress('https://x.example/%s?q=%s', '$&'), 'https://x.example/%24%26?q=%24%26');
});

test('a custom address: http or https with %s in the path, the query or the fragment', () => {
  for (const good of [CUSTOM, 'http://localhost:8080/search/%s', 'https://x.example/#q=%s', 'HTTPS://x.example?q=%s', ' https://x.example/?q=%s&l=zh ']) {
    assert.deepEqual(checkCustomUrl(good), { ok: true, url: good.trim() }, good);
  }
  const bad = {
    '': 'empty', 'x.example/?q=%s': 'scheme', 'ftp://x.example/%s': 'scheme', 'javascript:%s': 'scheme', 'https:x.example/%s': 'scheme',
    'https://x.example/search': 'placeholder', 'https://x.example': 'placeholder', 'https://%s.example/': 'host', 'https://x.%s/?q=%s': 'host',
    'https://user:pass@x.example/?q=%s': 'login', 'https://user@x.example/?q=%s': 'login', 'https:///?q=%s': 'invalid',
    'https://x .example/?q=%s': 'invalid', 'https://x.example:port/?q=%s': 'invalid', [`https://x.example/?q=%s&${'a'.repeat(2000)}`]: 'long',
  };
  for (const [address, error] of Object.entries(bad)) assert.deepEqual(checkCustomUrl(address), { ok: false, error: ERRORS[error] }, address);
  assert.equal(checkCustomUrl(undefined).ok, false);
});

test('a stored or requested choice: invalid values give Google, a bad request changes nothing', () => {
  for (const bad of [undefined, null, 'bing', {}, { engine: 'other' }, { engine: 'custom' }, { engine: 'custom', customUrl: 'https://x.example/' }]) {
    assert.deepEqual(normalizeSearch(bad), GOOGLE, JSON.stringify(bad));
  }
  assert.deepEqual(normalizeSearch({ engine: 'bing', customUrl: 'nonsense' }), { engine: 'bing', customUrl: '' });
  assert.deepEqual(changeSearch(GOOGLE, { engine: 'custom', customUrl: CUSTOM }), { ok: true, search: { engine: 'custom', customUrl: CUSTOM } });
  assert.deepEqual(changeSearch({ engine: 'custom', customUrl: CUSTOM }, { engine: 'baidu' }), { ok: true, search: { engine: 'baidu', customUrl: CUSTOM } });
  assert.deepEqual(changeSearch({ engine: 'baidu', customUrl: CUSTOM }, { engine: 'custom' }), { ok: true, search: { engine: 'custom', customUrl: CUSTOM } });
  for (const request of [undefined, { engine: 'x' }, { engine: 'custom' }, { engine: 'custom', customUrl: '' }, { engine: 'custom', customUrl: 'file:///%s' }]) {
    assert.equal(changeSearch(GOOGLE, request).ok, false, JSON.stringify(request));
  }
});

test('the settings file keeps the search engine with the other switches', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, FILE), '{"version":1,"extensions":{"enabled":true},"bookmarksBar":true}');
  const settings = loadSettings({ fs, dir });
  assert.deepEqual(settings.search, GOOGLE, 'a file without the field');
  settings.search = { engine: 'custom', customUrl: CUSTOM };
  saveSettings({ fs, dir }, settings);
  assert.deepEqual(loadSettings({ fs, dir }), { ...DEFAULTS, extensions: { enabled: true }, bookmarksBar: true, search: { engine: 'custom', customUrl: CUSTOM } });
  fs.writeFileSync(path.join(dir, FILE), '{"search":{"engine":"custom","customUrl":"ftp://x/%s"},"bookmarksBar":true}');
  assert.deepEqual(loadSettings({ fs, dir }).search, GOOGLE);
  assert.equal(loadSettings({ fs, dir }).bookmarksBar, true);
});

test('the Settings page requests: saved at once, refused ones and failed writes keep the previous choice', () => {
  const settings = { bookmarksBar: true, search: { ...GOOGLE } };
  const written = [];
  let changes = 0;
  let fail = false;
  const api = createSettingsApi({ settings, saveSettings: next => { if (fail) throw new Error('disk'); written.push(JSON.parse(JSON.stringify(next))); }, changed: () => { changes += 1; } });
  assert.deepEqual(Object.keys(api).sort(), Object.values(SETTINGS_CHANNELS).sort());
  const set = api[SETTINGS_CHANNELS.setSearch];
  const answer = ({ ok, error, search }) => ({ ok, ...(error ? { error } : {}), search }); // the state carries every setting
  assert.deepEqual(answer(set({ engine: 'bing' })), { ok: true, search: { engine: 'bing', customUrl: '' } });
  assert.deepEqual(written.at(-1), { bookmarksBar: true, search: { engine: 'bing', customUrl: '' } });
  assert.deepEqual(answer(set({ engine: 'custom', customUrl: 'https://%s/' })), { ok: false, error: ERRORS.host, search: { engine: 'bing', customUrl: '' } });
  fail = true;
  assert.deepEqual(answer(set({ engine: 'baidu' })), { ok: false, error: 'The setting could not be saved', search: { engine: 'bing', customUrl: '' } });
  assert.equal(written.length, 1);
  assert.equal(changes, 1);
  assert.deepEqual(api[SETTINGS_CHANNELS.state]().search, { engine: 'bing', customUrl: '' });
});

test('the page, the menu item and the IPC lists', () => {
  assert.equal(internalPageName('tagent-browser://settings'), 'settings');
  assert.equal(internalPageUrl('settings'), 'tagent-browser://settings/');
  assert.equal(respond('tagent-browser://settings/', () => Buffer.from('x')).status, 200);
  assert.equal(createDispatcher({ current: () => null, zoom: {}, handlers: { openSettings: () => 'settings' } }).dispatch('openSettings'), 'settings');
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'apps', 'browser', 'main', name), 'utf8');
  for (const channel of Object.values(SETTINGS_CHANNELS)) {
    assert.ok(read('internal-preload.js').includes(`'${channel}'`), `internal-preload.js lacks ${channel}`);
    assert.ok(!read('preload.js').includes(`'${channel}'`), `the UI windows get no ${channel}`);
  }
  assert.ok(read('data-host.js').includes("internalPageOf(event) !== 'settings'"), 'only the Settings page is answered');
});
