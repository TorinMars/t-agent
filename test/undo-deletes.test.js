// Deleting with Undo on the server ("Deleting and undo" in docs/design/deleting-and-undo.md): the shared store (services/undo-deletes.js) and the
// kinds memory, memories and attention-task: the delete hides the record at once, the restore brings back the exact record with its children and
// order, the window and the purge, a restart with kept records, two engines with a delete and a restore crossing, the refusals that keep the question.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const undoDeletes = require('../services/undo-deletes');
const { createUndoDeletes, WINDOW_MS } = undoDeletes;
const time = require('../services/usage-time');
const { createMemories } = require('../services/usage-memories');
const { createUsageTimeSync } = require('../services/usage-time-sync');
const { createUsageTimeRouters } = require('../routes/usage-time');
const { createAttentionService, AttentionError } = require('../services/attention');
const { allowsHomeRequest, ownsRequest } = require('../services/attention-main');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const START = Date.UTC(2026, 11, 10, 9, 0, 0);

function database() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}
// A timer the test fires by hand.
function timers() {
  const armed = [];
  return {
    armed,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false, unref() {} }; armed.push(timer); return timer; },
    clearTimer: timer => { if (timer) timer.cleared = true; },
    fire: () => { const live = armed.filter(timer => !timer.cleared); armed.length = 0; for (const timer of live) timer.fn(); },
  };
}

test('the store: keep, restore once, the window, the purge (lazy, at start and by the one timer), refusals', () => {
  const db = database();
  const clock = { now: START };
  const clocks = timers();
  const undo = createUndoDeletes({ db, now: () => clock.now, setTimer: clocks.setTimer, clearTimer: clocks.clearTimer });
  const restored = [];
  undo.register('memory', { restore: (snapshot, info) => { restored.push({ snapshot, info }); return { back: snapshot.n }; } });

  const mark = undo.keep('memory', 'm1', { n: 1 }, { by: 'person' });
  assert.deepEqual(mark, { kind: 'memory', ref: 'm1', deleted_at: START, expires_at: START + WINDOW_MS, window_ms: WINDOW_MS });
  assert.deepEqual(undoDeletes.undoJson(mark), { kind: 'memory', deleted_at: new Date(START).toISOString(), expires_at: new Date(START + WINDOW_MS).toISOString(), window_ms: WINDOW_MS });
  assert.equal(undo.peek('memory', 'm1').snapshot.n, 1);
  assert.equal(clocks.armed.filter(timer => !timer.cleared).length, 1, 'one timer while something waits');

  assert.deepEqual(undo.restore('memory', 'm1'), { back: 1 });
  assert.equal(restored[0].info.by, 'person');
  assert.throws(() => undo.restore('memory', 'm1'), error => error.message === 'DELETE_NOT_UNDOABLE' && error.statusCode === 404, 'once');
  assert.throws(() => undo.restore('learn-chat', 'x'), error => error.message === 'DELETE_NOT_UNDOABLE', 'a kind without an adapter');

  // Deleting the same record again replaces its snapshot.
  undo.keep('memory', 'm2', { n: 2 });
  undo.keep('memory', 'm2', { n: 3 });
  assert.equal(undo.size, 1);
  // Past the window: 410, and the row goes.
  clock.now += WINDOW_MS;
  assert.throws(() => undo.restore('memory', 'm2'), error => error.message === 'UNDO_EXPIRED' && error.statusCode === 410);
  assert.equal(undo.size, 0);

  // The timer drops what is past its time; a keep drops it too (lazily).
  undo.keep('memory', 'm3', { n: 3 });
  clock.now += WINDOW_MS + 1;
  clocks.fire();
  assert.equal(undo.size, 0, 'purged by the timer');
  assert.equal(clocks.armed.filter(timer => !timer.cleared).length, 0, 'no timer while nothing waits');
  undo.keep('memory', 'm4', { n: 4 });
  clock.now += WINDOW_MS + 1;
  undo.keep('memory', 'm5', { n: 5 });
  assert.equal(undo.peek('memory', 'm4'), null);
  assert.deepEqual(db.prepare('SELECT ref FROM undo_deletes').pluck().all(), ['m5'], 'm4 purged by the next keep');

  // A restart: a new store on the same database keeps what is in time and drops the rest at start.
  undo.keep('memory', 'm6', { n: 6 });
  clock.now += 60_000;
  const again = createUndoDeletes({ db, now: () => clock.now, setTimer: clocks.setTimer, clearTimer: clocks.clearTimer });
  again.register('memory', { restore: snapshot => snapshot.n });
  assert.equal(again.resume(), 0);
  assert.equal(again.restore('memory', 'm6'), 6, 'an Undo in time still works after a restart');
  clock.now += WINDOW_MS;
  const later = createUndoDeletes({ db, now: () => clock.now, setTimer: clocks.setTimer, clearTimer: clocks.clearTimer });
  assert.equal(later.resume(), 1, 'm5 is past its time at the next start');
  assert.equal(later.size, 0);

  assert.throws(() => undo.keep('memory', '', {}), error => error.message === 'INVALID_UNDO_REF');
  assert.throws(() => undo.keep('Bad Kind', 'x', {}), TypeError);
  assert.deepEqual(undoDeletes.capabilities(), ['delete:undo', ...undoDeletes.KINDS.map(kind => `delete:undo:${kind}`)]);
});

test('a restore that fails leaves the snapshot, so the Undo can be tried again', () => {
  const db = database();
  const undo = createUndoDeletes({ db, setTimer: () => null, clearTimer: () => {} });
  let fail = true;
  undo.register('memory', { restore: () => { if (fail) throw new Error('disk full'); return 'ok'; } });
  undo.keep('memory', 'm', {});
  assert.throws(() => undo.restore('memory', 'm'), /disk full/);
  fail = false;
  assert.equal(undo.restore('memory', 'm'), 'ok');
});

// ---- Memories ----
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const PEER = 'bbbbbbbb-0000-4000-8000-000000000002';
function memorySide(instance = ME) {
  const db = database();
  const clock = { at: START };
  const identity = () => ({ instance_id: instance, name: instance === ME ? 'T01' : 'K01' });
  const usage = time.createUsageTime({ db, now: () => clock.at, identity });
  const undo = createUndoDeletes({ db, now: () => clock.at, setTimer: () => null, clearTimer: () => {} });
  const memories = createMemories({ db, now: () => clock.at, usage, undo });
  const sync = createUsageTimeSync({
    db, identity, usage, memories, now: () => clock.at, serviceLinks: { peers: () => [], links: () => [], onChange: () => () => {} },
    linkKeys: { publicKey: () => 'x', linkKey: () => Buffer.alloc(32) }, log: { warn() {}, info() {} }, intervalMs: 0,
  });
  return { db, clock, usage, memories, undo, sync, instance };
}
const live = side => side.memories.list({}).items.map(item => item.text);
const exchange = (from, to) => to.sync.applyPage(from.sync.exportPage(0, 1000), from.instance);

test('memory: deleted with Undo it leaves the list at once; Undo brings back the exact note, newer than the tombstone on every engine', () => {
  const A = memorySide(ME);
  const B = memorySide(PEER);
  A.clock.at += 1000;
  const first = A.memories.addNote({ text: 'First note', private: true });
  A.clock.at += 1000;
  A.memories.addNote({ text: 'Second note' });
  exchange(A, B);
  assert.deepEqual(live(B), ['Second note', 'First note']);

  A.clock.at += 1000;
  const answer = A.memories.removeUndoable(first.uid);
  assert.equal(answer.deleted, true);
  assert.equal(answer.undo.kind, 'memory');
  assert.deepEqual(live(A), ['Second note'], 'gone from the list at once');
  exchange(A, B);
  assert.deepEqual(live(B), ['Second note'], 'and on the other engine at its next round');

  A.clock.at += 1000;
  const back = A.memories.restoreUndone(first.uid);
  assert.equal(back.restored, true);
  assert.equal(back.item.text, 'First note');
  assert.equal(back.item.private, true);
  assert.equal(back.item.at, first.at, 'its own time: the same place in the list');
  assert.deepEqual(live(A), ['Second note', 'First note']);
  exchange(A, B);
  assert.deepEqual(live(B), ['Second note', 'First note'], 'the restore wins over the tombstone on the other engine');
  assert.equal(exchange(B, A), 0, 'and nothing comes back the other way');
  assert.deepEqual(live(A), ['Second note', 'First note']);
  assert.throws(() => A.memories.restoreUndone(first.uid), error => error.message === 'DELETE_NOT_UNDOABLE');

  // A plain delete (the CLI, an older page) stays final: nothing is kept.
  A.memories.remove(first.uid);
  assert.throws(() => A.memories.restoreUndone(first.uid), error => error.message === 'DELETE_NOT_UNDOABLE');
});

test('memory: a delete and a restore crossing an edit on the other engine lose nothing that is newer', () => {
  const A = memorySide(ME);
  const B = memorySide(PEER);
  A.clock.at += 1000;
  const note = A.memories.addNote({ text: 'Shared' });
  exchange(A, B);
  A.clock.at += 1000;
  A.memories.removeUndoable(note.uid);
  // B deletes the same note before it hears of A's delete, then A restores: the restore is newer than both tombstones.
  B.clock.at = A.clock.at + 500;
  B.memories.remove(note.uid);
  A.clock.at = B.clock.at + 500;
  A.memories.restoreUndone(note.uid);
  exchange(B, A);
  exchange(A, B);
  assert.deepEqual(live(A), ['Shared']);
  assert.deepEqual(live(B), ['Shared']);
  // A note that is live again before the Undo (another engine wrote it back) is left as it is.
  A.clock.at += 1000;
  A.memories.removeUndoable(note.uid);
  B.clock.at = A.clock.at + 1000;
  B.memories.editNote(note.uid, { text: 'Edited on B' });
  exchange(B, A);
  assert.deepEqual(live(A), ['Edited on B'], 'the newer edit wins over the tombstone');
  const back = A.memories.restoreUndone(note.uid);
  assert.equal(back.restored, false);
  assert.deepEqual(live(A), ['Edited on B']);
});

test('memories: Clear with Undo empties the list everywhere; Undo puts every memory back, and the clear mark never takes them again', () => {
  const A = memorySide(ME);
  const B = memorySide(PEER);
  A.clock.at += 1000;
  A.memories.addNote({ text: 'One' });
  A.clock.at += 1000;
  A.memories.addEvent({ event: 'engine-down', text: 'K01 went offline', ref: 'engine:k' });
  exchange(A, B);
  A.clock.at += 1000;
  const cleared = A.memories.clearUndoable();
  assert.equal(cleared.cleared, 2);
  assert.equal(cleared.undo.kind, 'memories');
  assert.deepEqual(live(A), []);
  exchange(A, B);
  assert.deepEqual(live(B), []);
  A.clock.at += 1000;
  assert.deepEqual(A.memories.restoreUndone('all'), { restored: 2 });
  assert.deepEqual(live(A), ['K01 went offline', 'One']);
  exchange(A, B);
  assert.deepEqual(live(B), ['K01 went offline', 'One'], 'the rows are newer than the clear mark the other engine applied');
  // The other engine sends its (older) clear mark back: it takes nothing.
  exchange(B, A);
  assert.deepEqual(live(A), ['K01 went offline', 'One']);
});

test('memory routes: the undoable routes, and 409 DELETE_UNDO_UNSUPPORTED on a company computer that hands its data over', async t => {
  const A = memorySide(ME);
  let handsOver = false;
  const sync = { handsOver: () => handsOver, where: () => ({}) };
  const routers = createUsageTimeRouters({ usage: A.usage, memories: A.memories, sync, requireAuth: (req, res, next) => next() });
  const app = express();
  app.use(express.json());
  app.use('/api/usage-time', routers.time);
  app.use('/api/memories', routers.memories);
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route) => { const res = await fetch(`${base}${route}`, { method }); return { status: res.status, body: await res.json() }; };
  const note = A.memories.addNote({ text: 'Note' });
  const gone = await call('POST', `/api/memories/${note.uid}/undoable-delete`);
  assert.equal(gone.status, 200);
  assert.equal(gone.body.undo.kind, 'memory');
  const back = await call('POST', `/api/memories/${note.uid}/undo-delete`);
  assert.equal(back.status, 200);
  assert.equal(back.body.item.text, 'Note');
  assert.equal((await call('POST', `/api/memories/${note.uid}/undo-delete`)).body.error, 'DELETE_NOT_UNDOABLE');
  const clear = await call('POST', '/api/usage-time/undoable-clear?table=memories');
  assert.equal(clear.body.cleared, 1);
  assert.equal((await call('POST', '/api/usage-time/undoable-clear?table=time')).status, 400, 'time data is measured: no Undo');
  assert.deepEqual((await call('POST', '/api/usage-time/undo-clear?table=memories')).body, { restored: 1 });
  handsOver = true;
  const refused = await call('POST', `/api/memories/${note.uid}/undoable-delete`);
  assert.deepEqual([refused.status, refused.body.error], [409, 'DELETE_UNDO_UNSUPPORTED']);
  assert.deepEqual(live(A), ['Note'], 'nothing deleted');
});

// ---- T-Attention tasks ----
function attentionSide(db = database(), clock = { now: START }) {
  const undo = createUndoDeletes({ db, now: () => clock.now, setTimer: () => null, clearTimer: () => {} });
  const service = createAttentionService({ db, now: () => new Date(clock.now), undo });
  return { db, clock, undo, service };
}
const titles = side => side.service.list({ includeDone: true }).map(item => item.title);

test('attention task: deleted with Undo it leaves every list at once; Undo brings back the same task, place, timeline and runs', () => {
  const side = attentionSide();
  const seen = [];
  side.service.onChange(change => seen.push(change));
  const first = side.service.create({ title: 'A', status: 'working' });
  side.clock.now += 1000;
  side.service.create({ title: 'B', status: 'working' });
  side.clock.now += 1000;
  side.service.create({ title: 'C', status: 'working' });
  side.service.update(first.id, { status: 'waiting_user', attention_reason: 'Look' }, { actor: 'user' });
  const order = titles(side);
  const before = side.service.detail(first.id);
  const runId = side.db.prepare(`INSERT INTO attention_runs (item_id, kind, trigger, started_at, finished_at, outcome) VALUES (?, 'remind', 'manual', ?, ?, 'ok')`)
    .run(first.id, new Date(START).toISOString(), new Date(START).toISOString()).lastInsertRowid;

  const answer = side.service.removeUndoable(first.id, { actor: 'user' });
  assert.equal(answer.ok, true);
  assert.equal(answer.undo.kind, 'attention-task');
  assert.equal(side.service.get(first.id), null);
  assert.equal(titles(side).includes('A'), false);
  assert.equal(seen.at(-1).kind, 'deleted');
  assert.equal(side.db.prepare('SELECT COUNT(*) FROM attention_runs WHERE item_id = ?').pluck().get(first.id), 0, 'its runs went with it');

  side.clock.now += 2000;
  const back = side.service.restoreDeleted(first.id, { actor: 'user' });
  assert.equal(back.restored, true);
  assert.equal(back.item.id, first.id, 'the same id');
  assert.deepEqual(titles(side), order, 'the same place');
  const after = side.service.detail(first.id);
  assert.deepEqual(after.item, before.item, 'the exact task');
  assert.deepEqual(after.events.map(event => event.id), before.events.map(event => event.id), 'its timeline');
  assert.equal(side.db.prepare('SELECT id FROM attention_runs WHERE item_id = ?').pluck().get(first.id), Number(runId), 'its run record');
  const restored = seen.at(-1);
  assert.equal(restored.kind, 'created');
  assert.equal(restored.previous.status, restored.item.status, 'no notifier takes it for a new status');
  assert.throws(() => side.service.restoreDeleted(first.id), error => error instanceof AttentionError && error.code === 'DELETE_NOT_UNDOABLE');
});

test('attention task: a task with sub-tasks or a script keeps the question (409, nothing deleted); a parent gone meanwhile; the window; a restart', () => {
  const side = attentionSide();
  const parent = side.service.create({ title: 'Parent', status: 'working' });
  const child = side.service.create({ title: 'Child', status: 'working', parent_id: parent.id });
  assert.throws(() => side.service.removeUndoable(parent.id), error => error.code === 'DELETE_UNDO_UNSUPPORTED' && error.reason === 'subtasks');
  assert.ok(side.service.get(parent.id), 'nothing deleted');

  // The child is deleted with Undo, then its parent for good: the child comes back at the top level.
  side.service.removeUndoable(child.id);
  side.service.remove(parent.id);
  const back = side.service.restoreDeleted(child.id);
  assert.equal(back.item.parent_id, null);

  // A restart: a new store and service on the same database still restore in the window, and not after it.
  side.service.removeUndoable(child.id);
  side.clock.now += 1000;
  const restarted = attentionSide(side.db, side.clock);
  restarted.undo.resume();
  assert.equal(restarted.service.restoreDeleted(child.id).item.title, 'Child');
  restarted.service.removeUndoable(child.id);
  side.clock.now += WINDOW_MS;
  const late = attentionSide(side.db, side.clock);
  assert.equal(late.undo.resume(), 1, 'purged at start');
  assert.throws(() => late.service.restoreDeleted(child.id), error => error.code === 'DELETE_NOT_UNDOABLE');
  assert.equal(late.service.get(child.id), null, 'a restart never brings it back');

  // Without the store (an engine built without it) the route refuses, so the page asks.
  const plain = createAttentionService({ db: database() });
  const item = plain.create({ title: 'X', status: 'working' });
  assert.throws(() => plain.removeUndoable(item.id), error => error.code === 'DELETE_UNDO_UNSUPPORTED');
});

test('attention task: the routes reach the main engine, and never wait in the outbox', () => {
  for (const route of ['/attention-home/12/undoable-delete', '/attention-home/12/undo-delete', '/attention-home/aaaa-1:12/undo-delete']) {
    assert.equal(allowsHomeRequest('POST', route), true, route);
  }
  assert.equal(ownsRequest('POST', '/12/undoable-delete'), true);
  assert.equal(allowsHomeRequest('DELETE', '/attention-home/12/undo-delete'), false);
});
