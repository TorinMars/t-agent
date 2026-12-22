// The operations of `tcli system` for a linked engine and the record of how an operation ended ("tcli settings" in docs/design/agent-settings.md), with fake
// routes: services/agent-settings.js and routes/tcli-settings.js createOperations.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAgentSettings } = require('../services/agent-settings');
const { createOperations } = require('../routes/tcli-settings');

function setup({ managed = true, devices = [{ id: 3, name: 'K01', online: true, supported: true }], fail = false } = {}) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME);
    CREATE TABLE task_terminals (task_id INTEGER, terminal_id TEXT); INSERT INTO task_terminals VALUES (1, 't-1');`);
  const calls = [];
  const service = createAgentSettings({
    db, app: () => null,
    dispatch: async (app, { method, path }) => {
      calls.push(`${method} ${path}`);
      if (path === '/device-settings/devices') return { status: 200, body: { devices } };
      if (fail && method === 'POST') return { status: 502, body: { error: 'ENGINE_OFFLINE' } };
      return { status: 200, body: { state: 'idle', update_available: true } };
    },
    rule: () => ({ thisEngineMayManage: () => ({ allowed: managed, main: { name: 'T01' } }) }),
    notify() {}, describe: () => ({ name: 'Fix', task_title: 'Task', agent: 'claude' }), selfName: () => 'This', parts: () => ({}), setTimer: () => null, clearTimer() {},
  });
  return { service, calls, ops: createOperations(service), caller: { task_id: 1, terminal_id: 't-1' } };
}
const results = service => service.history().changes.map(change => change.result);

test('check-update and update of a linked engine go to its own routes; update waits for the person and stays "started"', async () => {
  const { service, calls, ops, caller } = setup();
  const checked = await ops.systemAction(caller, 'check-update', 'k01');
  assert.equal(checked.engine, 'K01');
  assert.ok(calls.includes('POST /remote-servers/3/check-update'), calls.join());
  assert.equal((await ops.system('K01')).engine, 'K01');
  assert.ok(calls.includes('GET /remote-servers/3/update-status'));

  const asked = await ops.systemAction(caller, 'update', 'K01');
  assert.ok(asked.request);
  assert.ok(!calls.some(call => call.endsWith('update-when-idle')), 'nothing before the answer');
  assert.equal((await service.answer(asked.request.id, 'allow_once')).outcome, 'allowed');
  assert.ok(calls.includes('POST /remote-servers/3/update-when-idle'));
  assert.deepEqual(results(service), ['started']);
  await assert.rejects(ops.systemAction(caller, 'restart', 'K01'), error => error.code === 'SETTING_LOCAL_ONLY');
});

test('--engine of an offline engine, or from a session that may not change others, is refused', async () => {
  const away = setup({ devices: [{ id: 3, name: 'K01', online: false }] });
  await assert.rejects(away.ops.systemAction(away.caller, 'update', 'K01'), error => error.code === 'ENGINE_OFFLINE');
  const other = setup({ managed: false });
  for (const action of ['check-update', 'update']) await assert.rejects(other.ops.systemAction(other.caller, action, 'K01'), error => error.code === 'NOT_MAIN_ENGINE');
  assert.ok(!other.calls.some(call => call.startsWith('POST')));
});

test('an operation that fails is recorded as failed, also after the person allowed it', async () => {
  const { service, ops, caller } = setup({ fail: true });
  await assert.rejects(ops.createTask(caller, { title: 'x' }));
  assert.deepEqual(results(service), ['failed']);
  const asked = await ops.systemAction(caller, 'update', 'K01');
  assert.equal((await service.answer(asked.request.id, 'allow_once')).outcome, 'failed');
  assert.deepEqual(results(service), ['failed', 'failed']);
});
