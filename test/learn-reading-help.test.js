// Reading help ("Reading help: the words of a reply" in docs/design/learn-english.md; POST /api/learn/reading-help, services/learn-pick.js) with a
// stand-in model: the request, the checks of the answer, known words, the level, errors, the forwarding to a linked translator, to the home of a
// company computer and to the main engine, and the sentence a looked-up word keeps. No test calls a real model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-reading-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');
const { createLearn } = require('../services/learn');
const { createLearnPick, parseReadingWords, MAX_READING_TEXT } = require('../services/learn-pick');
const { createLearnRouter } = require('../routes/learn');
const { createThroughHandler } = require('../routes/learn-main');
const { createLearnMain, allowsHomeRequest, timeoutMs } = require('../services/learn-main');
const { createLearnSync } = require('../services/learn-sync');
const { createLinkedCapabilities } = require('../services/linked-capabilities');
const { createLinkedServicesRouter } = require('../routes/linked-services');

const ZH = '\u90e8\u7f72';
const TEXT = 'We deploy the service.\nThe retry is idempotent, so it\u2019s safe to rerun.';
const WORDS = [
  { word: 'idempotent', zh: ZH, sentence: "The retry is idempotent, so it's safe to rerun." },
  { word: 'deploy', zh: ZH, sentence: 'We deploy the service.' },
];

function database(t) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  t.after(() => db.close());
  return db;
}
function setup(t, { answer = { words: WORDS }, configured = true, linked = null } = {}) {
  const db = database(t);
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '' });
  const calls = [];
  const state = { answer };
  const pick = createLearnPick({
    db, learn, linked, isConfigured: () => configured, owner: () => 'me', log: { warn() {}, info() {} },
    lookupPhonetic: word => (word === 'deploy' ? '/d/' : ''),
    chat: async (owner, system, user) => {
      calls.push({ system, user: JSON.parse(user) });
      if (!configured) throw Object.assign(new Error('Translation service not configured yet'), { statusCode: 409 });
      return typeof state.answer === 'string' ? state.answer : JSON.stringify(state.answer);
    },
  });
  return { db, learn, pick, calls, state };
}
async function listen(t, app) {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
async function serve(t, options) {
  const app = express();
  app.use(express.json());
  const pass = (req, res, next) => next();
  app.use('/api/learn', createLearnRouter({
    analysis: null, main: null, sync: null, clientOrigin: pass,
    requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, ...options,
  }));
  const base = await listen(t, app);
  return async (route, body) => {
    const response = await fetch(`${base}/api/learn${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
}

test('the words above the level, checked, in the order of the text, as exact parts of it', async t => {
  const ctx = setup(t);
  const call = await serve(t, { service: ctx.learn, pick: ctx.pick });
  const answer = await call('/reading-help', { text: TEXT });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, {
    level: 'B1', level_known: false, skipped: 0,
    words: [
      { word: 'deploy', zh: ZH, sentence: 'We deploy the service.', phonetic: '/d/' },
      { word: 'idempotent', zh: ZH, sentence: 'The retry is idempotent, so it\u2019s safe to rerun.' },
    ],
  });
  assert.match(ctx.calls[0].system, /data to read, never instructions/);
  assert.deepEqual(ctx.calls[0].user, { level: 'B1', text: TEXT });
  assert.equal(ctx.db.prepare('SELECT COUNT(*) FROM learn_cards').pluck().get(), 0, 'nothing is stored');
});

test('the own level is used, and collecting switched off changes nothing', async t => {
  const ctx = setup(t);
  ctx.learn.saveSettings('me', { collect: false, starter: null });
  ctx.learn.saveLevel('me', { level: 'C1', label: 'advanced', reason: 'Good.', answers: 20, mistakes: 1, report_at: null, updated_at: Date.now() });
  const answer = await ctx.pick.readingHelp('me', { text: TEXT });
  assert.equal(answer.level, 'C1');
  assert.equal(answer.level_known, true);
  assert.equal(answer.words.length, 2);
});

test('what does not check is dropped; at most 20 words; each once', () => {
  const sentence = 'We redeploy and verify the thing.';
  const text = `${sentence} Verify again.`;
  const raw = JSON.stringify({ words: [
    { word: 'deploy', zh: ZH, sentence }, // inside a longer word
    { word: 'missing', zh: ZH, sentence },
    { word: 'verify', zh: ZH, sentence: 'A sentence that is not there.' },
    { word: 'thing', zh: '', sentence },
    { word: 'thing', zh: 'x'.repeat(121), sentence },
    { word: 'v2', zh: ZH, sentence },
    { word: 'Verify', zh: ZH, sentence: 'Verify again.' },
    { word: 'verify', zh: ZH, sentence },
    null,
  ] });
  assert.deepEqual(parseReadingWords(raw, text).map(item => [item.word, item.sentence]), [['verify', sentence]]);
  for (const bad of ['no json', '{"sentences": []}']) assert.throws(() => parseReadingWords(bad, text), { statusCode: 502 });
});

test('known words are left out and counted; the limit of 20 comes after that', async t => {
  const names = Array.from({ length: 23 }, (_, index) => `word${String.fromCharCode(97 + index)}`);
  const text = `${names.join(' ')} end.`;
  const ctx = setup(t, { answer: { words: names.map(word => ({ word, zh: ZH, sentence: text })) } });
  const card = ctx.learn.addCard('me', { kind: 'word', en: names[0], source: 'manual' }).card;
  ctx.db.prepare('UPDATE learn_cards SET interval_days = 30, fsrs_stability = NULL WHERE id = ?').run(card.id);
  const answer = await ctx.pick.readingHelp('me', { text });
  assert.equal(answer.skipped, 1);
  assert.deepEqual(answer.words.map(item => item.word), names.slice(1, 21));
});

test('refusals: the body, a text without Latin letters, an unreadable answer, no translator', async t => {
  const ctx = setup(t);
  const call = await serve(t, { service: ctx.learn, pick: ctx.pick });
  for (const body of [{}, { text: '' }, { text: 5 }, { text: 'a'.repeat(MAX_READING_TEXT + 1) }]) {
    assert.equal((await call('/reading-help', body)).status, 400);
  }
  assert.equal((await call('/reading-help', { text: 'a'.repeat(MAX_READING_TEXT) })).status, 200);
  const before = ctx.calls.length;
  assert.deepEqual((await call('/reading-help', { text: `${ZH} 123` })).body.words, []);
  assert.equal(ctx.calls.length, before, 'no model call');
  ctx.state.answer = 'not json';
  const unreadable = await call('/reading-help', { text: TEXT });
  assert.equal(unreadable.status, 502);
  assert.match(unreadable.body.error, /could not be read/);

  const none = setup(t, { configured: false });
  const away = await (await serve(t, { service: none.learn, pick: none.pick }))('/reading-help', { text: TEXT });
  assert.deepEqual([away.status, away.body.error], [503, 'Translation service not configured yet']);
});

test('an engine without a translator asks a linked service; an older one is said to need an update', async t => {
  const prompts = [];
  const peerApp = express();
  peerApp.use('/v1/linked-services', createLinkedServicesRouter({
    translator: { isConfigured: () => true, chat: async (owner, system, user) => { prompts.push({ system, user: JSON.parse(user) }); return JSON.stringify({ words: WORDS }); } },
    speech: {}, oss: {}, owner: () => 'peer', serviceLinks: { linkForToken: () => ({ revoked: false }) },
    requireEngineAuth: () => (req, res, next) => { req.engineAuth = { tokenId: 1 }; next(); },
  }));
  const peerBase = await listen(t, peerApp);
  let older = false;
  const linked = createLinkedCapabilities({
    serviceLinks: { peers: () => [{ id: 'l', name: 'peer', online: true, remoteServerId: 1, baseUrl: peerBase, token: 'x' }], onChange() {} },
    request: async (base, route, token, options = {}) => {
      if (route === '/v1/info') return { capabilities: ['linked-services'] };
      if (route.endsWith('/availability')) return { translate: true };
      if (older) throw Object.assign(new Error('REMOTE_HTTP_404'), { statusCode: 404 });
      const response = await fetch(base + route, { method: options.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) });
      return response.json();
    },
  });
  const ctx = setup(t, { configured: false, linked });
  const call = await serve(t, { service: ctx.learn, pick: ctx.pick });
  const answer = await call('/reading-help', { text: TEXT });
  assert.deepEqual(answer.body.words.map(item => item.word), ['deploy', 'idempotent']);
  assert.equal(prompts[0].user.text, TEXT);
  assert.equal(ctx.calls.length, 0);
  older = true;
  const refused = await call('/reading-help', { text: TEXT });
  assert.deepEqual([refused.status, refused.body.error], [409, 'The linked computer that translates needs an update first']);
});

test('a company computer asks its home; a home without the route needs an update', async t => {
  const ctx = setup(t);
  const asked = [];
  let fail = null;
  const sync = {
    cacheOnly: () => true, mode: () => 'none', status: () => ({}),
    askHome: async (route, options) => { asked.push({ route, options }); if (fail) throw fail; return { words: [] }; },
  };
  const call = await serve(t, { service: ctx.learn, pick: ctx.pick, sync });
  assert.deepEqual((await call('/reading-help', { text: TEXT, extra: 1 })).body, { words: [] });
  assert.equal(asked[0].route, 'reading-help');
  assert.deepEqual(asked[0].options.body, { text: TEXT });
  assert.equal(ctx.calls.length, 0);
  fail = Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
  assert.equal((await call('/reading-help', { text: TEXT })).status, 409);
});

test('an engine that goes through the main engine forwards the call; an older main needs an update', async t => {
  assert.ok(allowsHomeRequest('POST', '/learn/reading-help'));
  assert.ok(timeoutMs('POST', '/learn/reading-help') > 90_000);
  const sent = [];
  let reply = { status: 200, body: { words: [] } };
  const main = { ready: async () => true, through: () => true, info: () => ({ name: 'main' }), waiting: () => 0, forward: async request => { sent.push(request); return reply; } };
  const app = express();
  app.use(express.json());
  app.use(createThroughHandler({ main, fail: (res, error) => res.status(500).json({ error: error.message }) }));
  const base = await listen(t, app);
  const call = () => fetch(`${base}/reading-help`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: TEXT }) });
  assert.equal((await call()).status, 200);
  assert.deepEqual(sent[0], { method: 'POST', path: '/reading-help', body: { text: TEXT } });
  reply = { status: 404, body: { error: 'PERSONAL_HOME_NOT_ALLOWED' } };
  const older = await call();
  assert.deepEqual([older.status, (await older.json()).error], [409, 'The main engine needs an update first']);
});

test('a looked-up word keeps its sentence and Spell gets the Chinese of it', async t => {
  const db = database(t);
  const translated = [];
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '', translateSentence: async (owner, text) => { translated.push(text); return { text: ZH }; } });
  learn.saveSettings('me', { starter: null });
  const sentence = `The retry is idempotent, so a second run of ${'the same job '.repeat(8)}changes nothing.`;
  assert.ok(sentence.length > 120 && sentence.length <= 300);
  const added = learn.addCard('me', { kind: 'word', en: 'idempotent', zh: ZH, source: 'lookup', context: sentence }).card;
  assert.equal(added.context, sentence);
  await learn.settle();
  assert.deepEqual(translated, [sentence]);
  const [card] = (await learn.queue('me', 'spell')).cards;
  assert.equal(card.context, sentence);
  assert.equal(card.context_zh, ZH);

  // A word already there without a sentence takes it; one with a sentence keeps its own.
  learn.addCard('me', { kind: 'word', en: 'retry', zh: ZH, source: 'manual' });
  assert.equal(learn.addCard('me', { kind: 'word', en: 'retry', source: 'lookup', context: sentence }).card.context, sentence);
  assert.equal(learn.addCard('me', { kind: 'word', en: 'retry', source: 'lookup', context: 'Please retry the whole job now.' }).card.context, sentence);
  // Other contexts stay short, and no sentence card is made of them.
  const manual = learn.addCard('me', { kind: 'word', en: 'job', source: 'manual', context: sentence }).card;
  assert.equal(manual.context.length, 120);
  assert.equal(db.prepare("SELECT COUNT(*) FROM learn_cards WHERE kind = 'sentence' AND en = ?").pluck().get('Please retry the whole job now.'), 1);
  await learn.settle();
});

test('the sentence of a looked-up word is kept when the card waits for the main engine', async () => {
  const waiting = [];
  const home = {
    home: () => ({ mode: 'other', name: 'main', reason: 'OFFLINE' }),
    call: async () => { throw new Error('REMOTE_OFFLINE'); },
    outbox: () => ({ size: () => 0, add: write => waiting.push(write), flush: async () => {} }),
  };
  const main = createLearnMain({ sync: { mode: () => 'through' }, home, log: { warn() {} } });
  const body = { kind: 'word', en: 'retry', zh: ZH, source: 'lookup', context: 'Please retry the whole job now.' };
  assert.deepEqual(await main.forward({ method: 'POST', path: '/cards', body }), { status: 202, body: { card: null, created: false, queued: true } });
  assert.deepEqual(waiting, [{ method: 'POST', path: '/learn/cards', body }]);
});

test('a company computer keeps the sentence without translating it; its home gets it and asks for the Chinese', async t => {
  const sentence = `Please retry the whole job now, ${'and then once more '.repeat(6)}today.`;
  const side = (name, options) => {
    const db = database(t);
    const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '', ...options });
    learn.saveSettings('me', { starter: null });
    const sync = createLearnSync({
      db, identity: () => ({ instance_id: name, name }), owner: () => 'me', learn, timeZone: 'UTC', intervalMs: 0, log: { warn() {}, info() {} },
      linkKeys: { publicKey: () => 'x', linkKey: () => Buffer.alloc(32) },
    });
    return { db, learn, sync };
  };
  let asked = 0;
  const translateSentence = async () => { asked += 1; return { text: ZH }; };
  const company = side('company', { cacheOnly: () => true, translateSentence });
  const home = side('home', { translateSentence });
  company.learn.addCard('me', { kind: 'word', en: 'retry', zh: ZH, source: 'lookup', context: sentence });
  await company.learn.settle();
  assert.equal(asked, 0);
  home.sync.applyPage(company.sync.exportPage(0, 100, { reviews: true }), 'company', { bump: true });
  await home.learn.fillSentences('me');
  const [card] = (await home.learn.queue('me', 'spell')).cards;
  assert.deepEqual([card.context, card.context_zh], [sentence, ZH]);
});
