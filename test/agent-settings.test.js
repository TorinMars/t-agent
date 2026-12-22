// services/agent-settings.js with fake routes ("tcli settings" in docs/design/agent-settings.md): forwarding to the main engine, a linked engine (--engine) that is
// offline, too old or not this engine's to change, the end of a waiting request (time, a command that stopped, a deleted terminal), and the card's sentences.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAgentSettings } = require('../services/agent-settings');

function setup({ main = null, managed = true, devices = [], values = {} } = {}) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME);
    CREATE TABLE task_terminals (task_id INTEGER, terminal_id TEXT);
    INSERT INTO task_terminals VALUES (1, 't-1');`);
  const state = { access_alerts: true, enabled: true, ...values };
  const calls = [];
  const forwarded = [];
  const clock = { at: 1_000_000 };
  const service = createAgentSettings({
    db,
    app: () => null,
    dispatch: async (app, { method, path, body }) => {
      calls.push(`${method} ${path}`);
      if (path === '/device-settings/devices') return { status: 200, body: { devices } };
      if (method !== 'GET') Object.assign(state, body);
      return { status: 200, body: { ...state } };
    },
    syncEnabled: () => true,
    mainEngine: () => ({
      mark: () => main, selfId: () => 'self',
      forward: async request => { forwarded.push(`${request.method} ${request.path}`); if (request.method !== 'GET') Object.assign(state, request.body); return { status: 200, body: { ...state } }; },
    }),
    rule: () => ({ thisEngineMayManage: () => ({ allowed: managed, main: { name: 'T01' } }) }),
    notify() {},
    describe: () => ({ name: 'Fix', task_title: 'Task', agent: 'claude' }),
    selfName: () => 'This',
    parts: () => ({}),
    now: () => clock.at,
    setTimer: () => null,
    clearTimer() {},
  });
  return { db, service, state, calls, forwarded, clock, caller: { task_id: 1, terminal_id: 't-1' } };
}
const rejectsWith = (promise, code) => assert.rejects(promise, error => error.code === code);

test('a shared core setting of another main engine is read and written there, as from the page', async () => {
  const { service, forwarded, calls, caller } = setup({ main: { instance_id: 'main' } });
  const done = await service.set(caller, 'learn.enabled', 'off');
  assert.equal(done.value, false);
  assert.ok(forwarded.includes('PUT /learn/enabled') && forwarded.includes('GET /learn/enabled'), forwarded.join());
  assert.deepEqual(calls, []);
  const local = setup({ main: { instance_id: 'self' } });
  await local.service.set(local.caller, 'learn.enabled', 'off');
  assert.deepEqual(local.forwarded, []);
  assert.ok(local.calls.includes('PUT /learn/enabled'));
});

test('--engine: unknown, offline, too old, a shared setting, and a session that may not change others', async () => {
  const devices = [{ id: 1, name: 'K01', online: true, supported: true }, { id: 2, name: 'Old', online: true, supported: false }, { id: 3, name: 'Away', online: false }];
  const { service, calls, caller } = setup({ devices });
  await rejectsWith(service.set(caller, 'widget.enabled', 'off', { engine: 'nope' }), 'ENGINE_NOT_FOUND');
  await rejectsWith(service.set(caller, 'widget.enabled', 'off', { engine: 'away' }), 'ENGINE_OFFLINE');
  await rejectsWith(service.set(caller, 'widget.enabled', 'off', { engine: 'Old' }), 'ENGINE_NEEDS_UPDATE');
  await rejectsWith(service.set(caller, 'learn.enabled', 'off', { engine: 'K01' }), 'SETTING_SHARED');
  await rejectsWith(service.set(caller, 'engines.name', 'x', { engine: 'K01' }), 'SETTING_LOCAL_ONLY');
  const done = await service.set(caller, 'widget.enabled', 'off', { engine: 'k01' });
  assert.equal(done.value, false);
  assert.ok(calls.includes('PUT /device-settings/1/attention/widget/settings'), calls.join());
  const other = setup({ devices, managed: false });
  assert.equal((await other.service.get('widget.enabled', { engine: 'K01' })).value, true, 'every session may read');
  await rejectsWith(other.service.set(other.caller, 'widget.enabled', 'off', { engine: 'K01' }), 'NOT_MAIN_ENGINE');
});

test('a waiting request ends by time, when its command stops asking and with its terminal', async () => {
  const off = async box => (await box.service.set(box.caller, 'security.access-alerts', 'off')).request.id;
  const late = setup();
  const first = await off(late);
  late.clock.at += 5 * 60_000 + 1;
  assert.equal((await late.service.answer(first, 'allow_once')).outcome, 'expired');
  assert.equal(late.state.access_alerts, true);

  const gone = setup();
  const second = await off(gone);
  gone.clock.at += 46_000;
  gone.service.sweep();
  assert.equal((await gone.service.status(gone.caller, second)).state, 'cancelled');

  const closed = setup();
  const third = await off(closed);
  closed.service.terminalEnded({ task_id: 1, terminal_id: 't-1' });
  assert.equal((await closed.service.status(closed.caller, third)).state, 'cancelled');
  assert.deepEqual(closed.service.pending([1]), []);
  await rejectsWith(closed.service.status({ task_id: 1, terminal_id: 'other' }, third), 'REQUEST_NOT_FOUND');
  assert.equal(closed.service.history().changes[0].result, 'cancelled');
});
