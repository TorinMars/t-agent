// "Restart all" (services/restart-all.js): the order, the waits and the failures, with stand-in engines, a stand-in update manager and a fake clock.
// Nothing here updates or restarts anything real.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestartAll, classify, idleOf, BACK_MS } = require('../services/restart-all');

const MAIN = 'instance-main';
const idle = (at = true, reasons = []) => ({ at_idle: at, reasons });
const busy = () => idle(false, [{ code: 'terminal_running', count: 1 }]);
const old = over => ({
  status: 'available', local_version: '1.0.0', remote_version: '2.0.0', install_type: 'git', source: 'github',
  prepared: { version: '2.0.0', restart_required: true }, background_updates: { supported: true, enabled: true },
  update_when_idle: { supported: true }, restart_required: true, restart_now: true, idle: idle(), ...over,
});
const updated = (over = {}) => old({ status: 'current', local_version: '2.0.0', prepared: null, idle: idle(null), ...over });

// A world of stand-ins. `calls` records every restart, apply and check in order.
function world({ self = old(), engines = [{ id: 7, name: 'K01', linked: true }], statuses = { 7: old() }, quietMs = 600_000, saved = null } = {}) {
  const w = { clock: 1_000_000, self, statuses, engines, calls: [], saved, boot: 'boot-a', errors: {}, logs: [] };
  w.make = () => createRestartAll({
    load: () => (w.saved ? JSON.parse(w.saved) : null),
    save: value => { w.saved = value ? JSON.stringify(value) : null; },
    self: {
      id: () => MAIN, name: () => 'TM1', bootId: () => w.boot, status: () => w.self,
      check: async () => { w.calls.push('check self'); },
      apply: async () => { w.calls.push('apply self'); if (w.errors.self) throw new Error(w.errors.self); },
      restart: async () => { w.calls.push('restart self'); },
    },
    engines: () => w.engines,
    remote: {
      status: async id => { if (w.statuses[id] instanceof Error) throw w.statuses[id]; return w.statuses[id]; },
      check: async id => { w.calls.push(`check ${id}`); return w.statuses[id]; },
      apply: async id => { w.calls.push(`apply ${id}`); if (w.errors[id]) throw new Error(w.errors[id]); },
      restart: async id => { w.calls.push(`restart ${id}`); },
    },
    now: () => w.clock, setTimer: () => 1, clearTimer: () => {}, quietMs, log: line => w.logs.push(line),
  });
  w.all = w.make();
  w.sends = () => w.calls.filter(call => !call.startsWith('check'));
  w.request = () => (w.saved ? JSON.parse(w.saved) : null);
  // The clock moves on and the coordinator looks again.
  w.after = async (ms = 5000) => { w.clock += ms; await w.all.tick(); };
  return w;
}

test('Restart all: the linked engine first, this one last, only once the first is back', async () => {
  const w = world();
  await w.all.request({ mode: 'now' });
  assert.deepEqual(w.sends(), ['apply 7']);
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7'], 'this engine waits for it');
  w.statuses[7] = old({ status: 'updating' });
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7']);
  w.statuses[7] = updated();
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7', 'apply self']);
  w.boot = 'boot-b';
  w.self = updated();
  await w.after();
  await w.after();
  assert.equal(w.request(), null, 'done');
});

test('it waits until every online engine has the version prepared, and asks one that has not found it to check', async () => {
  const w = world({ statuses: { 7: old({ prepared: null, preparing: true }) } });
  await w.all.request({ mode: 'now' });
  await w.after();
  assert.deepEqual(w.sends(), []);
  w.statuses[7] = old({ status: 'current', remote_version: '1.0.0', prepared: null });
  await w.after();
  assert.ok(w.calls.includes('check 7'));
  assert.deepEqual(w.sends(), []);
  w.statuses[7] = old();
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7']);
});

test('it waits for this engine\'s own download too', async () => {
  const w = world({ self: old({ prepared: null, preparing: true }) });
  await w.all.request({ mode: 'now' });
  assert.deepEqual(w.sends(), []);
  w.self = old();
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7']);
});

test('When all idle: every engine idle at the same moment, for the whole quiet window', async () => {
  const w = world({ statuses: { 7: old({ idle: busy() }) } });
  await w.all.request({ mode: 'idle' });
  await w.after(3_600_000);
  assert.deepEqual(w.sends(), []);
  w.statuses[7] = old();
  await w.after();
  await w.after(300_000);
  w.self = old({ idle: busy() }); // this engine is busy in between: the wait starts again
  await w.after();
  w.self = old();
  await w.after();
  await w.after(599_000);
  assert.deepEqual(w.sends(), []);
  await w.after(2000);
  assert.deepEqual(w.sends(), ['apply 7']);
});

test('a failed idle check never reads as idle', async () => {
  const w = world({ statuses: { 7: old({ idle: idle(null) }) } });
  await w.all.request({ mode: 'idle' });
  await w.after(3_600_000);
  assert.deepEqual(w.sends(), []);
  assert.equal(idleOf({ idle: { at_idle: null } }), null);
  assert.equal(idleOf({}), 'old');
});

test('an engine too old to say whether it is idle is left out of When all idle, and takes part in Restart all', async () => {
  const gone = old();
  delete gone.idle;
  const w = world({ statuses: { 7: gone }, quietMs: 0 });
  await w.all.request({ mode: 'idle' });
  assert.deepEqual(w.sends(), ['apply self']);
  const now = world({ statuses: { 7: gone } });
  await now.all.request({ mode: 'now' });
  assert.deepEqual(now.sends(), ['apply 7']);
});

test('the request survives a restart of this service, before and after the restarts are sent', async () => {
  const w = world({ statuses: { 7: old({ prepared: null, preparing: true }) } });
  await w.all.request({ mode: 'now' });
  w.all = w.make(); // the service restarted
  w.statuses[7] = old();
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7']);
  w.all = w.make();
  w.statuses[7] = updated();
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7', 'apply self']);
  w.all = w.make();
  w.boot = 'boot-b';
  w.self = updated();
  await w.after();
  await w.after();
  assert.equal(w.request(), null);
});

test('a linked engine that fails keeps this one running, and "anyway" restarts it', async () => {
  const w = world();
  await w.all.request({ mode: 'now' });
  w.statuses[7] = old({ status: 'blocked', error: 'WORKTREE_DIRTY' });
  await w.after();
  assert.deepEqual(w.sends(), ['apply 7']);
  assert.equal(w.request().phase, 'stopped');
  assert.deepEqual(w.request().failed, { id: 7, name: 'K01', reason: 'WORKTREE_DIRTY' });
  await w.after(3_600_000);
  assert.deepEqual(w.sends(), ['apply 7'], 'nothing more by itself');
  await w.all.anyway();
  assert.deepEqual(w.sends(), ['apply 7', 'apply self']);
});

test('one that does not come back, or refuses the call, stops it too', async () => {
  const w = world();
  await w.all.request({ mode: 'now' });
  w.statuses[7] = new Error('REMOTE_TIMEOUT');
  await w.after(60_000);
  assert.equal(w.request().phase, 'restarting');
  await w.after(BACK_MS);
  assert.equal(w.request().failed.reason, 'DID_NOT_COME_BACK');
  const refused = world();
  refused.errors[7] = 'REMOTE_HTTP_403';
  await refused.all.request({ mode: 'now' });
  await refused.after();
  assert.equal(refused.request().failed.reason, 'REMOTE_HTTP_403');
  assert.deepEqual(refused.sends(), ['apply 7']);
});

test('an offline engine is left out and named; one that cannot restart itself too', async () => {
  const w = world({
    engines: [{ id: 7, name: 'K01', linked: true, online: false, version: '1.0.0' }, { id: 8, name: 'T01', linked: true }],
    statuses: { 8: old({ update_when_idle: { supported: false, unsupported_reason: 'NO_PROCESS_MANAGER' } }) },
  });
  const view = await w.all.view();
  assert.deepEqual(view.engines.map(engine => [engine.name, engine.state]), [['K01', 'offline'], ['T01', 'unsupported']]);
  assert.equal(view.multi, true);
  await w.all.request({ mode: 'now' });
  assert.deepEqual(w.sends(), ['apply self']);
});

test('without another engine that needs it, the notice is the plain one', async () => {
  const w = world({ statuses: { 7: updated() }, engines: [{ id: 7, name: 'K01', linked: true }, { id: 9, name: 'Plain', linked: false }] });
  const view = await w.all.view();
  assert.equal(view.multi, false);
  assert.deepEqual(view.engines.map(engine => engine.id), [7], 'an engine that is not linked is not part of the notice');
});

test('an engine that takes its updates from this one is updated right after it, also across its restart', async () => {
  const w = world({ statuses: { 7: old({ status: 'current', remote_version: '1.0.0', prepared: null, source: 'main', source_engine_id: MAIN }) } });
  assert.equal((await w.all.view()).engines[0].state, 'dependent');
  await w.all.request({ mode: 'now' });
  assert.deepEqual(w.sends(), ['apply self']);
  w.all = w.make(); // this engine restarts
  w.boot = 'boot-b';
  w.self = updated();
  await w.after();
  await w.after();
  assert.deepEqual(w.sends(), ['apply self'], 'the dependent engine has not found the version yet');
  assert.ok(w.calls.includes('check 7'));
  w.statuses[7] = old({ source: 'main', source_engine_id: MAIN, prepared: null });
  await w.after();
  assert.deepEqual(w.sends(), ['apply self', 'apply 7']);
  w.statuses[7] = updated();
  await w.after();
  assert.equal(w.request(), null);
});

test('it can be cancelled until the restarts are sent', async () => {
  const w = world({ statuses: { 7: old({ prepared: null, preparing: true }) } });
  await w.all.request({ mode: 'now' });
  w.all.cancel();
  assert.equal(w.request(), null);
  w.statuses[7] = old();
  await w.after();
  assert.deepEqual(w.sends(), []);
  await w.all.request({ mode: 'now' });
  assert.throws(() => w.all.cancel(), /ALREADY_RESTARTING/);
  await assert.rejects(() => w.all.request({ mode: 'idle' }), /ALREADY_RESTARTING/);
});

test('"Restart all now" leaves out a linked engine that was unticked and takes a plain one that was ticked', async () => {
  const w = world({ engines: [{ id: 7, name: 'K01', linked: true }, { id: 9, name: 'Plain', linked: false }], statuses: { 7: old(), 9: old() } });
  await w.all.request({ mode: 'now', add: [9], skip: [7] });
  assert.deepEqual(w.sends(), ['apply 9']);
});

test('code on disk restarts instead of updating; a version that needs no restart does not wait for idle', async () => {
  const w = world({ self: updated({ idle: idle() }), statuses: { 7: old({ status: 'restart_pending', local_version: '2.0.0' }) } });
  await w.all.request({ mode: 'now' });
  assert.deepEqual(w.sends(), ['restart 7']);
  const front = world({ self: old({ restart_required: false, prepared: { version: '2.0.0', restart_required: false }, idle: busy() }), engines: [] });
  await front.all.request({ mode: 'idle' });
  assert.deepEqual(front.sends(), ['apply self']);
});

test('classify: an archive or older engine with nothing to download ahead is ready', () => {
  const ctx = { target: '2.0.0', selfId: MAIN };
  assert.equal(classify({ online: true, status: old({ prepared: undefined, background_updates: undefined }) }, ctx).state, 'ready');
  assert.equal(classify({ online: true, status: old({ prepared: null, prepare_error: 'WORKTREE_DIRTY' }) }, ctx).state, 'failed');
  assert.equal(classify({ online: true, status: old({ install_type: 'docker' }) }, ctx).state, 'unsupported');
  assert.equal(classify({ online: false, version: '2.0.0' }, ctx).state, 'done');
});
