// T-Agent Browser, the Chrome Web Store (the parts that need no Electron): the verification of a CRX3 package, the store page address, the
// download and the update check against a fake network, what an extension asks for and when an update asks for more, and the store entry with
// its rollback. The keys are made here; the publisher key reaches the verifier only as a function argument.
// "Chrome Web Store install and updates" in docs/design/browser-app-extensions.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeKey, makeSignedCrx3, makeCrx3 } = require('./fixtures/browser-extensions/make-crx');
const { verifyCrx3, idOfKey, PUBLISHER_KEY_HASH } = require('../apps/browser/main/crx-verify');
const { createWebStore, createUpdateSchedule, storeExtensionId, parseUpdateCheck, compareVersions, SERVICE_URL } = require('../apps/browser/main/webstore');
const { accessOf, covers, widened, isWider, describeAccess, unsupportedOf, localizedName } = require('../apps/browser/main/extension-access');
const { ExtensionStore, LIST_FILE } = require('../apps/browser/main/extension-store');

const developer = makeKey('rsa');
const publisher = makeKey('ec');
const other = makeKey('rsa');
const MANIFEST = (extra = {}) => JSON.stringify({ manifest_version: 3, name: 'Sample', version: '1.0.0', ...extra });
const crx = (extra = {}, options = {}) => makeSignedCrx3({ 'manifest.json': MANIFEST(extra), 'a.js': 'x' }, { developer, publisher, ...options });
const check = (buffer, options = {}) => verifyCrx3(buffer, { expectedId: developer.id, publisherKeyHash: publisher.hash, ...options });

test('verifyCrx3 accepts a package with the developer proof and the publisher proof, RSA or ECDSA', () => {
  const found = check(crx());
  assert.equal(found.id, developer.id);
  assert.ok(found.publicKey.equals(developer.der));
  assert.equal(idOfKey(found.publicKey), developer.id);
  const ecDeveloper = makeKey('ec');
  assert.equal(check(crx({}, { developer: ecDeveloper }), { expectedId: ecDeveloper.id }).id, ecDeveloper.id);
  assert.equal(PUBLISHER_KEY_HASH, '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf');
});

test('verifyCrx3 refuses an altered package, a wrong id, a missing proof and a cut header', () => {
  const good = crx();
  const altered = Buffer.from(good); altered[altered.length - 30] ^= 1;
  assert.throws(() => check(altered), /signature does not match/);
  const header = Buffer.from(good); header[40] ^= 1;
  assert.throws(() => check(header), /could not be verified/);
  assert.throws(() => check(good, { expectedId: other.id }), /different extension/);
  assert.throws(() => check(good, { expectedId: undefined }), /different extension/);
  // The header names an id that no proof's key gives.
  assert.throws(() => check(crx({}, { declared: other }), { expectedId: other.id }), /signature of the extension is missing/);
  assert.throws(() => check(crx({}, { publisher: null })), /Chrome Web Store is missing/);
  assert.throws(() => check(crx({}, { publisher: other })), /Chrome Web Store is missing/);
  assert.throws(() => verifyCrx3(good, { expectedId: developer.id }), /Chrome Web Store is missing/, 'the default is the real publisher key');
  assert.throws(() => check(good.subarray(0, 100)), /cut off/);
  assert.throws(() => check(good.subarray(0, 8)), /cut off/);
  const long = Buffer.from(good); long.writeUInt32LE(0x7fffffff, 8);
  assert.throws(() => check(long), /cut off/);
  assert.throws(() => check(makeCrx3({ 'manifest.json': MANIFEST() })), /could not be verified/);
  const two = Buffer.from(good); two.writeUInt32LE(2, 4);
  assert.throws(() => check(two), /not a CRX3/);
});

test('only a detail page of the store, over https, names an extension', () => {
  const id = 'nngceckbapebfimnlniiiahkandclblb';
  assert.equal(storeExtensionId(`https://chromewebstore.google.com/detail/bitwarden-password-manage/${id}`), id);
  assert.equal(storeExtensionId(`https://chromewebstore.google.com/detail/${id}?hl=en`), id);
  assert.equal(storeExtensionId(`https://chromewebstore.google.com/detail/name/${id}/`), id);
  for (const address of [
    `http://chromewebstore.google.com/detail/x/${id}`, `https://chromewebstore.google.com.example.com/detail/x/${id}`, `https://example.com/detail/x/${id}`,
    `https://chromewebstore.google.com:8443/detail/x/${id}`, `https://user@chromewebstore.google.com/detail/x/${id}`, `https://chromewebstore.google.com/detail/x/${id}/reviews`,
    `https://chromewebstore.google.com/search/${id}`, 'https://chromewebstore.google.com/', `https://chromewebstore.google.com/detail/x/${'z'.repeat(32)}`, `https://example.com/?u=https://chromewebstore.google.com/detail/x/${id}`, '', 'about:blank',
  ]) assert.equal(storeExtensionId(address), null, address);
});

test('versions compare as numbers, and the update answer tells newer, nothing and gone apart', () => {
  assert.equal(compareVersions('1.10', '1.9'), 1);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('2026.11.2', '2026.12'), -1);
  const id = developer.id;
  const xml = `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><daystart elapsed_seconds="1"/>
    <app appid="${id}" status="ok"><updatecheck codebase="https://example.com/a.crx?x=1&amp;y=2" version="1.2.0" status="ok"/></app>
    <app appid="${other.id}" status="ok"><updatecheck status="noupdate"/></app>
    <app appid="${publisher.id}" status="error-unknownApplication"/></gupdate>`;
  const apps = parseUpdateCheck(xml);
  assert.deepEqual(apps.get(id), { available: true, version: '1.2.0', codebase: 'https://example.com/a.crx?x=1&y=2' });
  assert.deepEqual(apps.get(other.id), { available: true, version: null, codebase: null });
  assert.deepEqual(apps.get(publisher.id), { available: false, version: null, codebase: null });
  assert.throws(() => parseUpdateCheck('<html>sign in</html>'), /unexpected answer/);
});

test('the client downloads, verifies and keys the manifest, batches the update check, and sends only ids, versions and the Chromium version', async () => {
  const asked = [];
  let body = crx();
  const store = createWebStore({
    prodVersion: '1.2.3.4',
    publisherKeyHash: publisher.hash,
    fetch: async url => { asked.push(url); return new Response(url.includes('updatecheck') ? '<gupdate></gupdate>' : body); },
  });
  const found = await store.download(developer.id);
  assert.equal(found.manifest.key, developer.der.toString('base64'));
  assert.equal(JSON.parse(found.files.find(file => file.name === 'manifest.json').data).key, found.manifest.key);
  const url = new URL(asked[0]);
  assert.equal(`${url.origin}${url.pathname}`, SERVICE_URL);
  assert.deepEqual([...url.searchParams.keys()].sort(), ['acceptformat', 'prodversion', 'response', 'x']);
  assert.equal(url.searchParams.get('x'), `id=${developer.id}&uc=`);
  await store.check([{ id: developer.id, version: '1.0' }, { id: other.id, version: '2' }]);
  assert.deepEqual(new URL(asked[1]).searchParams.getAll('x'), [`id=${developer.id}&v=1.0&uc=`, `id=${other.id}&v=2&uc=`]);
  await assert.rejects(store.download(developer.id, 'http://example.com/a.crx'), /unexpected address/);
  await assert.rejects(store.download('../x'), /Unknown extension/);
  body = crx({ theme: {} });
  await assert.rejects(store.download(developer.id), /Themes/);
  body = crx({ app: {} });
  await assert.rejects(store.download(developer.id), /Chrome apps/);
  body = crx({ manifest_version: 1 });
  await assert.rejects(store.download(developer.id), /manifest_version 2 or 3/);
  body = makeCrx3({ 'manifest.json': MANIFEST() });
  await assert.rejects(store.download(developer.id), /could not be verified/);
  const down = createWebStore({ prodVersion: '1', fetch: async () => new Response('', { status: 500 }) });
  await assert.rejects(down.download(developer.id), /HTTP 500/);
});

test('updates are looked for shortly after the start and then about every six hours', async () => {
  const timers = [];
  let runs = 0;
  const schedule = createUpdateSchedule({ run: async () => { runs += 1; if (runs === 1) throw new Error('offline'); }, random: () => 0.5, setTimer: (run, delay) => { timers.push({ run, delay }); return {}; }, clearTimer: () => {} });
  schedule.start();
  schedule.start();
  assert.deepEqual(timers.map(timer => timer.delay), [40000]);
  await timers[0].run();
  await timers[1].run();
  assert.equal(runs, 2);
  assert.deepEqual(timers.map(timer => timer.delay), [40000, 21600000, 21600000]);
  schedule.stop();
  await timers[2].run();
  assert.equal(timers.length, 3);
});

test('an update asks again only for new permissions or wider site access', () => {
  const old = accessOf({ permissions: ['storage', 'tabs'], host_permissions: ['https://*.example.com/*'], content_scripts: [{ matches: ['https://site.test/login'] }] });
  assert.deepEqual(old, { permissions: ['storage', 'tabs'], hosts: ['https://*.example.com/*', 'https://site.test/login'] });
  const same = accessOf({ permissions: ['tabs', 'storage'], host_permissions: ['https://a.example.com/x', 'https://site.test/*', 'https://example.com/*'] });
  assert.equal(isWider(widened(old, same)), false);
  const more = widened(old, accessOf({ permissions: ['storage', 'cookies'], optional_permissions: ['history'], host_permissions: ['https://other.test/*', 'http://a.example.com/*'] }));
  assert.deepEqual(more, { permissions: ['cookies', 'history'], hosts: ['http://a.example.com/*', 'https://other.test/*'] });
  assert.ok(covers('<all_urls>', 'https://x.test/*') && covers('*://*/*', 'http://x.test/*') && !covers('https://*/*', '*://x.test/*') && !covers('*://*.a.test/*', '*://b.test/*'));
});

test('the confirmation says what is asked in words, which hosts, and what this browser does not have', () => {
  const manifest = { permissions: ['storage', 'unlimitedStorage', 'alarms', 'nativeMessaging', 'somethingNew'], host_permissions: ['<all_urls>'], side_panel: {} };
  assert.deepEqual(describeAccess(accessOf(manifest)), [
    { title: 'Site access', items: ['Read and change your data on all websites'], verbatim: false },
    { title: 'It can also', items: ['Talk to other programs on this computer', 'Use the permission somethingNew', 'Store data on this computer'], verbatim: false },
  ]);
  assert.deepEqual(describeAccess(accessOf({ host_permissions: ['https://*.example.com/*', 'http://*.example.com/*'] })), [{ title: 'Read and change your data on these sites', items: ['*.example.com'], verbatim: true }]);
  assert.deepEqual(unsupportedOf(manifest), ['nativeMessaging', 'sidePanel']);
  const messages = { 'manifest.json': '', '_locales/en/messages.json': JSON.stringify({ extName: { message: 'Real name' } }) };
  const files = Object.entries(messages).map(([name, text]) => ({ name, data: Buffer.from(text) }));
  assert.equal(localizedName({ name: '__MSG_extname__', default_locale: 'en' }, files), 'Real name');
  assert.equal(localizedName({ name: '__MSG_missing__', default_locale: 'fr' }, files), '__MSG_missing__');
});

test('the store puts a store package in place, can take it back, and keeps file installs apart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-webstore-'));
  try {
    let n = 0;
    const make = () => new ExtensionStore({ fs, file: path.join(dir, LIST_FILE), root: path.join(dir, 'ext'), randomKey: () => `ext-${String(++n).padStart(12, '0')}` });
    const store = make();
    const manifest = version => MANIFEST({ version, key: developer.der.toString('base64') });
    const put = version => store.putWebStore({ storeId: developer.id, name: 'Sample', version, access: { permissions: ['storage'], hosts: [] }, files: [{ name: 'manifest.json', data: Buffer.from(manifest(version)) }] });
    const read = key => JSON.parse(fs.readFileSync(path.join(store.pathOf(key), 'manifest.json'))).version;
    const first = put('1.0.0');
    first.commit();
    const { key } = first.entry;
    store.setUpdateState(key, { unavailable: true, pending: { version: '3', permissions: ['tabs'], hosts: [] } });
    store.setLastUpdateCheck(42);
    const reread = make();
    assert.deepEqual([reread.lastUpdateCheck, reread.get(key).source, reread.get(key).storeId, reread.get(key).unavailable, reread.get(key).pending.version], [42, 'webstore', developer.id, true, '3']);
    const second = put('2.0.0');
    assert.equal(second.entry.key, key);
    assert.equal(read(key), '2.0.0');
    second.rollback();
    assert.equal(read(key), '1.0.0');
    assert.equal(store.get(key).version, '1.0.0');
    assert.deepEqual(fs.readdirSync(path.join(dir, 'ext')), [key]);
    put('2.0.0').commit();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'ext')), [key]);
    // A stop in the middle: the previous folder comes back.
    fs.renameSync(store.pathOf(key), `${store.pathOf(key)}.old`);
    fs.mkdirSync(path.join(dir, 'ext', '.staging-abc'));
    make();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'ext')), [key]);
    // A folder with the same name is another entry; one with the same key in its manifest is refused.
    const source = path.join(dir, 'src');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'manifest.json'), MANIFEST());
    assert.notEqual(store.installFromFolder(source).key, key);
    fs.writeFileSync(path.join(source, 'manifest.json'), manifest('9'));
    assert.throws(() => store.installFromFolder(source), /already installed from the Chrome Web Store/);
    assert.equal(read(key), '2.0.0');
    // A first install that is taken back leaves nothing.
    const fresh = store.putWebStore({ storeId: other.id, name: 'Other', version: '1', access: { permissions: [], hosts: [] }, files: [{ name: 'manifest.json', data: Buffer.from(MANIFEST()) }] });
    fresh.rollback();
    assert.equal(store.storeEntry(other.id), null);
    assert.equal(fs.existsSync(store.pathOf(fresh.entry.key)), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
