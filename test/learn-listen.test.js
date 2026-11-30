// Listen of Learn ("Listen" in docs/design/learn-english-listen.md; services/learn-listen.js): the recent words (by recency, wrong ones first, the
// due cards), the prompt, the strict reading of the model's answer, the words each track uses (computed here), the retry and the missing words,
// the stored sets (reuse, fresh, the newest kept), one make at a time and the rate limit, the declared state key and the Chinese messages. The
// model is a stub (`converse`), the voice a stub (`speech`).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-listen-data-'));
delete process.env.TAGENT_HOME;
const Database = require('better-sqlite3');
const listenModule = require('../services/learn-listen');
const { createListenCache } = require('../services/learn-listen-audio');
const registry = require('../lib/server-state-keys');
const { readState } = require('../services/settings-sync-store');

const {
  createLearnListen, uses, readTracks, cover, systemPrompt, userMessage, partnerVoice, alternate, NO_WORDS, NO_VOICE, BUSY, TOO_MANY, UNREADABLE,
  SET_NOT_FOUND, BAD_RANGE, BAD_MAX,
} = listenModule;

const NOW = Date.UTC(2026, 10, 29, 4, 0, 0);
const DAY = 86_400_000;
const ZH = '\u90e8\u7f72'; // a Chinese meaning (user content)

function database(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-listen-'));
  const db = new Database(path.join(dir, 'db.sqlite'));
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, dir };
}
let uid = 0;
function card(db, { en, kind = 'word', zh = '', suspended = 0, reps = 0, due = NOW + DAY, lastCorrect = null, context = '', contextSource = '', owner = 'me' }) {
  const result = db.prepare(`INSERT INTO learn_cards (owner, kind, en, norm, zh, source, context, context_source, created_at, due_at, reps, last_correct, suspended)
    VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?)`).run(owner, kind, en, en.toLowerCase(), zh, context, contextSource, NOW - 30 * DAY, due, reps, lastCorrect, suspended);
  return Number(result.lastInsertRowid);
}
function answer(db, cardId, at, correct = 1, owner = 'me') {
  uid += 1;
  db.prepare("INSERT INTO learn_reviews (card_id, owner, at, mode, grade, correct, uid) VALUES (?, ?, ?, 'spell', ?, ?, ?)")
    .run(cardId, owner, at, correct ? 'good' : 'again', correct ? 1 : 0, `u${uid}`);
}

// A sentence of about `n` words that uses `words`.
const filler = (words, n = 70) => {
  const base = `${words.join(' and ')} came up today.`;
  const extra = Array.from({ length: Math.max(0, n - base.split(' ').length) }, (_, index) => ['we', 'talked', 'about', 'the', 'plan'][index % 5]).join(' ');
  return `${base} ${extra}.`;
};
const story = (words, title = 'A quiet morning') => ({
  kind: 'story', title, zh_gist: '\u4e00\u4e2a\u6545\u4e8b',
  lines: [{ speaker: null, text: filler(words, 40) }, { speaker: null, text: filler([], 40) }, { speaker: null, text: filler([], 40) }],
});
const dialogue = (words, title = 'At the desk') => ({
  kind: 'dialogue', title, zh_gist: '\u4e00\u6bb5\u5bf9\u8bdd',
  lines: [{ speaker: 'A', text: filler(words, 40) }, { speaker: 'B', text: filler([], 40) }, { speaker: 'A', text: filler([], 40) }],
});
const answerOf = tracks => JSON.stringify({ tracks });

function stubModel(answers) {
  const calls = [];
  const list = [].concat(answers);
  const converse = async (owner, system, messages, options) => {
    calls.push({ owner, system, messages, options });
    const next = list.length > 1 ? list.shift() : list[0];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(calls.at(-1)) : next;
  };
  return { calls, converse };
}

function setup(t, { answers = [answerOf([story(['deploy']), dialogue(['debug'])])], ready = true, configured = true, level = null, clock = { now: NOW }, ...options } = {}) {
  const { db, dir } = database(t);
  const model = stubModel(answers);
  const learn = { storedLevel: () => level, settings: () => ({ voice_id_bailian: 'Cindy_v3.1', voice_region: 'beijing' }) };
  const speech = { status: () => ({ bailian: { ready } }), speak: async () => { throw new Error('not in this test'); } };
  const cache = createListenCache({ dir: path.join(dir, 'learn-listen') });
  const listen = createLearnListen({
    db, learn, converse: model.converse, isConfigured: () => configured, speech, cache, now: () => clock.now, log: { warn() {} }, ...options,
  });
  return { db, listen, model, clock };
}

test('the recent words: answered in the range, wrong-answered first, then the newest; sentences, suspended cards and other owners left out', t => {
  const { db, listen } = setup(t);
  const deploy = card(db, { en: 'deploy', zh: ZH });
  const debug = card(db, { en: 'debug' });
  const merge = card(db, { en: 'merge' });
  const old = card(db, { en: 'legacy' });
  const hidden = card(db, { en: 'hidden', suspended: 1 });
  const sentence = card(db, { en: 'We deploy today.', kind: 'sentence' });
  const theirs = card(db, { en: 'theirs', owner: 'other' });
  answer(db, deploy, NOW - 2 * DAY);
  answer(db, debug, NOW - 1 * DAY);
  answer(db, merge, NOW - 5 * DAY, 0);
  answer(db, merge, NOW - 4 * DAY, 1);
  answer(db, old, NOW - 10 * DAY);
  answer(db, hidden, NOW - DAY);
  answer(db, sentence, NOW - DAY);
  answer(db, theirs, NOW - DAY, 1, 'other');
  const week = listen.words('me', {});
  assert.equal(week.days, 7);
  assert.deepEqual(week.words, [
    { id: merge, word: 'merge', zh: '', wrong: true },
    { id: debug, word: 'debug', zh: '', wrong: false },
    { id: deploy, word: 'deploy', zh: ZH, wrong: false },
  ]);
  assert.deepEqual(week.ready, { voice: true, model: true });
  assert.deepEqual(listen.words('me', { days: '3' }).words.map(word => word.word), ['debug', 'deploy']);
  assert.deepEqual(listen.words('me', { days: '14', max: '2' }).words.map(word => word.word), ['merge', 'debug']);
  assert.equal(listen.words('me', { days: 14 }).words.length, 4);
  assert.throws(() => listen.words('me', { days: '5' }), { message: BAD_RANGE, statusCode: 400 });
  assert.throws(() => listen.words('me', { max: '31' }), { message: BAD_MAX, statusCode: 400 });
  assert.throws(() => listen.words('me', { max: '0' }), { message: BAD_MAX, statusCode: 400 });
  assert.throws(() => listen.words('me', { max: '2x' }), { message: BAD_MAX, statusCode: 400 });
});

test("'due': the learnt word cards due now, the last answered wrong first, then the most overdue", t => {
  const { db, listen } = setup(t, { ready: false, configured: false });
  card(db, { en: 'fresh', reps: 0, due: NOW - DAY }); // never answered: not learnt
  const late = card(db, { en: 'late', reps: 3, due: NOW - 3 * DAY, lastCorrect: 1 });
  const soon = card(db, { en: 'soon', reps: 2, due: NOW - DAY, lastCorrect: 1 });
  const wrong = card(db, { en: 'wrong', reps: 2, due: NOW - 60_000, lastCorrect: 0 });
  card(db, { en: 'later', reps: 2, due: NOW + DAY, lastCorrect: 0 });
  const due = listen.words('me', { days: 'due' });
  assert.equal(due.days, 'due');
  assert.deepEqual(due.words.map(word => word.id), [wrong, late, soon]);
  assert.equal(due.words[0].wrong, true);
  assert.deepEqual(due.ready, { voice: false, model: false });
});

test('the prompt: the level, the rules, the words with their meaning and only an example of their own (never a task title or the login)', t => {
  const { db, listen } = setup(t);
  const deploy = card(db, { en: 'deploy', zh: ZH, context: 'We deploy on Fridays.', contextSource: 'generated' });
  const title = card(db, { en: 'refactor', context: 'Fix login task of Torin', contextSource: '' });
  const own = card(db, { en: 'release', context: 'The release went well.', contextSource: '' });
  card(db, { en: 'The release went well.', kind: 'sentence' });
  for (const id of [deploy, title, own]) answer(db, id, NOW - DAY);
  const rows = listen.selectRows('me', { days: 7, max: 15 });
  const user = JSON.parse(userMessage(rows, 2));
  assert.equal(user.tracks, 2);
  const byWord = Object.fromEntries(user.words.map(word => [word.word, word]));
  assert.deepEqual(byWord.deploy, { word: 'deploy', meaning: ZH, example: 'We deploy on Fridays.' });
  assert.equal(byWord.refactor.example, '', 'a task title is not an example');
  assert.equal(byWord.release.example, 'The release went well.');
  const system = systemPrompt({ level: { level: 'B2', label: 'upper intermediate' }, tracks: 3 });
  assert.match(system, /B2 \(upper intermediate\) on the CEFR scale/);
  assert.match(system, /180 to 280 words/);
  assert.match(system, /Use every given word at least once/);
  assert.match(system, /base form or a natural inflected form/);
  assert.match(system, /contain no Chinese characters/);
  assert.match(system, /"zh_gist"/);
  assert.match(system, /"speaker": "A" or "speaker": "B"/);
  assert.match(system, /first track is a "story", the second a "dialogue"/);
  assert.match(system, /3 tracks in all/);
  assert.match(systemPrompt({ tracks: 2 }), /about CEFR B1/);
  assert.doesNotMatch(system + JSON.stringify(user), /\bme\b|Torin|2026/);
});

test('the answer is read strictly: counts, kinds, speakers, empty or long lines, Chinese, lengths', () => {
  const good = [story(['deploy']), dialogue(['debug'])];
  const tracks = readTracks(`Here you are:\n\`\`\`json\n${answerOf(good)}\n\`\`\``);
  assert.equal(tracks.length, 2);
  assert.deepEqual(tracks[0].lines[0].speaker, null);
  assert.deepEqual(tracks[1].lines.map(line => line.speaker), ['A', 'B', 'A']);
  const refused = (value, reason) => assert.throws(() => readTracks(typeof value === 'string' ? value : answerOf(value)), error => {
    assert.equal(error.message, UNREADABLE);
    assert.equal(error.statusCode, 502);
    assert.match(error.reason, reason);
    return true;
  });
  refused('no json at all', /no json/);
  refused('{"tracks": [', /no json|not json/);
  refused([story(['a'])], /track count/);
  refused(Array.from({ length: 9 }, () => story(['a'])), /track count/);
  refused([{ ...story(['a']), kind: 'song' }, dialogue(['b'])], /kind/);
  refused([story(['a']), { ...dialogue(['b']), lines: [{ speaker: 'A', text: filler([], 40) }, { speaker: 'C', text: filler([], 40) }] }], /speaker/);
  refused([story(['a']), { ...dialogue(['b']), lines: [{ speaker: 'A', text: filler([], 40) }, { speaker: 'A', text: filler([], 40) }] }], /one speaker/);
  refused([{ ...story(['a']), lines: [{ speaker: null, text: '   ' }, { speaker: null, text: filler([], 40) }] }, dialogue(['b'])], /line text/);
  refused([{ ...story(['a']), lines: [{ speaker: null, text: 'x'.repeat(301) }] }, dialogue(['b'])], /line text/);
  refused([{ ...story(['a']), lines: [{ speaker: null, text: `${filler([], 40)} \u90e8\u7f72` }, { speaker: null, text: filler([], 40) }] }, dialogue(['b'])], /line text/);
  refused([{ ...story(['a']), title: '\u6807\u9898' }, dialogue(['b'])], /title/);
  refused([{ ...story(['a']), zh_gist: '' }, dialogue(['b'])], /gist/);
  refused([{ ...story(['a']), lines: [{ speaker: null, text: 'Too short.' }] }, dialogue(['b'])], /length/);
  refused([{ ...story(['a']), lines: [] }, dialogue(['b'])], /lines/);
  // The kinds are put in turn, each kind keeping its order.
  const order = alternate([story([], 'S1'), story([], 'S2'), dialogue([], 'D1'), story([], 'S3'), dialogue([], 'D2')]);
  assert.deepEqual(order.map(track => track.title), ['S1', 'D1', 'S2', 'D2', 'S3']);
});

test('the words a text uses: base forms, inflections, irregular forms and phrases; not a different word', () => {
  assert.ok(uses('We deployed it.', 'deploy'));
  assert.ok(uses('She is deploying now.', 'deploy'));
  assert.ok(uses('Two deploys a day.', 'deploy'));
  assert.ok(uses('He studies hard.', 'study'));
  assert.ok(uses('They stopped early.', 'stop'));
  assert.ok(uses('We are planning it.', 'plan'));
  assert.ok(uses('The code was written yesterday.', 'write'));
  assert.ok(uses('It is the best idea.', 'good'));
  assert.ok(uses('She saved the file.', 'save'));
  assert.ok(uses('He looked it up and then looked up again.', 'look up'));
  assert.ok(uses('A well-tested change.', 'test'));
  assert.ok(uses('The TEAM\u2019s plan.', 'team'));
  assert.ok(!uses('The deployment is done.', 'deploy'));
  assert.ok(!uses('He looked at it.', 'look up'));
  assert.ok(!uses('A dog barked.', 'cat'));
});

test('coverage is computed here: words_used per track, missing ids', () => {
  const rows = [{ id: 1, en: 'deploy' }, { id: 2, en: 'debug' }, { id: 3, en: 'rollback' }];
  const { tracks, missing } = cover([story(['deployed']), dialogue(['debugging', 'deploys'])], rows);
  assert.deepEqual(tracks.map(track => [track.id, track.words_used]), [['t1', [1]], ['t2', [1, 2]]]);
  assert.deepEqual(missing, [3]);
});

test('make: the set with its tracks and words, stored; a retry for missing words, and the missing ones said', async t => {
  const first = answerOf([story(['deploy']), dialogue(['debug'])]);
  const second = answerOf([story(['deploy', 'merge']), dialogue(['debug'])]);
  const { db, listen, model } = setup(t, { answers: [first, second], level: { level: 'B1', label: 'intermediate' } });
  const ids = ['deploy', 'debug', 'merge'].map(en => card(db, { en }));
  ids.forEach((id, index) => answer(db, id, NOW - (index + 1) * 60_000));
  const { set, reused } = await listen.make('me', { days: 7, max: 15, speed: 'slow' });
  assert.equal(reused, false);
  assert.equal(model.calls.length, 2);
  const retry = model.calls[1].messages;
  assert.deepEqual(retry.map(message => message.role), ['user', 'assistant', 'user']);
  assert.match(retry[2].content, /"merge"/);
  assert.match(set.id, /^[0-9a-f]{16}$/);
  assert.equal(set.created_at, new Date(NOW).toISOString());
  assert.deepEqual([set.days, set.level, set.speed], [7, 'B1', 'slow']);
  assert.deepEqual(set.words.map(word => word.word), ['deploy', 'debug', 'merge']);
  assert.deepEqual(set.tracks.map(track => [track.id, track.kind, track.words_used.length]), [['t1', 'story', 2], ['t2', 'dialogue', 1]]);
  assert.deepEqual(set.missing, []);
  assert.equal(Object.hasOwn(set, 'sig'), false);
  assert.deepEqual(model.calls[0].options, { timeoutMs: 180_000, temperature: 0.7, maxTokens: 8000 });
  // Stored: the list and the set.
  assert.deepEqual(listen.sets('me'), { sets: [{ id: set.id, created_at: set.created_at, days: 7, word_count: 3, titles: ['A quiet morning', 'At the desk'] }] });
  assert.deepEqual(listen.set('me', set.id).set, set);
  assert.throws(() => listen.set('me', 'f'.repeat(16)), { message: SET_NOT_FOUND, statusCode: 404 });
  assert.throws(() => listen.set('me', '../x'), { message: SET_NOT_FOUND, statusCode: 404 });
  const row = readState(db, listenModule.setsKey('me'));
  assert.equal(row.sets.length, 1);
});

test('make: still missing after the retry -> the tracks with `missing`; an unreadable answer is tried once more; two -> 502', async t => {
  const partial = answerOf([story(['deploy']), dialogue([])]);
  const one = setup(t, { answers: [partial, partial] });
  const a = card(one.db, { en: 'deploy' });
  const b = card(one.db, { en: 'rollback' });
  answer(one.db, a, NOW - 1000);
  answer(one.db, b, NOW - 2000);
  const { set } = await one.listen.make('me', {});
  assert.deepEqual(set.missing, [b]);
  assert.equal(one.model.calls.length, 2);

  const two = setup(t, { answers: ['not json', answerOf([story(['deploy']), dialogue([])])] });
  answer(two.db, card(two.db, { en: 'deploy' }), NOW - 1000);
  const made = await two.listen.make('me', {});
  assert.deepEqual(made.set.missing, []);
  assert.match(two.model.calls[1].messages[2].content, /did not follow the rules/);

  const three = setup(t, { answers: ['nope'] });
  answer(three.db, card(three.db, { en: 'deploy' }), NOW - 1000);
  await assert.rejects(three.listen.make('me', {}), { message: UNREADABLE, statusCode: 502 });
  assert.equal(three.model.calls.length, 2);
  assert.equal(readState(three.db, listenModule.setsKey('me')), null, 'nothing stored');
});

test('make refuses before the model: no words 400, no voice 409, no model 503; a model failure keeps its status', async t => {
  const empty = setup(t);
  await assert.rejects(empty.listen.make('me', {}), { message: NO_WORDS, statusCode: 400 });
  const noVoice = setup(t, { ready: false });
  answer(noVoice.db, card(noVoice.db, { en: 'deploy' }), NOW - 1000);
  await assert.rejects(noVoice.listen.make('me', {}), { message: NO_VOICE, statusCode: 409, code: 'LISTEN_NO_VOICE' });
  const noModel = setup(t, { configured: false });
  answer(noModel.db, card(noModel.db, { en: 'deploy' }), NOW - 1000);
  await assert.rejects(noModel.listen.make('me', {}), { message: 'Translation service not configured yet', statusCode: 503 });
  for (const item of [empty, noVoice, noModel]) assert.equal(item.model.calls.length, 0);
  const down = setup(t, { answers: [Object.assign(new Error('DeepSeek returned an error (HTTP 500)'), { statusCode: 500 })] });
  answer(down.db, card(down.db, { en: 'deploy' }), NOW - 1000);
  await assert.rejects(down.listen.make('me', {}), { statusCode: 500 });
  await assert.rejects(down.listen.make('me', { speed: 'fast' }), { message: 'Unknown speed', statusCode: 400 });
});

test('make reuses the same words, range and level for 6 hours unless fresh; the newest sets are kept', async t => {
  const { db, listen, model, clock } = setup(t, { maxSets: 2, answers: [answerOf([story(['deploy']), dialogue([])])] });
  answer(db, card(db, { en: 'deploy' }), NOW - 1000);
  const first = await listen.make('me', { speed: 'normal' });
  const again = await listen.make('me', { speed: 'slow' });
  assert.equal(again.reused, true);
  assert.equal(again.set.id, first.set.id);
  assert.equal(again.set.speed, 'slow');
  assert.equal(model.calls.length, 1);
  const fresh = await listen.make('me', { fresh: true });
  assert.notEqual(fresh.set.id, first.set.id);
  clock.now += 6 * 60 * 60 * 1000 + 1;
  const later = await listen.make('me', {});
  assert.equal(later.reused, false);
  assert.equal(model.calls.length, 3);
  // Another range is another set.
  await listen.make('me', { days: '14', fresh: false });
  assert.equal(model.calls.length, 4);
  const kept = listen.sets('me').sets;
  assert.equal(kept.length, 2, 'the newest maxSets');
  assert.equal(kept[1].id, later.set.id);
});

test('one make at a time per owner (409), and at most 6 makes a minute (429)', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { db, listen, clock } = setup(t, { answers: [async () => { await gate; return answerOf([story(['deploy']), dialogue([])]); }] });
  answer(db, card(db, { en: 'deploy' }), NOW - 1000);
  const running = listen.make('me', {});
  await assert.rejects(listen.make('me', { fresh: true }), { message: BUSY, statusCode: 409, code: 'LISTEN_BUSY' });
  release();
  await running;
  for (let index = 1; index < 6; index += 1) await listen.make('me', { fresh: true });
  await assert.rejects(listen.make('me', { fresh: true }), { message: TOO_MANY, statusCode: 429 });
  clock.now += 60_001;
  await listen.make('me', { fresh: true });
});

test('the voice of speaker B is of the other sex and accent of the person\'s voice', () => {
  assert.equal(partnerVoice('Cindy_v3.1'), 'Brian_v3.1');
  assert.equal(partnerVoice('Brian_v3.1'), 'Cindy_v3.1');
  assert.equal(partnerVoice('Emily_v3.1'), 'Eric_v3.1');
  assert.equal(partnerVoice('Luca_v3.1'), 'Emily_v3.1');
});

test('the sets key is declared as runtime state of services/learn-listen.js', () => {
  const entry = registry.declared('system_state', listenModule.setsKey('me'));
  assert.ok(entry);
  assert.equal(entry.scope, 'runtime');
  assert.equal(entry.owner, 'services/learn-listen.js');
});

test('every English message of Listen has a Chinese translation', () => {
  const root = path.join(__dirname, '..');
  const source = ['services/learn-listen.js', 'routes/learn-listen.js'].map(name => fs.readFileSync(path.join(root, name), 'utf8')).join('\n');
  const messages = new Set(['Listening is not available']); // routes/learn.js
  for (const match of source.matchAll(/^const [A-Z_]+ = '([^']+)';$/gm)) messages.add(match[1]);
  for (const match of source.matchAll(/^const UNREADABLE = "([^"]+)";$/gm)) messages.add(match[1]);
  for (const match of source.matchAll(/LearnError\('([^']+)'/g)) messages.add(match[1]);
  const text = fs.readFileSync(path.join(root, 'public/js/i18n-zh-server.js'), 'utf8');
  assert.ok(messages.size >= 12);
  for (const message of messages) {
    if (/^[a-z:]+$/.test(message)) continue; // a capability, not a message
    assert.ok(text.includes(JSON.stringify(message)), `no Chinese for ${JSON.stringify(message)}`);
  }
});
