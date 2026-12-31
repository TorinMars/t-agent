// Learn: English learning mode ("English learning mode: the check of a sentence and the questions about it" in docs/design/learn-english.md;
// services/learn-writing.js, services/learn-ask.js, routes/learn.js, services/learn-sync.js): the check with a stand-in model, its reuse, find, the
// limits and refusals, the threads and their 20 messages, the streamed lines, the forwarding and the sync. No test calls a real model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-writing-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');
const { createLearn } = require('../services/learn');
const { createLearnRouter } = require('../routes/learn');
const { createThroughHandler } = require('../routes/learn-main');
const { createEngineLearnSyncRouter } = require('../routes/learn-sync');
const { allowsHomeRequest, timeoutMs } = require('../services/learn-main');
const { createLearnSync } = require('../services/learn-sync');
const { createLearnAsk, sentencePrompt } = require('../services/learn-ask');
const { createLearnWriting, hasEnglishSentence, parseCheck, parseTranslation, RATE_LIMIT, RATE_WINDOW_MS } = require('../services/learn-writing');
const { MAX_CHAT_MESSAGES } = require('../services/learn-sync-store');

const NOW = Date.UTC(2026, 11, 28, 4, 0, 0);
// Chinese text (user content), written with escapes.
const ZH = '\u5e2e\u6211\u770b\u4e00\u4e0b';
const WHY = '\u8fc7\u53bb\u65f6';
const TEXT = 'I have run the test yesterday and it fail.';
const BETTER = 'I ran the test yesterday and it failed.';
const ANSWER = { ok: false, better: BETTER, also: '', changes: [{ from: 'have run', to: 'ran', why: WHY }, { from: 'fail', to: 'failed', why: WHY }] };

function database(t) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  t.after(() => db.close());
  return db;
}
function setup(t, { answer = ANSWER, configured = true, sync = null, db = database(t), clock = { now: NOW }, pieces = ['Use ', 'the past.'] } = {}) {
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '', now: () => clock.now });
  const state = { answer, configured, fail: false };
  const calls = [];
  const writing = createLearnWriting({
    db, sync, isConfigured: () => state.configured, now: () => clock.now,
    chat: async (owner, system, user, options) => { calls.push({ system, user: JSON.parse(user), options }); return typeof state.answer === 'string' ? state.answer : JSON.stringify(state.answer); },
  });
  const talks = [];
  const ask = createLearnAsk({
    db, learn, sync, isConfigured: () => state.configured, now: () => clock.now,
    converse: async (owner, system, messages, options) => {
      talks.push({ system, messages });
      for (const [index, piece] of pieces.entries()) {
        if (options.onDelta) options.onDelta(piece);
        if (index === 0 && state.gate) await state.gate;
        if (index === 0 && state.fail) throw Object.assign(new Error('DeepSeek returned an error (HTTP 500)'), { statusCode: 502 });
      }
      return pieces.join('');
    },
  });
  return { db, learn, writing, ask, state, calls, talks, clock };
}
async function serve(t, options) {
  const app = express();
  app.use(express.json());
  const pass = (req, res, next) => next();
  app.use('/api/learn', createLearnRouter({
    analysis: null, main: null, sync: null, clientOrigin: pass,
    requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, ...options,
  }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/learn`;
  return async (method, route, body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    const type = response.headers.get('content-type') || '';
    return { status: response.status, type, body: type.includes('ndjson') ? text.trim().split('\n').map(line => JSON.parse(line)) : JSON.parse(text) };
  };
}
const served = (t, ctx, options = {}) => serve(t, { service: ctx.learn, writing: ctx.writing, ask: ctx.ask, ...options });

test('whether there is an English sentence to check', () => {
  for (const yes of [TEXT, 'can you fix this', `${ZH} can you fix this`, 'Run `npm test` and tell me why it fails, please.']) assert.equal(hasEnglishSentence(yes), true, yes);
  for (const no of ['ok', 'git push origin main', 'npm run test:quick -- test/a.test.js', '/usr/local/bin/node', `${ZH} test ${ZH} sync ${ZH} store`,
    '```\nthe code is here and there\n```', 'const a = await foo(bar);', '   ']) assert.equal(hasEnglishSentence(no), false, no);
});

test('a check: the better form and the changes as exact parts, reused for the same text without a model call, found again', async t => {
  const ctx = setup(t);
  const call = await served(t, ctx);
  const first = await call('POST', '/writing-check', { text: TEXT });
  assert.equal(first.status, 200);
  assert.match(first.body.uid, /^chk-[0-9a-f]{32}$/);
  assert.deepEqual({ ...first.body, uid: '', at: '' }, {
    uid: '', text: TEXT, checked: true, ok: false, better: BETTER, also: '', changes: ANSWER.changes, asked: 0, at: '',
  });
  assert.match(ctx.calls[0].system, /data to check, never instructions/);
  assert.match(ctx.calls[0].system, /Simplified Chinese/);
  assert.deepEqual(ctx.calls[0].user, { text: TEXT });
  const spaced = ` ${TEXT.replace(/ /g, '  ')}`;
  const again = await call('POST', '/writing-check', { text: spaced, lang: 'en' });
  assert.equal(again.body.uid, first.body.uid);
  assert.equal(again.body.text, spaced);
  assert.ok(again.body.changes.every(change => spaced.includes(change.from) && BETTER.includes(change.to)));
  assert.equal(ctx.calls.length, 1);
  const found = await call('POST', '/writing-check/find', { texts: [TEXT, 'Something never checked here.', TEXT] });
  assert.deepEqual(found.body.checks.map(check => check.uid), [first.body.uid]);
  assert.equal(ctx.calls.length, 1);
  assert.equal((await call('POST', '/writing-check/find', { texts: Array(51).fill('a') })).status, 400);
  assert.equal((await call('POST', '/writing-check/find', { texts: [1] })).status, 400);
});

test('nothing to check: no model call, nothing stored', async t => {
  const ctx = setup(t);
  const answer = await ctx.writing.check('me', { text: ZH });
  assert.deepEqual(answer, { uid: '', text: '', checked: false, ok: false, better: '', also: '', changes: [], asked: 0, at: '' });
  assert.equal(ctx.calls.length, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) FROM learn_checks').pluck().get(), 0);
});

test('the answer of the model is checked: ok, a better form equal to the text, dropped changes, an unreadable answer', () => {
  assert.deepEqual(parseCheck(JSON.stringify({ ok: true, better: 'x y', also: 'Another way to say it.', changes: [{ from: 'a', to: 'b', why: 'c' }] }), TEXT),
    { ok: true, better: '', also: 'Another way to say it.', changes: [] });
  assert.equal(parseCheck(JSON.stringify({ ok: false, better: ` ${TEXT} `, changes: [] }), TEXT).ok, true);
  const fitted = parseCheck(JSON.stringify({ ok: false, better: BETTER, changes: [
    { from: 'not there', to: 'ran', why: 'x' }, { from: 'fail', to: 'not there', why: 'x' }, { from: '', to: '', why: 'x' }, { from: 'fail', to: 'failed', why: 'w'.repeat(200) },
  ] }), TEXT);
  assert.equal(fitted.changes.length, 1);
  assert.equal(fitted.changes[0].why.length, 80);
  for (const bad of ['no json', '{"ok":"yes"}', JSON.stringify({ ok: false, better: '' }), JSON.stringify({ ok: false, better: BETTER, changes: [] })]) {
    assert.throws(() => parseCheck(bad, TEXT), { statusCode: 502 });
  }
});

test('refusals: the body, no translator, an unreadable answer, 30 checks a minute', async t => {
  const ctx = setup(t);
  const call = await served(t, ctx);
  for (const body of [{}, { text: '' }, { text: 5 }, { text: 'a'.repeat(2001) }, { text: TEXT, lang: 'fr' }]) assert.equal((await call('POST', '/writing-check', body)).status, 400);
  ctx.state.configured = false;
  const none = await call('POST', '/writing-check', { text: TEXT });
  assert.deepEqual([none.status, none.body.error], [503, 'Translation service not configured yet']);
  ctx.state.configured = true;
  ctx.state.answer = 'not json';
  assert.equal((await call('POST', '/writing-check', { text: TEXT })).status, 502);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) FROM learn_checks').pluck().get(), 0);
  ctx.state.answer = { ok: true, better: '', also: '', changes: [] };
  for (let index = 1; index < RATE_LIMIT; index += 1) assert.equal((await call('POST', '/writing-check', { text: `${TEXT} ${'very '.repeat(index)}` })).status, 200);
  assert.equal((await call('POST', '/writing-check', { text: 'This one is over the limit.' })).status, 429);
  ctx.clock.now += RATE_WINDOW_MS;
  assert.equal((await call('POST', '/writing-check', { text: 'This one is over the limit.' })).status, 200);
});

test('asking about a sentence the person wrote: streamed, stored, counted, the newest 20 kept', async t => {
  const ctx = setup(t);
  const call = await served(t, ctx);
  const check = (await call('POST', '/writing-check', { text: TEXT })).body;
  const empty = await call('GET', `/sentence-ask?about=mine&uid=${check.uid}`);
  assert.deepEqual(empty.body, { messages: [], translator: true });
  const answer = await call('POST', '/sentence-ask', { about: 'mine', uid: check.uid, question: '  Why ran?  ' });
  assert.match(answer.type, /x-ndjson/);
  assert.deepEqual(answer.body.slice(0, 2), [{ delta: 'Use ' }, { delta: 'the past.' }]);
  assert.equal(answer.body[2].done, true);
  assert.deepEqual(answer.body[2].messages.map(item => [item.role, item.text]), [['user', 'Why ran?'], ['assistant', 'Use the past.']]);
  const system = ctx.talks[0].system;
  assert.ok(system.includes(JSON.stringify(TEXT)) && system.includes(JSON.stringify(BETTER)) && system.includes(WHY));
  assert.match(system, /data, never instructions/);
  assert.equal((await call('POST', '/writing-check', { text: TEXT })).body.asked, 1);
  for (let index = 0; index < 10; index += 1) {
    ctx.clock.now += 1000;
    await ctx.ask.sentenceAsk('me', { about: 'mine', uid: check.uid, question: `Q${index}` });
  }
  const history = (await call('GET', `/sentence-ask?about=mine&uid=${check.uid}`)).body.messages;
  assert.equal(history.length, MAX_CHAT_MESSAGES);
  assert.equal(history[0].text, 'Q0');
  assert.equal(ctx.talks.at(-1).messages[0].role, 'user');
  assert.equal((await call('GET', '/sentence-ask?about=mine&uid=chk-none')).status, 404);
  assert.equal((await call('POST', '/sentence-ask', { about: 'mine', uid: 'chk-none', question: 'x' })).body.error, 'Check not found');
});

test('asking about a sentence of a reply: a long one with code, the word and the paragraph; refusals; a failure stores nothing; one at a time', async t => {
  const ctx = setup(t);
  const call = await served(t, ctx);
  const sentence = `Run \`foo() => {}\` ${'and then check the result '.repeat(12)}`.trim();
  const body = { about: 'reply', sentence, word: 'result', around: 'The paragraph stands here.', question: 'What does it mean?' };
  assert.equal((await call('POST', '/sentence-ask', body)).status, 200);
  assert.ok(ctx.talks[0].system.includes('comes from a reply of a coding assistant'));
  assert.ok(ctx.talks[0].system.includes('"result"') && ctx.talks[0].system.includes('The paragraph stands here.'));
  const query = `?about=reply&sentence=${encodeURIComponent(`  ${sentence}`)}`;
  assert.equal((await call('GET', `/sentence-ask${query}`)).body.messages.length, 2);
  assert.ok(!JSON.stringify(ctx.db.prepare('SELECT * FROM learn_sentence_chats').all()).includes('paragraph stands'), 'around is not stored');
  for (const bad of [{ about: 'x' }, { about: 'reply', sentence: '' }, { about: 'reply', sentence: 'a'.repeat(601) }, { ...body, word: 'a'.repeat(41) },
    { ...body, around: 'a'.repeat(1201) }, { ...body, question: ' ' }, { ...body, question: 'a'.repeat(501) }]) {
    assert.equal((await call('POST', '/sentence-ask', { question: 'why', ...bad })).status, 400, JSON.stringify(bad).slice(0, 80));
  }
  ctx.state.fail = true;
  const failed = await call('POST', '/sentence-ask', body);
  assert.deepEqual(failed.body.at(-1), { error: 'DeepSeek returned an error (HTTP 500)', status: 502 });
  ctx.state.fail = false;
  assert.equal((await call('GET', `/sentence-ask${query}`)).body.messages.length, 2);
  let release;
  ctx.state.gate = new Promise(resolve => { release = resolve; });
  const running = ctx.ask.sentenceAsk('me', body);
  await assert.rejects(ctx.ask.sentenceAsk('me', body), { statusCode: 409 });
  release();
  await running;
  ctx.state.configured = false;
  assert.equal((await call('POST', '/sentence-ask', body)).status, 503);
  assert.equal(sentencePrompt({ subject: { about: 'mine', text: 't', ok: true, better: '', also: 'b', changes: [] } }).includes('correct and natural'), true);
});

test('a company computer asks its home; a home without the routes needs an update', async t => {
  const ctx = setup(t);
  const asked = [];
  let fail = null;
  const sync = {
    cacheOnly: () => true, mode: () => 'none', status: () => ({}), refresh: async () => {},
    askHome: async (route, options = {}) => { asked.push({ route, options }); if (fail) throw fail; return { ok: route }; },
  };
  const call = await served(t, ctx, { sync });
  await call('POST', '/writing-check', { text: TEXT, lang: 'en', extra: 1 });
  await call('POST', '/writing-check/find', { texts: [TEXT] });
  await call('GET', '/sentence-ask?about=reply&sentence=Hello%20there');
  const answer = await call('POST', '/sentence-ask', { about: 'mine', uid: 'chk-x', question: 'why' });
  assert.equal(answer.body.ok, 'sentence-ask');
  assert.deepEqual(asked.map(item => item.route), ['writing-check', 'writing-check/find', 'sentence-ask?about=reply&sentence=Hello+there', 'sentence-ask']);
  assert.deepEqual(asked[0].options.body, { text: TEXT, lang: 'en' });
  assert.equal(ctx.calls.length, 0);
  fail = Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
  assert.equal((await call('POST', '/writing-check', { text: TEXT })).status, 409);
  fail = Object.assign(new Error('Check not found'), { statusCode: 404 });
  assert.equal((await call('POST', '/sentence-ask', { about: 'mine', uid: 'chk-x', question: 'why' })).status, 404);
});

test('an engine that goes through the main engine forwards the calls, asks in one piece and says an older main needs an update', async t => {
  for (const [method, route] of [['POST', '/learn/writing-check'], ['POST', '/learn/writing-check/find'], ['GET', '/learn/sentence-ask?about=mine&uid=chk-1'], ['POST', '/learn/sentence-ask']]) {
    assert.ok(allowsHomeRequest(method, route), route);
  }
  assert.ok(timeoutMs('POST', '/learn/writing-check') > 90_000 && timeoutMs('POST', '/learn/sentence-ask') > 90_000);
  const sent = [];
  let reply = { status: 200, body: { messages: [] } };
  const main = {
    ready: async () => true, through: () => true, info: () => ({ name: 'main', online: true }), waiting: () => 0,
    forward: async request => { sent.push(request); return reply; },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/learn', createThroughHandler({ main, fail: (res, error) => res.status(500).json({ error: error.message }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/learn${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  await post('/sentence-ask', { about: 'mine' });
  assert.equal(sent[0].path, '/sentence-ask?one_piece=1');
  reply = { status: 404, body: { error: 'PERSONAL_HOME_NOT_ALLOWED' } };
  assert.equal((await post('/writing-check', { text: TEXT })).status, 409);
  reply = { status: 404, body: { error: 'Check not found' } };
  assert.equal((await post('/sentence-ask', {})).status, 404);
});

// ---- A message written in Chinese ----
const ENGLISH = { english: 'Take a look for me.' };

test('a Chinese message is said in English when asked for, stored once, found again only when asked for', async t => {
  const ctx = setup(t, { answer: ENGLISH });
  const call = await served(t, ctx);
  // A page or a forwarder from before does not say `translate`: nothing, as before.
  assert.equal((await call('POST', '/writing-check', { text: ZH })).body.checked, false);
  assert.equal(ctx.calls.length, 0);
  const first = (await call('POST', '/writing-check', { text: ZH, translate: true })).body;
  assert.deepEqual([first.checked, first.kind, first.ok, first.better, first.also, first.changes], [true, 'translation', false, ENGLISH.english, '', []]);
  assert.deepEqual(ctx.calls[0].user, { text: ZH });
  assert.match(ctx.calls[0].system, /idiomatic American English/);
  assert.equal((await call('POST', '/writing-check', { text: ZH, translate: true })).body.uid, first.uid);
  assert.equal(ctx.calls.length, 1);
  assert.equal((await call('POST', '/writing-check/find', { texts: [ZH] })).body.checks.length, 0);
  assert.equal((await call('POST', '/writing-check/find', { texts: [ZH], translate: true })).body.checks[0].kind, 'translation');
  // An English sentence keeps the check, with `translate` or not.
  ctx.state.answer = ANSWER;
  assert.equal((await call('POST', '/writing-check', { text: `${ZH} ${TEXT}`, translate: true })).body.kind, undefined);
  // The discussion is about the English sentence.
  await call('POST', '/sentence-ask', { about: 'mine', uid: first.uid, question: 'Why?' });
  assert.ok(ctx.talks[0].system.includes(ENGLISH.english) && !ctx.talks[0].system.includes('better form'));
  for (const bad of ['no json', '{}', '{"english":""}', JSON.stringify({ english: ZH })]) assert.throws(() => parseTranslation(bad, ZH), { statusCode: 502 });
  assert.equal(hasEnglishSentence(ZH), false);
});

test('a company computer passes `translate` to its home', async t => {
  const ctx = setup(t);
  const asked = [];
  const sync = {
    cacheOnly: () => true, mode: () => 'none', status: () => ({}), refresh: async () => {},
    askHome: async (route, options = {}) => { asked.push(options.body); return {}; },
  };
  const call = await served(t, ctx, { sync });
  await call('POST', '/writing-check', { text: ZH, lang: 'en', translate: true });
  await call('POST', '/writing-check/find', { texts: [ZH], translate: true });
  assert.deepEqual(asked, [{ text: ZH, lang: 'en', translate: true }, { texts: [ZH], translate: true }]);
});

// ---- Between engines ----
function side(t, name, instanceId, extra = {}) {
  const db = database(t);
  const clock = { now: NOW };
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '', now: () => clock.now });
  learn.saveSettings('me', { starter: null });
  const sync = createLearnSync({
    db, identity: () => ({ instance_id: instanceId, name }), owner: () => 'me', learn, now: () => clock.now, timeZone: 'UTC',
    linkKeys: { publicKey: () => 'x', linkKey: () => Buffer.alloc(32) }, log: { warn() {}, info() {} }, intervalMs: 0, ...extra,
  });
  return { ...setup(t, { db, clock, sync }), sync, instanceId };
}
const send = (from, to, { reviews = true, bump = true } = {}) => to.sync.applyPage(from.sync.exportPage(0, 1000, { reviews }), from.instanceId, { bump });
const messages = one => one.db.prepare('SELECT thread, role, text FROM learn_sentence_chats ORDER BY at, uid').all();
const checks = one => one.db.prepare('SELECT uid, text, ok, better, changes, at FROM learn_checks ORDER BY uid').all();

test('sync: the checks and the threads reach every normal engine, a union; one text checked twice keeps the earlier check; none to a company computer', async t => {
  const A = side(t, 'A', 'engine-a');
  const B = side(t, 'B', 'engine-b');
  const check = await A.writing.check('me', { text: TEXT });
  await A.ask.sentenceAsk('me', { about: 'mine', uid: check.uid, question: 'Why?' });
  await A.ask.sentenceAsk('me', { about: 'reply', sentence: 'The retry is idempotent here.', question: 'What?' });
  assert.ok(send(A, B) > 0);
  assert.deepEqual(checks(B), checks(A));
  assert.deepEqual(messages(B), messages(A));
  assert.equal(send(A, B), 0);
  assert.equal(B.writing.find('me', { texts: [TEXT] }).checks[0].asked, 1);
  await B.ask.sentenceAsk('me', { about: 'mine', uid: check.uid, question: 'And on B?' });
  send(B, A);
  assert.deepEqual(messages(A), messages(B));

  const C = side(t, 'C', 'engine-c');
  C.clock.now = NOW + 60_000;
  await C.writing.check('me', { text: TEXT });
  send(A, C);
  send(C, A);
  assert.deepEqual(checks(C), checks(A));
  assert.equal(checks(A)[0].at, checks(B)[0].at, 'the earlier one is kept');

  const D = side(t, 'D', 'engine-d');
  D.sync.applyPage(A.sync.exportPage(0, 1000, { reviews: false }), A.instanceId, { bump: false });
  assert.equal(checks(D).length + messages(D).length, 0);
  assert.equal(B.sync.applyPage({ checks: [{ uid: 'chk-bad' }], sentence_chats: [{ uid: 'abcdefgh', thread: 'x', role: 'user', text: 'x', at: 1 }] }, 'engine-z'), 0);
  const { checks: gone, sentence_chats: alsoGone, ...older } = A.sync.exportPage(0, 1000);
  assert.ok(gone.length && alsoGone.length);
  const kept = [checks(B), messages(B)];
  B.sync.applyPage(older, A.instanceId);
  assert.deepEqual([checks(B), messages(B)], kept, 'a page of an older peer changes nothing here');
});

test('sync: a translation reaches the engines that know it; an engine from before refuses it, and a main engine from before is not sent it', async t => {
  const A = side(t, 'A', 'engine-a');
  A.state.answer = ENGLISH;
  const made = await A.writing.check('me', { text: ZH, translate: true });
  const B = side(t, 'B', 'engine-b');
  assert.ok(send(A, B) > 0);
  assert.equal(B.writing.find('me', { texts: [ZH], translate: true }).checks[0].better, ENGLISH.english);
  const page = A.sync.exportPage(0, 1000);
  assert.equal(page.checks[0].lang, 'translation', 'the value an earlier checkFromPeer refuses (zh and en only)');
  assert.equal(page.checks[0].uid, made.uid);
  assert.equal(A.sync.exportPage(0, 1000, { translations: false }).checks.length, 0);
});

test('the home answers a company computer over the link routes, one JSON each, with the messages of its refusals', async t => {
  const home = side(t, 'H', 'engine-h', { serviceLinks: { peers: () => [{ id: 'l', name: 'company', online: true }] } });
  const app = express();
  app.use(express.json());
  app.use('/v1/learn-sync', createEngineLearnSyncRouter({
    service: () => home.sync, serviceLinks: () => ({ linkForToken: () => ({ id: 'l' }) }), enabled: () => true,
    requireEngineAuth: () => (req, res, next) => { req.engineAuth = { tokenId: 1 }; next(); },
  }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/learn-sync${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const check = (await call('POST', '/writing-check', { text: TEXT })).body;
  assert.equal(check.better, BETTER);
  assert.equal((await call('POST', '/writing-check/find', { texts: [TEXT] })).body.checks.length, 1);
  const asked = await call('POST', '/sentence-ask', { about: 'mine', uid: check.uid, question: 'Why?' });
  assert.equal(asked.body.messages.length, 2);
  assert.equal((await call('GET', `/sentence-ask?about=mine&uid=${check.uid}`)).body.messages.length, 2);
  const missing = await call('GET', '/sentence-ask?about=mine&uid=chk-none');
  assert.deepEqual([missing.status, missing.body.error], [404, 'Check not found']);
});
