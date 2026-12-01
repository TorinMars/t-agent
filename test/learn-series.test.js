// Learn: the coach's kept practice series and a stopped answer ("A series you can leave" and "Stop an answer" in docs/design/learn-english-coach.md;
// services/learn-series.js, services/learn-coach.js, services/learn-sync.js): the check of the stored form, the merge rule, save / resume / end /
// replace / the age limit, the cards mapped back to the cards of this engine, the result that ends the series, two engines that answer the same
// series, and an aborted answer that keeps what was written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-series-data-'));
delete process.env.TAGENT_HOME;
const Database = require('better-sqlite3');
const { createLearn } = require('../services/learn');
const { createLearnSync } = require('../services/learn-sync');
const { createLearnCoach } = require('../services/learn-coach');
const { cleanSeries, progressOf, mergeSeries, resolveSeries, MAX_AGE_MS } = require('../services/learn-series');

const NOW = Date.UTC(2026, 11, 1, 4, 0, 0);
const TZ = 'UTC';
const meta = '\n<<meta>>{"cards":[],"mistakes":[],"suggestions":[]}';

function database(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-series-'));
  const db = new Database(path.join(dir, 'db.sqlite'));
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
function side(t, { name = 'A', instanceId = 'engine-a', script = null, words = ['separate', 'receive', 'necessary'] } = {}) {
  const db = database(t);
  const clock = { now: NOW };
  const learn = createLearn({ db, now: () => clock.now, timeZone: TZ, lookupWord: null, lookupPhonetic: () => '' });
  learn.saveSettings('me', { starter: null });
  // Cards are added in a different order on each engine, so their ids differ.
  for (const word of words) learn.addCard('me', { kind: 'word', en: word, zh: 'x', source: 'manual' });
  const sync = createLearnSync({
    db, identity: () => ({ instance_id: instanceId, name }), owner: () => 'me', learn, now: () => clock.now, timeZone: TZ,
    linkKeys: { publicKey: () => 'x', linkKey: () => Buffer.alloc(32) }, log: { warn() {}, info() {} }, intervalMs: 0,
  });
  const coach = createLearnCoach({
    db, learn, sync, timeZone: TZ, now: () => clock.now, isConfigured: () => true, activeModel: () => ({ provider: 'stub', model: 'x' }),
    converse: async () => 'Summary.',
    converseTools: async (owner, system, messages, options) => {
      if (script) return script({ system, messages, options });
      const text = `Answer on ${name}.${meta}`;
      if (options.onDelta) options.onDelta(text);
      return { content: text, toolCalls: [] };
    },
  });
  return { db, clock, learn, sync, coach, instanceId, name };
}
const exchange = (from, to) => to.sync.applyPage(from.sync.exportPage(0, 1000), from.instanceId, { bump: true });
const both = (A, B) => exchange(A, B) + exchange(B, A);

// A stored series as the page sends it (learn-series.mjs seriesToStored): the cards are { kind, en }.
const item = (en, mode = 'spell', extra = {}) => ({ kind: 'word', en, mode, exercise: 'spell', again: false, ...extra });
const answered = (en, correct = true, step = 0) => ({ kind: 'word', en, mode: 'spell', exercise: 'spell', again: false, step, correct, skipped: false, answer: en });
function stored({ id = 's-1', started = NOW, at = 0, answers = [], words = ['separate', 'receive', 'necessary'], kind = 'today_spelling' } = {}) {
  return {
    id, kind, message_uid: 'm-1', proposal_id: 'p-1', started_at: started,
    run: { plan_id: 'plan-1', minutes: 2, step: 0, at, startedAt: started, steps: [{ mode: 'spell', items: words.map(word => item(word)) }], answers },
  };
}

test('the stored form is checked: ids, steps, items, size; the position counts the items passed', () => {
  assert.equal(cleanSeries(null), null);
  assert.equal(cleanSeries({ ...stored(), id: 'has space' }), null);
  assert.equal(cleanSeries({ ...stored(), started_at: 0 }), null, 'needs its start');
  assert.equal(cleanSeries({ ...stored(), run: { ...stored().run, steps: [] } }), null, 'needs items');
  assert.equal(cleanSeries({ ...stored(), run: { ...stored().run, steps: [{ mode: 'nope', items: [item('x')] }] } }), null);
  const huge = stored({ words: Array.from({ length: 250 }, (_, i) => `${'w'.repeat(290)}${i}`) });
  huge.run.answers = Array.from({ length: 1000 }, () => ({ ...answered('w'.repeat(290)), answer: 'z'.repeat(300) }));
  assert.equal(cleanSeries(huge), null, 'over the size limit');
  const clean = cleanSeries({ ...stored({ at: 2 }), evil: 1, run: { ...stored({ at: 2 }).run, extra: 1, steps: [{ mode: 'spell', items: [item('a'), item('b'), { kind: 'x', en: 'bad' }] }] } });
  assert.deepEqual(clean.run.steps[0].items.map(one => one.en), ['a', 'b'], 'an item that does not check is left out');
  assert.equal('evil' in clean, false);
  const two = cleanSeries({ ...stored(), run: { ...stored().run, step: 1, at: 1, steps: [{ mode: 'study', items: [item('a', 'study'), item('b', 'study')] }, { mode: 'spell', items: [item('a'), item('b')] }] } });
  assert.equal(progressOf(two), 3, 'two items of the first step and one of the second');
});

test('the merge rule: a later series wins, then an ended one, then the one that passed more items, then the newer update, then the greater engine', () => {
  const row = (fields = {}) => ({ series_id: 's-1', started_at: 100, progress: 5, ended: false, updated_at: 1000, by: 'a', ...fields });
  const wins = (a, b) => mergeSeries(a, b);
  assert.equal(wins(null, row()).progress, 5);
  assert.equal(wins(row(), null).progress, 5);
  const later = row({ series_id: 's-2', started_at: 200, progress: 0 });
  assert.equal(wins(row(), later), later, 'another series that started later replaces it, whatever its progress');
  assert.equal(wins(later, row()), later);
  const ended = row({ ended: true, progress: 2 });
  assert.equal(wins(row(), ended), ended, 'an ended series is final');
  assert.equal(wins(ended, row({ progress: 9 })), ended);
  const further = row({ progress: 8 });
  assert.equal(wins(row(), further), further, 'newest index wins');
  assert.equal(wins(further, row()), further);
  const newer = row({ updated_at: 2000 });
  assert.equal(wins(row(), newer), newer);
  const greater = row({ by: 'b' });
  assert.equal(wins(row(), greater), greater);
  assert.equal(wins(greater, row()), greater, 'the same on both sides');
  const old = row({ series_id: 's-0', started_at: 50, ended: true });
  assert.equal(wins(row(), old).series_id, 's-1', 'an ended older series does not end a newer one');
});

test('save, resume at the kept position, end, replace by a newer series, a series that is behind does not move the kept one, the age limit', t => {
  const A = side(t);
  assert.deepEqual(A.coach.series('me'), { series: null });
  assert.equal(A.coach.saveSeries('me', { series: stored({ at: 1 }) }).kept, true);
  const first = A.coach.series('me').series;
  assert.deepEqual([first.id, first.run.at, first.run.answers.length, first.updated_at > 0], ['s-1', 1, 0, true]);
  A.coach.saveSeries('me', { series: stored({ at: 3, answers: [answered('separate'), answered('receive', false), answered('necessary')] }) });
  assert.equal(A.coach.series('me').series.run.at, 3, 'resume where the person was');
  assert.equal(A.coach.saveSeries('me', { series: stored({ at: 2 }) }).kept, false, 'two devices: the further one is kept');
  assert.equal(A.coach.series('me').series.run.at, 3);
  assert.throws(() => A.coach.saveSeries('me', { series: { id: 'x' } }), { statusCode: 400 });

  // Starting another series replaces it (the page ended the kept one first); an older start does not.
  assert.equal(A.coach.saveSeries('me', { series: stored({ id: 's-0', started: NOW - 1000, at: 2 }) }).kept, false);
  A.clock.now = NOW + 1000;
  assert.equal(A.coach.saveSeries('me', { series: stored({ id: 's-2', started: NOW + 1000, at: 1, kind: 'mistakes_series' }) }).kept, true);
  assert.deepEqual([A.coach.series('me').series.id, A.coach.series('me').series.kind], ['s-2', 'mistakes_series']);

  // End: another series' id leaves it; its own id (or none) removes it.
  assert.equal(A.coach.endSeries('me', 's-1').ended, false);
  assert.equal(A.coach.series('me').series.id, 's-2');
  assert.equal(A.coach.endSeries('me', 's-2').ended, true);
  assert.equal(A.coach.series('me').series, null);
  assert.equal(A.coach.saveSeries('me', { series: stored({ id: 's-2', started: NOW + 1000, at: 2 }) }).kept, false, 'an ended series does not come back from a late save');

  // The age limit: not touched for 7 days, it is dropped silently.
  A.clock.now = NOW + 5000;
  A.coach.saveSeries('me', { series: stored({ id: 's-3', started: NOW + 5000, at: 1 }) });
  A.clock.now = NOW + 5000 + MAX_AGE_MS - 10_000;
  assert.equal(A.coach.series('me').series.id, 's-3');
  A.clock.now = NOW + 5000 + MAX_AGE_MS + 10_000;
  assert.equal(A.coach.series('me').series, null);
  assert.equal(A.db.prepare("SELECT ended FROM learn_coach_series WHERE owner = 'me'").pluck().get(), 1, 'a tombstone, so every engine drops it');
});

test('the result of the series ends it, once it is stored; the result of another series leaves the kept one', async t => {
  const A = side(t);
  A.coach.saveSeries('me', { series: stored({ at: 2 }) });
  const result = { plan_id: 'plan-1', message_uid: 'm-1', steps: [{ mode: 'spell', done: 2, right: 2 }], done: 2, total: 3, right: 2, seconds: 30, missed: [], stopped: true };
  await A.coach.practiceResult('me', { ...result, series_id: 'other' });
  assert.equal(A.coach.series('me').series.id, 's-1');
  await A.coach.practiceResult('me', { ...result, series_id: 's-1' });
  assert.equal(A.coach.series('me').series, null);
  const roles = A.coach.view('me').messages.map(message => message.role);
  assert.deepEqual(roles, ['practice', 'assistant', 'practice', 'assistant']);
});

test('the cards come back as the cards of this engine (their ids differ), with a plan example kept, and a series whose word is gone cannot be resumed', async t => {
  const A = side(t, { words: ['separate', 'receive', 'necessary'] });
  const B = side(t, { name: 'B', instanceId: 'engine-b', words: ['necessary', 'receive', 'separate'] });
  const idA = en => A.db.prepare('SELECT id FROM learn_cards WHERE en = ?').pluck().get(en);
  const idB = en => B.db.prepare('SELECT id FROM learn_cards WHERE en = ?').pluck().get(en);
  assert.notEqual(idA('separate'), idB('separate'));
  const series = stored({
    at: 1, answers: [answered('separate')], words: ['separate', 'receive', 'necessary'],
  });
  series.run.steps[0].items[1] = item('receive', 'spell', { context: 'Did you receive it?', context_zh: 'z', context_source: 'generated' });
  A.coach.saveSeries('me', { series });
  const onA = await resolveSeries(A.learn, 'me', A.coach.series('me').series, { now: () => NOW + 60_000 });
  assert.deepEqual(onA.run.steps[0].items.map(one => one.card.id), [idA('separate'), idA('receive'), idA('necessary')]);
  assert.equal(onA.run.steps[0].items[1].card.context, 'Did you receive it?');
  assert.equal(onA.run.steps[0].items[0].card.next !== undefined, true, 'a practice card, as a queue gives it');
  assert.equal(onA.run.answers[0].card.id, idA('separate'));
  assert.ok(Math.abs(onA.run.startedAt - (NOW + 60_000)) < 1000, 'no time counted for the days away: the series starts as if it had been going on without a break');
  assert.equal(onA.run.at, 1);

  // The same stored series on B gives B's ids.
  exchange(A, B);
  const onB = await resolveSeries(B.learn, 'me', B.coach.series('me').series);
  assert.deepEqual(onB.run.steps[0].items.map(one => one.card.id), [idB('separate'), idB('receive'), idB('necessary')]);
  assert.equal(onB.run.answers[0].card.id, idB('separate'));

  // A word that is suspended (or gone): not resumable.
  B.db.prepare("UPDATE learn_cards SET suspended = 1 WHERE en = 'receive'").run();
  assert.equal(await resolveSeries(B.learn, 'me', B.coach.series('me').series), null);
});

test('two engines: the series travels, the further one wins when both answer, an ended series ends everywhere, a later series replaces it', async t => {
  const A = side(t, { name: 'A', instanceId: 'engine-a' });
  const B = side(t, { name: 'B', instanceId: 'engine-b' });
  A.coach.saveSeries('me', { series: stored({ at: 1 }) });
  assert.ok(exchange(A, B) > 0);
  assert.equal(B.coach.series('me').series.run.at, 1);
  assert.equal(exchange(A, B), 0, 'quiet the second time');

  // Both answer: A to the 5th, B to the 8th (here, three more words): the further one is kept on both.
  const words = ['separate', 'receive', 'necessary', 'occurred', 'committee', 'reluctant', 'idempotent', 'ambiguous', 'mitigate'];
  A.clock.now = NOW + 1000;
  B.clock.now = NOW + 2000;
  A.coach.saveSeries('me', { series: stored({ at: 5, words }) });
  B.coach.saveSeries('me', { series: stored({ at: 8, words }) });
  both(A, B);
  assert.deepEqual([A, B].map(one => one.coach.series('me').series.run.at), [8, 8]);
  assert.equal(both(A, B), 0);

  // The end on B reaches A; a late save of A (behind the tombstone) changes nothing.
  B.clock.now = NOW + 3000;
  B.coach.endSeries('me', 's-1');
  both(A, B);
  assert.equal(A.coach.series('me').series, null);
  assert.equal(A.coach.saveSeries('me', { series: stored({ at: 9, words }) }).kept, false);

  // A new series started on A replaces the ended one on B.
  A.clock.now = NOW + 4000;
  A.coach.saveSeries('me', { series: stored({ id: 's-9', started: NOW + 4000, at: 1 }) });
  both(A, B);
  assert.equal(B.coach.series('me').series.id, 's-9');
  // What does not check is not applied; a company computer's pull (cards only) carries none of it.
  assert.equal(B.sync.applyPage({ coach_series: { series_id: 'bad id', started_at: 1, progress: 0, ended: false, data: '{}', updated_at: 1 } }, 'engine-z'), 0);
  assert.equal(A.sync.exportPage(0, 1000, { reviews: false }).coach_series, null);
});

test('stop: what she had written is kept as her message, marked stopped, after the question; the next message works, also after a reload; nothing streamed keeps nothing', async t => {
  const controller = new AbortController();
  let round = 0;
  const A = side(t, {
    script: async ({ options }) => {
      round += 1;
      if (round === 1) {
        options.onDelta('The rule is short: ');
        options.onDelta('affect is a verb');
        controller.abort();
        throw new Error('The request was aborted');
      }
      if (round === 2) { controller.abort(); throw new Error('aborted before any text'); }
      const text = `Fine.${meta}`;
      options.onDelta(text);
      return { content: text, toolCalls: [] };
    },
  });
  const lines = [];
  await assert.rejects(A.coach.send('me', { text: 'Affect or effect?' }, { onDelta: piece => lines.push(piece), signal: controller.signal }), { statusCode: 499 });
  const kept = A.coach.view('me').messages;
  assert.deepEqual(kept.map(message => [message.role, message.text]), [['user', 'Affect or effect?'], ['assistant', 'The rule is short: affect is a verb']]);
  assert.equal(kept[1].meta.stopped, true);
  assert.equal(A.coach.running('me'), false, 'she is free again');

  // Nothing streamed: nothing is stored (the page puts the question back in the composer).
  const second = new AbortController();
  const quiet = side(t, { name: 'Q', instanceId: 'engine-q', script: async () => { second.abort(); throw new Error('aborted before any text'); } });
  await assert.rejects(quiet.coach.send('me', { text: 'Hello' }, { onDelta: () => {}, signal: second.signal }), { statusCode: 499 });
  assert.deepEqual(quiet.coach.view('me').messages, []);

  // The next message goes on from the stopped one, and a new view (a reload) shows all of it.
  round = 2;
  const next = await A.coach.send('me', { text: 'Thanks, one more' }, { onDelta: () => {} });
  assert.equal(next.message.text, 'Fine.');
  assert.deepEqual(A.coach.view('me').messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(A.coach.view('me').messages[1].meta.stopped, true);
});
