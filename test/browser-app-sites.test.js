// Unit tests of what websites may do in T-Agent Browser and what happens when a page fails (docs/design/browser-app-sites.md): the permission
// decision (every permission, origins, the agent rule, remembered choices, reset), the error classification, the certificate exceptions, the page
// script, clearing browsing data, the site settings rows, the plist texts and that the dialog words are translated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'apps', 'browser', 'main');
const rules = require(path.join(APP, 'site-permissions'));
const errors = require(path.join(APP, 'load-errors'));
const { createPermissionPolicy } = require(path.join(APP, 'permissions'));
const i18n = require(path.join(APP, 'i18n'));
const { clearBrowsingData, SITE_DATA } = require(path.join(APP, 'clear-data'));
const { extraInfo } = require('../scripts/build-browser-app');

const HTTPS = 'https://example.com';
const ask = over => rules.decide({ origin: HTTPS, topOrigin: HTTPS, ...over });

test('harmless permissions are granted without a question, also on an internal page with no origin', () => {
  for (const permission of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'persistent-storage', 'background-sync', 'screen-wake-lock', 'mediaKeySystem', 'sensors', 'midi']) {
    assert.equal(ask({ permission }).verdict, 'allow', permission);
    assert.equal(ask({ permission, origin: null, topOrigin: null }).verdict, 'allow', permission);
  }
});

test('what is not on either list is refused, whatever was remembered', () => {
  for (const permission of ['hid', 'serial', 'usb', 'fileSystem', 'idle-detection', 'window-management', 'local-fonts', 'storage-access', 'top-level-storage-access', 'speaker-selection', 'keyboardLock', 'automatic-fullscreen', 'deprecated-sync-clipboard-read', 'payment-handler', 'unknown']) {
    assert.equal(ask({ permission, remembered: () => 'allow' }).verdict, 'deny', permission);
  }
});

test('each asked permission is asked, for the right kind', () => {
  const cases = [
    ['geolocation', ['geolocation']], ['geolocation-approximate', ['geolocation']], ['notifications', ['notifications']], ['clipboard-read', ['clipboard-read']],
    ['midiSysex', ['midiSysex']], ['local-network', ['local-network']], ['local-network-access', ['local-network']], ['loopback-network', ['local-network']],
  ];
  for (const [permission, kinds] of cases) assert.deepEqual(ask({ permission }), { verdict: 'ask', kinds }, permission);
  assert.deepEqual(ask({ permission: 'media', mediaTypes: ['audio', 'video'] }), { verdict: 'ask', kinds: ['microphone', 'camera'] });
  assert.deepEqual(ask({ permission: 'media', mediaTypes: ['video'] }), { verdict: 'ask', kinds: ['camera'] });
  assert.deepEqual(ask({ permission: 'openExternal', scheme: 'mailto' }), { verdict: 'ask', kinds: ['open-external:mailto'] });
  assert.equal(ask({ permission: 'display-capture' }).verdict, 'allow', 'the picker is the question');
});

test('origins: only https and this computer may be given the device permissions, with a secure page around the frame', () => {
  for (const origin of ['https://a.example', 'http://localhost:3000', 'http://127.0.0.1:8080', 'http://[::1]', 'http://app.localhost']) assert.ok(rules.isSecureOrigin(origin), origin);
  for (const origin of ['http://example.com', 'http://192.168.1.2', 'http://localhost.example.com', 'http://127.0.0.1.example.com']) assert.ok(!rules.isSecureOrigin(origin), origin);
  assert.equal(ask({ permission: 'media', mediaTypes: ['video'], origin: 'http://example.com', topOrigin: 'http://example.com' }).why, 'insecure');
  assert.equal(ask({ permission: 'geolocation', topOrigin: 'http://example.com' }).why, 'insecure');
  assert.equal(ask({ permission: 'display-capture', origin: 'http://example.com', topOrigin: 'http://example.com' }).verdict, 'deny');
  assert.equal(ask({ permission: 'openExternal', scheme: 'tel', origin: 'http://example.com', topOrigin: 'http://example.com' }).verdict, 'ask', 'a link may come from a plain page');
  assert.equal(ask({ permission: 'geolocation', origin: null }).why, 'origin');
  assert.equal(rules.originOf('file:///etc/hosts'), null);
  assert.equal(rules.originOf('about:blank'), null);
});

test('links for another application: the scheme is checked', () => {
  assert.equal(rules.externalScheme('MAILTO:a@b.c'), 'mailto');
  assert.equal(rules.externalScheme('zoommtg://x'), 'zoommtg');
  for (const value of ['http://a', 'https://a', 'file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,x', 'blob:x', 'about:blank', 'chrome://x', 'chrome-extension://abc/x', 'tagent-browser://history', 'tagent://x', 't-agent://x', 'devtools://x', 'view-source:https://a', 'relative/path', '']) {
    assert.equal(rules.externalScheme(value), null, value);
  }
  assert.equal(ask({ permission: 'openExternal', scheme: null }).verdict, 'deny');
});

test('remembered choices, allow this time and block', () => {
  const remembered = (origin, kind) => (origin === HTTPS ? { camera: 'allow', microphone: 'block' }[kind] : undefined);
  assert.equal(ask({ permission: 'media', mediaTypes: ['video'], remembered }).verdict, 'allow');
  assert.equal(ask({ permission: 'media', mediaTypes: ['audio'], remembered }).why, 'blocked');
  assert.equal(ask({ permission: 'media', mediaTypes: ['video', 'audio'], remembered }).why, 'blocked');
  assert.equal(ask({ permission: 'media', remembered, anyOf: true }).verdict, 'allow');
  assert.equal(ask({ permission: 'media', mediaTypes: ['video'], origin: 'https://other.example', topOrigin: 'https://other.example', remembered }).verdict, 'ask');
  const once = (origin, kind) => kind === 'geolocation';
  assert.equal(ask({ permission: 'geolocation', once }).verdict, 'allow');
  assert.equal(ask({ permission: 'geolocation', once, remembered: () => 'block' }).verdict, 'deny', 'a block wins over an earlier allow');
});

test('the agent rule: nothing asked while a session holds the tab, not even a remembered allow; full screen only without the cover', () => {
  const remembered = () => 'allow';
  for (const permission of ['geolocation', 'notifications', 'clipboard-read', 'midiSysex', 'local-network', 'display-capture']) {
    assert.equal(ask({ permission, held: true, remembered }).why, 'agent', permission);
  }
  assert.equal(ask({ permission: 'media', mediaTypes: ['video'], held: true, remembered }).why, 'agent');
  assert.equal(ask({ permission: 'openExternal', scheme: 'mailto', held: true, remembered }).why, 'agent');
  assert.equal(ask({ permission: 'clipboard-sanitized-write', held: true, covered: true }).verdict, 'allow');
  for (const permission of ['fullscreen', 'pointerLock']) {
    assert.equal(ask({ permission, held: true, covered: true }).verdict, 'deny', permission);
    assert.equal(ask({ permission, held: true, covered: false }).verdict, 'allow', 'a recording is not covered');
  }
});

test('the store keeps choices per origin, drops what is damaged, and resets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-sites-'));
  try {
    const store = rules.createSiteStore({ fs, dir });
    assert.equal(store.set(HTTPS, 'camera', 'allow'), true);
    assert.equal(store.set(HTTPS, 'open-external:mailto', 'block'), true);
    assert.equal(store.set('https://b.example', 'notifications', 'block'), true);
    for (const [origin, kind, value] of [['example.com', 'camera', 'allow'], [`${HTTPS}/path`, 'camera', 'allow'], [HTTPS, 'nothing', 'allow'], [HTTPS, 'open-external:', 'allow'], [HTTPS, 'camera', 'maybe']]) assert.equal(store.set(origin, kind, value), false, `${origin} ${kind} ${value}`);
    const again = rules.createSiteStore({ fs, dir });
    assert.equal(again.get(HTTPS, 'camera'), 'allow');
    assert.deepEqual(again.list().map(site => site.origin), ['https://b.example', HTTPS]);
    again.set(HTTPS, 'camera', 'ask');
    assert.equal(again.get(HTTPS, 'camera'), undefined);
    assert.equal(again.remove('https://b.example'), true);
    assert.equal(again.remove('https://b.example'), false);
    again.reset();
    assert.deepEqual(rules.createSiteStore({ fs, dir }).list(), []);
    fs.writeFileSync(path.join(dir, rules.FILE_NAME), '{ not json');
    assert.deepEqual(rules.createSiteStore({ fs, dir }).list(), []);
    fs.writeFileSync(path.join(dir, rules.FILE_NAME), JSON.stringify({ sites: { 'file://x': { camera: 'allow' }, [HTTPS]: { camera: 'yes', geolocation: 'allow' } } }));
    assert.deepEqual(rules.createSiteStore({ fs, dir }).list(), [{ origin: HTTPS, permissions: { geolocation: 'allow' } }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the permission policy gives web pages to the site rules and keeps the extension rule', () => {
  const seen = [];
  const policy = createPermissionPolicy({ permissionsOf: () => ['clipboardRead'], web: { request: (_c, permission, callback) => { seen.push(['request', permission]); callback(true); }, check: (_c, permission) => { seen.push(['check', permission]); return false; } } });
  let handlers = {};
  policy.install({ setPermissionRequestHandler: f => { handlers.request = f; }, setPermissionCheckHandler: f => { handlers.check = f; }, setDevicePermissionHandler: f => { handlers.device = f; } });
  const answers = [];
  handlers.request(null, 'geolocation', value => answers.push(value), { requestingUrl: `${HTTPS}/` });
  assert.equal(handlers.check(null, 'geolocation', HTTPS, {}), false);
  const extension = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
  handlers.request(null, 'geolocation', value => answers.push(value), { requestingUrl: extension });
  assert.equal(handlers.check(null, 'clipboard-read', extension, {}), true);
  assert.deepEqual(answers, [true, false]);
  assert.deepEqual(seen, [['request', 'geolocation'], ['check', 'geolocation']]);
  assert.equal(handlers.device({}), false);
});

test('load errors are sorted into words, certificate errors apart, an aborted load is nothing', () => {
  const kinds = { '-106': 'offline', '-105': 'not-found', '-137': 'not-found', '-102': 'refused', '-118': 'timeout', '-7': 'timeout', '-101': 'closed', '-109': 'unreachable', '-310': 'redirects', '-312': 'other' };
  for (const [code, kind] of Object.entries(kinds)) assert.equal(errors.classifyLoadError(Number(code), 'ERR_X').kind, kind, code);
  assert.equal(errors.classifyLoadError(errors.ABORTED, ''), null);
  assert.match(errors.classifyLoadError(-312, 'ERR_UNSAFE_PORT').code, /ERR_UNSAFE_PORT \(-312\)/);
  assert.equal(errors.classifyCertError(-200).kind, 'wrong-name');
  assert.equal(errors.classifyCertError(-201).kind, 'expired');
  assert.equal(errors.classifyCertError(-202).kind, 'not-trusted');
  assert.equal(errors.classifyCertError(-208).kind, 'other');
  assert.ok(errors.isCertificateCode(-202) && !errors.isCertificateCode(-102) && !errors.isCertificateCode(-300));
});

test('a certificate exception is one host with one certificate, in memory', () => {
  const store = errors.createCertExceptions();
  assert.equal(store.add('https://a.example:8443/x', 'sha256/AAA'), true);
  assert.equal(store.has('https://a.example:8443/y', 'sha256/AAA'), true);
  assert.equal(store.has('https://a.example:8443/', 'sha256/BBB'), false);
  assert.equal(store.has('https://a.example/', 'sha256/AAA'), false, 'another port');
  assert.equal(store.has('wss://a.example:8443/s', 'sha256/AAA'), true);
  assert.equal(store.hasHost('https://a.example:8443/'), true);
  assert.equal(store.hasHost('http://a.example:8443/'), false);
  assert.equal(store.add('http://a.example/', 'sha256/AAA'), false);
  assert.equal(store.add('https://a.example/', ''), false);
  assert.equal(errors.createCertExceptions().size, 0, 'nothing is kept between runs');
});

test('the page script carries its words as data only', () => {
  const script = errors.pageScript({ title: '</script><b>', heading: 'h', lines: [], buttons: [], tone: 'error' });
  assert.ok(!script.includes('</script>'));
  assert.doesNotThrow(() => new Function(`return ${script}`));
});

test('clearing browsing data: the ticked kinds, the range, and nothing of extensions or our own files', async () => {
  const calls = [];
  const removed = [];
  const HOUR = 3600_000;
  const history = { clear: range => { calls.push(['history', range]); return 3; } };
  const downloads = { list: () => [{ id: 'new', state: 'completed', startTime: 10 * HOUR - 1 }, { id: 'old', state: 'completed', startTime: HOUR }, { id: 'running', state: 'progressing', startTime: 10 * HOUR }], remove: id => { removed.push(id); return true; } };
  const session = { clearData: async options => calls.push(['data', options]), clearAuthCache: async () => calls.push(['auth']), clearCache: async () => calls.push(['cache']) };
  const context = { history, downloads, session, extensionIds: () => ['abc'], now: () => 10 * HOUR };
  assert.deepEqual(await clearBrowsingData({ range: 'hour', history: true, downloads: true }, context), { ok: true, history: 3, downloads: 1 });
  assert.deepEqual(removed, ['new']);
  assert.deepEqual(calls, [['history', 'hour']]);
  calls.length = 0;
  await clearBrowsingData({ range: 'all', cookies: true, cache: true }, context);
  assert.deepEqual(calls, [['data', { dataTypes: [...SITE_DATA], excludeOrigins: ['chrome-extension://abc'] }], ['auth'], ['cache']]);
  assert.equal((await clearBrowsingData({ range: 'soon', history: true }, context)).ok, false);
});

test('the built app says why it asks for the camera, the microphone and the location', () => {
  const info = extraInfo();
  for (const key of ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSLocationUsageDescription', 'NSLocationWhenInUseUsageDescription']) assert.match(info[key], /website/i, key);
});

test('the words of the question are translated from the built dictionary, and stay English without the Chinese choice', () => {
  const zh = sentence => { i18n.setLanguage('zh'); return i18n.t(sentence); };
  const en = sentence => { i18n.setLanguage('en'); return i18n.t(sentence); };
  for (const kinds of [['camera'], ['microphone'], ['camera', 'microphone'], ...rules.KINDS.map(kind => [kind])]) {
    const sentence = rules.questionText(HTTPS, kinds);
    assert.equal(en(sentence), sentence);
    assert.match(zh(sentence), /[\u4e00-\u9fff]/, sentence);
    assert.ok(zh(sentence).includes(HTTPS), sentence);
  }
  for (const sentence of ['Leave site?', 'Proceed to example.com (unsafe)', 'Refused: the page wanted to use your camera', 'The link is a mailto: address.']) assert.match(zh(sentence), /[\u4e00-\u9fff]/, sentence);
  i18n.setLanguage('en');
});

test('the settings page rows: saved choices, or every permission for the site in front', async () => {
  const { siteRows, permissionLabel, CLEAR_KINDS } = await import('../apps/browser/ui/internal-model.mjs');
  const site = { origin: HTTPS, permissions: { microphone: 'block', 'open-external:mailto': 'allow' } };
  assert.deepEqual(siteRows(site, rules.KINDS), [{ kind: 'microphone', value: 'block' }, { kind: 'open-external:mailto', value: 'allow' }]);
  assert.equal(siteRows(site, rules.KINDS, true).length, rules.KINDS.length + 1);
  assert.equal(permissionLabel('camera'), 'Camera');
  assert.equal(permissionLabel('open-external:tel'), 'Opening tel: links');
  assert.deepEqual(CLEAR_KINDS.filter(kind => kind.ranged).map(kind => kind.key), ['history', 'downloads']);
});
