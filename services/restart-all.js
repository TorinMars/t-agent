'use strict';
// "Restart all": restarts this engine and the engines connected to it together, once every one has the new version ready ("Restart all engines together"
// in docs/design/update-check-and-versions.md). The request is kept in the database of this engine (the one that serves the page), so it survives a closed
// page and a restart of this service. Order: the other engines first, this one last. An engine that takes its updates from this one cannot be ready before
// this one has restarted: it is updated right after. Everything outside is injected (the other engines, this engine's update manager, the store, the clock
// and the timer), so a test drives it with stand-in engines and a fake clock.
const { compareSemver, parseSemver } = require('../lib/version-utils');

const STATE_KEY = 'restart_all_v1';
const TICK_MS = 5_000;
const DEFAULT_QUIET_MS = 10 * 60_000;
const BACK_MS = 12 * 60_000; // how long a restarted engine may take to come back with the version
const CHECK_GAP_MS = 2 * 60_000; // an engine that has not found the version yet is asked to check again at most this often
const VIEW_AGE_MS = 4_000; // a status read this recently is used again by the page's reads
const MODES = ['now', 'idle'];
// A download that no retry can fix.
const PERMANENT = new Set(['WORKTREE_DIRTY', 'BRANCH_DIVERGED', 'NO_GIT_CHANGES']);
const OFFLINE = /^(REMOTE_CONNECTION_FAILED|REMOTE_TIMEOUT|TUNNEL_(CLOSED|CONNECT_FAILED|DROPPED|STOPPED|REPLACED))$/;

const fault = (code, statusCode = 409) => Object.assign(new Error(code), { statusCode });
const codeOf = error => (/^[A-Z0-9_]{1,64}$/.test((error && error.message) || '') ? error.message : 'REQUEST_FAILED');
const valid = version => typeof version === 'string' && Boolean(parseSemver(version));
const atLeast = (version, target) => valid(version) && valid(target) && compareSemver(version, target) >= 0;
const newest = versions => versions.filter(valid).reduce((best, v) => (!best || compareSemver(v, best) > 0 ? v : best), null);
const localVersion = status => (status && (status.local_version || (status.local_manifest && status.local_manifest.app_version))) || null;
// The newest version an engine knows about, whatever its state.
const knownVersions = status => [status && status.remote_version, localVersion(status)];

// The version a restart brings: this engine's own announced one, else the newest any of the others knows.
function targetOf(self, others) {
  if (self && self.status === 'available' && valid(self.remote_version)) return self.remote_version;
  return newest([...knownVersions(self), ...others.flatMap(engine => (engine.status ? knownVersions(engine.status) : [engine.version]))]);
}

// Where one engine stands. `engine`: { online, version, status, error }; `selfInstalled`: this engine runs the target already.
// States: offline, error, done, updating, ready, downloading, checking, dependent, unsupported, failed.
function classify(engine, { target, selfId = null, selfInstalled = false, isSelf = false }) {
  const status = engine.status;
  if (!isSelf && (engine.online === false || (!status && (!engine.error || OFFLINE.test(engine.error))))) {
    return atLeast(engine.version, target) ? { state: 'done' } : { state: 'offline' };
  }
  if (!status) return { state: 'error', reason: engine.error || 'REQUEST_FAILED' };
  const installed = atLeast(localVersion(status), target);
  if (status.status === 'updating') return { state: 'updating' };
  if (status.status === 'restart_pending') {
    if (!isSelf && !status.restart_now) return { state: 'unsupported', reason: 'TOO_OLD' };
    return { state: 'ready', action: 'restart', restart: true };
  }
  if (installed) return { state: 'done' };
  // It gets its updates from this engine, which has not installed the version: it cannot see it yet.
  if (!isSelf && !selfInstalled && status.source === 'main' && selfId && status.source_engine_id === selfId && !atLeast(status.remote_version, target)) return { state: 'dependent' };
  if (status.install_type === 'docker') return { state: 'unsupported', reason: 'DOCKER' };
  const restart = status.restart_required !== false;
  const idle = status.update_when_idle;
  if (restart && idle && idle.supported === false) return { state: 'unsupported', reason: idle.unsupported_reason || 'NO_PROCESS_MANAGER' };
  if (status.status === 'blocked') return { state: 'failed', reason: status.error || 'UPDATE_BLOCKED' };
  if (status.status === 'available' && atLeast(status.remote_version, target)) {
    const prepared = status.prepared;
    if (prepared && atLeast(prepared.version, target)) return { state: 'ready', action: 'apply', restart: prepared.restart_required !== false };
    if (PERMANENT.has(status.prepare_error)) return { state: 'failed', reason: status.prepare_error };
    const downloads = status.background_updates;
    const pending = downloads && downloads.supported && downloads.enabled && !(status.prepare_error && !status.preparing);
    // Nothing is downloaded ahead there (an archive install, an older engine, the switch off): the apply downloads.
    return pending ? { state: 'downloading' } : { state: 'ready', action: 'apply', restart };
  }
  return { state: 'checking', ...(status.status === 'failed' ? { reason: status.error || 'UPDATE_CHECK_FAILED' } : {}) };
}

// Idle as the engine says it: true, false, null when it cannot tell (a failed idle check), 'old' when its status has no such field.
function idleOf(status) {
  if (!status || !('idle' in status)) return 'old';
  const idle = status.idle;
  return idle && typeof idle.at_idle === 'boolean' ? idle.at_idle : null;
}

function createRestartAll({
  load, save, self, engines, remote,
  now = () => Date.now(), setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; }, clearTimer = handle => clearTimeout(handle),
  quietMs = DEFAULT_QUIET_MS, log = () => {},
}) {
  let request = load() || null;
  let quietSince = null; // memory only: a restarted service starts its wait again
  let timer = null;
  let running = null;
  const cache = new Map(); // engine id -> { status, error, at }
  const asked = new Map(); // engine id -> time of the last check it was asked for

  const persist = () => save(request);
  const update = patch => { request = { ...request, ...patch }; persist(); };
  const clear = why => { if (request) log(`Restart all: ${why}`); request = null; quietSince = null; persist(); };

  // The engines this request (or, without one, the page's notice) is about: the linked ones, plus those named, minus those left unticked.
  function participants() {
    const add = new Set((request && request.add) || []);
    const skip = new Set((request && request.skip) || []);
    return engines().filter(engine => (engine.linked || add.has(engine.id)) && !skip.has(engine.id));
  }

  async function read(engine, maxAge) {
    if (engine.online === false) return { ...engine, status: null, error: null };
    let entry = cache.get(engine.id);
    if (!entry || now() - entry.at >= maxAge) {
      try { entry = { status: await remote.status(engine.id), error: null, at: now() }; }
      catch (error) { entry = { status: null, error: codeOf(error), at: now() }; }
      cache.set(engine.id, entry);
    }
    return { ...engine, status: entry.status, error: entry.error };
  }

  // Everything as it is now: { target, selfRow, rows }.
  async function look(maxAge) {
    const others = await Promise.all(participants().map(engine => read(engine, maxAge)));
    const mine = self.status();
    const target = (request && request.target) || targetOf(mine, others);
    const selfRow = { id: 'local', self: true, name: self.name(), status: mine, ...classify({ status: mine }, { target, isSelf: true }), idle: idleOf(mine) };
    const selfInstalled = atLeast(localVersion(mine), target);
    const rows = others.map(engine => ({ ...engine, ...classify(engine, { target, selfId: self.id(), selfInstalled }), idle: idleOf(engine.status) }));
    return { target, selfRow, rows };
  }

  // An engine that has not found (or downloaded) the version is asked to check, which starts its download.
  function ask(row, gap) {
    const last = asked.get(row.id);
    if (last !== undefined && now() - last < gap) return;
    asked.set(row.id, now());
    Promise.resolve().then(() => (row.self ? self.check() : remote.check(row.id))).then(status => {
      if (!row.self && status && status.status) cache.set(row.id, { status, error: null, at: now() });
    }).catch(() => { /* the next look says what the engine says */ });
  }

  // ---- The request. ----
  function stopWith(failed, extra = {}) {
    log(`Restart all stopped: ${failed.name}: ${failed.reason}`);
    update({ phase: 'stopped', failed, ...extra });
  }

  async function send(row) {
    try {
      if (row.self) {
        // apply() runs for minutes and ends the process: it is followed through the status.
        const job = row.action === 'restart' ? self.restart() : self.apply();
        Promise.resolve(job).catch(error => log(`Restart all: this engine did not update: ${codeOf(error)}`));
      } else {
        await (row.action === 'restart' ? remote.restart(row.id) : remote.apply(row.id));
        cache.delete(row.id);
      }
      return null;
    } catch (error) { return codeOf(error); }
  }

  async function sendSelf(row, waiting) {
    // Kept before the call: the process may end at any moment after it.
    update({ phase: 'self', self: { boot: self.bootId(), at: now(), restart: row.restart }, dependents: waiting, failed: null });
    const error = await send(row);
    if (error) stopWith({ id: 'local', name: row.name, reason: error });
  }

  async function waiting() {
    const current = request;
    const { target, selfRow, rows } = await look(0);
    if (request !== current) return;
    if (!current.target && target) update({ target });
    const all = [selfRow, ...rows];
    const broken = all.find(row => row.state === 'failed');
    if (broken) { quietSince = null; stopWith({ id: broken.id, name: broken.name, reason: broken.reason }); return; }
    for (const row of all) if (row.state === 'checking' || (row.state === 'downloading' && row.status && !row.status.preparing)) ask(row, CHECK_GAP_MS);
    const idleMode = request.mode === 'idle';
    // In idle mode an engine that cannot say whether it is idle is left out: it is never restarted blind.
    const tooOld = row => idleMode && row.state === 'ready' && row.restart && row.idle === 'old';
    const dependents = rows.filter(row => row.state === 'dependent' && !(idleMode && row.idle === 'old'));
    const ready = rows.filter(row => row.state === 'ready' && !tooOld(row));
    const pending = all.filter(row => ['downloading', 'checking', 'updating'].includes(row.state) || (row.state === 'error' && !row.self));
    const mine = selfRow.state === 'ready' && !tooOld(selfRow) ? selfRow : null;
    if (pending.length) { quietSince = null; return; }
    if (!mine && !ready.length && !dependents.length) { clear('nothing left to restart'); return; }
    // A dependent engine can only follow this one.
    if (!mine && !ready.length && dependents.length && selfRow.state !== 'done') { quietSince = null; return; }
    if (idleMode) {
      const restarting = [...ready, ...(mine ? [mine] : [])].filter(row => row.restart);
      if (restarting.some(row => row.idle !== true)) { quietSince = null; return; }
      if (restarting.length) {
        if (quietSince === null) quietSince = now();
        if (now() - quietSince < quietMs) return;
      }
    }
    quietSince = null;
    const dependentIds = dependents.map(row => ({ id: row.id, name: row.name }));
    if (!ready.length) {
      if (mine) await sendSelf(mine, dependentIds);
      else update({ phase: 'dependents', dependents: dependentIds, since: now() });
      return;
    }
    // Kept before the calls, so no cancel and no second send can slip in.
    update({ phase: 'restarting', sent: ready.map(row => ({ id: row.id, name: row.name, at: now(), restart: row.restart })), dependents: dependentIds, failed: null });
    log(`Restart all: restarting ${ready.map(row => row.name).join(', ')} first`);
    const errors = await Promise.all(ready.map(row => send(row)));
    if (!request) return;
    update({ sent: request.sent.map((item, index) => (errors[index] ? { ...item, error: errors[index] } : item)) });
  }

  // One engine that was sent an update: null while it is on its way, 'done', or the reason it failed.
  function followed(item, row) {
    if (item.error) return item.error;
    const status = row && row.status;
    if (status) {
      if (atLeast(localVersion(status), request.target) && status.status !== 'updating' && status.status !== 'restart_pending') return 'done';
      if ((status.status === 'blocked' || status.status === 'failed') && status.error) return status.error;
    }
    return now() - item.at >= BACK_MS ? 'DID_NOT_COME_BACK' : null;
  }

  async function restarting() {
    const current = request;
    const { selfRow, rows } = await look(0);
    if (request !== current) return;
    const results = request.sent.map(item => ({ item, result: followed(item, rows.find(row => row.id === item.id)) }));
    if (results.some(entry => !entry.result)) return;
    const bad = results.find(entry => entry.result !== 'done');
    if (bad) { stopWith({ id: bad.item.id, name: bad.item.name, reason: bad.result }); return; }
    if (selfRow.state === 'ready') await sendSelf(selfRow, request.dependents);
    else update({ phase: 'dependents', since: now() });
  }

  function selfStep() {
    const status = self.status();
    const sent = request.self;
    const restarted = self.bootId() !== sent.boot;
    if (atLeast(localVersion(status), request.target) && status.status !== 'updating' && status.status !== 'restart_pending' && (restarted || !sent.restart)) {
      update({ phase: 'dependents', since: now() });
      return;
    }
    const failed = (status.status === 'blocked' || status.status === 'failed') && status.error ? status.error : null;
    if (failed) stopWith({ id: 'local', name: self.name(), reason: failed });
    // A new process that does not have the version, or no restart in all this time.
    else if ((restarted && status.status !== 'updating') || now() - sent.at >= BACK_MS) stopWith({ id: 'local', name: self.name(), reason: 'DID_NOT_COME_BACK' });
  }

  async function dependentsStep() {
    const current = request;
    let list = request.dependents || [];
    if (!list.length) { clear('done'); return; }
    const { rows } = await look(0);
    if (request !== current) return;
    const next = [];
    for (const item of list) {
      const row = rows.find(entry => entry.id === item.id);
      // Gone or offline: it is left out, and shows its own notice later.
      if (!row || (row.state === 'offline' && !item.at)) continue;
      if (item.at) {
        const result = followed(item, row);
        if (result === 'done') continue;
        if (result) { stopWith({ id: item.id, name: item.name, reason: result }, { dependents: [] }); return; }
        next.push(item);
        continue;
      }
      if (row.state === 'done') continue;
      if (row.state === 'failed' || row.state === 'unsupported') { stopWith({ id: item.id, name: item.name, reason: row.reason }, { dependents: [] }); return; }
      const available = row.status && row.status.status === 'available' && atLeast(row.status.remote_version, request.target);
      if (available && (request.mode !== 'idle' || row.idle === true)) {
        const error = await send({ ...row, action: 'apply' });
        next.push({ ...item, at: now(), ...(error ? { error } : {}) });
        continue;
      }
      if (!available) {
        ask(row, CHECK_GAP_MS / 2);
        if (now() - request.since >= BACK_MS) { stopWith({ id: item.id, name: item.name, reason: 'UPDATE_NOT_FOUND' }, { dependents: [] }); return; }
      }
      next.push(item);
    }
    if (!request) return;
    list = next;
    if (!list.length) clear('done');
    else update({ dependents: list });
  }

  async function step() {
    if (!request) return;
    if (request.phase === 'waiting') await waiting();
    else if (request.phase === 'restarting') await restarting();
    else if (request.phase === 'self') selfStep();
    else if (request.phase === 'dependents') await dependentsStep();
  }

  // One look at a time.
  function tick() {
    if (!running) running = step().catch(error => log(`Restart all failed a look: ${codeOf(error)}`)).finally(() => { running = null; });
    return running;
  }

  function schedule() {
    if (timer || !request || request.phase === 'stopped') return;
    timer = setTimer(() => { timer = null; void tick().finally(schedule); }, TICK_MS);
  }
  function start() {
    if (request) log(`Restart all: going on (${request.phase})`);
    schedule();
  }
  function stop() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  // "Restart all" / "When all idle" / "Update all". `add`: engines that are not linked and take part, `skip`: linked ones left out.
  async function begin({ mode, add = [], skip = [] }) {
    if (!MODES.includes(mode)) throw fault('VALIDATION_FAILED', 400);
    if (request && !['waiting', 'stopped'].includes(request.phase)) throw fault('ALREADY_RESTARTING');
    quietSince = null;
    cache.clear();
    request = { mode, phase: 'waiting', add, skip, target: null, created_at: now() };
    persist();
    log(`Restart all: asked (${mode})`);
    await tick();
    schedule();
  }

  function cancel() {
    if (request && !['waiting', 'stopped'].includes(request.phase)) throw fault('ALREADY_RESTARTING');
    stop();
    clear('cancelled');
  }

  // After a failure: restart this engine although another one did not.
  async function anyway() {
    if (!request || request.phase !== 'stopped') throw fault('NOTHING_TO_RESTART');
    const { selfRow } = await look(0);
    if (selfRow.state !== 'ready' && selfRow.state !== 'failed') throw fault('NOTHING_TO_RESTART');
    const status = self.status();
    const action = status.status === 'restart_pending' ? 'restart' : 'apply';
    await sendSelf({ ...selfRow, action, restart: status.restart_required !== false }, request.dependents || []);
    schedule();
  }

  const summary = () => (request ? { mode: request.mode, phase: request.phase, self: request.phase !== 'stopped' && self.status().status !== 'current' } : null);

  // What the page draws. Engines that have no version ready are asked to check (which downloads).
  async function view() {
    const { target, selfRow, rows } = await look(VIEW_AGE_MS);
    for (const row of rows) if (row.state === 'checking') ask(row, CHECK_GAP_MS);
    const sent = new Set(((request && request.sent) || []).map(item => item.id));
    const out = row => ({
      id: row.id,
      name: row.name,
      linked: Boolean(row.linked),
      version: row.status ? localVersion(row.status) : row.version || null,
      state: request && request.phase === 'restarting' && sent.has(row.id) && row.state !== 'done' ? 'restarting' : row.state,
      ...(row.restart === false ? { restart: false } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
      idle: row.idle,
      busy: (row.status && row.status.idle && row.status.idle.reasons) || [],
    });
    const others = rows.map(out);
    return {
      target,
      self: { ...out(selfRow), state: request && request.phase === 'self' && selfRow.state !== 'done' ? 'restarting' : selfRow.state },
      engines: others,
      // More than this engine to talk about: the notice lists them.
      multi: rows.some(row => row.state !== 'done' && (row.state !== 'error' || !atLeast(row.version, target))),
      quiet_minutes: Math.round(quietMs / 60_000),
      request: request ? { mode: request.mode, phase: request.phase, failed: request.failed || null, dependents: (request.dependents || []).map(item => item.id) } : null,
    };
  }

  return { start, stop, tick, request: begin, cancel, anyway, view, summary };
}

let singleton = null;
function getRestartAll() {
  if (singleton) return singleton;
  const db = require('../db');
  const config = require('../config');
  const updates = require('./update-manager');
  const remoteUpdates = require('./remote-engine-updates');
  const links = require('./service-links').getServiceLinks();
  const rows = () => db.prepare('SELECT * FROM remote_servers ORDER BY id').all();
  const row = id => {
    const found = db.prepare('SELECT * FROM remote_servers WHERE id = ?').get(id);
    if (!found) throw fault('REMOTE_NOT_FOUND', 404);
    return found;
  };
  const secret = config.sessionSecret;
  singleton = createRestartAll({
    load: () => {
      const stored = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
      try { return stored ? JSON.parse(stored.value) : null; } catch { return null; }
    },
    save: value => {
      if (!value) db.prepare('DELETE FROM system_state WHERE key = ?').run(STATE_KEY);
      else {
        db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify(value));
      }
    },
    self: {
      id: () => db.prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get()?.value || null,
      name: () => require('./engine-name').engineNameState(db).name,
      bootId: () => updates.bootId,
      status: () => updates.publicState(),
      check: () => updates.check({ force: true }),
      apply: () => updates.apply(),
      restart: () => updates.restartNow(),
    },
    engines: () => {
      const peers = new Map(links.peers().map(peer => [peer.remoteServerId, peer]));
      return rows().map(server => {
        const peer = peers.get(server.id);
        return {
          id: server.id, name: (peer && peer.name) || server.name || `#${server.id}`, linked: Boolean(peer), version: server.remote_version || null,
          ...(peer && !peer.online ? { online: false } : {}),
        };
      });
    },
    remote: {
      status: async id => {
        const server = row(id);
        const status = await remoteUpdates.getStatus(server, secret);
        remoteUpdates.syncServerVersion(db, server.id, status);
        return status;
      },
      check: id => remoteUpdates.check(row(id), secret),
      apply: id => remoteUpdates.apply(row(id), secret),
      restart: id => remoteUpdates.restart(row(id), secret),
    },
    quietMs: config.updateIdleQuietMs || DEFAULT_QUIET_MS,
    log: message => console.log(`[restart-all] ${message}`),
  });
  return singleton;
}

module.exports = { createRestartAll, getRestartAll, classify, targetOf, idleOf, STATE_KEY, TICK_MS, BACK_MS, CHECK_GAP_MS, DEFAULT_QUIET_MS };
