// "Delete session" with Undo ("Delete with Undo" in docs/design/terminals.md, services/terminal-delete-later.js): the delete is a mark first (the session is hidden from every
// list, its shell runs on), `undo-delete` takes the mark away, the deadline really deletes, and a restart of the server finishes what was pending. The routes are the real
// ones (this machine's page route, the Engine API and the Client's proxy to an Engine); no shell is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-delete-later-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'delete-later-test-secret-delete-later-test-1';
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: path.join(root, 'tasks') } }; next(); },
};

const express = require('express');
const db = require('../db');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const engineTasks = require('../services/engine-tasks');
const { asOlderTask } = require('../test-support/older-tasks');
const terminal = require('../routes/terminal');
const { createDeleteLater, getDeleteLater, CAPABILITY, KEY, DELAY_MS } = require('../services/terminal-delete-later');

const servers = [];
const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
let local, engine, proxy, auth, remoteId;
const engineHits = [];

test.before(async () => {
  const localApp = express();
  localApp.use(express.json());
  localApp.use('/api/tasks', require('../routes/tasks'));
  local = await listen(localApp);

  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use((req, res, next) => { engineHits.push(`${req.method} ${req.url}`); next(); });
  engineApp.use('/v1', require('../routes/engine-v1'));
  engine = await listen(engineApp);
  const token = createAccessToken(db, { principalId: 'owner' }).token;
  auth = { Authorization: `Bearer ${token}` };

  remoteId = db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', engine, engine, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxy = await listen(proxyApp);
});

test.after(async () => {
  getDeleteLater().finishAll();
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function call(method, url, body, headers = {}) {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed };
}
const newTask = title => engineTasks.createTask('owner', { title });
const ids = rows => rows.map(row => row.terminal_id);
const listLocal = async task => ids((await call('GET', `${local}/api/tasks/${task.id}/terminals`)).body);
const control = (task, action, terminalId) => call('POST', `${local}/api/tasks/${task.id}/terminal/control`, { action, terminal_id: terminalId });
const saved = () => { const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY); return row ? JSON.parse(row.value) : null; };

// ---- The service with a fake clock ----
function fakeClock() {
  let at = 1_000_000;
  const timers = new Set();
  return {
    now: () => at,
    setTimer: (fn, ms) => { const timer = { fn, at: at + ms }; timers.add(timer); return timer; },
    clearTimer: timer => { timers.delete(timer); },
    advance(ms) { at += ms; for (const timer of [...timers].sort((a, b) => a.at - b.at)) if (timer.at <= at && timers.delete(timer)) timer.fn(); },
    get pending() { return timers.size; },
  };
}

test('a delete is a mark: it finishes at its deadline, not before', () => {
  const clock = fakeClock();
  const finished = [];
  const later = createDeleteLater({ db, finish: (task, id) => finished.push(`${task}:${id}`), ...clock });
  const first = later.schedule(7, 'abc');
  assert.deepEqual(first, { deadline: 1_000_000 + DELAY_MS, delay_ms: DELAY_MS });
  assert.equal(later.has(7, 'abc'), true);
  assert.deepEqual(saved(), [{ task: 7, terminal: 'abc', deadline: first.deadline }], 'kept in the database, so a restart can finish it');
  clock.advance(DELAY_MS - 1);
  assert.deepEqual(finished, [], 'not before the deadline');
  clock.advance(1);
  assert.deepEqual(finished, ['7:abc']);
  assert.equal(later.has(7, 'abc'), false);
  assert.equal(saved(), null, 'nothing pending: no row');
});

test('Undo before the deadline cancels the delete; Undo after it, or of an unmarked session, is 404 DELETE_NOT_PENDING', () => {
  const clock = fakeClock();
  const finished = [];
  const later = createDeleteLater({ db, finish: (task, id) => finished.push(`${task}:${id}`), ...clock });
  later.schedule(1, 'a');
  clock.advance(DELAY_MS - 100);
  assert.deepEqual(later.undo(1, 'a'), { restored: true });
  assert.equal(later.has(1, 'a'), false);
  assert.equal(clock.pending, 0, 'its timer is gone');
  clock.advance(DELAY_MS * 3);
  assert.deepEqual(finished, [], 'nothing is deleted');
  assert.equal(saved(), null);
  assert.throws(() => later.undo(1, 'a'), error => error.message === 'DELETE_NOT_PENDING' && error.statusCode === 404);
  later.schedule(1, 'b');
  clock.advance(DELAY_MS);
  assert.deepEqual(finished, ['1:b']);
  assert.throws(() => later.undo(1, 'b'), /DELETE_NOT_PENDING/, 'too late');
});

test('marking a marked session again keeps its first deadline; several sessions are independent', () => {
  const clock = fakeClock();
  const finished = [];
  const later = createDeleteLater({ db, finish: (task, id) => finished.push(`${task}:${id}`), ...clock });
  const first = later.schedule(1, 'a');
  clock.advance(4000);
  const again = later.schedule(1, 'a');
  assert.equal(again.deadline, first.deadline);
  assert.equal(again.delay_ms, DELAY_MS - 4000);
  later.schedule(1, 'b');
  later.schedule(2, 'a');
  assert.equal(later.size, 3);
  later.undo(1, 'b');
  clock.advance(DELAY_MS);
  assert.deepEqual(finished.sort(), ['1:a', '2:a']);
});

test('a delete that was done meanwhile (the session or its task is gone) is not an error', () => {
  const clock = fakeClock();
  const logged = [];
  const later = createDeleteLater({ db, finish: () => { throw Object.assign(new Error('TERMINAL_NOT_FOUND'), { statusCode: 404 }); }, log: line => logged.push(line), ...clock });
  later.schedule(1, 'gone');
  clock.advance(DELAY_MS);
  assert.deepEqual(logged, []);
  assert.equal(later.has(1, 'gone'), false);
  const loud = createDeleteLater({ db, finish: () => { throw new Error('BOOM'); }, log: line => logged.push(line), ...clock });
  loud.schedule(1, 'x');
  clock.advance(DELAY_MS);
  assert.equal(logged.length, 1, 'another failure is logged');
});

test('a restart finishes the pending deletes: the due ones at once, the others at their deadline; nothing comes back', () => {
  const clock = fakeClock();
  // The old process: its timers die with it (no timer runs here), only the database row stays.
  const before = createDeleteLater({ db, finish: () => assert.fail('the old process does not finish them'), now: clock.now, setTimer: () => ({}), clearTimer: () => {} });
  before.schedule(3, 'due'); // deadline 1_010_000
  clock.advance(2000);
  before.schedule(3, 'later'); // deadline 1_012_000
  assert.deepEqual(saved().map(item => item.terminal), ['due', 'later']);
  clock.advance(9000); // the new process starts at 1_011_000: `due` is over its deadline, `later` has 1 s left
  const finished = [];
  const after = createDeleteLater({ db, finish: (task, id) => finished.push(`${task}:${id}`), ...clock });
  assert.equal(after.resume(), 2);
  assert.equal(after.has(3, 'due'), true, 'still hidden until its timer runs');
  assert.equal(after.has(3, 'later'), true);
  clock.advance(0);
  assert.deepEqual(finished, ['3:due'], 'the due one is finished at once');
  clock.advance(1000);
  assert.deepEqual(finished, ['3:due', '3:later']);
  assert.equal(saved(), null);
});

test('a restart keeps Undo working for a session that is not due yet', () => {
  const clock = fakeClock();
  createDeleteLater({ db, finish: () => {}, ...clock }).schedule(4, 'u');
  clock.advance(3000);
  const finished = [];
  const after = createDeleteLater({ db, finish: (task, id) => finished.push(`${task}:${id}`), ...clock });
  after.resume();
  assert.deepEqual(after.undo(4, 'u'), { restored: true });
  clock.advance(DELAY_MS * 2);
  assert.deepEqual(finished, []);
  assert.equal(saved(), null);
});

test('resume ignores a damaged record and does nothing without one', () => {
  const clock = fakeClock();
  db.prepare(`INSERT INTO system_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(KEY, JSON.stringify([null, { task: 'x' }, { task: 1, terminal: '', deadline: 5 }, { task: 2, terminal: 'ok', deadline: clock.now() + 1000 }]));
  const later = createDeleteLater({ db, finish: () => {}, ...clock });
  assert.equal(later.resume(), 1);
  later.undo(2, 'ok');
  db.prepare('DELETE FROM system_state WHERE key = ?').run(KEY);
  assert.equal(createDeleteLater({ db, finish: () => {}, ...clock }).resume(), 0);
});

// ---- The routes ----
test('delete-later hides the session from every list and keeps it; undo-delete brings it back as it was; the order is kept', async () => {
  const task = newTask('undo');
  const [a, b, c] = [terminal.createTerminal(task.id).terminal_id, terminal.createTerminal(task.id).terminal_id, terminal.createTerminal(task.id).terminal_id];
  const marked = await control(task, 'delete-later', b);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.success, true);
  assert.equal(marked.body.action, 'delete-later');
  assert.equal(marked.body.delay_ms, DELAY_MS);
  assert.deepEqual(await listLocal(task), [a, c], 'hidden at once');
  assert.deepEqual(ids((await call('GET', `${engine}/v1/tasks/${task.id}/terminals`, undefined, auth)).body), [a, c], 'on the Engine API too');
  assert.ok(db.prepare('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(task.id, b), 'the row is still there');
  const undone = await control(task, 'undo-delete', b);
  assert.equal(undone.status, 200);
  assert.deepEqual(undone.body, { success: true, action: 'undo-delete', restored: true });
  assert.deepEqual(await listLocal(task), [a, b, c], 'back, in its place');
  assert.equal((await control(task, 'undo-delete', b)).body.error, 'DELETE_NOT_PENDING');
  assert.equal((await control(task, 'undo-delete', b)).status, 404);
});

test('at the deadline the session is really deleted: row, order and all', async () => {
  const task = newTask('deadline');
  const [a, b] = [terminal.createTerminal(task.id).terminal_id, terminal.createTerminal(task.id).terminal_id];
  await call('PUT', `${local}/api/tasks/${task.id}/terminals/order`, { order: [b, a] });
  await control(task, 'delete-later', b);
  assert.deepEqual(await listLocal(task), [a]);
  getDeleteLater().finishAll(); // the deadline
  assert.deepEqual(await listLocal(task), [a]);
  assert.equal(db.prepare('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(task.id, b), undefined, 'the row is deleted');
  assert.equal((await control(task, 'undo-delete', b)).status, 404, 'Undo is too late then');
  assert.deepEqual(await listLocal(task), [a]);
});

test('the default terminal of an older task is deleted the same way, and a plain delete while a mark is set happens at once', async () => {
  const task = asOlderTask(db, newTask('default'));
  const other = terminal.createTerminal(task.id).terminal_id;
  assert.equal((await control(task, 'delete-later', 'default')).status, 200);
  assert.deepEqual(await listLocal(task), [other]);
  assert.equal((await control(task, 'undo-delete', 'default')).status, 200);
  assert.deepEqual(await listLocal(task), ['default', other]);
  await control(task, 'delete-later', other);
  assert.equal((await control(task, 'delete', other)).status, 200, 'another device deletes it for real meanwhile');
  assert.equal(getDeleteLater().has(task.id, other), false, 'the mark went with it');
  assert.deepEqual(await listLocal(task), ['default']);
});

test('an unknown session is 404 TERMINAL_NOT_FOUND, an unknown task 404, and nothing is marked', async () => {
  const task = newTask('unknown');
  const marked = await control(task, 'delete-later', '00000000-0000-4000-8000-000000000000');
  assert.equal(marked.status, 404);
  assert.equal(marked.body.error, 'TERMINAL_NOT_FOUND');
  assert.equal((await call('POST', `${local}/api/tasks/999999/terminal/control`, { action: 'delete-later', terminal_id: 'x' })).status, 404);
  assert.equal(getDeleteLater().size, 0);
});

test('the list read by the server code (T-Attention, notices) hides a pending session too', async () => {
  const task = newTask('activity');
  const a = terminal.createTerminal(task.id).terminal_id;
  assert.equal(terminal.listTerminals(task.id).some(row => row.terminal_id === a), true);
  await control(task, 'delete-later', a);
  assert.equal(terminal.listTerminals(task.id).some(row => row.terminal_id === a), false);
  await control(task, 'undo-delete', a);
  assert.equal(terminal.listTerminals(task.id).some(row => row.terminal_id === a), true);
});

test('the Engine API: the capability is advertised; delete-later and undo-delete go through /v1 and the Client\'s proxy, which skips its list check for undo', async () => {
  const info = await call('GET', `${engine}/v1/info`, undefined, auth);
  assert.ok(info.body.capabilities.includes(CAPABILITY), 'terminal:delete-undo is in /v1/info');
  assert.equal(CAPABILITY, 'terminal:delete-undo');

  const task = newTask('proxy');
  const [a, b] = [terminal.createTerminal(task.id).terminal_id, terminal.createTerminal(task.id).terminal_id];
  const viaProxy = (action, id) => call('POST', `${proxy}/api/remote-servers/${remoteId}/tasks/${task.id}/terminal/control`, { action, terminal_id: id });
  const marked = await viaProxy('delete-later', b);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.action, 'delete-later');
  assert.deepEqual(ids((await call('GET', `${engine}/v1/tasks/${task.id}/terminals`, undefined, auth)).body), [a]);
  // The session is hidden on the Engine, so the proxy's "does the terminal exist" list check would refuse it: undo is not checked there.
  const undone = await viaProxy('undo-delete', b);
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.deepEqual(ids((await call('GET', `${engine}/v1/tasks/${task.id}/terminals`, undefined, auth)).body), [a, b]);
  // And a delete-later of a session the Engine does not have is still refused by the proxy's check.
  assert.equal((await viaProxy('delete-later', '00000000-0000-4000-8000-000000000000')).status, 404);
  const engineDirect = await call('POST', `${engine}/v1/terminal-sessions/${task.id}/control`, { action: 'delete-later', terminal_id: a }, auth);
  assert.equal(engineDirect.status, 200);
  assert.equal((await call('POST', `${engine}/v1/terminal-sessions/${task.id}/control`, { action: 'undo-delete', terminal_id: a }, auth)).status, 200);
});

test('closing a task forgets its marks', async () => {
  const task = newTask('closing');
  const a = terminal.createTerminal(task.id).terminal_id;
  await control(task, 'delete-later', a);
  assert.equal(getDeleteLater().has(task.id, a), true);
  terminal.closeTaskTerminals(task.id);
  assert.equal(getDeleteLater().has(task.id, a), false);
});
