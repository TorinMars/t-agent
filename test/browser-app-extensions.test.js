// T-Agent Browser, item E.1 (Chrome extension support), the parts that need no Electron: the extension store (list, install from a folder and
// from a .crx file, enable, disable, remove), the CRX and zip reading, the settings file (default off), the clipboard permission policy, and the
// IPC names. The Electron part is in test/browser-app-electron.test.js. "Extension support status (item E.1)" in docs/design/browser-app-extensions.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeZip, makeCrx3 } = require('./fixtures/browser-extensions/make-crx');
const { parseCrx, readZip, safeEntryName } = require('../apps/browser/main/crx');
const { ExtensionStore, readManifest, LIST_FILE } = require('../apps/browser/main/extension-store');
const { loadSettings, saveSettings, FILE: SETTINGS_FILE, DEFAULTS } = require('../apps/browser/main/browser-settings');
const { createPermissionPolicy } = require('../apps/browser/main/permissions');
const { ACTIONS, buildTemplate, flattenTemplate, createDispatcher } = require('../apps/browser/main/menu');
const { EXTENSION_CHANNELS, CONFIRM_CHANNELS, EXTENSION_EVENTS } = require('../apps/browser/main/ipc-surface');

const MANIFEST = (extra = {}) => JSON.stringify({ manifest_version: 3, name: 'Sample', version: '1.2.3', ...extra });
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-'));
const FIXTURE = path.join(__dirname, 'fixtures', 'browser-extensions', 'ta-test-extension');

function makeStore(dir) {
  let n = 0;
  return new ExtensionStore({ fs, file: path.join(dir, LIST_FILE), root: path.join(dir, 'Default', 'Extensions'), now: () => 1000, randomKey: () => `ext-${String(++n).padStart(12, '0')}` });
}

function folderWith(dir, name, files) {
  const folder = path.join(dir, name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), content);
  }
  return folder;
}

test('the settings file: extension support is off by default and only `true` turns it on', () => {
  const dir = temp();
  assert.deepEqual(loadSettings({ fs, dir }), DEFAULTS);
  saveSettings({ fs, dir }, { extensions: { enabled: true } });
  assert.deepEqual(loadSettings({ fs, dir }), { ...DEFAULTS, extensions: { enabled: true } });
  assert.equal(fs.statSync(path.join(dir, SETTINGS_FILE)).mode & 0o777, 0o600);
  for (const bad of ['not json', '{"extensions":{"enabled":"yes"}}', '{"extensions":{"enabled":1}}', '[]', 'null', '{"extensions":null}']) {
    fs.writeFileSync(path.join(dir, SETTINGS_FILE), bad);
    assert.equal(loadSettings({ fs, dir }).extensions.enabled, false, bad);
  }
});

test('parseCrx reads a CRX3 header, a CRX2 header and a plain zip, and refuses anything else', () => {
  const entries = { 'manifest.json': MANIFEST(), 'a/b.js': 'x' };
  const crx = makeCrx3(entries);
  const parsed = parseCrx(crx);
  assert.equal(parsed.version, 3);
  assert.deepEqual(readZip(parsed.zip).map(file => file.name).sort(), ['a/b.js', 'manifest.json']);
  const zip = makeZip(entries);
  assert.equal(parseCrx(zip).version, 0);
  // CRX2: magic, version 2, key length 2, signature length 3, key, signature, zip.
  const head = Buffer.alloc(16); head.write('Cr24', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(2, 8); head.writeUInt32LE(3, 12);
  assert.equal(parseCrx(Buffer.concat([head, Buffer.from('kksss'), zip])).version, 2);
  assert.throws(() => parseCrx(Buffer.from('')), /empty or too short/);
  assert.throws(() => parseCrx(Buffer.from('hello world, not a crx')), /Not a Chrome extension package/);
  const v9 = Buffer.from(crx); v9.writeUInt32LE(9, 4);
  assert.throws(() => parseCrx(v9), /Unsupported extension package version 9/);
  const long = Buffer.from(crx); long.writeUInt32LE(0x7fffffff, 8);
  assert.throws(() => parseCrx(long), /header is longer than the file/);
  const noZip = Buffer.concat([crx.subarray(0, 12 + 27), Buffer.from('not a zip at all, really not')]);
  assert.throws(() => parseCrx(noZip), /no zip archive/);
  assert.throws(() => parseCrx(crx.subarray(0, 8)), /cut off/);
});

test('readZip unpacks stored and deflated files, and refuses unsafe names and damaged archives', () => {
  const big = 'abc'.repeat(5000);
  for (const stored of [false, true]) {
    const files = readZip(makeZip({ 'manifest.json': MANIFEST(), 'dir/big.txt': big, 'ü.txt': 'unicode name' }, { stored }));
    assert.equal(files.find(file => file.name === 'dir/big.txt').data.toString(), big);
    assert.equal(files.find(file => file.name === 'ü.txt').data.toString(), 'unicode name');
  }
  for (const name of ['../evil.txt', '/abs.txt', 'a/../../evil.txt', 'a\\b.txt']) assert.throws(() => readZip(makeZip({ [name]: 'x' })), /unsafe file name/, name);
  assert.equal(safeEntryName('a/./b.txt'), 'a/b.txt');
  assert.equal(safeEntryName('..'), null);
  assert.throws(() => readZip(Buffer.from('PK\x03\x04 nothing else')), /no end record/);
  const zip = makeZip({ 'a.txt': 'hello' });
  const damaged = Buffer.from(zip); damaged.writeUInt32LE(0, damaged.length - 22 + 16); // the central directory offset points at the start of the file
  assert.throws(() => readZip(damaged));
  assert.throws(() => readZip(zip, { maxEntries: 20000, maxTotalBytes: 3, maxEntryBytes: 100 }), /too large/);
  assert.throws(() => readZip(zip, { maxEntries: 0, maxTotalBytes: 100, maxEntryBytes: 100 }), /too many files/);
});

test('readManifest checks the manifest of a folder', () => {
  const dir = temp();
  assert.throws(() => readManifest(path.join(dir, 'none'), fs), /no manifest.json/);
  assert.throws(() => readManifest(folderWith(dir, 'a', { 'manifest.json': '{nope' }), fs), /not valid JSON/);
  assert.throws(() => readManifest(folderWith(dir, 'b', { 'manifest.json': JSON.stringify({ manifest_version: 1, name: 'x', version: '1' }) }), fs), /manifest_version 2 or 3/);
  assert.throws(() => readManifest(folderWith(dir, 'c', { 'manifest.json': JSON.stringify({ manifest_version: 3, name: ' ' }) }), fs), /name and a version/);
  assert.deepEqual(readManifest(folderWith(dir, 'd', { 'manifest.json': `\uFEFF${MANIFEST()}` }), fs), { name: 'Sample', version: '1.2.3', manifestVersion: 3 });
});

test('the store installs from an unpacked folder: copies it into the profile, lists it, and keeps the key when the same extension is installed again', () => {
  const dir = temp();
  const store = makeStore(dir);
  assert.deepEqual(store.list(), []);
  const source = folderWith(dir, 'src', { 'manifest.json': MANIFEST(), 'background.js': 'one', '.git/config': 'secret' });
  const entry = store.installFromFolder(source);
  assert.deepEqual({ key: entry.key, name: entry.name, version: entry.version, source: entry.source, enabled: entry.enabled, id: entry.id }, { key: 'ext-000000000001', name: 'Sample', version: '1.2.3', source: 'folder', enabled: true, id: null });
  const folder = store.pathOf(entry.key);
  assert.equal(folder, path.join(dir, 'Default', 'Extensions', 'ext-000000000001'));
  assert.equal(fs.readFileSync(path.join(folder, 'background.js'), 'utf8'), 'one');
  assert.ok(!fs.existsSync(path.join(folder, '.git')), 'the .git folder is not copied');
  // The source may move or change: the installed copy is the profile's own.
  fs.writeFileSync(path.join(source, 'background.js'), 'two');
  assert.equal(fs.readFileSync(path.join(folder, 'background.js'), 'utf8'), 'one');
  // The same extension again (same name): its files are replaced, its key and its enabled state stay.
  store.setEnabled(entry.key, false);
  const again = store.installFromFolder(source);
  assert.equal(again.key, entry.key);
  assert.equal(again.enabled, false);
  assert.equal(fs.readFileSync(path.join(folder, 'background.js'), 'utf8'), 'two');
  assert.equal(store.list().length, 1);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'Default', 'Extensions')), [entry.key], 'no staging folder is left');
});

test('the store installs from a .crx file, refuses a damaged one and leaves nothing behind', () => {
  const dir = temp();
  const store = makeStore(dir);
  const file = path.join(dir, 'sample.crx');
  fs.writeFileSync(file, makeCrx3({ 'manifest.json': MANIFEST({ name: 'Packed', version: '9.0' }), 'popup/index.html': '<p>hi</p>' }));
  const entry = store.installFromFile(file);
  assert.equal(entry.name, 'Packed');
  assert.equal(entry.source, 'crx');
  assert.equal(fs.readFileSync(path.join(store.pathOf(entry.key), 'popup', 'index.html'), 'utf8'), '<p>hi</p>');
  const noManifest = path.join(dir, 'empty.crx');
  fs.writeFileSync(noManifest, makeCrx3({ 'readme.txt': 'no manifest' }));
  assert.throws(() => store.installFromFile(noManifest), /no manifest.json/);
  const bad = path.join(dir, 'bad.crx');
  fs.writeFileSync(bad, 'not a package');
  assert.throws(() => store.installFromFile(bad), /Not a Chrome extension package/);
  assert.equal(store.list().length, 1);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'Default', 'Extensions')), [entry.key]);
});

test('the store enables, disables and removes, and a new store reads the same list back', () => {
  const dir = temp();
  const store = makeStore(dir);
  const a = store.installFromFolder(folderWith(dir, 'a', { 'manifest.json': MANIFEST({ name: 'A' }) }));
  const b = store.installFromFolder(folderWith(dir, 'b', { 'manifest.json': MANIFEST({ name: 'B' }) }));
  assert.equal(store.setEnabled(a.key, false).enabled, false);
  store.recordLoaded(b.key, { id: 'a'.repeat(32), name: 'B (translated)', version: '1.2.3' });
  assert.equal(fs.statSync(path.join(dir, LIST_FILE)).mode & 0o777, 0o600);
  const reread = makeStore(dir);
  assert.deepEqual(reread.list().map(item => [item.name, item.enabled, item.id]), [['A', false, null], ['B (translated)', true, 'a'.repeat(32)]]);
  assert.throws(() => reread.setEnabled('ext-ffffffffffff', true), /Unknown extension/);
  assert.throws(() => reread.remove('../..'), /Unknown extension/);
  assert.throws(() => reread.pathOf('../x'), /Unknown extension/);
  reread.remove(a.key);
  assert.ok(!fs.existsSync(reread.pathOf(a.key)), 'the files are deleted');
  assert.deepEqual(makeStore(dir).list().map(item => item.key), [b.key]);
  // A damaged list file or a bad entry gives an empty or shorter list, never an exception.
  fs.writeFileSync(path.join(dir, LIST_FILE), JSON.stringify({ extensions: [{ key: '../../x', name: 'evil' }, { key: b.key, name: 'Fine' }, null] }));
  assert.deepEqual(makeStore(dir).list().map(item => item.name), ['Fine']);
  fs.writeFileSync(path.join(dir, LIST_FILE), 'broken');
  assert.deepEqual(makeStore(dir).list(), []);
});

test('the test extension fixture is a valid MV3 extension with every part the Electron test needs', () => {
  const meta = readManifest(FIXTURE, fs);
  assert.deepEqual(meta, { name: 'T-Agent test extension', version: '1.0.0', manifestVersion: 3 });
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'manifest.json'), 'utf8'));
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.ok(manifest.content_scripts[0].js.includes('content.js'));
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.ok(manifest.permissions.includes('clipboardWrite') && manifest.permissions.includes('offscreen'));
  for (const file of ['background.js', 'content.js', 'popup.html', 'popup.js', 'offscreen.html', 'offscreen.js', 'config.js']) assert.ok(fs.existsSync(path.join(FIXTURE, file)), file);
  assert.ok(!/Bitwarden/i.test(fs.readFileSync(path.join(FIXTURE, 'manifest.json'), 'utf8')), 'no third-party extension is committed');
});

test('the permission policy: a page gets nothing, an extension page gets the clipboard its manifest asks for', () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  const other = 'ponmlkjihgfedcbaponmlkjihgfedcba';
  const policy = createPermissionPolicy({ permissionsOf: wanted => (wanted === id ? ['storage', 'clipboardWrite'] : wanted === other ? ['clipboardRead'] : null) });
  assert.equal(policy.allows('clipboard-sanitized-write', `chrome-extension://${id}/popup.html`), true);
  assert.equal(policy.allows('clipboard-read', `chrome-extension://${id}/popup.html`), true, 'a write without a click is asked as clipboard-read, so clipboardWrite opens it too');
  assert.equal(policy.allows('clipboard-read', `chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/x`), false);
  assert.equal(policy.allows('clipboard-read', `chrome-extension://${other}`), true);
  assert.equal(policy.allows('clipboard-sanitized-write', `chrome-extension://${other}/x`), false, 'clipboardRead alone does not open writing');
  assert.equal(policy.allows('clipboard-sanitized-write', 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/x'), false, 'an unknown extension');
  for (const permission of ['clipboard-sanitized-write', 'clipboard-read', 'media', 'geolocation', 'notifications']) {
    assert.equal(policy.allows(permission, 'https://example.com/'), false);
    assert.equal(policy.allows(permission, `https://chrome-extension://${id}/`), false);
    assert.equal(policy.allows(permission, ''), false);
  }
  assert.equal(policy.allows('geolocation', `chrome-extension://${id}/popup.html`), false, 'only the clipboard is ever granted');
  // install(): the three handlers of the session.
  const handlers = {};
  policy.install({
    setPermissionRequestHandler: fn => { handlers.request = fn; },
    setPermissionCheckHandler: fn => { handlers.check = fn; },
    setDevicePermissionHandler: fn => { handlers.device = fn; },
  });
  let answer;
  handlers.request(null, 'clipboard-sanitized-write', value => { answer = value; }, { requestingUrl: `chrome-extension://${id}/popup.html` });
  assert.equal(answer, true);
  handlers.request(null, 'clipboard-sanitized-write', value => { answer = value; }, { requestingUrl: 'https://example.com/' });
  assert.equal(answer, false);
  assert.equal(handlers.check(null, 'clipboard-sanitized-write', `chrome-extension://${id}`, {}), true);
  assert.equal(handlers.check(null, 'clipboard-sanitized-write', 'https://example.com', {}), false);
  assert.equal(handlers.device(), false);
});

test('the extension IPC surface: preload.js repeats the channels and events, takes no file path, and the host handles every channel', () => {
  const dir = path.join(__dirname, '..', 'apps', 'browser', 'main');
  const preload = fs.readFileSync(path.join(dir, 'preload.js'), 'utf8');
  const host = fs.readFileSync(path.join(dir, 'extensions.js'), 'utf8');
  for (const channel of Object.values(EXTENSION_CHANNELS)) assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
  for (const key of Object.keys(EXTENSION_CHANNELS)) assert.ok(host.includes(`EXTENSION_CHANNELS.${key}`), `extensions.js does not handle ${key}`);
  // The Extensions page's preload: the same names, without the toolbar's requests, and only on that page.
  const internal = fs.readFileSync(path.join(dir, 'internal-preload.js'), 'utf8');
  const used = [...internal.matchAll(/'(extensions:[a-z-]+)'/g)].map(match => match[1]);
  const toolbar = [EXTENSION_CHANNELS.actions, EXTENSION_CHANNELS.actionClick, EXTENSION_CHANNELS.storePage, EXTENSION_CHANNELS.storeInstall, EXTENSION_CHANNELS.openManager];
  assert.deepEqual([...new Set(used.filter(name => name !== 'extensions:event'))].sort(), Object.values(EXTENSION_CHANNELS).filter(name => !toolbar.includes(name)).sort());
  assert.ok(internal.includes("window.location.hostname !== 'extensions' ? undefined"));
  const confirmPreload = fs.readFileSync(path.join(dir, 'confirm-preload.js'), 'utf8');
  for (const channel of Object.values(CONFIRM_CHANNELS)) assert.ok(confirmPreload.includes(`'${channel}'`));
  const names = /const EXTENSION_EVENT_NAMES = \[([^\]]*)\]/.exec(preload)[1].split(',').map(part => part.trim().replace(/'/g, ''));
  assert.deepEqual(names, Object.values(EXTENSION_EVENTS));
  assert.ok(preload.includes("loadUnpacked: () => ipcRenderer.invoke('extensions:load-unpacked')") && preload.includes("installFile: () => ipcRenderer.invoke('extensions:install-file')"), 'no request carries a path')
  assert.equal((preload.match(/exposeInMainWorld/g) || []).length, 1, 'still one exposed object');
});

test('the host keeps the safety rules: off by default, the profile session only, no file access, sandboxed confirmation', () => {
  const dir = path.join(__dirname, '..', 'apps', 'browser');
  const host = fs.readFileSync(path.join(dir, 'main', 'extensions.js'), 'utf8');
  const index = fs.readFileSync(path.join(dir, 'main', 'index.js'), 'utf8');
  const confirm = fs.readFileSync(path.join(dir, 'main', 'confirm-window.js'), 'utf8');
  assert.ok(host.includes('allowFileAccess: false'));
  assert.ok(host.includes("if (!running) return;"), 'start() loads nothing while the switch is off');
  assert.ok(host.includes('loadLibrary = () => require(\'electron-chrome-extensions\')'), 'the library is required only through loadLibrary, called when the switch is on');
  assert.ok(!/^const .*require\('electron-chrome-extensions'\)/m.test(host + index), 'no top-level require of the library');
  assert.ok(index.includes("'persist:tagent-browser'") && index.includes('session: profile'), 'extensions run in the profile session');
  assert.ok(/sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false/.test(confirm), 'the confirmation window is sandboxed');
  assert.ok(!/process\.env/.test(fs.readFileSync(path.join(dir, 'main', 'webstore.js'), 'utf8') + fs.readFileSync(path.join(dir, 'main', 'crx-verify.js'), 'utf8')), 'no environment variable changes what is verified or where it comes from');
});

test('the Window menu has an Extensions entry that the dispatcher can hand to the extension host', () => {
  const windowMenu = buildTemplate().find(menu => menu.id === 'window');
  const item = flattenTemplate([windowMenu]).find(entry => entry.id === 'extensions');
  assert.deepEqual([item.label, item.action, item.accelerator], ['Extensions', 'openExtensions', undefined]);
  assert.ok(ACTIONS.includes('openExtensions'));
  const calls = [];
  const dispatcher = createDispatcher({ current: () => null, zoom: null, handlers: { openExtensions: () => calls.push('open') } });
  dispatcher.dispatch('openExtensions');
  assert.deepEqual(calls, ['open']);
  assert.equal(createDispatcher({ current: () => null, zoom: null }).dispatch('openExtensions'), undefined, 'a no-op until the host replaces it');
});

test('a popup window of an extension keeps the requested size and place inside the screen', () => {
  const { popupBounds } = require('../apps/browser/main/extension-popup');
  const area = { x: 0, y: 25, width: 1440, height: 875 };
  assert.deepEqual(popupBounds({ width: 380, height: 600, left: 40, top: 60 }, area), { x: 40, y: 60, width: 380, height: 600 });
  assert.deepEqual(popupBounds({ width: 380, height: 600, left: 5000, top: -5000 }, area), { x: 1060, y: 25, width: 380, height: 600 });
  assert.deepEqual(popupBounds({ width: 9000, height: 1 }, area), { x: 0, y: 413, width: 1440, height: 100 });
  // No size and no place: the default size, centred over the browser window.
  assert.deepEqual(popupBounds({}, area, { x: 100, y: 100, width: 1200, height: 800 }), { x: 500, y: 200, width: 400, height: 600 });
});
