// The words of "Restart all" (scripts/h5-shell/restart-all-model.mjs): the rows, the choices and when the notice lists the engines.
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../scripts/h5-shell/restart-all-model.mjs');

const words = { t: text => text, tfill: (template, ...values) => template.replace(/\{(\d)\}/g, (all, n) => String(values[n - 1])) };
const engine = (over = {}) => ({ id: 7, name: 'K01', linked: true, state: 'ready', idle: true, busy: [], version: '1.0.0', ...over });
const view = (over = {}) => ({ target: '2.0.0', self: engine({ id: 'local', name: 'TM1' }), engines: [engine()], multi: true, quiet_minutes: 10, request: null, is_update_admin: true, ...over });
const ids = notice => notice.actions.map(action => action.id);
const page = (over = {}) => ({ dialogOpen: false, updatedNotice: '', known: true, hidden: '', later: () => false, ...over });

test('all ready: each engine, the four choices and the order', async () => {
  const { restartNotice } = await load();
  const notice = restartNotice(view(), words);
  assert.equal(notice.title, 'T-Agent 2.0.0 is ready');
  assert.deepEqual(notice.rows.map(row => [row.name, row.note, row.state]), [['TM1', 'This machine · last', 'Ready'], ['K01', 'First', 'Ready']]);
  assert.deepEqual(ids(notice), ['all', 'idle', 'only', 'later']);
  assert.equal(notice.actions[0].detail, '2 together: K01 first, TM1 last');
});

test('downloading, offline and already updated', async () => {
  const { restartNotice } = await load();
  assert.equal(restartNotice(view({ engines: [engine({ state: 'downloading' })] }), words).actions[0].detail, 'K01 restarts when its download is done');
  const offline = restartNotice(view({ engines: [engine({ state: 'offline' }), engine({ id: 8, name: 'T01', state: 'done' })] }), words);
  assert.equal(offline.actions[0].label, 'Restart online engines');
  assert.equal(offline.actions[0].detail, 'Only TM1 needs a restart; K01 is told when online');
  assert.deepEqual(ids(offline), ['all', 'idle', 'later']);
  assert.equal(offline.actions[1].detail, 'K01 is not included');
  assert.deepEqual(offline.rows.map(row => row.state), ['Ready', 'Offline', 'Already updated']);
});

test('a kept request: waiting for a download, waiting for idle, stopped by a failure', async () => {
  const { restartNotice } = await load();
  const kept = restartNotice(view({ engines: [engine({ state: 'downloading' })], request: { mode: 'now', phase: 'waiting' } }), words);
  assert.equal(kept.status, 'Noted: restarts together once K01 has downloaded it.');
  assert.deepEqual(ids(kept), ['cancel', 'only', 'hide']);
  const waiting = restartNotice(view({ engines: [engine({ idle: false, busy: [{ code: 'terminal_running', count: 1 }] })], request: { mode: 'idle', phase: 'waiting' } }), words);
  assert.equal(waiting.status, 'Waiting for K01 to be idle.');
  assert.deepEqual(waiting.rows[1], { key: '7', name: 'K01', note: '1 terminal running', state: 'Busy', tone: 'wait' });
  assert.deepEqual(ids(waiting), ['now', 'cancel', 'hide']);
  const stopped = restartNotice(view({ request: { mode: 'now', phase: 'stopped', failed: { id: 7, name: 'K01', reason: 'DID_NOT_COME_BACK' } } }), words);
  assert.equal(stopped.status, 'K01 failed: It did not come back. TM1 was not restarted.');
  assert.deepEqual(stopped.actions.map(action => action.label), ['Restart TM1 anyway', 'Cancel Restart all']);
});

test('a dependent engine says it is updated after this one', async () => {
  const { restartNotice } = await load();
  const notice = restartNotice(view({ engines: [engine({ state: 'dependent' })] }), words);
  assert.equal(notice.rows[1].note, 'Waits for TM1, updated right after');
  assert.equal(notice.actions[0].detail, 'TM1 first, then K01 is updated');
});

test('when the notice lists the engines', async () => {
  const { listsEngines } = await load();
  assert.equal(listsEngines(view(), page()), true);
  assert.equal(listsEngines(view({ multi: false }), page()), false);
  assert.equal(listsEngines(view(), page({ later: () => true })), false);
  assert.equal(listsEngines(view(), page({ dialogOpen: true })), false);
  assert.equal(listsEngines(view({ is_update_admin: false }), page()), false);
  const request = { mode: 'now', phase: 'waiting' };
  assert.equal(listsEngines(view({ request }), page({ later: () => true })), true, 'a request shows whatever was answered before');
  assert.equal(listsEngines(view({ request }), page({ hidden: 'now|waiting' })), false);
});
