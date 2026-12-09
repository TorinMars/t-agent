// The page's mirror of the rule that the phone apps work only with the main engine (scripts/h5-shell/phone-apps.mjs, "Phone apps" in "Main engine" of
// docs/design/settings-sync.md): the cleaned `apps_main` of GET /api/main-engine, what Settings › Apps shows, the app handlers and the words with their
// Chinese entries. The real page is scripts/test-h5-phone-apps-main-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', file)).href);
const ID = '22222222-2222-4222-8222-222222222222';

test('apps_main is cleaned: an id, a name and only a bare http(s) address', async () => {
  const { cleanAppsMain } = await load('phone-apps.mjs');
  assert.deepEqual(cleanAppsMain({ instance_id: ID, name: ' B01 ', url: 'https://b01.example.com' }), { instance_id: ID, name: 'B01', url: 'https://b01.example.com' });
  assert.deepEqual(cleanAppsMain({ instance_id: ID, name: '', url: null }), { instance_id: ID, name: ID, url: null }, 'no name: the id');
  for (const url of ['javascript:alert(1)', 'https://b01.example.com/path', 'https://user@b01.example.com', 'ftp://b01.example.com', 'https://a b', 5, `https://${'a'.repeat(300)}.com`]) {
    assert.equal(cleanAppsMain({ instance_id: ID, name: 'B01', url }).url, null, String(url));
  }
  for (const value of [null, undefined, 'B01', [], {}, { instance_id: 'not an id!' }, { instance_id: 5, name: 'B01' }]) assert.equal(cleanAppsMain(value), null, JSON.stringify(value));
  assert.equal([...cleanAppsMain({ instance_id: ID, name: 'x'.repeat(200) }).name].length, 80);
});

test('the view of the page carries apps_main; an older server has none', async () => {
  const { normalizeView } = await load('main-engine.mjs');
  const { phoneAppsMain } = await load('phone-apps.mjs');
  const candidates = [{ instance_id: '11111111-1111-4111-8111-111111111111', name: 'A01', self: true }];
  const view = normalizeView({ main: { instance_id: ID, name: 'B01' }, candidates, apps_main: { instance_id: ID, name: 'B01', url: 'https://b01.example.com', extra: 1 } });
  assert.deepEqual(view.apps_main, { instance_id: ID, name: 'B01', url: 'https://b01.example.com' });
  assert.deepEqual(phoneAppsMain(view), view.apps_main);
  assert.equal(normalizeView({ main: null, candidates }).apps_main, null, 'an older server: nothing is refused');
  assert.equal(phoneAppsMain(null), null);
  assert.equal(phoneAppsMain({ apps_main: null }), null);
});

test('what Settings › Apps shows: the parts here, the note naming the main engine, or where to set the apps up from a linked device\'s tab', async () => {
  const { phoneAppsShown } = await load('phone-apps.mjs');
  const appsMain = { instance_id: ID, name: 'B01', url: null };
  assert.equal(phoneAppsShown({ view: null, remote: false }), 'parts', 'not read yet or an older server: as before');
  assert.equal(phoneAppsShown({ view: { main: null, apps_main: null }, remote: false }), 'parts', 'no mark');
  assert.equal(phoneAppsShown({ view: { main: { self: true }, apps_main: null }, remote: false }), 'parts', 'this engine is the main one');
  assert.equal(phoneAppsShown({ view: { main: { self: false }, apps_main: appsMain }, remote: false }), 'main');
  assert.equal(phoneAppsShown({ view: { main: { self: false }, apps_main: appsMain }, remote: true }), 'main', 'a linked device\'s tab on an engine that is not the main');
  assert.equal(phoneAppsShown({ view: { main: { self: true }, apps_main: null }, remote: true }), 'self-main', 'the main engine looks at a linked device\'s tab');
  assert.equal(phoneAppsShown({ view: { main: null, apps_main: null }, remote: true }), 'own-page');
});

test('the app handlers: the Android app\'s listener on the window, the iPhone app\'s WebKit handler, none in a browser', async () => {
  const { androidAppHandler, iphoneAppHandler, phoneAppHandler } = await load('phone-apps.mjs');
  const android = { postMessage() {} };
  const iphone = { postMessage() {} };
  assert.equal(androidAppHandler({ tagentApp: android }), android);
  assert.equal(phoneAppHandler({ tagentApp: android }), android);
  assert.equal(iphoneAppHandler({ webkit: { messageHandlers: { tagentApp: iphone } } }), iphone);
  assert.equal(phoneAppHandler({ webkit: { messageHandlers: { tagentApp: iphone } } }), iphone);
  assert.equal(phoneAppHandler({}), null);
  assert.equal(phoneAppHandler({ tagentApp: {} }), null, 'an element with the id tagentApp is not the app');
  const win = {};
  win.tagentApp = win;
  assert.equal(androidAppHandler(win), null);
});

test('the words name the main engine, and every one has its Chinese entry', async () => {
  const words = await load('phone-apps.mjs');
  assert.equal(words.appsNote('B01'), 'The phone apps work only with B01, the main engine. Set them up in Settings there.');
  assert.equal(words.selfMainNote('B01'), 'The phone apps work only with B01, the main engine. Set them up in the tab of B01.');
  assert.equal(words.OPEN_MAIN('B01'), 'Open B01 in the browser');
  assert.match(words.gateText('B01'), /^The T-Agent app works only with B01, the main engine\./);
  assert.match(words.gateSteps('B01'), /Settings › Apps on B01/);
  const root = path.join(__dirname, '..', 'public', 'js');
  const ui = fs.readFileSync(path.join(root, 'i18n-zh-ui.js'), 'utf8');
  const extra = fs.readFileSync(path.join(root, 'i18n-zh-extra.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'i18n-zh-server.js'), 'utf8');
  for (const text of [words.GATE_TITLE, words.GATE_SETTINGS, 'Apps']) assert.ok(ui.includes(`${JSON.stringify(text)}:`), text);
  for (const template of [words.appsNote('{1}'), words.selfMainNote('{1}'), words.OPEN_MAIN('{1}'), words.gateText('{1}'), words.gateSteps('{1}')]) {
    assert.ok(extra.includes(JSON.stringify(template)) || extra.includes(`'${template}'`), template);
  }
  assert.ok(server.includes('APP_MAIN_ENGINE_ONLY'));
  assert.ok(server.includes('The T-Agent app works only with {1}, the main engine.'));
});
