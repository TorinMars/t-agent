// The shared page state (services/page-state.js, services/page-state-merge.js, routes/page-state.js, public/js/page-state.js;
// docs/design/shared-page-state.md): the merge rules, the identity mapping of the page, and services running in this process as real HTTP servers
// joined by service links (the page routes, /v1/info and /v1/page-state of each, sealed with the settings sync's link keys): the recent sessions and
// a remembered key the same on both, a rename and a delete travelling, a chain reaching the third engine, an older peer skipped, nothing looping.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// db/index.js (required by the services below) refuses to run a test on the real ~/.tagent: a temporary data folder first.
process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-page-state-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');

const merge = require('../services/page-state-merge');
const { createPageState, CAPABILITY } = require('../services/page-state');
const { createPageStateRouter, createEnginePageStateRouter } = require('../routes/page-state');
const { createSettingsSync } = require('../services/settings-sync');
const pageSide = require('../public/js/page-state.js');
const { createActivityStream } = require('../lib/terminal-activity-stream');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const ZH = '\u6700\u8fd1\u4efb\u52a1'; // a session name in Chinese travels as it is
const T = '11111111-1111-4111-8111-111111111111';
const K = '22222222-2222-4222-8222-222222222222';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 8000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await settle(40);
  }
}
const DAY = 24 * 60 * 60 * 1000;
const entry = (instance, task, terminal, extra = {}) => ({ instance, task: String(task), terminal, title: '', agent: null, used: 1, gone: false, at: 1, by: T, ...extra });
const stateOf = (...entries) => ({ recent: Object.fromEntries(entries.map(item => [merge.recentId(item), item])), keys: {} });

// ---- Merge rules (pure) ----
test('merge: per entry the later version wins (a tie to the greater instance id); a union of both; the same whichever side merges', () => {
  const a = stateOf(entry(T, 1, 'a', { title: 'old', at: 5, by: T }), entry(T, 2, 'b', { used: 9, at: 3 }));
  const b = stateOf(entry(T, 1, 'a', { title: 'new', at: 6, by: K }), entry(K, 3, 'c', { used: 4, at: 2, by: K }));
  const ab = merge.merge(a, b, 100).state;
  const ba = merge.merge(b, a, 100).state;
  assert.equal(merge.stableJson(ab), merge.stableJson(ba), 'commutative');
  assert.equal(ab.recent[`${T}|1|a`].title, 'new');
  assert.equal(Object.keys(ab.recent).length, 3);
  assert.equal(merge.merge(ab, ab, 100).changed, false, 'merging the result again changes nothing');
  assert.equal(merge.merge(ab, a, 100).changed, false, 'an older side brings nothing');
  // The same time: the greater instance id.
  const tie = merge.merge(stateOf(entry(T, 1, 'a', { title: 'by T', at: 7, by: T })), stateOf(entry(T, 1, 'a', { title: 'by K', at: 7, by: K })), 100).state;
  assert.equal(tie.recent[`${T}|1|a`].title, 'by K');
});

test('merge: a delete is a tombstone that travels and beats the older entry; showing the session again later brings it back; old tombstones go', () => {
  const live = stateOf(entry(T, 1, 'a', { title: 'x', at: 5 }));
  const gone = stateOf(entry(T, 1, 'a', { gone: true, at: 6, used: 0 }));
  const after = merge.merge(live, gone, 100).state;
  assert.equal(after.recent[`${T}|1|a`].gone, true);
  assert.deepEqual(merge.pageView(after).recent, [], 'the page does not see it');
  const back = merge.merge(after, stateOf(entry(T, 1, 'a', { title: 'x', at: 9, used: 50 })), 100).state;
  assert.equal(back.recent[`${T}|1|a`].gone, false);
  const old = merge.trim(stateOf(entry(T, 1, 'a', { gone: true, at: 10 })), 10 + merge.GONE_KEEP_MS + 1);
  assert.deepEqual(old.recent, {}, 'a tombstone older than GONE_KEEP_MS is dropped');
});

test('merge: the live entries are cut to RECENT_KEEP by the time they were used, the same on both sides', () => {
  const many = Array.from({ length: merge.RECENT_KEEP + 6 }, (_, index) => entry(index % 2 ? T : K, index + 1, 't', { used: 1000 + index, at: index + 1 }));
  const one = stateOf(...many.filter((_, index) => index % 2));
  const two = stateOf(...many.filter((_, index) => !(index % 2)));
  const merged = merge.merge(one, two, 100).state;
  assert.equal(Object.keys(merged.recent).length, merge.RECENT_KEEP);
  assert.deepEqual(merge.pageView(merged).recent.map(item => item.used), many.map(item => item.used).sort((x, y) => y - x).slice(0, merge.RECENT_KEEP), 'the latest of both sides');
  assert.equal(merge.stableJson(merged), merge.stableJson(merge.merge(two, one, 100).state));
});

// An engine of before 2026-12-23 keeps 24 live entries (RECENT_KEEP then): what it sends back is the newest part of what it got.
test('merge: an older engine that keeps fewer entries takes nothing away, and neither side changes on a second exchange', () => {
  const many = Array.from({ length: 40 }, (_, index) => entry(T, index + 1, 't', { used: 1000 + index, at: index + 1 }));
  const mine = stateOf(...many);
  const older = state => stateOf(...Object.values(state.recent).sort((x, y) => y.used - x.used).slice(0, 24));
  const after = merge.merge(mine, older(mine), 100);
  assert.equal(after.changed, false, 'the new side keeps all 40');
  assert.equal(Object.keys(after.state.recent).length, 40);
  // A session the older engine shows arrives, and its own cut still leaves the others here.
  const theirs = older(merge.merge(older(mine), stateOf(entry(K, 99, 't', { used: 5000, at: 500 })), 100).state);
  const next = merge.merge(after.state, theirs, 100);
  assert.equal(Object.keys(next.state.recent).length, 41);
  assert.equal(merge.merge(next.state, theirs, 100).changed, false);
});

test('merge: keys are last writer wins, a cleared key is a tombstone, the recency of saved commands is merged per command', () => {
  const at = (value, time, by = T) => ({ value, at: time, by });
  const a = { recent: {}, keys: { 'h5-task-list-tab': at('recent', 5), 'ta-saved-commands-used': at({ claude: { '/compact': 10, '/clear': 50 } }, 5) } };
  const b = { recent: {}, keys: { 'h5-task-list-tab': at(null, 6, K), 'ta-saved-commands-used': at({ claude: { '/compact': 40 }, codex: { '/status': 7 } }, 6, K) } };
  const merged = merge.merge(a, b, 100).state;
  assert.deepEqual(merge.pageView(merged).keys, { 'h5-task-list-tab': null, 'ta-saved-commands-used': { claude: { '/clear': 50, '/compact': 40 }, codex: { '/status': 7 } } });
  assert.equal(merge.stableJson(merged), merge.stableJson(merge.merge(b, a, 100).state));
  assert.equal(merge.merge(merged, b, 100).changed, false);
});

test('a page change: stamped with one version, an import has version time 0 and gives way to a value set since; malformed bodies are refused', () => {
  const change = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'c1', title: ZH, agent: 'claude', used: 70 }], keys: { 'h5-columns': '{"on":true}' }, import: { keys: { 'h5-task-list-tab': 'recent', 'h5-columns': 'old' } } }, { at: 50, by: T });
  assert.equal(change.recent[`${T}|3|c1`].title, ZH);
  const kinds = merge.changeState({ recent: ['claude', 'codex', 'opencode', 'gemini'].map((agent, index) => ({ instance: T, task: 3, terminal: `k${index}`, agent, used: 70 })) }, { at: 50, by: T });
  assert.deepEqual(Object.values(kinds.recent).map(item => item.agent), ['claude', null, null, null], 'an unknown agent has none: Codex and OpenCode are unknown now (an older engine may still send them)');
  assert.equal(change.keys['h5-columns'].value, '{"on":true}', 'the change beats the import of the same key');
  assert.equal(change.keys['h5-task-list-tab'].at, 0);
  const stored = { recent: {}, keys: { 'h5-task-list-tab': { value: 'tasks', at: 3, by: K } } };
  assert.equal(merge.pageView(merge.merge(stored, change, 100).state).keys['h5-task-list-tab'], 'tasks', 'what a device set wins over an old browser value');
  for (const bad of [null, [], { recent: 'x' }, { recent: [{ instance: 'bad id!', task: 1, terminal: 'a' }] }, { recent: [{ instance: T, task: 0, terminal: 'a' }] },
    { keys: { 'Bad Key': 1 } }, { keys: { ok: 'x'.repeat(merge.VALUE_MAX + 1) } }]) {
    assert.throws(() => merge.changeState(bad, { at: 1, by: T }), /INVALID_PAGE_STATE/, JSON.stringify(bad).slice(0, 60));
  }
});

// ---- The page's identity mapping (public/js/page-state.js) ----
test('identity: each page names an engine by its own source key; the shared entry is the same', () => {
  // The page of T01 lists K01 as remote:3; the page of K01 lists T01 as remote:9.
  const onT = [{ key: 'local', instanceId: T }, { key: 'remote:3', instanceId: K }];
  const onK = [{ key: 'local', instanceId: K }, { key: 'remote:9', instanceId: T }];
  const shared = pageSide.toShared({ sourceKey: 'remote:3', taskId: '5', terminalId: 'k1', title: 'Build', agent: 'claude', lastUsed: 900 }, onT);
  assert.deepEqual(shared, { instance: K, task: '5', terminal: 'k1', title: 'Build', agent: 'claude', used: 900 });
  assert.deepEqual(pageSide.toPage(shared, onK), { sourceKey: 'local', taskId: '5', terminalId: 'k1', title: 'Build', agent: 'claude', lastUsed: 900 });
  const list = [shared, { instance: T, task: '1', terminal: 'a', used: 800 }, { instance: 'someone-else', task: '1', terminal: 'a', used: 700 }];
  assert.deepEqual(pageSide.recentForPage(list, onT).map(row => row.sourceKey), ['remote:3', 'local'], 'an engine this page does not list is left out');
  assert.deepEqual(pageSide.recentForPage(list, onK).map(row => row.sourceKey), ['local', 'remote:9']);
  // A device without an instance id (an older Engine) is `~<key>`: kept in this browser only, mapped back to the same source.
  const older = [{ key: 'local', instanceId: T }, { key: 'remote:4', instanceId: null }];
  const kept = pageSide.toShared({ sourceKey: 'remote:4', taskId: 2, terminalId: 'x', title: '' }, older, 1234);
  assert.equal(kept.instance, '~remote:4');
  assert.equal(kept.used, 1234, 'an entry without a time gets now');
  assert.equal(pageSide.toPage(kept, older).sourceKey, 'remote:4');
  // Two entries of one session (one from before its instance id was known): one row, the newer.
  assert.equal(pageSide.recentForPage([{ ...kept, instance: '~remote:4', used: 5 }, { instance: K, task: '2', terminal: 'x', used: 3 }], [{ key: 'remote:4', instanceId: K }]).length, 1);
});

test('identity: the collapsed T-Attention parents and the engine of a new task travel by instance id', () => {
  const { CODECS } = pageSide;
  const onT = [{ key: 'local', instanceId: T }, { key: 'remote:3', instanceId: K }];
  const onK = [{ key: 'local', instanceId: K }, { key: 'remote:9', instanceId: T }];
  const collapsed = CODECS['h5-attention-collapsed'];
  const shared = collapsed.encode(JSON.stringify([12, 'remote:3:40']), onT, ['other-engine:7']);
  assert.deepEqual(shared.sort(), [`${K}:40`, `${T}:12`, 'other-engine:7'].sort(), 'an id of an engine this page does not know is kept');
  assert.deepEqual(JSON.parse(collapsed.decode(shared, onK)).sort(), [40, 'remote:9:12'].sort());
  const engine = CODECS['h5-attention-add-on'];
  assert.equal(engine.encode('remote:3', onT), K);
  assert.equal(engine.decode(K, onK), 'local');
  assert.equal(engine.decode('unknown', onK), null);
});

test('list choices: the opened tasks are merged per task, so two devices that change different tasks at once keep both', () => {
  const KEY = 'h5-tasks-expanded';
  const at = (value, time, by = T) => ({ value, at: time, by });
  const now = 100 * DAY;
  // A opened task 1 (and closed 2) while B, from the same older state, opened task 3 and closed 1 earlier.
  const a = { recent: {}, keys: { [KEY]: at({ [T]: { 1: now - 10, 2: -(now - 20) } }, now - 10) } };
  const b = { recent: {}, keys: { [KEY]: at({ [T]: { 1: -(now - 50), 3: now - 5 } }, now - 5, K) } };
  const merged = merge.merge(a, b, now).state;
  assert.deepEqual(merge.pageView(merged).keys[KEY], { [T]: { 1: now - 10, 2: -(now - 20), 3: now - 5 } }, 'the later version of each task');
  assert.equal(merge.stableJson(merged), merge.stableJson(merge.merge(b, a, now).state), 'in either order');
  assert.equal(merge.merge(merged, b, now).changed, false, 'merging again changes nothing');
  // A close older than 30 days is forgotten; an open stays.
  const old = merge.merge({ recent: {}, keys: {} }, { recent: {}, keys: { [KEY]: at({ [T]: { 1: -1000, 2: 1000 } }, 1000) } }, now).state;
  assert.deepEqual(merge.pageView(old).keys[KEY], { [T]: { 2: 1000 } });
  // Over the size limit the oldest versions go first, closes before opens.
  const side = from => { const out = {}; for (let i = 0; i < 600; i += 1) out[`t${from}${i}`] = i % 2 ? now - 1000 - i : -(now - 1000 - i); return out; };
  const cut = merge.merge({ recent: {}, keys: { [KEY]: at({ [T]: side('a') }, 5) } }, { recent: {}, keys: { [KEY]: at({ [T]: side('b') }, 6, K) } }, now).state.keys[KEY].value;
  assert.ok(JSON.stringify(cut).length <= merge.VALUE_MAX && Object.keys(cut[T]).length < 1200, 'cut to the limit');
  assert.ok(Object.values(cut[T]).some(value => value > 0), 'opens stay');
});

test('identity: the opened task lists travel by instance id and only a changed task gets a new version', () => {
  const codec = pageSide.CODECS['h5-tasks-expanded'];
  const onT = [{ key: 'local', instanceId: T }, { key: 'remote:3', instanceId: K }];
  const onK = [{ key: 'local', instanceId: K }, { key: 'remote:9', instanceId: T }];
  const first = codec.encode(JSON.stringify(['local|12', 'remote:3|40']), onT, { other: { 7: 5 } }, 1000);
  assert.deepEqual(first, { other: { 7: 5 }, [T]: { 12: 1000 }, [K]: { 40: 1000 } }, 'an engine this page does not list is kept');
  assert.deepEqual(JSON.parse(codec.decode(first, onK)).sort(), ['local|40', 'remote:9|12']);
  // Closing 12 and opening 41: 40 keeps its version, 12 is closed later than it was opened, 41 is new.
  const second = codec.encode(JSON.stringify(['remote:3|40', 'remote:3|41']), onT, first, 2000);
  assert.deepEqual(second, { other: { 7: 5 }, [T]: { 12: -2000 }, [K]: { 40: 1000, 41: 2000 } });
  assert.deepEqual(JSON.parse(codec.decode(second, onT)), ['remote:3|40', 'remote:3|41']);
  // Opened again: later than the close.
  assert.equal(codec.encode(JSON.stringify(['local|12']), onT, second, 1500)[T][12], 2001, 'later than the close even when the clock is behind');
  // A device without an instance id is not in the state.
  assert.deepEqual(codec.encode(JSON.stringify(['remote:4|1']), [{ key: 'remote:4', instanceId: null }, { key: 'local', instanceId: T }], undefined, 1), {});
});

// ---- Services in this process, joined by links ----
const pass = (req, res, next) => next();
function database(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-page-state-'));
  const db = new Database(path.join(dir, 'db.sqlite'));
  db.exec(SCHEMA);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

async function makeNetwork(t, names, { links: pairs = [], capabilities = {}, denied = {}, debounceMs = 30 } = {}) {
  const sides = {};
  for (const name of names) {
    const db = database(t);
    const instanceId = crypto.randomUUID();
    const side = { name, db, instanceId, peers: [], issued: new Map(), linkByToken: new Map(), requests: [], logs: [], capabilities: capabilities[name] || [CAPABILITY] };
    const listeners = new Set();
    side.links = { peers: () => side.peers, onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); }, emit: id => { for (const listener of listeners) listener(id); }, noteUnauthorized() {} };
    side.settingsSync = createSettingsSync({
      db, sessionSecret: `${name}-secret-${name}-secret`, serviceLinks: side.links, registry: [], owner: () => 'me',
      identity: () => ({ instance_id: instanceId, name }),
      issuedTokenHash: peer => { const token = side.issued.get(peer.id); return token ? sha(token) : null; },
      request: null, log: { warn() {}, info() {} }, intervalMs: 0,
    });
    side.service = createPageState({
      db, serviceLinks: side.links, owner: () => 'me', identity: () => ({ instance_id: instanceId, name }),
      linkKeys: { publicKey: () => side.settingsSync.publicKey(), linkKey: (peer, key) => side.settingsSync.linkKey(peer, key) },
      visibility: () => ({ isDenied: (taskId, linkId) => (denied[name] || []).some(rule => rule.task === taskId && side.peers.some(peer => peer.id === linkId && peer.name === rule.from)) }),
      log: { warn: message => side.logs.push(message), info() {} }, intervalMs: 0, debounceMs,
      request: async (baseUrl, route, token, opts = {}) => {
        const peer = side.peers.find(candidate => candidate.baseUrl === baseUrl);
        if (!peer || !peer.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
        side.requests.push(`${opts.method || 'GET'} ${route.split('?')[0]}`);
        const response = await fetch(baseUrl + route, {
          method: opts.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs || 15000),
        });
        const text = await response.text();
        const body = text ? JSON.parse(text) : null;
        if (!response.ok) throw Object.assign(new Error(body && /^[A-Z0-9_]+$/.test(body.error || '') ? body.error : `REMOTE_HTTP_${response.status}`), { statusCode: response.status });
        return body;
      },
    });
    const app = express();
    app.use(express.json());
    // The page's activity stream, wired as routes/tasks.js wires it: `?state=1` carries `event: page-state`.
    const activity = createActivityStream({ activity: () => ({}), subagents: () => ({}), heartbeatMs: 60000 });
    app.get('/api/tasks/terminal-activity/stream', (req, res) => activity.serve(req, res, () => [], { attach: req.query.state === '1' ? send => side.service.follow('me', text => send('page-state', text)) : null }));
    app.use('/api/page-state', createPageStateRouter({ service: () => side.service, requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, clientOrigin: pass }));
    const engineAuth = () => (req, res, next) => {
      const token = (req.get('Authorization') || '').replace(/^Bearer /, '');
      if (token === 'not-a-link') { req.engineAuth = { tokenId: token, role: 'admin' }; return next(); }
      if (!side.linkByToken.has(token)) return res.status(401).json({ error: 'UNAUTHORIZED' });
      req.engineAuth = { tokenId: token, role: 'admin' };
      next();
    };
    app.get('/v1/info', engineAuth(), (req, res) => res.json({ engine_id: instanceId, name, capabilities: side.capabilities }));
    app.use('/v1/page-state', createEnginePageStateRouter({ service: () => side.service, serviceLinks: () => ({ linkForToken: token => side.linkByToken.get(token) || null }), requireEngineAuth: engineAuth, enabled: () => !side.off }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { side.service.stop(); server.closeAllConnections(); server.close(resolve); }));
    side.base = `http://127.0.0.1:${server.address().port}`;
    side.page = async (method, body) => {
      const response = await fetch(`${side.base}/api/page-state`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    side.view = async () => { const { body } = await side.page('GET'); return { recent: body.recent, keys: body.keys }; };
    // A page's stream: the `page-state` events it got, each with the time it came.
    side.stream = async (query = '?state=1') => {
      const ctrl = new AbortController();
      const response = await fetch(`${side.base}/api/tasks/terminal-activity/stream${query}`, { signal: ctrl.signal });
      const got = { events: [], close: () => ctrl.abort() };
      t.after(() => ctrl.abort());
      (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for await (const chunk of response.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let cut;
            while ((cut = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, cut);
              buffer = buffer.slice(cut + 2);
              const event = (/^event: (.*)$/m.exec(block) || [])[1];
              const data = (/^data: (.*)$/m.exec(block) || [])[1];
              if (event === 'page-state') got.events.push({ at: Date.now(), answer: JSON.parse(data) });
            }
          }
        } catch { /* closed */ }
      })();
      await settle(30);
      return got;
    };
    sides[name] = side;
  }
  let serial = 0;
  for (const [x, y] of pairs) {
    serial += 1;
    const linkId = `link-${serial}-${x}-${y}`;
    const tokenXY = `tae_${crypto.randomBytes(32).toString('base64url')}`; // x calls y with it (y issued it)
    const tokenYX = `tae_${crypto.randomBytes(32).toString('base64url')}`;
    const X = sides[x];
    const Y = sides[y];
    X.peers.push({ id: linkId, name: y, online: true, remoteServerId: serial, instanceId: Y.instanceId, baseUrl: Y.base, token: tokenXY });
    Y.peers.push({ id: linkId, name: x, online: true, remoteServerId: serial, instanceId: X.instanceId, baseUrl: X.base, token: tokenYX });
    X.issued.set(linkId, tokenYX);
    Y.issued.set(linkId, tokenXY);
    Y.linkByToken.set(tokenXY, { id: linkId, revoked: false, peer_instance_id: X.instanceId });
    X.linkByToken.set(tokenYX, { id: linkId, revoked: false, peer_instance_id: Y.instanceId });
  }
  return sides;
}
const note = (side, instance, task, terminal, extra = {}) => side.page('PUT', { recent: [{ instance, task, terminal, title: '', agent: null, used: Date.now(), ...extra }] });

test('two linked engines: the Recent list and a remembered key are the same on both; a rename and a delete travel; changes on both sides meet', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  // The page of A shows a session of A and one of B; the page of B one of its own.
  await note(A, A.instanceId, 1, 'default', { title: 'Terminal 1', used: 1000 });
  await note(A, B.instanceId, 5, 'k1', { title: ZH, agent: 'claude', used: 2000 });
  await note(B, B.instanceId, 6, 'k2', { title: 'Logs', used: 1500 });
  const put = await A.page('PUT', { keys: { 'h5-task-list-tab': 'recent', 'h5-columns': '{"on":true,"ids":["abc123"],"tab":"columns"}' } });
  assert.equal(put.status, 200);
  assert.equal(put.body.keys['h5-task-list-tab'], 'recent', 'the answer is the new state');
  await A.service.syncAll();
  const onA = await A.view();
  assert.deepEqual(await B.view(), onA, 'the same on both');
  assert.deepEqual(onA.recent.map(item => [item.instance === A.instanceId ? 'A' : 'B', item.task, item.terminal, item.title]), [['B', '5', 'k1', ZH], ['B', '6', 'k2', 'Logs'], ['A', '1', 'default', 'Terminal 1']]);
  assert.equal(onA.keys['h5-columns'], '{"on":true,"ids":["abc123"],"tab":"columns"}');

  // A rename on B and a delete on B travel to A.
  await note(B, B.instanceId, 5, 'k1', { title: 'Renamed', agent: 'claude', used: 2000 });
  await B.page('PUT', { recent: [{ instance: A.instanceId, task: '1', terminal: 'default', gone: true }] });
  await B.service.syncAll();
  const after = await A.view();
  assert.deepEqual(after.recent.map(item => [item.task, item.title]), [['5', 'Renamed'], ['6', 'Logs']]);
  assert.deepEqual(after, await B.view());

  // Both sides change before either syncs: both changes survive, in the order they were used.
  await note(A, A.instanceId, 2, 'a2', { used: 3000 });
  await note(B, B.instanceId, 7, 'b7', { used: 3100 });
  await A.page('PUT', { keys: { 'h5-design-outline': '0' } });
  await B.page('PUT', { keys: { 'h5-sidebar-collapsed': '1' } });
  await A.service.syncAll();
  const both = await A.view();
  assert.deepEqual(both, await B.view());
  assert.deepEqual(both.recent.slice(0, 2).map(item => item.terminal), ['b7', 'a2']);
  assert.equal(both.keys['h5-design-outline'], '0');
  assert.equal(both.keys['h5-sidebar-collapsed'], '1');

  // A page change is pushed by itself after the debounce; once both agree nothing loops.
  A.service.start();
  B.service.start();
  await A.page('PUT', { keys: { 'h5-task-list-tab': null } });
  await until(async () => (await B.view()).keys['h5-task-list-tab'] === null, 'the push after a page change');
  await settle(250);
  const before = A.requests.length + B.requests.length;
  await settle(300);
  assert.equal(A.requests.length + B.requests.length, before, 'no round runs by itself once both agree');
  const fromA = A.requests.length;
  await A.service.syncAll();
  assert.deepEqual(A.requests.slice(fromA), ['GET /v1/info', 'GET /v1/page-state'], 'equal digests: nothing is pulled or sent');
  assert.deepEqual(A.logs, []);
});

test('two linked engines: Remove from Recent and Clear list travel (also to a task one side cannot see); Undo puts the entry back', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], denied: { B: [{ task: 9, from: 'A' }] } });
  await note(A, A.instanceId, 1, 'default', { title: 'Shown', used: 1000 });
  await note(A, B.instanceId, 5, 'k1', { used: 2000 });
  await note(B, B.instanceId, 6, 'k2', { used: 1500 });
  await note(B, B.instanceId, 9, 'private', { used: 1200 }); // a task of B that A may not see
  await A.service.syncAll();
  const terminals = view => view.recent.map(item => item.terminal);
  assert.deepEqual(terminals(await A.view()), ['k1', 'k2', 'default']);
  assert.deepEqual(terminals(await B.view()), ['k1', 'k2', 'private', 'default']);
  // Remove from Recent on A: a tombstone, the same on B.
  const removed = (await A.view()).recent.find(item => item.terminal === 'k2');
  await A.page('PUT', { recent: [{ instance: removed.instance, task: removed.task, terminal: removed.terminal, gone: true }] });
  await A.service.syncAll();
  assert.deepEqual(terminals(await B.view()), ['k1', 'private', 'default']);
  // Undo: the same entry with its time.
  await A.page('PUT', { recent: [removed] });
  await A.service.syncAll();
  assert.deepEqual((await B.view()).recent.find(item => item.terminal === 'k2'), removed);
  // Clear list on A, keeping the shown session (the older copies of the other engine: test/recent-remove.test.js).
  const shown = (await A.view()).recent.find(item => item.terminal === 'default');
  const put = await A.page('PUT', { clear: true, recent: [shown] });
  assert.equal(put.status, 200);
  assert.deepEqual(terminals(put.body), ['default']);
  await A.service.syncAll();
  assert.deepEqual(terminals(await B.view()), ['default'], 'cleared on B too, its own entry that A cannot see included');
  // A session shown on B after the clear stays on both.
  await note(B, B.instanceId, 7, 'later', { used: 5000 });
  await B.service.syncAll();
  assert.deepEqual(terminals(await A.view()), ['later', 'default']);
  assert.deepEqual(await A.view(), await B.view());
  const put400 = await A.page('PUT', { clear: 'all' });
  assert.equal(put400.status, 400);
});

test('the page push: a change on one engine reaches an open page of the other in well under 2 s, without a read; bursts are one push; no stream without ?state=1', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], debounceMs: 200 }); // the real debounce of the push between engines
  A.service.start();
  B.service.start();
  await until(async () => A.service.peers()[0].last_sync_at && B.service.peers()[0].last_sync_at, 'the first rounds');
  const onB = await B.stream();
  const onA = await A.stream();
  const plain = await B.stream(''); // a stream without ?state=1 (another reader of the activity) gets no page-state events

  // A page of A chooses the Recent tab and shows a session: the page of B gets the new state pushed, the same answer a read gives.
  const startedAt = Date.now();
  await A.page('PUT', { keys: { 'h5-task-list-tab': 'recent' }, recent: [{ instance: A.instanceId, task: 1, terminal: 'a1', title: 'On A', agent: null, used: 5000 }] });
  const pushed = await until(() => onB.events.find(event => event.answer.keys['h5-task-list-tab'] === 'recent'), 'the push to the page of B', 2000);
  assert.ok(pushed.at - startedAt < 2000, `within 2 s (${pushed.at - startedAt} ms)`);
  const read = (await B.page('GET')).body;
  assert.deepEqual(pushed.answer, read, 'the pushed answer is what a read answers');
  assert.equal(pushed.answer.instance_id, B.instanceId);
  assert.ok(Number.isSafeInteger(pushed.answer.version) && pushed.answer.version > 0, 'it has the version of the state');
  assert.deepEqual(pushed.answer.recent.map(item => item.terminal), ['a1']);
  // The page of A that made the change gets it too (another device of the same engine follows the same way).
  assert.ok(onA.events.some(event => event.answer.keys['h5-task-list-tab'] === 'recent'));
  assert.equal(plain.events.length, 0, 'no page-state on a stream that did not ask for it');

  // A burst of changes on B: one push per page, one round to A, and A's page follows.
  await settle(400);
  const eventsBefore = onB.events.length;
  const requestsBefore = B.requests.length;
  for (let i = 0; i < 5; i += 1) await B.page('PUT', { keys: { 'h5-design-outline': String(i) } });
  await until(() => onA.events.some(event => event.answer.keys['h5-design-outline'] === '4'), 'the burst reached the page of A', 2000);
  await settle(400);
  assert.ok(onB.events.length - eventsBefore <= 5, `at most one push per change (${onB.events.length - eventsBefore})`);
  assert.equal(onB.events.at(-1).answer.keys['h5-design-outline'], '4');
  const round = B.requests.slice(requestsBefore);
  assert.deepEqual(round.slice(0, 3), ['GET /v1/page-state', 'POST /v1/page-state/pull', 'PUT /v1/page-state'], 'the push after a change skips /v1/info, which listed the capability a moment ago');
  assert.ok(round.length <= 6, `no storm of requests: ${round.join(', ')}`);
  // Versions only go up.
  const versions = onB.events.map(event => event.answer.version);
  assert.deepEqual(versions, [...versions].sort((x, y) => x - y));
  assert.deepEqual(new Set(versions).size, versions.length, 'every push is a newer state');

  // A full round (periodic, a link online) still asks /v1/info.
  const fromA = A.requests.length;
  await A.service.syncAll();
  assert.equal(A.requests[fromA], 'GET /v1/info');
  assert.deepEqual(A.logs, []);
  assert.deepEqual(B.logs, []);
});

test('the page push of a large state only says to read it', async t => {
  const { A } = await makeNetwork(t, ['A']);
  const onA = await A.stream();
  const big = 'x'.repeat(15 * 1024);
  for (let part = 0; part < 4; part += 1) { // 300 KB in four requests (the JSON parser takes 100 KB)
    const keys = {};
    for (let i = 0; i < 5; i += 1) keys[`h5-column:big${part}${i}`] = `${big}${i}`;
    assert.equal((await A.page('PUT', { keys })).status, 200);
  }
  await until(() => onA.events.length && onA.events.at(-1).answer.read, 'the push');
  assert.deepEqual(onA.events.at(-1).answer, { read: true });
});

test('a chain A–B–C reaches C and comes back; an older peer without the capability is skipped; a hidden task is not sent', async t => {
  const { A, B, C, D } = await makeNetwork(t, ['A', 'B', 'C', 'D'], { links: [['A', 'B'], ['B', 'C'], ['A', 'D']], capabilities: { D: [] }, denied: { A: [{ task: 9, from: 'B' }] } });
  await note(A, A.instanceId, 1, 'a1', { title: 'On A', used: 100 });
  await note(A, A.instanceId, 9, 'secret', { title: 'Hidden from B', used: 200 });
  await A.page('PUT', { keys: { 'word-translate': '1' } });
  await A.service.syncAll();
  await B.service.syncAll();
  const onC = await C.view();
  assert.deepEqual(onC.recent.map(item => item.terminal), ['a1'], 'C has it through B; the task A hides from B is not sent to B');
  assert.equal(onC.keys['word-translate'], '1');
  assert.deepEqual((await A.view()).recent.map(item => item.terminal), ['secret', 'a1'], 'A keeps its own');
  // C's change goes back through B to A.
  await note(C, C.instanceId, 3, 'c3', { title: 'On C', used: 300 });
  await C.service.syncAll();
  await B.service.syncAll();
  assert.deepEqual((await A.view()).recent.map(item => item.terminal), ['c3', 'secret', 'a1']);
  // D is an older version: only /v1/info was read, nothing was sent, and it is marked unsupported (the page sees it in `peers`).
  assert.deepEqual((await D.view()).recent, []);
  assert.equal(A.service.peerStates()[A.peers.find(peer => peer.name === 'D').id].supported, false);
  assert.deepEqual((await A.page('GET')).body.peers.find(peer => peer.name === 'D'), { name: 'D', online: true, supported: false, last_sync_at: null });
});

test('the engine routes: link tokens only, a bad key or envelope is refused, nothing with the sync off', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  const peer = A.peers[0];
  const call = (route, opts = {}) => fetch(`${B.base}${route}`, { method: opts.method || 'GET', headers: { Authorization: `Bearer ${opts.token || peer.token}`, 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  assert.equal((await call('/v1/page-state', { token: 'not-a-link' })).status, 403);
  const described = await (await call(`/v1/page-state?public_key=${A.settingsSync.publicKey()}`)).json();
  assert.equal(described.instance_id, B.instanceId);
  assert.match(described.digest, /^[0-9a-f]{32}$/);
  assert.equal((await call('/v1/page-state/pull', { method: 'POST', body: { instance_id: A.instanceId, public_key: 'short' } })).status, 400);
  assert.equal((await call('/v1/page-state/pull', { method: 'POST', body: { instance_id: crypto.randomUUID(), public_key: A.settingsSync.publicKey() } })).status, 400, 'another instance than the link\'s');
  const bad = await call('/v1/page-state', { method: 'PUT', body: { instance_id: A.instanceId, public_key: A.settingsSync.publicKey(), sealed: { v: 1, alg: 'A256GCM', iv: 'AAAA', data: 'AAAA', tag: 'AAAA' } } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'SETTINGS_SYNC_DECRYPT_FAILED');
  B.off = true;
  assert.equal((await call('/v1/page-state')).status, 404);
  assert.equal((await A.page('PUT', { recent: [{ instance: 'bad id!', task: 1, terminal: 'a' }] })).status, 400);
  assert.equal((await A.page('PUT', { recent: [{ instance: 'bad id!', task: 1, terminal: 'a' }] })).body.error, 'INVALID_PAGE_STATE');
});

test('a Claude session on DeepSeek keeps its backend in the shared recent list, on the page and between engines; unknown backends and agents without backends drop it', () => {
  const change = merge.changeState({ recent: [
    { instance: T, task: 3, terminal: 'c1', title: 'CLAUDE-DS', agent: 'claude', backend: 'deepseek', used: 70 },
    { instance: T, task: 3, terminal: 'c2', title: 'x', agent: 'claude', backend: 'nope', used: 69 },
    { instance: T, task: 3, terminal: 'x1', title: 'y', agent: 'codex', backend: 'glm', used: 68 },
    { instance: T, task: 3, terminal: 'o1', title: 'z', agent: 'opencode', backend: 'deepseek', used: 67 },
    { instance: T, task: 3, terminal: 'f1', title: 'w', agent: 'claude', backend: 'official', used: 66 },
  ] }, { at: 50, by: T });
  const view = merge.pageView(change.state || change);
  const byTerminal = Object.fromEntries(view.recent.map(entry => [entry.terminal, entry]));
  assert.equal(byTerminal.c1.backend, 'deepseek');
  assert.equal(byTerminal.c2.backend, undefined);
  assert.equal(byTerminal.x1.backend, undefined, 'a Codex entry of an older engine has no kind and no tag now');
  assert.equal(byTerminal.x1.agent, null);
  assert.equal(byTerminal.o1.backend, undefined);
  assert.equal(byTerminal.f1.backend, 'official', 'the explicit official is stored');
  const sources = [{ key: 'local', instanceId: T }];
  const shared = pageSide.toShared({ sourceKey: 'local', taskId: 3, terminalId: 'c1', title: 'CLAUDE-DS', agent: 'claude', backend: 'deepseek' }, sources);
  assert.equal(shared.backend, 'deepseek');
  assert.equal(pageSide.toPage(shared, sources).backend, 'deepseek');
  assert.equal(pageSide.toShared({ sourceKey: 'local', taskId: 3, terminalId: 'c1', agent: 'claude' }, sources).backend, undefined);
});

test('an entry keeps its backend when an equal-version echo or a newer entry comes from a side that does not know the field', () => {
  const mine = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'c1', title: 'CLAUDE-DS', agent: 'claude', backend: 'deepseek', used: 70 }] }, { at: 50, by: T });
  // A peer that does not know `backend` stores the entry without it and echoes it back with the same version (an older engine).
  const echo = JSON.parse(JSON.stringify(mine));
  for (const entry of Object.values(echo.recent)) delete entry.backend;
  const backendOf = state => Object.values(state.recent).map(entry => entry.backend);
  for (const [local, incoming] of [[mine, echo], [echo, mine]]) {
    assert.deepEqual(backendOf(merge.merge(local, incoming, 100).state), ['deepseek'], 'the equal-version echo does not take the tag away, whichever side is local');
  }
  assert.equal(merge.merge(mine, echo, 100).changed, false, 'and it is no change on the side that had it (nothing loops)');
  // A newer entry from a side without the field (a rename or a new time from an older page) wins with its own title and time and keeps the tag.
  const newer = JSON.parse(JSON.stringify(echo));
  for (const entry of Object.values(newer.recent)) { entry.at = 90; entry.title = 'renamed'; entry.used = 95; }
  const kept = merge.merge(mine, newer, 100).state;
  assert.deepEqual(Object.values(kept.recent).map(entry => [entry.title, entry.used, entry.backend]), [['renamed', 95, 'deepseek']]);
  assert.deepEqual(merge.merge(newer, mine, 100).state, kept, 'the same from the other side');
  // Not for a tombstone, and not for an entry that never had one.
  const gone = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'c1', gone: true }] }, { at: 99, by: T });
  assert.deepEqual(backendOf(merge.merge(mine, gone, 100).state), [undefined], 'a forgotten session stays forgotten, without a tag');
  const plain = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'p1', title: 'plain', agent: 'claude', used: 70 }] }, { at: 50, by: T });
  assert.deepEqual(backendOf(merge.merge(plain, plain, 100).state), [undefined]);
});

test('a session that went back to Official loses its tag on every side, and an entry without the field is still filled from the loser', () => {
  const tagged = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'x1', title: 'Claude 1', agent: 'claude', backend: 'glm', used: 70 }] }, { at: 50, by: T });
  const back = merge.changeState({ recent: [{ instance: T, task: 3, terminal: 'x1', title: 'Claude 1', agent: 'claude', backend: 'official', used: 80 }] }, { at: 90, by: T });
  const backendOf = state => Object.values(state.recent).map(entry => entry.backend);
  assert.deepEqual(backendOf(merge.merge(tagged, back, 100).state), ['official']);
  assert.deepEqual(backendOf(merge.merge(back, tagged, 100).state), ['official'], 'whichever side is local');
  assert.deepEqual(merge.pageView(merge.merge(tagged, back, 100).state).recent.map(entry => entry.backend), ['official']);
  // A newer entry from a side that does not know the field is still filled from the older one.
  const bare = JSON.parse(JSON.stringify(back));
  for (const entry of Object.values(bare.recent)) { delete entry.backend; entry.at = 95; }
  assert.deepEqual(backendOf(merge.merge(tagged, bare, 100).state), ['glm']);
});

test('a Claude chat session stays a chat in the shared recent list, on the page and between engines', () => {
  const entry = { instance: T, task: 3, terminal: 'h1', title: 'Chat', agent: 'claude', ui: 'chat', used: 70 };
  const mine = merge.changeState({ recent: [entry, { instance: T, task: 3, terminal: 'h2', title: 'Plain', agent: 'claude', used: 60 }, { instance: T, task: 3, terminal: 'h3', title: 'Shell', agent: null, ui: 'chat', used: 50 }] }, { at: 50, by: T });
  const uiOf = state => Object.fromEntries(merge.pageView(state).recent.map(item => [item.terminal, item.ui]));
  assert.deepEqual(uiOf(mine), { h1: 'chat', h2: undefined, h3: undefined }, 'only a Claude session is a chat; an entry without the field stays without');
  // A second device notes the plain session later, a third side that does not know the field echoes the chat entry.
  const old = JSON.parse(JSON.stringify(mine));
  for (const item of Object.values(old.recent)) { delete item.ui; item.at = 90; }
  for (const [local, incoming] of [[mine, old], [old, mine]]) assert.deepEqual(uiOf(merge.merge(local, incoming, 100).state), { h1: 'chat', h2: undefined, h3: undefined });
});

test('a session switched back to the terminal says so explicitly: it beats the older chat on every side, and a later switch to chat wins again', () => {
  const sources = [{ key: 'local', instanceId: T }];
  const base = { instance: T, task: 3, terminal: 's1', title: 'Claude', agent: 'claude', used: 70 };
  const chat = merge.changeState({ recent: [{ ...base, ui: 'chat' }] }, { at: 50, by: T });
  const terminal = merge.changeState({ recent: [{ ...base, ui: 'terminal' }] }, { at: 60, by: T });
  const uiOf = state => merge.pageView(state).recent[0].ui;
  for (const [local, incoming] of [[chat, terminal], [terminal, chat]]) assert.equal(uiOf(merge.merge(local, incoming, 100).state), 'terminal');
  const merged = merge.merge(chat, terminal, 100).state;
  const echo = merge.merge(merged, JSON.parse(JSON.stringify(merged)), 100).state;
  assert.equal(merge.stableJson(echo), merge.stableJson(merged), 'an echo changes nothing');
  const again = merge.changeState({ recent: [{ ...base, ui: 'chat' }] }, { at: 70, by: T });
  for (const [local, incoming] of [[merged, again], [again, merged]]) assert.equal(uiOf(merge.merge(local, incoming, 100).state), 'chat');
  // The page's side carries it both ways; only a Claude session has it.
  const shared = pageSide.toShared({ sourceKey: 'local', taskId: 3, terminalId: 's1', agent: 'claude', ui: 'terminal' }, sources);
  assert.equal(shared.ui, 'terminal');
  assert.equal(pageSide.toPage(shared, sources).ui, 'terminal');
  assert.equal(pageSide.toShared({ sourceKey: 'local', taskId: 3, terminalId: 's1', agent: null, ui: 'terminal' }, sources).ui, undefined);
});

test('two linked engines: quick phrases merge per entry (adds and a delete on both sides at once), travel to the page and skip a hidden task', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], denied: { B: [{ task: 9, from: 'A' }] } });
  const put = (side, ...phrases) => side.page('PUT', { phrases });
  const texts = async side => ((await side.page('GET')).body.phrases || []).map(item => item.text);
  await put(A, { id: 'p-one', text: ZH, instance: '', task: '', order: 1 }, { id: 'p-two', text: 'two', instance: A.instanceId, task: '3', order: 2 });
  await put(B, { id: 'p-hidden', text: 'private', instance: B.instanceId, task: '9', order: 3 });
  await A.service.syncAll();
  assert.deepEqual(await texts(A), [ZH, 'two'], 'the phrase of a task A may not see stays on B');
  assert.deepEqual(await texts(B), [ZH, 'two', 'private']);
  // Both change before either syncs: nothing is lost.
  await put(A, { id: 'p-a', text: 'from A', order: 4 });
  await put(B, { id: 'p-b', text: 'from B', order: 5 });
  await put(B, { id: 'p-one', gone: true });
  await A.service.syncAll();
  assert.deepEqual(await texts(A), ['two', 'from A', 'from B']);
  assert.deepEqual((await texts(B)).filter(text => text !== 'private'), ['two', 'from A', 'from B']);
  // Undo of the delete: the same id again, a later version.
  await put(A, { id: 'p-one', text: ZH, instance: '', task: '', order: 1 });
  await A.service.syncAll();
  assert.equal((await texts(B))[0], ZH);
});
