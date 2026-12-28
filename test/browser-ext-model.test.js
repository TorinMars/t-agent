// The pure parts of Settings → Plugin market → Browser extension (scripts/h5-shell/browser-ext-model.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'browser-ext-model.mjs')).href);

test('the code in two groups of four; anything else as it is', async () => {
  const { pairCodeText } = await load();
  assert.equal(pairCodeText('ABCD2345'), 'ABCD 2345');
  assert.equal(pairCodeText('ABC'), 'ABC');
  assert.equal(pairCodeText(null), '');
});

test('the detail line of a browser', async () => {
  const { browserDetail } = await load();
  assert.equal(browserDetail({ version: '1.0.0', browser: { name: 'Chrome' }, online: true }), 'Extension 1.0.0 · Chrome · Connected now');
  assert.equal(browserDetail({ version: '1.0.0', online: false, last_seen_at: '2026-11-12T10:04:59.000Z' }), 'Extension 1.0.0 · Last seen 2026-11-12 10:04');
  assert.equal(browserDetail({ online: false, last_seen_at: null }), 'Never connected');
  assert.equal(browserDetail({ online: true }, { t: text => `[${text}]` }), '[Connected now]');
  assert.equal(browserDetail(null), '');
});

test('the browser the code just paired, and the normalised answer', async () => {
  const { newlyPaired, normalizeStatus } = await load();
  assert.equal(newlyPaired(['br_a'], [{ browser_id: 'br_a' }, { browser_id: 'br_b', name: 'New' }]).name, 'New');
  assert.equal(newlyPaired(['br_a'], [{ browser_id: 'br_a' }]), null);
  assert.equal(newlyPaired(null, null), null);
  assert.deepEqual(normalizeStatus(null), { browsers: [], connected: false, extensionDir: '', extensionPresent: false, serverUrl: '', defaultKind: null, defaultComputer: null, remoteAccess: null, appInstalled: false, appProfileDir: '' });
  const status = normalizeStatus({ browsers: [{ browser_id: 'br_a' }, { nope: 1 }], connected: true, extension_dir: '/opt/t/extensions/chrome', extension_present: true, server_url: 'http://127.0.0.1:3000' });
  assert.deepEqual(status, { browsers: [{ browser_id: 'br_a' }], connected: true, extensionDir: '/opt/t/extensions/chrome', extensionPresent: true, serverUrl: 'http://127.0.0.1:3000', defaultKind: null, defaultComputer: null, remoteAccess: null, appInstalled: false, appProfileDir: '' });
});

test('the note under a connected browser whose extension is older than the side panel', async () => {
  const { sidePanelNote } = await load();
  const text = 'Update the browser extension for the side panel and permissions';
  assert.equal(sidePanelNote({ online: true, side_panel: false }), text);
  assert.equal(sidePanelNote({ online: true }), text, 'a missing field counts as no side panel');
  assert.equal(sidePanelNote({ online: true, side_panel: true }), '');
  assert.equal(sidePanelNote({ online: false, side_panel: false }), '', 'an offline browser says nothing');
  assert.equal(sidePanelNote({ online: true, side_panel: false }, { t: value => `[${value}]` }), `[${text}]`);
  assert.equal(sidePanelNote(null), '');
  assert.equal(sidePanelNote({ kind: 'app', online: true }), '', 'the app needs no extension update');
});

test('the kind of a browser, the default choice and the app fields of the status (item 2.7)', async () => {
  const { kindLabel, defaultChoice, defaultBody, browserDetail, normalizeStatus } = await load();
  assert.equal(kindLabel({ kind: 'app' }), 'T-Agent Browser');
  assert.equal(kindLabel({ kind: 'extension' }), 'Chrome extension');
  assert.equal(kindLabel({}), 'Chrome extension', 'a row without a kind is an extension');
  assert.deepEqual(['extension', 'app', null, 'x'].map(defaultChoice), ['extension', 'app', 'newest', 'newest']);
  assert.deepEqual(['extension', 'app', 'newest'].map(defaultBody), [{ default: 'extension' }, { default: 'app' }, { default: null }]);
  assert.equal(browserDetail({ kind: 'app', version: '0.1.0', online: true }), 'Version 0.1.0 · Connected now');
  const status = normalizeStatus({ browsers: [], default_kind: 'app', app_installed: true, app_profile_dir: '/Users/x/Library/Application Support/T-Agent Browser/Default' });
  assert.deepEqual([status.defaultKind, status.appInstalled, status.appProfileDir], ['app', true, '/Users/x/Library/Application Support/T-Agent Browser/Default']);
  assert.equal(normalizeStatus({ default_kind: 'chrome' }).defaultKind, null);
});
