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

test('a device that starts sharing its clipboard is confirmed, and another device only by a session of the main engine', async () => {
  const devices = () => [{ instance_id: 'a', name: 'This', self: true, share: false }, { instance_id: 'b', name: 'Phone', self: false, share: false }, { instance_id: 'c', name: 'K01', self: false, share: true }];
  const make = managed => setup({ managed, values: { devices: devices() } });
  const main = make(true);
  const asked = await main.service.set(main.caller, 'clipboard.share', { This: true }, { json: true });
  assert.ok(asked.request, 'turning on asks');
  assert.ok((await main.service.set(main.caller, 'clipboard.share', { K01: false, Phone: true }, { json: true })).request, 'one entry that turns on is enough');
  const off = await main.service.set(main.caller, 'clipboard.share', { K01: false }, { json: true });
  assert.ok(off.changed && !off.request, 'turning off is at once');
  assert.ok(main.calls.includes('PUT /clipboard/devices/c'));

  const linked = make(false);
  for (const value of [{ K01: false }, { Phone: true }, { This: true, K01: false }]) await rejectsWith(linked.service.set(linked.caller, 'clipboard.share', value, { json: true }), 'NOT_MAIN_ENGINE');
  assert.ok((await linked.service.set(linked.caller, 'clipboard.share', { This: true }, { json: true })).request, 'its own device is its own to ask about');
  await rejectsWith(linked.service.set(linked.caller, 'clipboard.share', { Nope: true }, { json: true }), 'DEVICE_UNKNOWN');
  assert.ok(!linked.calls.some(call => call.startsWith('PUT')));
});

test('a long value is on the card whole: every line of the old and the new one, marked', async () => {
  const { changeDetail } = require('../services/agent-settings');
  const old = Array.from({ length: 300 }, (_, i) => `rule ${i}`).join('\n');
  const next = old.replace('rule 150', 'rule 150 changed') + '\nlast new rule';
  const lines = changeDetail(old, next).split('\n');
  assert.deepEqual(lines.filter(line => line.startsWith('- ')), ['- rule 150']);
  assert.deepEqual(lines.filter(line => line.startsWith('+ ')), ['+ rule 150 changed', '+ last new rule']);
  assert.deepEqual(lines.filter(line => !line.startsWith('+ ')).map(line => line.slice(2)).join('\n'), old);
  assert.deepEqual(lines.filter(line => !line.startsWith('- ')).map(line => line.slice(2)).join('\n'), next);
  const huge = changeDetail('a\n'.repeat(5000), 'b\n'.repeat(5000)).split('\n');
  assert.equal(huge.filter(line => line === '- a').length, 5000);
  assert.equal(huge.filter(line => line === '+ b').length, 5000);

  // A list and an object over the length of a sentence too, to the last item.
  const routes = Array.from({ length: 200 }, (_, i) => `10.${i}.0.0/24`);
  const box = setup({ values: { self: { gatewayRoutes: [] } } });
  const asked = await box.service.set(box.caller, 'private-network.routes', routes, { json: true });
  const [card] = box.service.pending([1]);
  assert.equal(card.id, asked.request.id);
  assert.deepEqual([card.old_text, card.new_text], ['', '']);
  for (const route of routes) assert.ok(card.detail.includes(`"${route}"`), route);
});
