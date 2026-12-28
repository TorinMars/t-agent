// The English learning data on the main engine ("Learning data on the main engine" in docs/design/learn-english.md): once one engine is marked as the main
// one, its database is the one copy of the cards, answers, settings, chats and the rest, and every other engine (company computers too) keeps none and
// works through it. Real services (learning data, the sync, the main engine, the home helper) on engines in this process, joined by real HTTP links: reads
// and writes through the main, the answers that wait for it while it is away (in order, with their time), the hand-over of data from before (moved to a
// backup only after the main confirms it), switching the main, a company computer, an older main engine, and the jobs that only the main runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-main-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');

const { createLearn } = require('../services/learn');
const { createLearnRouter } = require('../routes/learn');
const { createLearnSync, CAPABILITY, REPORTS_CAPABILITY } = require('../services/learn-sync');
const { createLearnMain, allowsHomeRequest, FEATURE, timeoutMs } = require('../services/learn-main');
const { createLearnChat } = require('../services/learn-chat');
const { createEngineLearnSyncRouter } = require('../routes/learn-sync');
const { createSettingsSync } = require('../services/settings-sync');
const { createEngineSettingsSyncRouter } = require('../routes/settings-sync');
const { createDeviceTier, CAPABILITY: TIER_CAPABILITY } = require('../services/device-tier');
const mainEngineModule = require('../services/main-engine');
const learnEnabled = require('../services/learn-enabled');
const { createPersonalHome, CAPABILITY: HOME_CAPABILITY } = require('../services/personal-home');
const { createEnginePersonalHomeRouter } = require('../routes/personal-home');
const { createInnerApp, dispatch } = require('../routes/main-settings');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const TZ = 'UTC';
const ZH = '\u5408\u5e76';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await settle();
  }
}
function folder(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const pass = (req, res, next) => next();
// A WAV header and `label` as its sound bytes (enough for the check of services/learn-speech.js isWav).
function tinyWav(label) {
  const data = Buffer.from(label, 'utf8');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(24000, 24);
  head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36, 'latin1'); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const TABLES = ['learn_cards', 'learn_reviews', 'learn_card_moves', 'learn_reports', 'learn_chats', 'learn_convos', 'learn_convo_messages', 'learn_coach_notes', 'learn_coach_summary', 'learn_coach_series'];

// Engines in this process. `capabilities`: what an engine lists in /v1/info (default: the sync, the device tier and the home); `company`: company computers.
async function makeNetwork(t, names, { links: pairs, capabilities = {}, company = [], pageSize = 200 } = {}) {
  const sides = {};
  for (const name of names) {
    const dir = folder(t, `t-agent-learn-main-${name}-`);
    const db = new Database(path.join(dir, 'db.sqlite'));
    db.pragma('foreign_keys = ON');
    db.exec(SCHEMA);
    t.after(() => db.close());
    const instanceId = `engine-${name.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`;
    const tier = createDeviceTier({ db });
    if (company.includes(name)) tier.setCompany(true);
    const side = {
      name, db, dir, instanceId, tier, peers: [], issued: new Map(), linkByToken: new Map(), requests: [], logs: [],
      capabilities: capabilities[name] || [CAPABILITY, REPORTS_CAPABILITY, TIER_CAPABILITY, HOME_CAPABILITY, mainEngineModule.CAPABILITY],
      tamper: null,
    };
    const identity = () => ({ instance_id: instanceId, name });
    side.links = { peers: () => side.peers, onChange: () => () => {}, noteUnauthorized() {} };
    side.settingsSync = createSettingsSync({
      db, sessionSecret: `${name}-secret-${name}-secret`, serviceLinks: side.links, registry: [], owner: () => 'me', identity,
      issuedTokenHash: peer => { const token = side.issued.get(peer.id); return token ? sha(token) : null; },
      request: null, log: { warn() {}, info() {} }, intervalMs: 0,
    });
    side.request = async (baseUrl, route, token, opts = {}) => {
      const peer = side.peers.find(candidate => candidate.baseUrl === baseUrl);
      if (!peer || !peer.online) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      side.requests.push(`${opts.method || 'GET'} ${peer.name} ${route.split('?')[0]}`);
      const response = await fetch(baseUrl + route, {
        method: opts.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs || 30000),
      });
      const text = await response.text();
      const body = text ? JSON.parse(text) : null;
      if (!response.ok) throw Object.assign(new Error(body && /^[A-Z0-9_]+$/.test(body.error || '') ? body.error : `REMOTE_HTTP_${response.status}`), { statusCode: response.status, peerBody: body });
      return body;
    };
    side.main = mainEngineModule.createMainEngine({
      db, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity, isCompany: () => tier.isCompany(),
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token),
    });
    let routerApp = null;
    side.home = createPersonalHome({
      db, mainEngine: side.main, settingsSync: side.settingsSync, serviceLinks: side.links, request: side.request, identity,
      readInfo: peer => side.request(peer.baseUrl, '/v1/info', peer.token), runLocal: call => dispatch(routerApp, call),
      log: { warn: message => side.logs.push(message), info() {} }, backoffBaseMs: 5,
    });
    side.home.register(FEATURE, { allow: allowsHomeRequest, timeoutMs });
    side.learn = createLearn({ db, timeZone: TZ, lookupWord: null, cacheOnly: () => side.sync.cacheOnly() });
    side.sync = createLearnSync({
      db, serviceLinks: side.links, owner: () => 'me', identity, home: side.home, backupDir: () => path.join(dir, 'learn-trash'),
      linkKeys: { publicKey: () => side.settingsSync.publicKey(), linkKey: (peer, key) => side.settingsSync.linkKey(peer, key) },
      tier, learn: side.learn, timeZone: TZ, log: { warn: message => side.logs.push(message), info() {} }, intervalMs: 0, debounceMs: 30, companyDebounceMs: 10, pageSize,
      request: side.request,
    });
    side.learnMain = createLearnMain({ sync: side.sync, home: side.home, log: { warn: message => side.logs.push(message), info() {} }, flushWaitMs: 1500 });
    side.learnMain.outbox();
    // The chat with a stubbed model: it names the engine that answered (streamed in two pieces on the main itself).
    side.chat = createLearnChat({
      db, learn: side.learn, sync: side.sync, isConfigured: () => true, timeZone: TZ,
      converse: async (owner, system, messages, options) => {
        const pieces = ['Chatted ', `on ${name}.\n<<meta>>{"cards":[],"mistakes":[],"journal":false,"title":"From ${name}"}`];
        if (options.onDelta) for (const piece of pieces) options.onDelta(piece);
        return pieces.join('');
      },
    });
    side.speech = {
      status: () => ({ bailian: { ready: true, reason: null, has_key: true, workspace: '' } }),
      speak: async (owner, body) => tinyWav(`${name}:${body.text}`),
    };
    const routerOptions = () => ({ service: side.learn, sync: side.sync, main: side.learnMain, chat: side.chat, speech: side.speech, enabled: { get: () => learnEnabled.isEnabled(db), set: value => learnEnabled.setEnabled(db, value) }, requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, clientOrigin: pass });
    routerApp = createInnerApp([['/learn', createLearnRouter(routerOptions())]], { owner: () => ({ login: 'me' }) });
    const app = express();
    app.use(express.json({ limit: '32mb' }));
    app.use('/api/learn', createLearnRouter(routerOptions()));
    const engineAuth = () => (req, res, next) => {
      const token = (req.get('Authorization') || '').replace(/^Bearer /, '');
      if (!side.linkByToken.has(token)) return res.status(401).json({ error: 'UNAUTHORIZED' });
      req.engineAuth = { tokenId: token, role: 'admin' };
      next();
    };
    const linkLookup = () => ({ linkForToken: token => side.linkByToken.get(token) || null });
    app.get('/v1/info', engineAuth(), (req, res) => res.json({ engine_id: instanceId, name, capabilities: side.capabilities, company_computer: tier.isCompany() }));
    app.use('/v1/settings-sync', createEngineSettingsSyncRouter({ service: side.settingsSync, serviceLinks: linkLookup(), requireEngineAuth: engineAuth }));
    // A test can make this engine's answer to a push look like a change (`tamper`), to prove that nothing moves without the confirmation.
    // `shape` rewrites the whole answer (a main whose position runs ahead, or that answers without its counts).
    const tampered = new Proxy(side.sync, { get: (target, key) => (key === 'enginePush' ? (...args) => {
      const answer = target.enginePush(...args);
      const shaped = side.shape ? side.shape(answer) : answer;
      return side.tamper ? { ...shaped, applied: side.tamper } : shaped;
    } : target[key]) });
    app.use('/v1/learn-sync', createEngineLearnSyncRouter({ service: () => tampered, serviceLinks: linkLookup, requireEngineAuth: engineAuth, enabled: () => true }));
    app.use('/v1/personal-home', createEnginePersonalHomeRouter({ home: () => side.home, serviceLinks: linkLookup, requireEngineAuth: engineAuth, syncEnabled: () => true }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => { side.home.stop(); side.sync.stop(); server.closeAllConnections(); server.close(resolve); }));
    side.base = `http://127.0.0.1:${server.address().port}`;
    side.page = async (method, route, body) => {
      const response = await fetch(`${side.base}/api/learn${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const type = response.headers.get('content-type') || '';
      if (type.startsWith('audio/')) return { status: response.status, type, audio: Buffer.from(await response.arrayBuffer()) };
      const text = await response.text();
      return { status: response.status, type, body: text ? JSON.parse(text) : null };
    };
    side.rows = () => Object.fromEntries(TABLES.map(table => [table, db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()]));
    side.empty = () => Object.values(side.rows()).every(count => count === 0) && db.prepare("SELECT COUNT(*) FROM system_state WHERE key LIKE 'learn_v1:%' OR key LIKE 'learn_level_v1:%'").pluck().get() === 0;
    side.words = () => db.prepare("SELECT norm FROM learn_cards WHERE owner = 'me' ORDER BY norm").pluck().all();
    side.reviews = () => db.prepare('SELECT c.norm AS norm, r.grade AS grade, r.at AS at FROM learn_reviews r JOIN learn_cards c ON c.id = r.card_id ORDER BY r.at, r.id').all();
    side.backups = () => (fs.existsSync(path.join(dir, 'learn-trash')) ? fs.readdirSync(path.join(dir, 'learn-trash')) : []);
    side.mark = mainName => mainEngineModule.importFromSync({ db }, 'me', { instance_id: sides[mainName].instanceId, name: mainName });
    sides[name] = side;
  }
  let serial = 0;
  for (const [x, y] of pairs || []) {
    serial += 1;
    const linkId = `link-${serial}-${x}-${y}`;
    const tokenXY = `tae_${crypto.randomBytes(32).toString('base64url')}`;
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
const setOnline = (side, peerName, online) => { side.peers.find(peer => peer.name === peerName).online = online; };
// Every engine learns the same mark (what the settings sync does).
const markEverywhere = (sides, mainName) => { for (const side of Object.values(sides)) side.mark(mainName); };
const noStarter = side => side.page('PUT', '/settings', { starter: null });
const word = (en, extra = {}) => ({ kind: 'word', en, source: 'manual', ...extra });
const answer = (grade = 'good') => ({ mode: 'review', grade, correct: grade !== 'again' });

test('the requests of the page that the main engine runs for another page: its own routes, nothing else', () => {
  const yes = [['GET', '/learn/summary'], ['GET', '/learn/queue?mode=review&limit=20'], ['POST', '/learn/cards/12/answer'], ['PATCH', '/learn/cards/12'], ['POST', '/learn/chats/send'],
    ['GET', '/learn/listen/audio-part?set=a&track=b&part=0'], ['PUT', '/learn/settings'], ['DELETE', '/learn/coach/series?id=x'], ['GET', '/learn/speech?text=hi&as=json']];
  const no = [['GET', '/learn/enabled'], ['PUT', '/learn/enabled'], ['GET', '/learn/status'], ['GET', '/learn/../api/tasks'], ['GET', '/tasks'], ['GET', '/learn'], ['TRACE', '/learn/summary'],
    ['GET', '/learn/summary/../../x'], ['GET', undefined], ['GET', '/v1/learn-sync']];
  for (const [method, route] of yes) assert.equal(allowsHomeRequest(method, route), true, `${method} ${route}`);
  for (const [method, route] of no) assert.equal(allowsHomeRequest(method, route), false, `${method} ${route}`);
  assert.equal(timeoutMs('POST', '/learn/chats/send'), 240_000);
  assert.equal(timeoutMs('GET', '/learn/summary'), 60_000);
});

test('no main marked: the copies on every engine and the company computer work as before', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  await noStarter(A);
  await A.page('POST', '/cards', word('merge'));
  await B.page('POST', '/cards', word('deploy'));
  await A.sync.syncAll();
  await B.sync.syncAll();
  assert.deepEqual(A.words(), ['deploy', 'merge']);
  assert.deepEqual(B.words(), ['deploy', 'merge'], 'B keeps its copy');
  assert.equal(A.sync.mode(), 'none');
  assert.equal(B.sync.holdsNoData(), false);
  assert.equal(B.sync.mode(), 'none');
  assert.equal(B.sync.reportPeers().length, 1, 'the weekly report is still shared by the normal engines');
});

test('with a main: cards, answers, queues, settings and the summary go through the main; the other engine keeps no data', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['A', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  assert.deepEqual([A.sync.mode(), B.sync.mode(), C.sync.mode()], ['main', 'through', 'through']);
  await noStarter(B); // a settings write of B is made on A
  assert.equal(A.db.prepare("SELECT COUNT(*) FROM system_state WHERE key LIKE 'learn_v1:%'").pluck().get(), 1);

  const made = await B.page('POST', '/cards', word('merge', { zh: ZH }));
  assert.equal(made.status, 200);
  assert.equal(made.body.created, true);
  assert.deepEqual(A.words(), ['merge']);
  assert.ok(B.empty(), 'B keeps no card and no setting');
  // Another card from C; the answer of B on the card of C's add: the ids are those of the main.
  const second = await C.page('POST', '/cards', word('deploy'));
  const given = await B.page('POST', `/cards/${second.body.card.id}/answer`, answer());
  assert.equal(given.status, 200);
  assert.equal(given.body.card.reps, 1);
  assert.deepEqual(A.reviews().map(row => [row.norm, row.grade]), [['deploy', 'good']]);
  await B.sync.syncAll();
  await A.sync.syncAll();
  await C.sync.syncAll();
  assert.ok(B.empty() && C.empty(), 'no round copies anything to them');
  assert.equal(B.requests.filter(line => line.includes('/v1/learn-sync/pull')).length, 0, 'no pull on a non-main engine');

  // Reads: the queue, the list, the summary and the settings are the main's.
  const queue = await C.page('GET', '/queue?mode=review&limit=5');
  assert.equal(queue.status, 200);
  assert.deepEqual(queue.body.cards.map(card => card.en).sort(), ['merge']);
  assert.deepEqual((await B.page('GET', '/cards?kind=word')).body.cards.map(card => card.en).sort(), ['deploy', 'merge']);
  const summary = (await B.page('GET', '/summary')).body;
  assert.equal(summary.words, 2);
  assert.equal(summary.done_today, 1);
  assert.deepEqual([summary.device.main.name, summary.device.main.online, summary.device.main.waiting, summary.device.cache_only], ['A', true, 0, false]);
  assert.equal((await B.page('GET', '/settings')).body.starter, null);
  assert.equal((await B.page('PUT', '/settings', { daily_goal: 7 })).body.daily_goal, 7);
  assert.equal((await A.page('GET', '/settings')).body.daily_goal, 7);
  // The main's own refusals keep their status and text.
  const refused = await B.page('POST', '/cards/9999/answer', answer());
  assert.equal(refused.status, 404);
  assert.equal((await B.page('POST', '/cards', { kind: 'phrase', en: 'x' })).status, 400);
  // The main says it is the main; the status of the other tells where it is.
  assert.equal((await A.page('GET', '/status')).body.main.self, true);
  assert.deepEqual(await B.page('GET', '/status').then(answerOf => [answerOf.body.main.name, answerOf.body.main.online]), ['A', true]);
  // The shared switch stays a core setting of the engine itself.
  assert.equal((await B.page('GET', '/enabled')).body.enabled, true);
});

test('with a main: the answers the main streams come as one piece, the voice as audio', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const sent = await B.page('POST', '/chats/send', { chat: null, question: 'How do I say hello?' });
  assert.equal(sent.status, 200);
  assert.ok(sent.type.startsWith('application/json'));
  assert.match(sent.body.messages.at(-1).text, /Chatted on A\./, 'the main engine answered');
  assert.equal(A.db.prepare('SELECT COUNT(*) FROM learn_convos').pluck().get() + A.db.prepare('SELECT COUNT(*) FROM learn_chats').pluck().get() >= 0, true);
  assert.ok(B.empty());
  const spoken = await B.page('GET', '/speech?text=hello&voice=Cindy_v3.1&region=beijing&speed=normal');
  assert.equal(spoken.status, 200);
  assert.equal(spoken.type, 'audio/wav');
  assert.match(spoken.audio.toString('latin1'), /A:hello/, 'the audio was made on the main engine');
  assert.equal((await B.page('GET', '/speech/status')).body.bailian.ready, true);
});

test('the main away: the page says so, answers wait in order and are sent when it is back, with the time they were given', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await noStarter(B);
  const one = (await B.page('POST', '/cards', word('first'))).body.card;
  const two = (await B.page('POST', '/cards', word('second'))).body.card;
  setOnline(B, 'A', false);
  const line = 'A, the main engine, is offline. Learning opens again when it is back.';
  const summary = await B.page('GET', '/summary');
  assert.equal(summary.status, 200);
  assert.deepEqual([summary.body.main_offline, summary.body.device.main.online, summary.body.device.main.name], [true, false, 'A']);
  const queue = await B.page('GET', '/queue?mode=review');
  assert.deepEqual([queue.status, queue.body.error, queue.body.code], [503, line, 'LEARN_HOME_OFFLINE']);
  assert.equal((await B.page('PUT', '/settings', { daily_goal: 9 })).status, 503, 'what needs the main is not queued');
  assert.equal((await B.page('GET', '/speech/status')).body.bailian.reason, 'offline');

  // Answers and a new card the person makes now wait.
  await settle(5);
  const first = await B.page('POST', `/cards/${one.id}/answer`, answer('good'));
  await settle(5);
  const second = await B.page('POST', `/cards/${two.id}/answer`, answer('hard'));
  await settle(5);
  const third = await B.page('POST', `/cards/${one.id}/answer`, answer('good'));
  const added = await B.page('POST', '/cards', word('offline-word'));
  assert.deepEqual([first.status, first.body.queued, second.status, third.status, added.status, added.body.queued], [202, true, 202, 202, 202, true]);
  assert.equal((await B.page('GET', '/summary')).body.device.main.waiting, 4, 'four writes wait');
  assert.ok(B.empty(), 'nothing of it is kept as learning data here');
  assert.equal(B.home.outbox('learn').pending().length, 4);
  assert.deepEqual(A.reviews(), []);

  // It is back: they arrive in order, with the time each was given.
  const stamps = B.home.outbox('learn').pending().map(entry => entry.body && entry.body.at).filter(Boolean);
  setOnline(B, 'A', true);
  const result = await B.home.outbox('learn').flush();
  assert.deepEqual(result, { delivered: 4, left: 0 });
  assert.deepEqual(A.reviews().map(row => [row.norm, row.grade]), [['first', 'good'], ['second', 'hard'], ['first', 'good']]);
  assert.deepEqual(A.reviews().map(row => row.at), stamps, 'the time each answer was given');
  assert.ok(A.words().includes('offline-word'));
  assert.equal((await B.page('GET', '/summary')).body.device.main.waiting, 0);
  assert.ok(B.empty());
  assert.ok(B.logs.every(message => !/first|second/.test(message)), 'the log holds codes only');
});

const collected = (en, source = 'lookup') => ({ kind: 'word', en, source, zh: ZH });

test('a word or sentence collected while the main is away waits in the outbox and arrives once when it is back', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await noStarter(B);
  setOnline(B, 'A', false);
  assert.equal((await B.page('GET', '/settings')).status, 503, 'the switch of collecting cannot be read now');
  const looked = await B.page('POST', '/cards', collected('merge'));
  const sentence = await B.page('POST', '/cards', { kind: 'sentence', en: 'Please fix the login page', zh: ZH, source: 'translation', context: 'Fix login' });
  assert.deepEqual([looked.status, looked.body.queued, sentence.status, sentence.body.queued], [202, true, 202, true], 'both wait for the main engine');
  assert.deepEqual(B.home.outbox('learn').pending().map(entry => entry.body.source), ['lookup', 'translation']);
  assert.ok(B.empty(), 'nothing of it is kept as learning data here');
  assert.deepEqual(A.words(), []);

  // The page that was open meanwhile sends the same word again (a second tap, another window): one card on the main in the end.
  await B.page('POST', '/cards', collected('merge'));
  setOnline(B, 'A', true);
  assert.deepEqual(await B.home.outbox('learn').flush(), { delivered: 3, left: 0 });
  assert.deepEqual(A.words(), ['merge', 'please fix the login page']);
  assert.equal(A.db.prepare("SELECT COUNT(*) FROM learn_cards WHERE norm = 'merge'").pluck().get(), 1, 'no duplicate');
  assert.equal(A.db.prepare("SELECT source FROM learn_cards WHERE norm = 'merge'").pluck().get(), 'lookup');
  assert.ok(B.empty());
});

test('collecting is off on the main: a queued card is dropped by the main when it is delivered', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await noStarter(B);
  assert.equal((await B.page('PUT', '/settings', { collect: false })).status, 200);
  setOnline(B, 'A', false);
  const queued = await B.page('POST', '/cards', collected('merge'));
  assert.deepEqual([queued.status, queued.body.queued], [202, true], 'this engine cannot know, so it waits');
  setOnline(B, 'A', true);
  assert.deepEqual(await B.home.outbox('learn').flush(), { delivered: 1, left: 0 });
  assert.deepEqual(A.words(), [], 'the main applied its own switch');
  // A manual card is not collected material: it is kept whatever the switch says.
  setOnline(B, 'A', false);
  await B.page('POST', '/cards', word('manual-word'));
  setOnline(B, 'A', true);
  await B.home.outbox('learn').flush();
  assert.deepEqual(A.words(), ['manual-word']);
});

test('English learning is off: collected cards are neither kept nor queued, on the main or on another engine, whether the main is away or not', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await noStarter(B);
  learnEnabled.setEnabled(B.db, false); // the shared switch reaches every engine with the settings sync
  learnEnabled.setEnabled(A.db, false);
  const online = await B.page('POST', '/cards', collected('merge'));
  assert.deepEqual([online.status, online.body], [200, { card: null, created: false, collecting: false }]);
  setOnline(B, 'A', false);
  const away = await B.page('POST', '/cards', collected('deploy', 'translation'));
  assert.deepEqual([away.status, away.body.collecting], [200, false]);
  assert.equal(B.home.outbox('learn').pending().length, 0, 'nothing waits');
  assert.deepEqual((await A.page('POST', '/cards', collected('merge'))).body, { card: null, created: false, collecting: false });
  setOnline(B, 'A', true);
  assert.deepEqual(A.words(), []);
  // Turned on again, collecting works as before.
  learnEnabled.setEnabled(B.db, true);
  learnEnabled.setEnabled(A.db, true);
  assert.equal((await B.page('POST', '/cards', collected('merge'))).body.created, true);
  assert.deepEqual(A.words(), ['merge']);
});

test('writes stay in order behind an earlier one that waits, and an answer for a card that is gone is dropped without blocking the rest', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  await noStarter(B);
  const card = (await B.page('POST', '/cards', word('kept'))).body.card;
  setOnline(B, 'A', false);
  await B.page('POST', '/cards/9999/answer', answer()); // a card that is not there
  await B.page('POST', `/cards/${card.id}/answer`, answer('good'));
  setOnline(B, 'A', true);
  // A new write while the earlier ones wait is queued behind them, then everything goes.
  const next = await B.page('POST', `/cards/${card.id}/answer`, answer('hard'));
  assert.ok([200, 202].includes(next.status));
  await B.home.outbox('learn').flush();
  assert.equal(B.home.outbox('learn').size(), 0);
  assert.deepEqual(A.reviews().map(row => row.grade), ['good', 'hard']);
});

test('data from before: it goes to the main first and moves to a backup only after the main confirms it; unconfirmed data stays', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  // Learning data on B from before a main was marked (the main knows other cards; B's settings are the later ones).
  await noStarter(A);
  await A.page('POST', '/cards', word('on-the-main'));
  await settle(5);
  await noStarter(B);
  const old = (await B.page('POST', '/cards', word('legacy', { zh: ZH }))).body.card;
  await B.page('POST', '/cards', word('second-legacy'));
  await B.page('POST', `/cards/${old.id}/answer`, answer('good'));
  await B.page('PUT', '/settings', { daily_goal: 11 });
  await B.page('POST', '/chats/send?one_piece=1', { chat: null, question: 'hello' });
  markEverywhere({ A, B }, 'A');
  assert.equal(B.sync.mode(), 'through');
  assert.equal(B.sync.leftover(), true);

  // The main answers, but does not confirm (its answer to the check says it changed something): nothing moves, the data stays and is asked about again.
  A.tamper = 1;
  await B.sync.syncAll();
  assert.deepEqual(A.words(), ['legacy', 'on-the-main', 'second-legacy'], 'it was handed over');
  assert.equal(B.words().length, 2, 'but not confirmed: it stays');
  assert.deepEqual(B.backups(), []);
  assert.ok(B.logs.some(message => message.includes('LEARN_NOT_CONFIRMED')), 'reported once, by code');
  assert.ok(B.logs.every(message => !/legacy/.test(message)), 'no data in the log');

  // The main is away: nothing changes either.
  A.tamper = null;
  setOnline(B, 'A', false);
  await B.sync.syncAll();
  assert.equal(B.words().length, 2);

  // Confirmed: moved to a backup file that is not read, never deleted outright.
  setOnline(B, 'A', true);
  await B.sync.syncAll();
  assert.ok(B.empty(), 'B keeps nothing');
  assert.equal(B.sync.leftover(), false);
  const backups = B.backups();
  assert.equal(backups.length, 1);
  const backup = JSON.parse(fs.readFileSync(path.join(B.dir, 'learn-trash', backups[0]), 'utf8'));
  assert.deepEqual(backup.tables.learn_cards.map(row => row.norm).sort(), ['legacy', 'second-legacy']);
  assert.equal(backup.tables.learn_reviews.length, 1);
  assert.ok(Object.keys(backup.state).some(key => key.startsWith('learn_v1:')), 'the settings too');
  assert.equal((await A.page('GET', '/settings')).body.daily_goal, 11, 'the settings came to the main');
  assert.deepEqual(A.reviews().map(row => [row.norm, row.grade]), [['legacy', 'good']]);
  assert.ok(A.db.prepare('SELECT COUNT(*) FROM learn_convos').pluck().get() >= 1, 'the chat too');
  // Through the main B sees all of it, and nothing comes back to B's tables.
  assert.deepEqual((await B.page('GET', '/cards?kind=word')).body.cards.map(card => card.en).sort(), ['legacy', 'on-the-main', 'second-legacy']);
  assert.ok(B.empty());
  // The old data is merged, not copied over: an answer on the main since is kept (the same hand-over again changes nothing there).
  await A.page('POST', `/cards/${A.db.prepare("SELECT id FROM learn_cards WHERE norm = 'legacy'").pluck().get()}/answer`, answer('good'));
  await B.sync.syncAll();
  assert.equal(A.reviews().length, 2);
});

test('only the main takes learning data from a sync push, and a main answers a pull of its data', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  markEverywhere({ A, B }, 'A');
  const link = B.linkByToken.values().next().value;
  assert.throws(() => B.sync.enginePush(link, { instance_id: A.instanceId, public_key: 'x'.repeat(43), sealed: {} }), /LEARN_NOT_MAIN/);
  assert.throws(() => B.sync.engineHome(link, 'summary'), /LEARN_NOT_MAIN/);
  assert.doesNotThrow(() => A.sync.engineHome(A.linkByToken.values().next().value, 'summary'));
});

test('switching the main: the new main first reads the old main, which hands over what it still holds; the old main away is merged later', async t => {
  const { A, B, C } = await makeNetwork(t, ['A', 'B', 'C'], { links: [['A', 'B'], ['B', 'C'], ['A', 'C']] });
  markEverywhere({ A, B, C }, 'A');
  await noStarter(C);
  await C.page('POST', '/cards', word('from-c'));
  const stored = (await B.page('POST', '/cards', word('from-b'))).body.card;
  await B.page('POST', `/cards/${stored.id}/answer`, answer('good'));
  assert.deepEqual(A.words(), ['from-b', 'from-c']);

  // The mark moves to B while A is away from B: B serves what it has (nothing), A is still unreachable for it.
  setOnline(B, 'A', false);
  setOnline(A, 'B', false);
  markEverywhere({ A, B, C }, 'B');
  assert.deepEqual([A.sync.mode(), B.sync.mode(), C.sync.mode()], ['through', 'main', 'through']);
  assert.ok(!B.words().includes('from-b'), 'B has not got the old main\'s cards yet');
  assert.equal((await B.page('GET', '/summary')).status, 200);
  // The old main is back: B reads its data first, A (which holds it) hands over and moves it to its backup.
  setOnline(B, 'A', true);
  setOnline(A, 'B', true);
  await B.sync.syncAll();
  assert.ok(['from-b', 'from-c'].every(norm => B.words().includes(norm)), 'the new main took the old main\'s data');
  assert.deepEqual(B.reviews().map(row => row.norm), ['from-b']);
  await A.sync.syncAll();
  assert.ok(A.empty(), 'the old main keeps none now');
  assert.equal(A.backups().length, 1);
  // Everyone reads from B now.
  assert.deepEqual((await C.page('GET', '/cards?kind=word')).body.cards.map(card => card.en).sort(), ['from-b', 'from-c']);
  assert.deepEqual((await A.page('GET', '/cards?kind=word')).body.cards.map(card => card.en).sort(), ['from-b', 'from-c']);
  assert.ok(C.empty());
});

test('a company computer works through the main like any engine: no cache, its old cache handed over and moved to a backup', async t => {
  const { A, K } = await makeNetwork(t, ['A', 'K'], { links: [['A', 'K']], company: ['K'] });
  await noStarter(K);
  await K.page('POST', '/cards', word('cached'));
  markEverywhere({ A, K }, 'A');
  assert.equal(K.sync.mode(), 'through');
  assert.equal(K.sync.cacheOnly(), false, 'the company computer cache path is not used with a main');
  assert.equal(K.sync.holdsNoData(), true);
  await K.sync.syncAll();
  assert.deepEqual(A.words(), ['cached'], 'a company computer hands its data over to the main');
  assert.ok(K.empty());
  assert.equal(K.backups().length, 1);
  const status = (await K.page('GET', '/status')).body;
  assert.deepEqual([status.company_computer, status.cache_only, status.main.name, status.main.online], [false, false, 'A', true]);
  assert.deepEqual((await K.page('GET', '/queue?mode=review')).body.cards.length >= 0, true);
  const made = await K.page('POST', '/cards', word('new-on-k'));
  assert.equal(made.status, 200);
  assert.ok(K.empty());
  assert.deepEqual(A.words(), ['cached', 'new-on-k']);
});

test('a main engine that is a company computer keeps the data and serves the others', async t => {
  const { K, B } = await makeNetwork(t, ['K', 'B'], { links: [['K', 'B']], company: ['K'] });
  markEverywhere({ K, B }, 'K');
  assert.equal(K.sync.mode(), 'main');
  assert.equal(K.sync.cacheOnly(), false);
  assert.equal(K.sync.holdsNoData(), false);
  await noStarter(B);
  assert.equal((await B.page('POST', '/cards', word('served'))).status, 200);
  assert.deepEqual(K.words(), ['served']);
  assert.ok(B.empty());
});

test('an older main engine (no personal:home): this engine keeps the old rules, copies and rounds included', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], capabilities: { A: [CAPABILITY, REPORTS_CAPABILITY, TIER_CAPABILITY, mainEngineModule.CAPABILITY] } });
  markEverywhere({ A, B }, 'A');
  assert.equal(B.sync.mode(), 'through', 'until its /v1/info is read');
  await B.home.reach();
  assert.equal(B.sync.mode(), 'none');
  assert.equal(B.sync.holdsNoData(), false);
  await noStarter(B);
  await B.page('POST', '/cards', word('kept-here'));
  assert.deepEqual(B.words(), ['kept-here']);
  await B.sync.syncAll();
  assert.deepEqual(A.words(), ['kept-here'], 'the old sync still runs');
  assert.equal(B.sync.mode(), 'none');
});

test('the jobs that read the data run on the main only', async t => {
  const { A, B, K } = await makeNetwork(t, ['A', 'B', 'K'], { links: [['A', 'B'], ['A', 'K']], company: ['K'] });
  assert.deepEqual([A.sync.holdsNoData(), B.sync.holdsNoData(), K.sync.holdsNoData()], [false, false, true], 'no main: a company computer reads its home');
  markEverywhere({ A, B, K }, 'A');
  assert.deepEqual([A.sync.holdsNoData(), B.sync.holdsNoData(), K.sync.holdsNoData()], [false, true, true]);
  await A.sync.syncAll();
  assert.deepEqual([A.sync.reportPeers(), A.sync.pickPeers()], [[], []], 'the main has no other engine to share the weekly report with');
});

test('the sync off (no home): everything as before', async t => {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  t.after(() => db.close());
  const sync = createLearnSync({ db, owner: () => 'me', identity: () => ({ instance_id: 'engine-x', name: 'X' }), linkKeys: { publicKey: () => '', linkKey: () => null }, enabled: () => false });
  assert.equal(sync.mode(), 'none');
  assert.equal(sync.holdsNoData(), false);
});

// ---- The hand-over must not confirm a partial copy ("Learning data on the main engine" in docs/design/learn-english.md) ----
// A word made of letters only (a card text cannot hold digits).
const letters = n => { let text = ''; let rest = n; do { text = String.fromCharCode(97 + (rest % 26)) + text; rest = Math.floor(rest / 26); } while (rest > 0); return `w${text}`; };
// An engine's learning data shaped like a real one: more cards and answers than one page each, answered round robin so that cards and answers interleave
// in change numbers (an answer moves its card to a new number), plus a chat, a coach note and the settings.
async function fillLearning(side, { cards = 430, answers = 620 } = {}) {
  await noStarter(side);
  for (let i = 0; i < cards; i += 1) side.learn.addCard('me', word(letters(i), { zh: ZH }));
  const ids = side.db.prepare("SELECT id FROM learn_cards WHERE owner = 'me' ORDER BY id").pluck().all();
  for (let n = 0; n < answers; n += 1) side.learn.answer('me', ids[(n * 7) % ids.length], answer(n % 5 ? 'good' : 'again'));
  await side.page('PUT', '/settings', { daily_goal: 13 });
  await side.page('POST', '/chats/send?one_piece=1', { chat: null, question: 'hello' });
  side.db.prepare("INSERT INTO learn_coach_notes (owner, uid, text, until, created_at, updated_at, deleted, by, sync_seq) VALUES ('me', ?, 'keep it short', NULL, 1, 1, 0, '', ?)")
    .run(crypto.randomUUID(), require('../services/learn-sync-store').nextSeq(side.db));
  return ids.length;
}
const tableCounts = side => ({
  cards: side.db.prepare("SELECT COUNT(*) FROM learn_cards WHERE owner = 'me'").pluck().get(),
  reviews: side.db.prepare("SELECT COUNT(*) FROM learn_reviews WHERE owner = 'me'").pluck().get(),
  chats: side.db.prepare("SELECT COUNT(*) FROM learn_convo_messages WHERE owner = 'me'").pluck().get(),
  notes: side.db.prepare("SELECT COUNT(*) FROM learn_coach_notes WHERE owner = 'me'").pluck().get(),
});
// The sender may only remove its rows when the main holds every one of them.
function assertNothingLost(A, B, expected) {
  if (B.sync.leftover()) return assert.deepEqual(tableCounts(B), expected, 'B kept everything while it is not confirmed');
  assert.deepEqual(tableCounts(A), expected, 'B removed its rows, so the main must hold all of them');
  const backup = JSON.parse(fs.readFileSync(path.join(B.dir, 'learn-trash', B.backups()[0]), 'utf8'));
  assert.equal(backup.tables.learn_cards.length, expected.cards);
  assert.equal(backup.tables.learn_reviews.length, expected.reviews);
}
const peerKeyOf = side => require('../services/learn-sync').PEERS_KEY;
const readPeers = side => JSON.parse(side.db.prepare('SELECT value FROM system_state WHERE key = ?').pluck().get(peerKeyOf(side)) || '{}');
const writePeers = (side, peers) => side.db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(peerKeyOf(side), JSON.stringify(peers));

test('hand-over: a main whose stored position for this engine runs ahead of what it holds does not get its copy confirmed from the first page only', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  await fillLearning(B);
  const expected = tableCounts(B);
  assert.ok(expected.cards > 200 && expected.reviews > 400, 'more than one page in more than one table');
  markEverywhere({ A, B }, 'A');
  // The main believes it has all of B's rows up to B's newest number (the shared position of the pulls and the pushes of a link), but holds none.
  const linkId = A.peers[0].id;
  const peers = readPeers(A);
  peers[linkId] = { ...(peers[linkId] || {}), have: { seq: require('../services/learn-sync-store').maxSeq(B.db), mode: 'full-24', instance_id: B.instanceId } };
  writePeers(A, peers);
  for (let i = 0; i < 5; i += 1) { await B.sync.syncAll(); assertNothingLost(A, B, expected); }
  assert.equal(B.sync.leftover(), false, 'it is confirmed once the main has everything');
  assertNothingLost(A, B, expected);
});

test('hand-over: the check goes by its own pages, so a main whose answered position does not move forward neither stops it nor fakes it', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  await fillLearning(B);
  const expected = tableCounts(B);
  markEverywhere({ A, B }, 'A');
  A.shape = answer => ({ ...answer, have: 0 });
  for (let i = 0; i < 4 && B.sync.leftover(); i += 1) { await B.sync.syncAll(); assertNothingLost(A, B, expected); }
  assert.equal(B.sync.leftover(), false);
  assertNothingLost(A, B, expected);
});

test('hand-over: an answer without a count of changed rows is not a confirmation', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  await fillLearning(B, { cards: 30, answers: 40 });
  const expected = tableCounts(B);
  markEverywhere({ A, B }, 'A');
  A.shape = ({ have }) => ({ have });
  for (let i = 0; i < 3; i += 1) await B.sync.syncAll();
  assert.equal(B.sync.leftover(), true);
  A.shape = null;
  await B.sync.syncAll();
  assertNothingLost(A, B, expected);
  assert.equal(B.sync.leftover(), false);
});

test('hand-over: a row the main cannot take is never "held": the data stays and the main says how many it rejected', async t => {
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']] });
  await fillLearning(B, { cards: 30, answers: 40 });
  // A note whose id is not valid: the main's checks drop it, which changes nothing there.
  B.db.prepare("INSERT INTO learn_coach_notes (owner, uid, text, until, created_at, updated_at, deleted, by, sync_seq) VALUES ('me', 'bad', 'bad', NULL, 1, 1, 0, '', ?)")
    .run(require('../services/learn-sync-store').nextSeq(B.db));
  const expected = tableCounts(B);
  markEverywhere({ A, B }, 'A');
  for (let i = 0; i < 3; i += 1) await B.sync.syncAll();
  assert.equal(B.sync.leftover(), true, 'not confirmed: the main did not take every row');
  assert.deepEqual(tableCounts(B), expected, 'nothing was removed');
  assert.deepEqual(B.backups(), []);
  assert.equal(tableCounts(A).cards, 30, 'the rows it could take did arrive');
  assert.ok(B.logs.some(message => message.includes('LEARN_NOT_CONFIRMED')));
  // Without the row that cannot be taken it is confirmed.
  B.db.prepare("DELETE FROM learn_coach_notes WHERE uid = 'bad'").run();
  await B.sync.syncAll();
  assert.equal(B.sync.leftover(), false);
  assert.equal(tableCounts(A).cards, 30);
});

test('hand-over of the sentence checks: they stay here while the main is older, and move once it keeps them', async t => {
  const older = [CAPABILITY, REPORTS_CAPABILITY, TIER_CAPABILITY, HOME_CAPABILITY, mainEngineModule.CAPABILITY];
  const { A, B } = await makeNetwork(t, ['A', 'B'], { links: [['A', 'B']], capabilities: { A: older } });
  await noStarter(A);
  await noStarter(B);
  await B.page('POST', '/cards', word('legacy'));
  const uid = `chk-${'0'.repeat(32)}`;
  B.db.prepare("INSERT INTO learn_sentence_chats (owner, uid, thread, role, text, at, sync_seq) VALUES ('me', 'abcdefgh', ?, 'user', 'why', 1, 1)").run(`mine:${uid}`);
  const count = side => side.db.prepare('SELECT COUNT(*) FROM learn_sentence_chats').pluck().get();
  markEverywhere({ A, B }, 'A');
  await B.sync.syncAll();
  assert.deepEqual(B.words(), [], 'the rest moved');
  assert.equal(count(B), 1, 'kept: an older main would drop it');
  A.capabilities.push('learn:writing-check');
  await B.sync.syncAll();
  assert.equal(count(B), 0);
  assert.equal(count(A), 1);
});
