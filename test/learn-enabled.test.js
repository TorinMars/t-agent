// The switch "English learning" (services/learn-enabled.js; "English learning switch" in docs/design/learn-english-page.md): the stored value and its
// settings sync group, GET / PUT /api/learn/enabled, and the T-Attention reminders of the English coach that do not fire while it is off. The background
// jobs of Learn (the weekly report, the word picking, the translation ahead of time) are tested next to their own service (learn-mistakes, learn-pick
// and learn-prefill tests); the page without Learn is tested in scripts/test-h5-learn-browser.cjs and test/h5-columns.test.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-enabled-'));
process.env.T_AGENT_DATA_DIR = dataDir;
delete process.env.TAGENT_HOME;

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const learnEnabled = require('../services/learn-enabled');
const { createAttentionService } = require('../services/attention');
const { createLearn } = require('../services/learn');
const { createLearnRouter } = require('../routes/learn');
const { onSettingChanged } = require('../services/settings-sync-store');
const { defaultRegistry } = require('../services/settings-sync');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
function database(t) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  t.after(() => db.close());
  return db;
}

test('Learn is on by default; off stores { enabled: false } and on removes the row; every change tells the settings sync', t => {
  const db = database(t);
  const heard = [];
  t.after(onSettingChanged(group => heard.push(group)));
  assert.equal(learnEnabled.isEnabled(db), true);
  assert.equal(db.prepare('SELECT COUNT(*) FROM system_state WHERE key = ?').pluck().get(learnEnabled.KEY), 0, 'no row while on');
  assert.equal(learnEnabled.setEnabled(db, false), false);
  assert.equal(learnEnabled.isEnabled(db), false);
  assert.deepEqual(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').pluck().get(learnEnabled.KEY)), { enabled: false });
  assert.equal(learnEnabled.setEnabled(db, true), true);
  assert.equal(learnEnabled.isEnabled(db), true);
  assert.equal(db.prepare('SELECT COUNT(*) FROM system_state WHERE key = ?').pluck().get(learnEnabled.KEY), 0, 'the row is gone again');
  // The switch is also the app `learn` of the apps list (services/apps-enabled.js): each change tells that group too.
  assert.deepEqual(heard, ['apps-enabled', 'learn-enabled', 'apps-enabled', 'learn-enabled']);
  for (const bad of ['no', 0, 1, null, undefined, {}]) {
    assert.throws(() => learnEnabled.setEnabled(db, bad), error => error.code === 'VALIDATION_FAILED' && error.statusCode === 400, String(bad));
  }
});

test('the settings sync group learn-enabled round-trips, clears and refuses a bad value; a value from the sync does not call the hook', t => {
  const db = database(t);
  const heard = [];
  t.after(onSettingChanged(group => heard.push(group)));
  assert.equal(learnEnabled.exportForSync({ db }), null, 'on: nothing stored');
  learnEnabled.importFromSync({ db }, 'owner', { enabled: false });
  assert.equal(learnEnabled.isEnabled(db), false);
  assert.equal(require('../services/apps-enabled').isOn(db, 'learn'), false, 'the app learn of the apps list follows (test/apps-enabled.test.js has the rest)');
  assert.deepEqual(learnEnabled.exportForSync({ db }), { enabled: false });
  learnEnabled.importFromSync({ db }, 'owner', null);
  assert.equal(learnEnabled.isEnabled(db), true);
  assert.equal(require('../services/apps-enabled').isOn(db, 'learn'), true);
  learnEnabled.importFromSync({ db }, 'owner', { enabled: true });
  assert.equal(learnEnabled.exportForSync({ db }), null, 'an explicit on is the same as none');
  assert.throws(() => learnEnabled.importFromSync({ db }, 'owner', { enabled: 'off' }), /INVALID_SYNC_VALUE/);
  assert.throws(() => learnEnabled.importFromSync({ db }, 'owner', 'off'), /INVALID_SYNC_VALUE/);
  assert.deepEqual(heard, [], 'the sync writes without the hook');
  const entry = defaultRegistry({ db, sessionSecret: 'secret' }).find(item => item.key === 'learn-enabled');
  assert.ok(entry, 'the registry carries the group');
  assert.equal(entry.secret, false);
  entry.write('owner', { enabled: false });
  assert.deepEqual(entry.read('owner'), { enabled: false });
});

async function serve(t, db) {
  const learn = createLearn({ db, lookupWord: null });
  learn.saveSettings('me', { starter: null });
  const app = express();
  app.use(express.json());
  app.use('/api/learn', createLearnRouter({
    service: learn, sync: null, analysis: null, pick: null, ask: null, chat: null, coach: null,
    enabled: { get: () => learnEnabled.isEnabled(db), set: value => learnEnabled.setEnabled(db, value) },
    requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, clientOrigin: (req, res, next) => next(),
  }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/learn`;
  return async (method, url, body) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

test('GET and PUT /api/learn/enabled: on by default, a boolean only, and the learning data answers while it is off', async t => {
  const db = database(t);
  const call = await serve(t, db);
  assert.deepEqual(await call('GET', '/enabled'), { status: 200, body: { enabled: true } });
  assert.deepEqual(await call('PUT', '/enabled', { enabled: false }), { status: 200, body: { enabled: false } });
  assert.deepEqual(await call('GET', '/enabled'), { status: 200, body: { enabled: false } });
  assert.equal(learnEnabled.isEnabled(db), false, 'stored');
  const kept = await call('POST', '/cards', { kind: 'word', en: 'latency', zh: 'x', source: 'manual' });
  assert.equal(kept.status, 200, 'the data routes still answer while it is off');
  assert.equal((await call('GET', '/summary')).status, 200);
  for (const bad of [{ enabled: 'false' }, { enabled: 0 }, {}, { enable: true }]) {
    const answer = await call('PUT', '/enabled', bad);
    assert.equal(answer.status, 400, JSON.stringify(bad));
    assert.equal(answer.body.error, 'VALIDATION_FAILED');
  }
  assert.equal((await call('PUT', '/enabled')).status, 400, 'no body');
  assert.equal(learnEnabled.isEnabled(db), false, 'a refused value changes nothing');
  assert.deepEqual(await call('PUT', '/enabled', { enabled: true }), { status: 200, body: { enabled: true } });
  assert.equal(db.prepare('SELECT COUNT(*) FROM system_state WHERE key = ?').pluck().get(learnEnabled.KEY), 0);
  assert.equal((await call('GET', '/summary')).body.words, 1, 'the cards were kept');
});

// ---- The reminders of the English coach ----
const T0 = Date.parse('2026-11-20T00:30:00.000Z'); // Friday 08:30 in Taipei
const daily = () => ({ kind: 'repeat', rule: { freq: 'daily', time: '09:00' } });
function reminders(t) {
  const db = database(t);
  const clock = { now: T0 };
  const service = createAttentionService({ db, now: () => new Date(clock.now), timeZone: () => 'Asia/Taipei', paused: row => learnEnabled.pausesSource(db, row.source) });
  const seen = [];
  service.onChange(change => seen.push(change));
  return { db, clock, service, seen, at: text => { clock.now = Date.parse(text); } };
}

test('the coach\'s reminder does not come to the person while Learn is off; its next time moves on and it fires again once Learn is on', t => {
  const { db, service, seen, at } = reminders(t);
  const coach = service.create({ title: 'Practise English', source: 'learn-coach', schedule: daily() });
  const other = service.create({ title: 'Standup', source: 'manual', schedule: daily() });
  assert.equal(coach.next_at, '2026-11-20T01:00:00.000Z');

  learnEnabled.setEnabled(db, false);
  at('2026-11-20T01:00:00.000Z');
  seen.length = 0;
  service.fireDue();
  const quiet = service.get(coach.id);
  assert.deepEqual([quiet.schedule_state, quiet.status, quiet.runs, quiet.next_at], ['waiting', 'todo', 0, '2026-11-21T01:00:00.000Z'], 'nothing fired; the next time moved on');
  assert.equal(seen.filter(change => change.item.id === coach.id && change.scheduled_due).length, 0, 'no reminder was published');
  assert.equal(service.get(other.id).schedule_state, 'due', 'a reminder of anything else still fires');
  assert.equal(seen.filter(change => change.item.id === other.id && change.scheduled_due).length, 1);
  const record = service.runs(coach.id).runs[0];
  assert.deepEqual([record.outcome, record.summary], ['skipped', 'Skipped: English learning is off']);

  learnEnabled.setEnabled(db, true);
  at('2026-11-21T01:00:00.000Z');
  seen.length = 0;
  service.fireDue();
  assert.equal(service.get(coach.id).schedule_state, 'due', 'on again: the next reminder fires');
  assert.equal(seen.filter(change => change.item.id === coach.id && change.scheduled_due).length, 1);
});

test('a snoozed coach reminder does not come back while Learn is off, and "Run now" still works', t => {
  const { db, service, seen, at } = reminders(t);
  const coach = service.create({ title: 'Practise English', source: 'learn-coach', schedule: daily() });
  at('2026-11-20T01:00:00.000Z');
  service.fireDue();
  service.snooze(coach.id, { until: '2026-11-20T03:00:00.000Z' });
  learnEnabled.setEnabled(db, false);
  at('2026-11-20T03:00:00.000Z');
  seen.length = 0;
  service.fireDue();
  assert.equal(seen.filter(change => change.scheduled_due).length, 0, 'no reminder');
  assert.equal(service.get(coach.id).snoozed_until, null, 'the snooze is over');
  assert.equal(service.get(coach.id).next_at, '2026-11-21T01:00:00.000Z', 'the rule goes on');
  const manual = service.runNow(coach.id);
  assert.ok(manual, 'a person pressing Run now is not stopped');
});

test('the pause is only for the coach\'s source: pausesSource', t => {
  const db = database(t);
  assert.equal(learnEnabled.pausesSource(db, 'learn-coach'), false, 'on: nothing is paused');
  learnEnabled.setEnabled(db, false);
  assert.equal(learnEnabled.pausesSource(db, 'learn-coach'), true);
  assert.equal(learnEnabled.pausesSource(db, 'manual'), false);
  assert.equal(learnEnabled.pausesSource(db, 'claude'), false);
});
