// services/browser-bridge.js with a fake extension (test/helpers/fake-browser-ext.js), no real browser: pairing codes (format, single use, expiry,
// wrong code), the stored hash, the socket's Origin and this-machine checks, hello (bad and revoked token 4401, protocol 4426, no hello 4400),
// a newer socket replacing the old one (4409), ping / pong and the silence timeout (4408), commands (round trip, timeout, not connected, the
// method allowlist, a method the extension lacks, error codes, a disconnect while waiting, choosing a browser), recordings tagged with the task,
// and the second redaction of net answers unless raw.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bridgeServer, openSocket, fakeExtension, waitFor, SILENT, FEATURES } = require('./helpers/fake-browser-ext');
const { createBrowserRecordings } = require('../services/browser-recordings');
const { PAIR_ALPHABET, CLOSE, BridgeError, APP_ORIGIN, APP_PAIRING_FILE } = require('../services/browser-bridge');

const pairOnce = (bridge, name = 'Chrome on Mac') => bridge.pair({ code: bridge.createPairCode().code, name, version: '1.0.0', user_agent: 'UA' });

test('pairing: an 8 character code, single use, wrong and expired codes give one answer, only the hash is stored', async () => {
  let clock = 1_000_000;
  const { bridge, db, close } = await bridgeServer({ bridgeOptions: { now: () => clock } });
  try {
    const made = bridge.createPairCode();
    assert.match(made.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(PAIR_ALPHABET.length, 32);
    assert.equal(made.expires_in_seconds, 300);
    assert.throws(() => bridge.pair({ code: 'WRONG234' }), error => error.code === 'PAIR_CODE_INVALID' && error.status === 400);
    assert.throws(() => bridge.pair({}), { code: 'PAIR_CODE_INVALID' });
    // A wrong try does not use the code up; lower case and spaces are fine.
    const paired = bridge.pair({ code: `${made.code.slice(0, 4).toLowerCase()} ${made.code.slice(4)}`, name: 'Chrome on Mac', version: '1.0.0', user_agent: 'UA' });
    assert.match(paired.token, /^tab_[A-Za-z0-9_-]{43}$/);
    assert.match(paired.browser_id, /^br_[0-9a-f]{12}$/);
    assert.equal(paired.server_name, 'T01');
    assert.throws(() => bridge.pair({ code: made.code }), { code: 'PAIR_CODE_INVALID' }, 'single use');

    const stored = db.prepare("SELECT value FROM system_state WHERE key = 'browser_ext_v1'").get().value;
    assert.ok(!stored.includes(paired.token) && !stored.includes(paired.token.slice(4)), 'the token itself is never stored');
    const [entry] = JSON.parse(stored);
    assert.deepEqual(Object.keys(entry).sort(), ['browser_id', 'created_at', 'kind', 'last_seen_at', 'name', 'token_hash', 'user_agent', 'version']);
    assert.match(entry.token_hash, /^[0-9a-f]{64}$/);

    const late = bridge.createPairCode();
    clock += 5 * 60_000 + 1;
    assert.throws(() => bridge.pair({ code: late.code }), { code: 'PAIR_CODE_INVALID' }, 'expired');
    const first = bridge.createPairCode();
    const second = bridge.createPairCode();
    if (first.code !== second.code) assert.throws(() => bridge.pair({ code: first.code }), { code: 'PAIR_CODE_INVALID' }, 'a newer code replaces the older one');
    assert.equal(bridge.pair({ code: second.code, name: '' }).server_name, 'T01');
    assert.equal(bridge.list().find(item => item.browser_id !== paired.browser_id).name, 'Chrome', 'an empty name gets the default');
  } finally { await close(); }
});

test('the socket: this machine and an extension Origin only', async () => {
  let local = true;
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { isLocal: () => local } });
  try {
    assert.equal((await openSocket(wsUrl, { origin: null })).status, 403);
    assert.equal((await openSocket(wsUrl, { origin: 'https://evil.test' })).status, 403);
    assert.equal((await openSocket(wsUrl, { origin: 'http://127.0.0.1:3000' })).status, 403);
    local = false;
    assert.equal((await openSocket(wsUrl)).status, 404);
    local = true;
    const { token } = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, token);
    assert.equal(ext.welcome.type, 'welcome');
    assert.equal(ext.welcome.protocol, 1);
    assert.equal(ext.welcome.server_name, 'T01');
    ext.close();
  } finally { await close(); }
});

test('hello: a bad token 4401, another protocol 4426, nothing or something else first 4400; Remove closes the socket with 4401', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { helloTimeoutMs: 150 } });
  try {
    const bad = await fakeExtension(wsUrl, 'tab_not-a-real-token');
    assert.equal((await bad.closed).code, CLOSE.UNAUTHORIZED);
    const { token, browser_id: browserId } = pairOnce(bridge);
    const old = await fakeExtension(wsUrl, token, { protocol: 2 });
    assert.equal((await old.closed).code, 4426);
    const silent = await openSocket(wsUrl);
    assert.equal((await silent.closed).code, 4400, 'no hello within the time');
    const wrong = await openSocket(wsUrl);
    wrong.ws.send(JSON.stringify({ type: 'ping' }));
    assert.equal((await wrong.closed).code, 4400);
    const notJson = await openSocket(wsUrl);
    notJson.ws.send('hello?');
    assert.equal((await notJson.closed).code, 4400);

    const ext = await fakeExtension(wsUrl, token);
    assert.equal(ext.welcome.browser_id, browserId);
    assert.equal(bridge.status().connected, true);
    bridge.remove(browserId);
    assert.equal((await ext.closed).code, 4401, 'revoked');
    const again = await fakeExtension(wsUrl, token);
    assert.equal((await again.closed).code, 4401, 'the revoked token no longer works');
    assert.throws(() => bridge.remove(browserId), { code: 'BROWSER_NOT_FOUND' });
  } finally { await close(); }
});

test('a newer socket of the same browser replaces the old one (4409); pings get pongs; a silent socket is closed (4408)', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { silenceMs: 250 } });
  try {
    const { token, browser_id: browserId } = pairOnce(bridge);
    const first = await fakeExtension(wsUrl, token);
    const second = await fakeExtension(wsUrl, token);
    assert.equal((await first.closed).code, CLOSE.REPLACED);
    assert.equal(bridge.list().find(item => item.browser_id === browserId).online, true, 'the newer socket stays');
    second.send({ type: 'ping' });
    await waitFor(() => second.messages.some(message => message.type === 'pong'));
    // Pings keep it open past the silence limit.
    for (let i = 0; i < 4; i += 1) { await new Promise(resolve => setTimeout(resolve, 100)); second.send({ type: 'ping' }); }
    assert.equal(second.ws.readyState, 1);
    assert.equal((await second.closed).code, CLOSE.SILENT);
    assert.equal(bridge.status().connected, false);
    assert.ok(bridge.list()[0].last_seen_at, 'last seen is kept');
  } finally { await close(); }
});

test('onConnection tells when a browser connects, is replaced and leaves; hasFeature reads the hello', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const { token, browser_id: browserId } = pairOnce(bridge);
    const changes = [];
    const off = bridge.onConnection((change, id) => changes.push([change, id]));
    const first = await fakeExtension(wsUrl, token, { features: ['approval'] });
    assert.deepEqual(changes, [['connected', browserId]]);
    assert.equal(bridge.hasFeature(browserId, 'approval'), true);
    assert.equal(bridge.hasFeature(browserId, 'nope'), false);
    const second = await fakeExtension(wsUrl, token, { features: ['approval'] });
    assert.deepEqual(changes.slice(1), [['disconnected', browserId], ['connected', browserId]]);
    await first.closed;
    assert.equal(changes.length, 3, 'the replaced socket closing tells nothing more');
    second.close();
    await second.closed;
    await waitFor(() => changes.length === 4);
    assert.deepEqual(changes[3], ['disconnected', browserId]);
    assert.equal(bridge.hasFeature(browserId, 'approval'), false);
    off();
  } finally { await close(); }
});

test('commands: round trip, error codes, allowlist, unsupported method, timeout, not connected, disconnect while waiting', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { graceMs: 50 } });
  try {
    await assert.rejects(bridge.command('tabs.list'), error => error.code === 'BROWSER_NOT_CONNECTED' && error.status === 503);
    const { token } = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, token, {
      methods: ['tabs.list', 'page.snapshot', 'page.wait', 'input.click', 'net.get'],
      handler(method, params) {
        if (method === 'tabs.list') return { tabs: [{ tab_id: 5, url: 'https://a.test/', title: 'A', active: true, how: 'group', capturing: false, recording_id: null }] };
        if (method === 'input.click') throw Object.assign(new Error('Tab 9 is not a T-Agent tab'), { code: 'TAB_NOT_ALLOWED' });
        if (method === 'page.wait') return SILENT;
        if (method === 'page.snapshot') return { echo: params };
        return {};
      },
    });
    const listed = await bridge.command('tabs.list', {});
    assert.equal(listed.tabs[0].tab_id, 5);
    const cmd = ext.commands[0];
    assert.match(cmd.id, /^c_\d+$/);
    assert.equal(cmd.type, 'cmd');
    assert.equal(cmd.timeout_ms, 30000);
    assert.deepEqual((await bridge.command('page.snapshot', { tab_id: 5, mode: 'text' })).echo, { tab_id: 5, mode: 'text' });

    await assert.rejects(bridge.command('input.click', { target: { ref: 'e1' } }), error => error.code === 'TAB_NOT_ALLOWED' && error.status === 403 && /not a T-Agent tab/.test(error.message));
    await assert.rejects(bridge.command('chrome.cookies.getAll', {}), error => error.code === 'METHOD_NOT_ALLOWED' && error.status === 400);
    await assert.rejects(bridge.command('__proto__', {}), { code: 'METHOD_NOT_ALLOWED' });
    await assert.rejects(bridge.command('page.eval', { expression: '1' }), error => error.code === 'UNKNOWN_METHOD' && /does not support page\.eval/.test(error.message));
    await assert.rejects(bridge.command('tabs.list', 'x'), { code: 'BAD_PARAMS' });
    assert.equal(ext.commands.length, 3, 'refused commands never reach the extension');

    const started = Date.now();
    await assert.rejects(bridge.command('page.wait', { selector: '#x' }, { timeoutMs: 1000 }), error => error.code === 'BROWSER_TIMEOUT' && error.status === 504);
    assert.ok(Date.now() - started >= 1000);
    assert.equal(ext.commands.at(-1).timeout_ms, 1000);
    // page.wait gets at least its own wait plus 5 s.
    const waiting = bridge.command('page.wait', { selector: '#x', timeout_ms: 40000 });
    waiting.catch(() => {}); // awaited below
    await waitFor(() => ext.commands.length === 5);
    assert.equal(ext.commands.at(-1).timeout_ms, 45000);
    ext.close();
    await assert.rejects(waiting, error => error.code === 'BROWSER_NOT_CONNECTED');
  } finally { await close(); }
});

test('several browsers: commands go to the one that connected last, or to params.browser_id', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const a = pairOnce(bridge, 'Work');
    const b = pairOnce(bridge, 'Home');
    const extA = await fakeExtension(wsUrl, a.token, { handler: () => ({ who: 'a' }) });
    const extB = await fakeExtension(wsUrl, b.token, { handler: () => ({ who: 'b' }) });
    assert.equal((await bridge.command('tabs.list')).who, 'b');
    assert.equal((await bridge.command('tabs.list', { browser_id: a.browser_id })).who, 'a');
    assert.equal('browser_id' in extA.commands[0].params, false, 'browser_id is not sent on');
    await assert.rejects(bridge.command('tabs.list', { browser_id: 'br_000000000000' }), { code: 'BROWSER_NOT_CONNECTED' });
    const status = bridge.status();
    assert.equal(status.active_browser_id, b.browser_id);
    assert.deepEqual(status.browsers.map(item => [item.name, item.online, item.active]), [['Work', true, false], ['Home', true, true]]);
    assert.equal(status.browsers[1].browser.name, 'Chrome');
    extB.close();
    await waitFor(() => bridge.status().active_browser_id === a.browser_id);
    assert.equal((await bridge.command('tabs.list')).who, 'a');
    assert.deepEqual(bridge.rename(a.browser_id, '  Laptop  ').name, 'Laptop');
    assert.throws(() => bridge.rename(a.browser_id, 'two\nlines'), { code: 'INVALID_NAME' });
    assert.throws(() => bridge.rename(a.browser_id, 'x'.repeat(61)), { code: 'INVALID_NAME' });
    assert.throws(() => bridge.rename('br_nope', 'n'), { code: 'BROWSER_NOT_FOUND' });
    extA.close();
  } finally { await close(); }
});

test('recordings: record.start tags the task and terminal, record.items are appended redacted, record.stopped closes; tab events are kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-bridge-rec-'));
  const recordings = createBrowserRecordings({ dir });
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { recordings } });
  try {
    const { token, browser_id: browserId } = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, token, {
      handler(method) {
        if (method === 'record.start') return { recording_id: 'rec_kz1abc_x7q2', tab_id: 7, url: 'https://shop.test/cart?session=s1' };
        if (method === 'record.stop') return { recording_id: 'rec_kz1abc_x7q2', items: 2, duration_ms: 900 };
        return {};
      },
    });
    const started = await bridge.command('record.start', { tab_id: 7 }, { context: { task_id: 12, terminal_id: 'term-a' } });
    assert.equal(started.recording_id, 'rec_kz1abc_x7q2');
    let summary = recordings.get('rec_kz1abc_x7q2');
    assert.deepEqual([summary.task_id, summary.terminal_id, summary.tab_id, summary.browser_id], [12, 'term-a', 7, browserId]);
    assert.deepEqual(summary.origins, ['https://shop.test']);

    ext.event('record.items', { recording_id: 'rec_kz1abc_x7q2', items: [
      { seq: 1, at: 1, kind: 'nav', tab_id: 7, url: 'https://shop.test/login?next=/', from: '', to: 'https://shop.test/login?token=abc' },
      { seq: 2, at: 2, kind: 'request', tab_id: 7, url: 'https://api.shop.test/v1/me', method: 'GET', request: { headers: { Authorization: 'Bearer sekret-123' } }, response: { mime: 'application/json', body: '{"name":"Ann","api_key":"k-1"}' } },
    ] });
    ext.event('tab.handed', { tab_id: 9, url: 'https://mail.test/?auth=zz', title: 'Mail' });
    await waitFor(() => recordings.get('rec_kz1abc_x7q2').items === 2);
    const text = fs.readFileSync(path.join(dir, 'rec_kz1abc_x7q2.jsonl'), 'utf8');
    assert.ok(!text.includes('sekret-123') && !text.includes('k-1') && !text.includes('token=abc'), 'redacted on this side too');
    assert.match(text, /"Authorization":"<redacted:17>"/);
    await waitFor(() => bridge.list()[0].recent_events.length === 1);
    assert.deepEqual(bridge.list()[0].recent_events[0].url, 'https://mail.test/?auth=<redacted:2>');

    await bridge.command('record.stop', { recording_id: 'rec_kz1abc_x7q2' });
    summary = recordings.get('rec_kz1abc_x7q2');
    assert.ok(summary.stopped_at);
    assert.equal(summary.stop_reason, 'stopped');
    assert.deepEqual(summary.kinds, { nav: 1, request: 1 });
    assert.deepEqual(summary.origins, ['https://shop.test', 'https://api.shop.test']);

    // A recording the extension stops by itself (the tab was closed).
    ext.event('record.items', { recording_id: 'rec_kz1abd_aaaa', items: [{ seq: 1, kind: 'click', tab_id: 3, url: 'https://b.test/' }] });
    ext.event('record.stopped', { recording_id: 'rec_kz1abd_aaaa', reason: 'tab closed' });
    await waitFor(() => { try { return recordings.get('rec_kz1abd_aaaa').stopped_at; } catch { return null; } });
    assert.equal(recordings.get('rec_kz1abd_aaaa').stop_reason, 'tab closed');
    assert.equal(recordings.get('rec_kz1abd_aaaa').task_id, null, 'started before this server knew it: no task');
    ext.close();
  } finally { await close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('options newer than their method: refused for an older extension, passed on to one that lists the feature; open --record is registered', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-bridge-feat-'));
  const recordings = createBrowserRecordings({ dir });
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { recordings } });
  try {
    const { token } = pairOnce(bridge);
    const handler = (method, params) => {
      if (method === 'record.start') return { recording_id: 'rec_kz2abc_aaaa', tab_id: 7, url: 'https://shop.test/', options: { network: true, dom: true, bodies: true, types: ['xhr'], drop_other_types: false, max_body_bytes: 100, evil: 'x' } };
      if (method === 'tabs.open') return params.record ? { tab: { tab_id: 8, url: params.url }, recording_id: 'rec_kz2abd_bbbb', options: { types: null, max_body_bytes: null } } : { tab: { tab_id: 8, url: params.url } };
      return {};
    };
    let ext = await fakeExtension(wsUrl, token, { handler, version: '1.0.3' });
    for (const [method, params, flag] of [['record.start', { types: ['XHR'] }, '--types'], ['record.start', { max_body_bytes: 10 }, '--max-body'], ['record.start', { types: ['XHR'], drop_other_types: true }, '--types'], ['tabs.open', { url: 'https://a.test/', record: {} }, 'open --record']]) {
      await assert.rejects(bridge.command(method, params), error => error.code === 'UNKNOWN_METHOD' && error.message.includes(flag) && /older than this command \(version 1\.0\.3.*reload it in chrome:\/\/extensions/.test(error.message), `${method} ${JSON.stringify(params)}`);
    }
    assert.equal(ext.commands.length, 0, 'an option an older extension would ignore never reaches it');
    await bridge.command('record.start', { tab_id: 7 });
    await bridge.command('tabs.open', { url: 'https://a.test/' });
    assert.equal(ext.commands.length, 2, 'the old options still work');
    ext.close();
    await waitFor(() => !bridge.connected());

    ext = await fakeExtension(wsUrl, token, { handler, features: FEATURES, version: '1.0.4' });
    await bridge.command('record.start', { tab_id: 7, types: ['XHR'], max_body_bytes: 100 }, { context: { task_id: 3, terminal_id: 't' } });
    assert.deepEqual(ext.commands.at(-1).params, { tab_id: 7, types: ['XHR'], max_body_bytes: 100 });
    assert.deepEqual(recordings.get('rec_kz2abc_aaaa').options, { network: true, dom: true, bodies: true, drop_other_types: false, types: ['xhr'], max_body_bytes: 100 }, 'the filters are kept in the summary (known keys only)');
    const opened = await bridge.command('tabs.open', { url: 'https://shop.test/a', record: { types: ['XHR'] } }, { context: { task_id: 3, terminal_id: 't' } });
    assert.equal(opened.recording_id, 'rec_kz2abd_bbbb');
    const summary = recordings.get('rec_kz2abd_bbbb');
    assert.deepEqual([summary.tab_id, summary.task_id, summary.terminal_id, summary.origins], [8, 3, 't', ['https://shop.test']]);
    ext.close();
  } finally { await close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('open in its own window needs open.window; tab.opened hands the opened tab to the tab care with its opener\'s terminal and is kept in the recent events', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const { token } = pairOnce(bridge);
    const handler = (method, params) => (method === 'tabs.open' ? { tab: { tab_id: 30, url: params.url, how: 'group' }, ...(params.window ? { window: { window_id: 4, focused: params.window === 'front', own: true } } : {}) } : {});
    let ext = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto'], version: '1.0.9' });
    await assert.rejects(bridge.command('tabs.open', { url: 'https://a.test/', record: {}, window: 'front' }), error => error.code === 'UNKNOWN_METHOD' && error.message.includes('open --record in its own window') && /reload it in chrome:\/\/extensions/.test(error.message));
    assert.equal(ext.commands.length, 0, 'window never reaches an extension without open.window');
    ext.close();
    await waitFor(() => !bridge.connected());

    ext = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto', 'open.window', 'record.tabs'], version: '1.1.0' });
    const opened = await bridge.command('tabs.open', { url: 'https://a.test/', record: {}, window: 'back' }, { context: { task_id: 4, terminal_id: 'term-o' } });
    assert.deepEqual([ext.commands.at(-1).params.window, opened.window], ['back', { window_id: 4, focused: false, own: true }]);
    ext.event('tab.opened', { tab_id: 31, opener_tab_id: 30, recording_id: 'rec_kz3abc_aaaa', url: 'https://pay.test/?token=abc' });
    ext.event('tab.opened', { tab_id: 32, opener_tab_id: 99, recording_id: 'rec_kz3abc_aaaa', url: 'https://pay.test/' });
    await waitFor(() => bridge.tabCare().tabs.length === 3);
    assert.deepEqual(bridge.tabCare().tabs.map(tab => [tab.tab_id, tab.terminal, tab.keep]), [[30, '4:term-o', false], [31, '4:term-o', false], [32, null, false]]);
    const events = bridge.list().find(item => item.online).recent_events;
    assert.deepEqual(events.map(event => [event.event, event.tab_id, event.opener_tab_id]), [['tab.opened', 31, 30], ['tab.opened', 32, 99]]);
    assert.ok(!events[0].url.includes('abc'), 'the url is redacted');
    ext.close();
  } finally { await close(); }
});

test('net.get, net.list and page.fetch answers are redacted again unless raw: true; other answers are left alone', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const { token } = pairOnce(bridge);
    const leaky = { req_id: 'r1', url: 'https://a.test/x?token=t1', request: { headers: { Cookie: 'sid=1' } }, response: { headers: {}, mime: 'application/json', body: '{"password":"pw"}' } };
    const ext = await fakeExtension(wsUrl, token, { handler: method => (method === 'page.eval' ? { value: { token: 'kept' }, type: 'object' } : leaky) });
    const safe = await bridge.command('net.get', { req_id: 'r1' });
    assert.equal(safe.url, 'https://a.test/x?token=<redacted:2>');
    assert.equal(safe.request.headers.Cookie, '<redacted:5>');
    assert.equal(safe.response.body, '{"password":"<redacted:2>"}');
    const raw = await bridge.command('net.get', { req_id: 'r1', raw: true });
    assert.equal(raw.request.headers.Cookie, 'sid=1');
    assert.equal((await bridge.command('page.fetch', { url: '/x' })).request.headers.Cookie, '<redacted:5>');
    assert.deepEqual((await bridge.command('page.eval', { expression: 'x' })).value, { token: 'kept' }, 'page.eval is the caller\'s own code');
    ext.close();
  } finally { await close(); }
});

// ---- Sessions and requests ("Wire: sessions and requests" in docs/design/browser-permissions.md) ----
const SESSION_FEATURES = ['session.bind', 'ext.req', 'tab.state'];
const ENGINE = { instance_id: 'inst-9f2c', name: 'T01' };
const sessionOptions = (extra = {}) => ({
  engine: () => ENGINE,
  ownOrigins: () => ['http://127.0.0.1:3000/path?x=1', 'https://t01.example.net', 'http://127.0.0.1:3000', 'ftp://nope.test', 'not a url'],
  describeSession: ({ terminal_id: terminalId }) => (terminalId === 'term-b' ? { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' } : null),
  ...extra,
});
const nextOf = (ext, type, from = 0) => waitFor(() => ext.messages.slice(from).find(message => message.type === type));
const reply = (ext, id) => waitFor(() => ext.messages.find(message => message.type === 'res' && message.id === id));

test('the welcome lists the features, the engine and the own origins; without an engine it does not offer session.bind', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  const plain = await bridgeServer();
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    assert.deepEqual(ext.welcome.features, ['session.bind', 'ext.req']);
    assert.deepEqual(ext.welcome.engine, ENGINE);
    assert.deepEqual(ext.welcome.own_origins, ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000', 'http://0.0.0.0:3000', 'https://t01.example.net'], 'origins only, once each, http and https, and every name of this computer');
    assert.equal(ext.welcome.server_name, 'T01');
    const older = await fakeExtension(plain.wsUrl, pairOnce(plain.bridge).token);
    assert.deepEqual(older.welcome.features, ['ext.req']);
    assert.equal('engine' in older.welcome, false);
    assert.deepEqual(older.welcome.own_origins, []);
  } finally { await close(); await plain.close(); }
});

test('a command of a terminal carries the session of the hook context; none without a terminal; params cannot set it', async () => {
  let clock = 1_000_000;
  let described = 0;
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions({ now: () => clock, describeSession: context => { described += 1; return sessionOptions().describeSession(context); } }) });
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    await bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.deepEqual(ext.commands[0].session, {
      key: 'inst-9f2c|21|term-b', task_id: '21', terminal_id: 'term-b', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01',
    });
    assert.equal('session' in ext.commands[0].params, false, 'never inside params');
    await bridge.command('page.snapshot', { tab_id: 5, session: { key: 'forged|1|x' } }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.equal(ext.commands[1].session.key, 'inst-9f2c|21|term-b');
    // The labels are kept 30 s per key, then read again.
    assert.equal(described, 1);
    clock += 31_000;
    await bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.equal(described, 2);
    // A terminal without labels is named by its id.
    await bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 22, terminal_id: 'term-z' } });
    assert.deepEqual([ext.commands[3].session.name, ext.commands[3].session.task_title, ext.commands[3].session.agent], ['term-z', '', null]);
    // No terminal: no session.
    await bridge.command('tabs.list');
    await bridge.command('tabs.list', {}, { context: {} });
    assert.equal('session' in ext.commands[4], false);
    assert.equal('session' in ext.commands[5], false);
    // A hostile terminal id cannot make a key.
    await bridge.command('tabs.list', {}, { context: { task_id: 21, terminal_id: 'a|b' } });
    assert.equal('session' in ext.commands[6], false);
  } finally { await close(); }
});

test('an extension without session.bind gets no session', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: FEATURES });
    await bridge.command('tabs.list', {}, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.equal('session' in ext.commands[0], false);
    assert.equal(bridge.status().browsers[0].side_panel, false);
  } finally { await close(); }
});

test('the relay never takes a session from the HTTP body', async () => {
  const express = require('express');
  const { createBrowserRelayRouter } = require('../routes/browser-ext');
  const { memoryDb } = require('./helpers/fake-browser-ext');
  const db = memoryDb();
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (21, 'owner')").run();
  const holder = {};
  const app = express();
  app.use('/api/tcli/browser', createBrowserRelayRouter({ bridge: () => holder.bridge, db, isLocal: () => true, verifyToken: (task, terminal, token) => task === 21 && terminal === 'term-b' && token === 'tok' }));
  const { bridge, wsUrl, base, close } = await bridgeServer({ app, db, bridgeOptions: sessionOptions() });
  holder.bridge = bridge;
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    const post = (headers, body) => fetch(`${base}/api/tcli/browser/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const mine = { 'x-t-agent-task': '21', 'x-t-agent-terminal': 'term-b', 'x-t-agent-token': 'tok' };
    assert.equal((await post(mine, { method: 'tabs.list', params: {}, session: { key: 'forged|9|x', name: 'boss' } })).status, 200);
    assert.equal(ext.commands[0].session.key, 'inst-9f2c|21|term-b');
    assert.equal(ext.commands[0].session.name, 'claude-1');
  } finally { await close(); }
});

test('last_browser_at, side_panel and features per browser', async () => {
  let clock = 5_000;
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions({ now: () => clock }) });
  try {
    const paired = pairOnce(bridge);
    assert.deepEqual([bridge.status().browsers[0].side_panel, bridge.status().browsers[0].features], [false, []], 'an offline browser');
    await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES });
    assert.equal(bridge.status().browsers[0].side_panel, true);
    assert.deepEqual(bridge.status().browsers[0].features, SESSION_FEATURES);
    await bridge.command('tabs.list', {}, { context: { task_id: 21, terminal_id: 'term-b' } });
    clock += 100;
    await bridge.command('tabs.list', {}, { context: { task_id: 22, terminal_id: 'term-c' } });
    assert.deepEqual([...bridge.sessionTimes(paired.browser_id)], [['inst-9f2c|21|term-b', 5000], ['inst-9f2c|22|term-c', 5100]]);
    assert.equal(bridge.knowsSession(paired.browser_id, 'inst-9f2c|21|term-b'), true);
    assert.equal(bridge.knowsSession(paired.browser_id, 'inst-9f2c|23|term-d'), false);
  } finally { await close(); }
});

test('the handovers of the hello tell a restarted server which sessions the browser holds', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const paired = pairOnce(bridge);
    await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES, helloExtra: { handovers: [{ tab_id: 7, session_key: 'inst-9f2c|21|term-b', site: 'https://acme.example', mode: 'ask' }, { tab_id: 8 }, 'junk'] } });
    assert.equal(bridge.knowsSession(paired.browser_id, 'inst-9f2c|21|term-b'), true, 'a stopped session of such a tab can be interrupted');
    assert.equal(bridge.knowsSession(paired.browser_id, 'inst-9f2c|22|term-c'), false);
  } finally { await close(); }
});

test('req: answered by a handler; unknown method, bad params, a failing handler and a bad id', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const paired = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES });
    const seen = [];
    bridge.onRequest('echo.test', async (params, { browserId }) => { seen.push([params, browserId]); return { got: params.n }; });
    bridge.onRequest('boom.test', () => { throw new BridgeError('NOPE_CODE', 'Nope', 404); });
    bridge.onRequest('crash.test', () => { throw new Error('secret internals'); });
    ext.send({ type: 'req', id: 'q_1', method: 'echo.test', params: { n: 7 } });
    assert.deepEqual(await reply(ext, 'q_1'), { type: 'res', id: 'q_1', ok: true, result: { got: 7 } });
    assert.deepEqual(seen, [[{ n: 7 }, paired.browser_id]]);
    ext.send({ type: 'req', id: 'q_2', method: 'nothing.here', params: {} });
    const unknown = await reply(ext, 'q_2');
    assert.deepEqual([unknown.ok, unknown.error.code], [false, 'UNKNOWN_REQUEST']);
    ext.send({ type: 'req', id: 'q_3', method: 'echo.test', params: [1] });
    assert.equal((await reply(ext, 'q_3')).error.code, 'BAD_PARAMS');
    ext.send({ type: 'req', id: 'q_4', method: 'boom.test' });
    assert.deepEqual((await reply(ext, 'q_4')).error, { code: 'NOPE_CODE', message: 'Nope' });
    ext.send({ type: 'req', id: 'q_5', method: 'crash.test' });
    const crashed = (await reply(ext, 'q_5')).error;
    assert.equal(crashed.code, 'INTERNAL');
    assert.ok(!JSON.stringify(crashed).includes('secret'), 'no internals in the answer');
    const before = ext.messages.length;
    ext.send({ type: 'req', id: 'bad id', method: 'echo.test' });
    ext.send({ type: 'req', method: 'echo.test' });
    ext.send({ type: 'ping' });
    await nextOf(ext, 'pong', before);
    assert.equal(ext.messages.slice(before).filter(message => message.type === 'res').length, 0);
  } finally { await close(); }
});

test('req: at most 30 in 10 seconds per connection, and a frame of at most 64 KB', async () => {
  let clock = 10_000;
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions({ now: () => clock }) });
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    bridge.onRequest('echo.test', params => ({ got: params.n }));
    for (let n = 1; n <= 31; n += 1) ext.send({ type: 'req', id: `q_${n}`, method: 'echo.test', params: { n } });
    const last = await reply(ext, 'q_31');
    assert.deepEqual([last.ok, last.error.code], [false, 'RATE_LIMITED']);
    // The refusal is sent at once, the answers of the handler a moment later: wait for every one of them before counting (a CI run saw 29 of 30).
    await Promise.all(Array.from({ length: 30 }, (_, index) => reply(ext, `q_${index + 1}`)));
    assert.equal(ext.messages.filter(message => message.type === 'res' && message.ok).length, 30);
    clock += 10_001;
    ext.send({ type: 'req', id: 'q_32', method: 'echo.test', params: { n: 32 } });
    assert.equal((await reply(ext, 'q_32')).ok, true, 'the window moves on');
    ext.send({ type: 'req', id: 'q_33', method: 'echo.test', params: { n: 'x'.repeat(70 * 1024) } });
    assert.equal((await reply(ext, 'q_33')).error.code, 'REQUEST_TOO_LARGE');
  } finally { await close(); }
});

test('bridge.send reaches a connected browser only', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const paired = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES });
    assert.equal(bridge.send(paired.browser_id, { type: 'rules.changed' }), true);
    assert.deepEqual(await nextOf(ext, 'rules.changed'), { type: 'rules.changed' });
    assert.equal(bridge.send('br_000000000000', { type: 'rules.changed' }), false);
    assert.equal(bridge.send(paired.browser_id, 'no'), false);
    assert.equal(bridge.send(paired.browser_id, { nope: 1 }), false);
  } finally { await close(); }
});

test('every well-formed event reaches the listeners; tab.state is kept per tab, tab.handed keeps its new fields', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const paired = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES });
    const got = [];
    const off = bridge.onEvent((name, data, browserId) => got.push([name, data, browserId]));
    ext.event('tab.state', { tab_id: 7, session_key: 'inst-9f2c|21|term-b', state: 'working' });
    ext.event('approval.requested', { id: 'ap_1' });
    ext.event('Not.Well Formed', { x: 1 });
    ext.event('plain', { x: 1 });
    ext.event('tab.handed', { tab_id: 7, url: 'https://shop.test/', title: 'Shop', session_key: 'inst-9f2c|21|term-b', site: 'shop.test', mode: 'free' });
    ext.event('tab.handed', { tab_id: 8, url: 'https://a.test/', title: 'A', session_key: null, site: null, mode: null });
    ext.event('tab.state', { tab_id: 7, session_key: 'inst-9f2c|21|term-b', state: 'stopped', by: 'panel', cancelled: 2, refused: 1 });
    ext.event('tab.state', { tab_id: 9, session_key: null, state: 'sleeping' });
    await waitFor(() => got.length >= 6);
    assert.deepEqual(got.map(item => item[0]), ['tab.state', 'approval.requested', 'tab.handed', 'tab.handed', 'tab.state', 'tab.state']);
    assert.equal(got.every(item => item[2] === paired.browser_id), true);
    assert.deepEqual(got[1][1], { id: 'ap_1' });
    const states = bridge.tabStates(paired.browser_id);
    assert.deepEqual(states.map(item => [item.tab_id, item.state, item.by, item.cancelled, item.refused]), [[7, 'stopped', 'panel', 2, 1]], 'the last one per tab; an unknown state is not kept');
    const handed = bridge.status().browsers[0].recent_events.filter(item => item.event === 'tab.handed');
    assert.deepEqual(handed.map(item => [item.tab_id, item.session_key, item.site, item.mode]), [[7, 'inst-9f2c|21|term-b', 'shop.test', 'free'], [8, null, null, null]]);
    // tab.replaced moves the state, tab.closed drops it.
    ext.event('tab.replaced', { from: 7, to: 70 });
    await waitFor(() => bridge.tabStates(paired.browser_id).some(item => item.tab_id === 70));
    assert.equal(bridge.tabStates(paired.browser_id).some(item => item.tab_id === 7), false);
    ext.event('tab.closed', { tab_id: 70 });
    await waitFor(() => bridge.tabStates(paired.browser_id).length === 0);
    off();
  } finally { await close(); }
});

test('tab.state keeps at most 500 tabs', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const paired = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, paired.token, { features: SESSION_FEATURES });
    for (let tab = 1; tab <= 505; tab += 1) ext.event('tab.state', { tab_id: tab, session_key: null, state: 'idle' });
    await waitFor(() => bridge.tabStates(paired.browser_id).some(item => item.tab_id === 505));
    const states = bridge.tabStates(paired.browser_id);
    assert.equal(states.length, 500);
    assert.equal(states[0].tab_id, 6);
  } finally { await close(); }
});

// ---- Approvals (extension 1.2.0, "Wire: approvals" in docs/design/browser-permissions.md) ----

test('the welcome lists approval only with a known engine and a rulesFor', async () => {
  const both = await bridgeServer({ bridgeOptions: sessionOptions({ rulesFor: () => [] }) });
  const noRules = await bridgeServer({ bridgeOptions: sessionOptions() });
  const noEngine = await bridgeServer({ bridgeOptions: { rulesFor: () => [] } });
  try {
    const full = await fakeExtension(both.wsUrl, pairOnce(both.bridge).token, { features: SESSION_FEATURES });
    assert.deepEqual(full.welcome.features, ['session.bind', 'ext.req', 'approval']);
    const without = await fakeExtension(noRules.wsUrl, pairOnce(noRules.bridge).token, { features: SESSION_FEATURES });
    assert.deepEqual(without.welcome.features, ['session.bind', 'ext.req'], 'no rulesFor: no approval');
    const plain = await fakeExtension(noEngine.wsUrl, pairOnce(noEngine.bridge).token);
    assert.deepEqual(plain.welcome.features, ['ext.req'], 'no engine: as before, no approval');
  } finally { await both.close(); await noRules.close(); await noEngine.close(); }
});

test('a command of a session carries the cleaned rules for an extension with approval; none without it, without a session or with a throwing rulesFor', async () => {
  const longSite = `https://long.test/${'x'.repeat(300)}`;
  const list = [
    { site: longSite, kinds: ['k'.repeat(50), 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 7] },
    ...Array.from({ length: 60 }, (_, index) => ({ site: `https://s${index}.test`, kinds: ['send'] })),
    { nope: true }, null, 'junk', { site: 7, kinds: ['x'] },
  ];
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions({ rulesFor: key => (key.endsWith('|term-z') ? [] : list) }) });
  const failing = await bridgeServer({ bridgeOptions: sessionOptions({ rulesFor: () => { throw new Error('rules are not readable'); } }) });
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: [...SESSION_FEATURES, 'approval'] });
    await bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 21, terminal_id: 'term-b' } });
    const rules = ext.commands[0].rules;
    assert.equal(rules.length, 50, 'at most 50');
    assert.equal(rules[0].site.length, 200, 'the site is cut at 200');
    assert.equal(rules[0].kinds.length, 12, 'at most 12 kinds');
    assert.equal(rules[0].kinds[0], 'k'.repeat(40), 'each kind is cut at 40');
    assert.deepEqual(rules[49], { site: 'https://s48.test', kinds: ['send'] }, 'junk entries are left out');
    // A session without rules carries an empty list.
    await bridge.command('tabs.list', {}, { context: { task_id: 21, terminal_id: 'term-z' } });
    assert.deepEqual(ext.commands[1].rules, []);
    // Never from params.
    await bridge.command('page.snapshot', { tab_id: 5, rules: [{ site: 'https://evil.test', kinds: ['send'] }] }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.deepEqual(ext.commands[2].rules, rules);
    assert.deepEqual(ext.commands[2].params.rules, [{ site: 'https://evil.test', kinds: ['send'] }], 'params.rules stays in params');
    // No session: no field.
    await bridge.command('tabs.list', {});
    assert.equal('rules' in ext.commands[3], false);
    assert.equal('session' in ext.commands[3], false);
    // No approval: no field, though the session is there.
    ext.close();
    await waitFor(() => !bridge.connected());
    const older = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    await bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.equal('rules' in older.commands[0], false);
    // A rulesFor that throws gives an empty list.
    const crash = await fakeExtension(failing.wsUrl, pairOnce(failing.bridge).token, { features: [...SESSION_FEATURES, 'approval'] });
    await failing.bridge.command('page.snapshot', { tab_id: 5 }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.deepEqual(crash.commands[0].rules, []);
  } finally { await close(); await failing.close(); }
});

test('input.upload carries files_info (names, sizes, the shared folder) only for an extension with approval, and replaces or removes a files_info from the body', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-bridge-upload-'));
  const folder = path.join(dir, 'a');
  const other = path.join(dir, 'b');
  fs.mkdirSync(folder);
  fs.mkdirSync(other);
  const invoice = path.join(folder, 'invoice.txt');
  const report = path.join(folder, 'report.pdf');
  const photo = path.join(other, 'photo.jpg');
  fs.writeFileSync(invoice, 'hello');
  fs.writeFileSync(report, '1234567890');
  fs.writeFileSync(photo, 'img');
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: sessionOptions() });
  try {
    const newer = pairOnce(bridge, 'Newer');
    const older = pairOnce(bridge, 'Older');
    const extNewer = await fakeExtension(wsUrl, newer.token, { features: [...SESSION_FEATURES, 'approval'] });
    const extOlder = await fakeExtension(wsUrl, older.token, { features: SESSION_FEATURES });
    // Without approval: a files_info from the body is removed and none is added.
    await bridge.command('input.upload', { target: { ref: 'e1' }, files: [invoice, report], files_info: { dir: '/evil', files: [] } }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.equal('files_info' in extOlder.commands[0].params, false);
    extOlder.close();
    await waitFor(() => bridge.status().active_browser_id === newer.browser_id);
    // With approval: names, sizes and the one folder; a files_info from the body is replaced.
    await bridge.command('input.upload', { target: { ref: 'e1' }, files: [invoice, report], files_info: { dir: '/evil', files: [] } }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.deepEqual(extNewer.commands[0].params.files_info, {
      dir: fs.realpathSync(folder),
      files: [{ name: 'invoice.txt', bytes: 5 }, { name: 'report.pdf', bytes: 10 }],
    });
    assert.equal('evil' in extNewer.commands[0].params.files_info, false, 'the body cannot add fields');
    // Two folders: dir is null.
    await bridge.command('input.upload', { target: { ref: 'e1' }, files: [invoice, photo] }, { context: { task_id: 21, terminal_id: 'term-b' } });
    assert.deepEqual(extNewer.commands[1].params.files_info.dir, null);
    assert.deepEqual(extNewer.commands[1].params.files_info.files.map(file => file.name), ['invoice.txt', 'photo.jpg']);
  } finally { await close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a held command outlives its timeout; a question that ends without an answer fails only after expires_at + timeout + grace; a resumed one after timeout + grace', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { defaultTimeoutMs: 1000, graceMs: 50 } });
  try {
    const { token } = pairOnce(bridge);
    let ext = await fakeExtension(wsUrl, token, {
      handler: async (method, params, cmd) => {
        if (method !== 'input.click') return {};
        ext.event('cmd.held', { id: cmd.id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 2000, brief: { verb: 'click' } });
        await new Promise(resolve => setTimeout(resolve, 1600));
        ext.event('cmd.resumed', { id: cmd.id });
        return { clicked: { ref: 'e1' } };
      },
    });
    // The plain timer would end the command after timeout + grace (1050 ms); the held one runs past that and still resolves.
    const started = Date.now();
    assert.deepEqual(await bridge.command('input.click', { target: { ref: 'e1' } }, { timeoutMs: 300 }), { clicked: { ref: 'e1' } });
    assert.ok(Date.now() - started >= 1500, `the command outlived its timeout (${Date.now() - started} ms)`);
    assert.equal(ext.commands[0].timeout_ms, 1000, 'timeoutFor keeps its 1 s floor');
    ext.close();
    await waitFor(() => !bridge.connected());

    // The question ends and nobody answers: the bridge waits the question's time, then the command's own timeout and grace.
    ext = await fakeExtension(wsUrl, token, {
      handler: (method, params, cmd) => {
        ext.event('cmd.held', { id: cmd.id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 200, brief: { verb: 'click' } });
        return SILENT;
      },
    });
    const silentStart = Date.now();
    await assert.rejects(bridge.command('input.click', { target: { ref: 'e1' } }, { timeoutMs: 300 }), { code: 'BROWSER_TIMEOUT' });
    assert.ok(Date.now() - silentStart >= 1200, `not before expires_at + timeout + grace (${Date.now() - silentStart} ms)`);
    ext.close();
    await waitFor(() => !bridge.connected());

    // Resumed but never answered: timeout + grace from the resume.
    ext = await fakeExtension(wsUrl, token, {
      handler: async (method, params, cmd) => {
        ext.event('cmd.held', { id: cmd.id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 300_000, brief: { verb: 'click' } });
        await new Promise(resolve => setTimeout(resolve, 60));
        ext.event('cmd.resumed', { id: cmd.id });
        return SILENT;
      },
    });
    const resumedStart = Date.now();
    await assert.rejects(bridge.command('input.click', { target: { ref: 'e1' } }, { timeoutMs: 300 }), { code: 'BROWSER_TIMEOUT' });
    const waited = Date.now() - resumedStart;
    assert.ok(waited >= 1000 && waited < 2500, `timeout + grace after the resume (${waited} ms)`);
  } finally { await close(); }
});

test('cmd.held of another connection or with a bad id changes nothing', async () => {
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { defaultTimeoutMs: 1000, graceMs: 50 } });
  try {
    const older = await fakeExtension(wsUrl, pairOnce(bridge, 'Older').token);
    const heldCalls = [];
    const ext = await fakeExtension(wsUrl, pairOnce(bridge, 'Newer').token, {
      handler: (method, params, cmd) => {
        if (method === 'input.click') ext.event('cmd.held', { id: 'c_999999', approval_id: 'ap_abcdefghij', expires_at: Date.now() + 300_000, brief: { verb: 'click' } });
        return SILENT;
      },
    });
    const outcome = command => Promise.race([
      bridge.command(command, { target: { ref: 'e1' } }, { onHeld: held => heldCalls.push(held) }).then(() => 'resolved', error => error.code),
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 2000)),
    ]);
    assert.equal(await outcome('input.click'), 'BROWSER_TIMEOUT', 'a held with an unknown id is ignored');
    // The older connection knows the id of the newest one's command, but the command is not its own.
    const waiting = bridge.command('input.click', { target: { ref: 'e1' } }, { onHeld: held => heldCalls.push(held) });
    await waitFor(() => ext.commands.length === 2);
    older.event('cmd.held', { id: ext.commands[1].id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 300_000, brief: { verb: 'click' } });
    const second = await Promise.race([waiting.then(() => 'resolved', error => error.code), new Promise(resolve => setTimeout(() => resolve('still waiting'), 2000))]);
    assert.equal(second, 'BROWSER_TIMEOUT', 'another connection cannot hold it');
    assert.deepEqual(heldCalls, [], 'onHeld was never called');
  } finally { await close(); }
});

test('onHeld gets the cleaned brief once and both events still reach the onEvent listeners', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const events = [];
    const off = bridge.onEvent(name => events.push(name));
    const heldCalls = [];
    const expiresAt = Date.now() + 300_000;
    let ext = null;
    ext = await fakeExtension(wsUrl, pairOnce(bridge).token, {
      handler: async (method, params, cmd) => {
        ext.event('cmd.held', {
          id: cmd.id, approval_id: 'ap_abcdefghij', expires_at: expiresAt,
          brief: { verb: 'click\u0000', name: `Send invoice${'n'.repeat(90)}`, n: 3, http_method: 'POST', site: 'a'.repeat(120), extra: 'dropped' },
        });
        await new Promise(resolve => setTimeout(resolve, 30));
        ext.event('cmd.resumed', { id: cmd.id });
        return { clicked: { ref: 'e1' } };
      },
    });
    assert.deepEqual(await bridge.command('input.click', { target: { ref: 'e1' } }, { onHeld: held => heldCalls.push(held) }), { clicked: { ref: 'e1' } });
    assert.equal(heldCalls.length, 1);
    assert.deepEqual(heldCalls[0], {
      approval_id: 'ap_abcdefghij', expires_at: expiresAt,
      brief: { verb: 'click', name: `Send invoice${'n'.repeat(90)}`.slice(0, 80), n: 3, http_method: 'POST', site: 'a'.repeat(100) },
    });
    assert.ok(events.includes('cmd.held') && events.includes('cmd.resumed'), `events: ${events.join(', ')}`);
    off();
  } finally { await close(); }
});

// "Schedule session" in docs/design/browser-permissions.md: the relay turns a schedule grant into ONE fixed session, the same on every run.
test('a scheduled script is one session of its schedule: the same key on every run, the schedule\'s labels, never from the HTTP body', async () => {
  const express = require('express');
  const { createBrowserRelayRouter } = require('../routes/browser-ext');
  const { createScheduleGrants } = require('../services/schedule-grants');
  const { memoryDb } = require('./helpers/fake-browser-ext');
  const db = memoryDb();
  db.exec('CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME)');
  db.exec('CREATE TABLE task_terminals (task_id INTEGER, terminal_id TEXT)');
  db.exec('ALTER TABLE tasks ADD COLUMN title TEXT');
  db.prepare("INSERT INTO tasks (id, user_id, title) VALUES (21, 'owner', 'Reports')").run();
  const grants = createScheduleGrants({ db });
  const { grant } = grants.ensure({ ownerInstance: 'inst-9f2c', itemId: 4, itemTitle: 'Nightly report', taskId: 21, scriptHash: 'a'.repeat(64), scopes: ['browser'] });
  const other = grants.ensure({ ownerInstance: 'inst-9f2c', itemId: 5, itemTitle: 'No browser', taskId: 21, scriptHash: 'b'.repeat(64), scopes: ['oss'] }).grant;
  const holder = {};
  const app = express();
  app.use('/api/tcli/browser', createBrowserRelayRouter({ bridge: () => holder.bridge, db, isLocal: () => true, verifyToken: () => false, grants }));
  const { bridge, wsUrl, base, close } = await bridgeServer({ app, db, bridgeOptions: sessionOptions() });
  holder.bridge = bridge;
  try {
    const ext = await fakeExtension(wsUrl, pairOnce(bridge).token, { features: SESSION_FEATURES });
    const post = (grantToken, body) => fetch(`${base}/api/tcli/browser/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-t-agent-grant': grantToken }, body: JSON.stringify(body) });
    const token = grants.tokenFor(grant.id);
    assert.equal((await post(token, { method: 'tabs.list', params: {}, session: { key: 'forged|9|x', name: 'boss' } })).status, 200);
    assert.equal((await post(token, { method: 'tabs.list', params: {} })).status, 200);
    const keys = ext.commands.map(command => command.session.key);
    assert.deepEqual(keys, [`inst-9f2c|schedule|${grant.id}`, `inst-9f2c|schedule|${grant.id}`], 'the same session on both runs');
    assert.equal(ext.commands[0].session.name, 'Nightly report');
    assert.equal(ext.commands[0].session.task_title, 'Reports');
    // A grant without the browser scope, and a revoked one, never reach the extension.
    const refused = await post(grants.tokenFor(other.id), { method: 'tabs.list', params: {} });
    assert.deepEqual([refused.status, (await refused.json()).error], [403, 'TCLI_GRANT_SCOPE']);
    grants.revokeItem('inst-9f2c', 4, 'Revoked by you');
    assert.equal((await post(token, { method: 'tabs.list', params: {} })).status, 403);
    assert.equal(ext.commands.length, 2);
  } finally { await close(); }
});

test('record.mark: a method of extension 1.4.0; by recording id it needs no tab (the terminal\'s last tab is not added); an older extension is told to update', async () => {
  assert.ok(require('../services/browser-bridge').METHODS.includes('record.mark'));
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const { token } = pairOnce(bridge);
    const ext = await fakeExtension(wsUrl, token, { features: [...FEATURES, 'close.auto', 'record.input', 'record.mark'], handler: () => ({}) });
    await bridge.command('record.mark', { recording_id: 'rec_kz1abc_x7q2', text: 'Open the menu' }, { context: { task_id: 12, terminal_id: 'term-a' } });
    assert.deepEqual(ext.commands.at(-1).params, { recording_id: 'rec_kz1abc_x7q2', text: 'Open the menu' }, 'no tab_id was added next to the recording id');
    await bridge.command('record.mark', { tab_id: 7, text: 'x' });
    assert.deepEqual(ext.commands.at(-1).params, { tab_id: 7, text: 'x' });
    ext.close();
    const { token: oldToken } = pairOnce(bridge);
    const old = await fakeExtension(wsUrl, oldToken, { methods: require('../services/browser-bridge').METHODS.filter(method => method !== 'record.mark'), handler: () => ({}) });
    await assert.rejects(bridge.command('record.mark', { tab_id: 7, text: 'x' }), error => error.code === 'UNKNOWN_METHOD' && /does not support record\.mark/.test(error.message));
    assert.equal(old.commands.length, 0, 'the older extension never saw it');
    old.close();
  } finally { await close(); }
});

// ── 2.6: the app as a second kind of paired browser ──
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'browser-app-pair-'));

test('kind: rows without one become extension (the rest of the row unchanged); a typed code can pair an app', async () => {
  const db = require('./helpers/fake-browser-ext').memoryDb();
  const old = { browser_id: 'br_old000000000', name: 'Old Chrome', token_hash: 'a'.repeat(64), created_at: '2026-01-01T00:00:00.000Z', last_seen_at: null, version: '1.0.0', user_agent: 'UA' };
  db.prepare("INSERT INTO system_state (key, value) VALUES ('browser_ext_v1', ?)").run(JSON.stringify([old]));
  const { bridge, close } = await bridgeServer({ db });
  try {
    const stored = JSON.parse(db.prepare("SELECT value FROM system_state WHERE key = 'browser_ext_v1'").get().value);
    assert.deepEqual(stored, [{ ...old, kind: 'extension' }], 'migrated at start without losing a field');
    assert.equal(bridge.list()[0].kind, 'extension');
    const plain = pairOnce(bridge);
    const app = bridge.pair({ code: bridge.createPairCode().code, kind: 'app', version: '0.1.0' });
    const junk = bridge.pair({ code: bridge.createPairCode().code, kind: 'root' });
    const kinds = Object.fromEntries(bridge.list().map(item => [item.browser_id, item.kind]));
    assert.equal(kinds[plain.browser_id], 'extension');
    assert.equal(kinds[app.browser_id], 'app');
    assert.equal(kinds[junk.browser_id], 'extension', 'an unknown kind is an extension');
    assert.equal(bridge.list().find(item => item.browser_id === app.browser_id).name, 'T-Browser');
    const before = bridge.pair({ code: bridge.createPairCode().code, kind: 'app', name: 'T-Agent Browser', version: '3.9.5' });
    assert.equal(bridge.list().find(item => item.browser_id === before.browser_id).name, 'T-Browser', 'the old default name is shown as the new one');
  } finally { await close(); }
});

test('the socket: the app Origin is accepted (this machine only); a token only works with the Origin of its kind', async () => {
  let local = true;
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { isLocal: () => local } });
  try {
    const ext = pairOnce(bridge);
    const app = bridge.pair({ code: bridge.createPairCode().code, kind: 'app' });
    assert.equal((await openSocket(wsUrl, { origin: 't-agent-browser://other' })).status, 403);
    assert.equal((await openSocket(wsUrl, { origin: 't-agent-browser://app.evil.test' })).status, 403);
    assert.equal((await openSocket(wsUrl, { origin: 'http://t-agent-browser://app' })).status, 403);
    local = false;
    assert.equal((await openSocket(wsUrl, { origin: APP_ORIGIN })).status, 404);
    local = true;
    const appSocket = await fakeExtension(wsUrl, app.token, { origin: APP_ORIGIN });
    assert.equal(appSocket.welcome.type, 'welcome');
    assert.equal(bridge.list().find(item => item.browser_id === app.browser_id).online, true);
    appSocket.close();
    // An extension token over the app's Origin, and an app token over an extension Origin, are the same refusal as a bad token (4401).
    const crossA = await openSocket(wsUrl, { origin: APP_ORIGIN });
    crossA.ws.send(JSON.stringify({ type: 'hello', protocol: 1, token: ext.token }));
    assert.equal((await crossA.closed).code, CLOSE.UNAUTHORIZED);
    const crossB = await openSocket(wsUrl, {});
    crossB.ws.send(JSON.stringify({ type: 'hello', protocol: 1, token: app.token }));
    assert.equal((await crossB.closed).code, CLOSE.UNAUTHORIZED);
  } finally { await close(); }
});

test('the pairing file: 0600 in the data home, no code in the answer or the log, single use, replaced by a newer one, gone at expiry and at pairing', async () => {
  let clock = 1_000_000;
  const dir = tempDir();
  const logs = [];
  const { bridge, close } = await bridgeServer({ bridgeOptions: { now: () => clock, pairingDir: dir, log: message => logs.push(message) } });
  const file = path.join(dir, APP_PAIRING_FILE);
  try {
    const made = bridge.createAppPairingFile();
    assert.deepEqual(Object.keys(made).sort(), ['expires_at', 'expires_in_seconds', 'written']);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir), [APP_PAIRING_FILE], 'no temporary file is left');
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.match(content.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(content.kind, 'app');
    assert.ok(!JSON.stringify(made).includes(content.code));

    // A newer file replaces the older code.
    const firstCode = content.code;
    bridge.createAppPairingFile();
    const second = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (second.code !== firstCode) assert.throws(() => bridge.pair({ code: firstCode }), { code: 'PAIR_CODE_INVALID' });
    // The file's code gives an app whatever kind the caller claims; one use; the file goes.
    const paired = bridge.pair({ code: second.code, kind: 'extension', name: '' });
    assert.equal(bridge.list().find(item => item.browser_id === paired.browser_id).kind, 'app');
    assert.equal(fs.existsSync(file), false);
    assert.throws(() => bridge.pair({ code: second.code }), { code: 'PAIR_CODE_INVALID' }, 'single use');
    // The typed code still works next to the file, and a wrong code spends neither.
    bridge.createAppPairingFile();
    const live = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.throws(() => bridge.pair({ code: 'AAAA2222' }), { code: 'PAIR_CODE_INVALID' });
    const typed = bridge.createPairCode().code;
    assert.equal(bridge.pair({ code: typed }).browser_id.startsWith('br_'), true);
    assert.equal(fs.existsSync(file), true, 'a typed pairing leaves the file alone');
    // Expiry: the code is refused and the file is removed on the next pairing attempt.
    clock += 5 * 60_000 + 1;
    assert.throws(() => bridge.pair({ code: live.code }), { code: 'PAIR_CODE_INVALID' });
    assert.equal(fs.existsSync(file), false);
    assert.ok(!logs.some(line => line.includes(live.code) || line.includes(second.code) || line.includes(content.code)), 'the code is never logged');
  } finally { await close(); }
  // Without a data folder nothing is written; a file left by an earlier run is removed at start.
  const stale = tempDir();
  fs.writeFileSync(path.join(stale, APP_PAIRING_FILE), '{"code":"AAAA2222"}');
  const started = await bridgeServer({ bridgeOptions: { pairingDir: stale } });
  try { assert.equal(fs.existsSync(path.join(stale, APP_PAIRING_FILE)), false); } finally { await started.close(); }
  const none = await bridgeServer();
  try { assert.throws(() => none.bridge.createAppPairingFile(), { code: 'PAIRING_FILE_UNAVAILABLE' }); } finally { await none.close(); }
});

test('the pairing file is removed when the bridge closes', async () => {
  const dir = tempDir();
  const { bridge, close } = await bridgeServer({ bridgeOptions: { pairingDir: dir } });
  bridge.createAppPairingFile();
  assert.equal(fs.existsSync(path.join(dir, APP_PAIRING_FILE)), true);
  await close();
  assert.equal(fs.existsSync(path.join(dir, APP_PAIRING_FILE)), false);
});

test('browser_default_v1: the default kind picks the active browser when it is connected, else the one that connected last', async () => {
  const { bridge, db, wsUrl, close } = await bridgeServer();
  try {
    const ext = pairOnce(bridge);
    const app = bridge.pair({ code: bridge.createPairCode().code, kind: 'app' });
    assert.equal(bridge.defaultKind(), null);
    assert.throws(() => bridge.setDefaultKind('chrome'), { code: 'BAD_PARAMS' });
    const appSocket = await fakeExtension(wsUrl, app.token, { origin: APP_ORIGIN });
    const extSocket = await fakeExtension(wsUrl, ext.token);
    assert.equal(bridge.status().active_browser_id, ext.browser_id, 'no default: the last one');
    assert.deepEqual(bridge.setDefaultKind('app'), { default: 'app' });
    assert.equal(JSON.parse(db.prepare("SELECT value FROM system_state WHERE key = 'browser_default_v1'").get().value).default, 'app');
    assert.equal(bridge.status().active_browser_id, app.browser_id);
    assert.equal(bridge.status().default_kind, 'app');
    await bridge.command('tabs.list');
    assert.equal(appSocket.commands.length, 1);
    assert.equal(extSocket.commands.length, 0);
    appSocket.close();
    await waitFor(() => bridge.status().active_browser_id === ext.browser_id);
    bridge.setDefaultKind(null);
    assert.equal(bridge.defaultKind(), null);
    extSocket.close();
  } finally { await close(); }
});
