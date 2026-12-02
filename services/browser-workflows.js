'use strict';
// Browser workflows: a web recording turned into steps a session runs again. The store (system_state rows), the run records, the text a session is
// asked to run and the settings-sync adapters live here. See "Storage and sync" in docs/design/browser-workflows.md.
//
// Storage: system_state rows (no schema bump), as the site library does it: one row `browser_workflow_v1:<id>` per workflow, one row
// `browser_workflows_tombstones_v1` ({ id: { updated_at, updated_by } }) so a deletion travels, and one row `browser_workflow_runs_v1`
// ({ id: [run] }, the newest 10 per workflow, none older than 30 days). Each workflow has its own sync clock (updated_at, updated_by, version), so the
// sync merges per workflow although it exchanges the whole set. Secrets never reach storage: a saved workflow goes through the redaction of
// lib/browser-redact.js and the token test of lib/browser-site-secret.js, and a value that still looks like a secret is refused (WORKFLOW_HAS_SECRET).
const crypto = require('node:crypto');
const { redactDeep } = require('../lib/browser-redact');
const { residualSecretPath } = require('../lib/browser-site-secret');
const {
  LIMITS, WORKFLOW_ID, RUN_ID, VAR_NAME, WorkflowError, validateWorkflow, problemsError,
} = require('../lib/browser-workflow-schema');

const CAPABILITY = 'browser:workflows';
const ROW_PREFIX = 'browser_workflow_v1:';
const TOMBSTONES_KEY = 'browser_workflows_tombstones_v1';
const RUNS_KEY = 'browser_workflow_runs_v1';

const OUTCOMES = ['running', 'ok', 'failed', 'stopped', 'denied', 'needs_person'];
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// a beats b. Both { updated_at, updated_by }. Later time wins; a tie goes to the greater device name, as in settings-sync.
function newer(a, b) {
  const aAt = Number(a && a.updated_at) || 0;
  const bAt = Number(b && b.updated_at) || 0;
  if (aAt !== bAt) return aAt > bAt;
  return String((a && a.updated_by) || '') > String((b && b.updated_by) || '');
}

function randomId(prefix) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = prefix;
  for (const byte of crypto.randomBytes(10)) out += alphabet[byte % alphabet.length];
  return out;
}

// The first path where `after` differs from `before` (both plain JSON), or null. Used to name the field the redaction changed.
function firstChange(before, after, path = '') {
  if (before === after) return null;
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < before.length; i += 1) { const found = firstChange(before[i], after[i], `${path}[${i}]`); if (found) return found; }
    return null;
  }
  if (isObject(before) && isObject(after)) {
    for (const key of Object.keys(before)) { const found = firstChange(before[key], after[key], path ? `${path}.${key}` : key); if (found) return found; }
    return null;
  }
  return path || '(workflow)';
}

// The path of a value in `workflow` that is, or was changed into, a secret; null when the workflow holds none.
function secretPath(workflow) {
  return firstChange(workflow, redactDeep(workflow)) || residualSecretPath(workflow);
}

// POSIX single quotes: ' becomes '\''.
const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

// The line a session is asked to run (the Run dialog and `run_prompt` of the routes). Only the inputs whose value differs from the default are
// written; the name has its double quotes removed (and line breaks, so it stays one line).
function runPrompt(workflow, values = {}) {
  const name = String(workflow.name || '').replace(/"/g, '').replace(/\s+/g, ' ').trim();
  const given = isObject(values) ? values : {};
  const flags = [];
  for (const item of workflow.vars || []) {
    if (!Object.prototype.hasOwnProperty.call(given, item.name) || given[item.name] === null || given[item.name] === undefined) continue;
    const value = String(given[item.name]);
    if (item.default !== null && item.default !== undefined && value === item.default) continue;
    flags.push(` --var ${item.name}=${quote(value)}`);
  }
  return `Run the browser workflow "${name}": tcli browser workflow run ${workflow.id}${flags.join('')}. If a step fails, read what it printed, finish the steps left by hand only if you are sure what they mean, and tell me what changed on the page.`;
}

function createBrowserWorkflows({
  db = require('../db'),
  now = Date.now,
  // The name that stamps updated_by (this device's engine name).
  deviceName = () => { try { return require('./engine-identity').getEngineIdentity().name || 'this device'; } catch { return 'this device'; } },
  // The identity of this engine for the run records, { instance_id, name }.
  engineInfo = () => { try { const { getEngineIdentity } = require('./engine-identity'); const id = getEngineIdentity(); return { instance_id: id.instance_id || null, name: id.name || 'this device' }; } catch { return { instance_id: null, name: 'this device' }; } },
  // Called after a local change so settings-sync starts a round (importFromSync must not call it, or sync would loop).
  settingChanged = group => { try { require('./settings-sync-store').settingChanged(group); } catch { /* sync not loaded in a test */ } },
} = {}) {
  const rowKey = id => `${ROW_PREFIX}${id}`;
  const parse = row => { if (!row) return null; try { return JSON.parse(row.value); } catch { return null; } };

  function readRow(id) {
    const value = parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(rowKey(id)));
    return isObject(value) ? value : null;
  }
  const writeRow = (id, workflow) => { db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(rowKey(id), JSON.stringify(workflow)); };
  const deleteRow = id => { db.prepare('DELETE FROM system_state WHERE key = ?').run(rowKey(id)); };
  const allIds = () => db.prepare('SELECT key FROM system_state WHERE key LIKE ?').all(`${ROW_PREFIX}%`).map(row => row.key.slice(ROW_PREFIX.length));

  function readTombstones() {
    const value = parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(TOMBSTONES_KEY));
    return isObject(value) ? value : {};
  }
  function writeTombstones(map) {
    const entries = Object.entries(map).filter(([, meta]) => isObject(meta) && Number.isFinite(Number(meta.updated_at)));
    if (!entries.length) db.prepare('DELETE FROM system_state WHERE key = ?').run(TOMBSTONES_KEY);
    else db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(TOMBSTONES_KEY, JSON.stringify(Object.fromEntries(entries)));
  }

  function readRuns() {
    const value = parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(RUNS_KEY));
    return isObject(value) ? value : {};
  }
  // Keeps the newest 10 runs per workflow, none older than 30 days, none of a workflow that is gone (when `ids` is given).
  function pruneRuns(map, ids = null) {
    const cutoff = now() - LIMITS.runMaxAgeMs;
    const out = {};
    for (const [id, runs] of Object.entries(map)) {
      if (!Array.isArray(runs) || (ids && !ids.has(id))) continue;
      const kept = runs.filter(run => isObject(run) && Number(run.started_at) >= cutoff)
        .sort((a, b) => (Number(b.started_at) || 0) - (Number(a.started_at) || 0)).slice(0, LIMITS.runs);
      if (kept.length) out[id] = kept;
    }
    return out;
  }
  function writeRunsRaw(map) {
    if (!Object.keys(map).length) db.prepare('DELETE FROM system_state WHERE key = ?').run(RUNS_KEY);
    else db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(RUNS_KEY, JSON.stringify(map));
  }
  const writeRuns = map => writeRunsRaw(pruneRuns(map));

  // In memory on the engine that runs: the last report time and step of a run that is going, and the owner of a run (`<task id>|<terminal id>`).
  const live = new Map();
  const owners = new Map();

  function checkId(id) {
    if (typeof id !== 'string' || !WORKFLOW_ID.test(id)) throw new WorkflowError('BAD_WORKFLOW_ID');
    return id;
  }

  // ---- Runs, as they are answered ----
  function present(run) {
    const out = { ...run };
    if (run.outcome === 'running') {
      const seen = live.get(run.id);
      const last = Math.max(Number(run.started_at) || 0, seen ? seen.at : 0);
      if (now() - last > LIMITS.lostRunMs) {
        out.outcome = 'stopped';
        out.failed = { step: (Number(run.steps_done) || 0) + 1, code: 'WORKFLOW_RUN_LOST', message: 'The run did not report its end' };
      } else if (seen && seen.step) out.live = { step: seen.step };
    }
    return out;
  }

  // ---- Reads ----
  function get(id) {
    checkId(id);
    const workflow = readRow(id);
    if (!workflow) throw new WorkflowError('WORKFLOW_NOT_FOUND');
    return workflow;
  }

  function runs(id) {
    get(id);
    return (pruneRuns(readRuns())[id] || []).map(present);
  }

  function summaryOf(workflow) {
    const last = (pruneRuns(readRuns())[workflow.id] || [])[0];
    return {
      id: workflow.id,
      name: workflow.name,
      site: workflow.site,
      steps: Array.isArray(workflow.steps) ? workflow.steps.length : 0,
      vars: (workflow.vars || []).map(item => item.name),
      updated_at: workflow.updated_at || 0,
      updated_by: workflow.updated_by || null,
      last_run: last ? present(last) : null,
    };
  }

  function list({ site } = {}) {
    let host = null;
    if (typeof site === 'string' && site.trim()) {
      try { host = require('./browser-sites').normalizeHost(site); } catch { return []; }
    }
    return allIds().map(readRow).filter(item => item && (!host || item.site === host))
      .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0) || String(a.id).localeCompare(String(b.id)))
      .map(summaryOf);
  }

  // ---- Writes ----
  // The clock never goes backwards for an id: an edit in the same millisecond still wins over the stored one.
  function stampAt(id) {
    const previous = readRow(id);
    const tomb = readTombstones()[id];
    const floor = Math.max(previous ? Number(previous.updated_at) || 0 : 0, tomb ? Number(tomb.updated_at) || 0 : 0);
    return Math.max(now(), floor + 1);
  }

  // Validates, refuses a secret, and returns the clean document (the clock fields are the caller's).
  function check(input) {
    const { workflow, problems } = validateWorkflow(input);
    if (problems.length) throw problemsError(problems);
    const path = secretPath(workflow);
    if (path) throw new WorkflowError('WORKFLOW_HAS_SECRET', `"${path}" looks like a secret; a workflow never stores one`, { field: path });
    return workflow;
  }

  function store(workflow, previous, by) {
    const at = stampAt(workflow.id);
    const stored = { ...workflow, created_at: previous ? previous.created_at : at, updated_at: at, updated_by: by, version: (previous ? Number(previous.version) || 0 : 0) + 1 };
    if (Buffer.byteLength(JSON.stringify(stored), 'utf8') > LIMITS.bytes) throw new WorkflowError('WORKFLOW_TOO_LARGE');
    writeRow(stored.id, stored);
    const tombstones = readTombstones();
    if (tombstones[stored.id]) { delete tombstones[stored.id]; writeTombstones(tombstones); }
    settingChanged('browser-workflows');
    return stored;
  }

  // Saves a whole workflow. A new id when `input.id` is missing or unknown; created_at is kept and version raised on a replace.
  function save(input, { by = deviceName() } = {}) {
    // An id that is not of the right form is the same as a missing one.
    const given = isObject(input) && typeof input.id === 'string' && !WORKFLOW_ID.test(input.id) ? { ...input, id: undefined } : input;
    const clean = check(given);
    const previous = clean.id && WORKFLOW_ID.test(clean.id) ? readRow(clean.id) : null;
    if (!previous) {
      if (allIds().length >= LIMITS.workflows) throw new WorkflowError('WORKFLOW_LIMIT');
      let id;
      do { id = randomId('wf_'); } while (readRow(id) || readTombstones()[id]);
      clean.id = id;
    }
    // The clock fields of the input never count: the store sets them.
    for (const key of ['created_at', 'updated_at', 'updated_by', 'version']) delete clean[key];
    const workflow = store(clean, previous, by);
    return { workflow, created: !previous };
  }

  // Changes the name, the description and the defaults of the inputs; a default set to null is cleared (the input must then be given).
  function patch(id, changes = {}, { by = deviceName() } = {}) {
    const current = get(id);
    const next = { ...current };
    if (isObject(changes) === false) throw new WorkflowError('INVALID_WORKFLOW', 'The changes must be an object');
    if (changes.name !== undefined) next.name = changes.name;
    if (changes.description !== undefined) next.description = changes.description;
    if (changes.defaults !== undefined) {
      if (!isObject(changes.defaults)) throw new WorkflowError('INVALID_WORKFLOW', 'defaults must be an object', { problems: [{ field: 'defaults', problem: 'must be an object' }] });
      const names = new Set(current.vars.map(item => item.name));
      const unknown = Object.keys(changes.defaults).filter(name => !names.has(name));
      if (unknown.length) {
        const problems = unknown.map(name => ({ field: `defaults.${name}`, problem: 'is not an input of this workflow' }));
        throw problemsError(problems);
      }
      next.vars = current.vars.map(item => (Object.prototype.hasOwnProperty.call(changes.defaults, item.name) ? { ...item, default: changes.defaults[item.name] } : item));
    }
    const clean = check(next);
    for (const key of ['created_at', 'updated_at', 'updated_by', 'version']) delete clean[key];
    return store(clean, current, by);
  }

  // Deletes a workflow: removes the row and its runs, and records a tombstone so the deletion syncs.
  function remove(id, { by = deviceName() } = {}) {
    const current = get(id);
    const tombstones = readTombstones();
    const floor = Math.max(Number(current.updated_at) || 0, tombstones[id] ? Number(tombstones[id].updated_at) || 0 : 0);
    deleteRow(id);
    tombstones[id] = { updated_at: Math.max(now(), floor + 1), updated_by: by };
    writeTombstones(tombstones);
    const map = readRuns();
    if (map[id]) { delete map[id]; writeRuns(map); }
    settingChanged('browser-workflows');
    return { id, removed: true };
  }

  // ---- Run records ----
  const ownerOfRun = run => owners.get(run.id) || (run.session && typeof run.session.key === 'string' ? run.session.key.split('|').slice(-2).join('|') : null);
  const cutText = (value, max) => (typeof value === 'string' ? [...value].slice(0, max).join('') : '');

  function startRun(id, { session = null, engine = null, steps_total, from = 1, vars = [], owner = null } = {}) {
    const workflow = get(id);
    const total = Number.isInteger(steps_total) && steps_total >= 1 ? Math.min(steps_total, LIMITS.steps) : workflow.steps.length;
    const first = Number.isInteger(from) && from >= 1 && from <= total ? from : 1;
    const names = (Array.isArray(vars) ? vars : []).filter(name => typeof name === 'string' && VAR_NAME.test(name));
    const map = readRuns();
    let runId;
    do { runId = randomId('wr_'); } while ((map[id] || []).some(run => run.id === runId));
    const info = isObject(engine) ? engine : engineInfo();
    const run = {
      id: runId,
      workflow_id: id,
      workflow_version: workflow.version,
      engine: { instance_id: info.instance_id || null, name: cutText(info.name, 60) },
      session: isObject(session) ? {
        key: cutText(session.key, 200), name: cutText(session.name, 80), task_title: cutText(session.task_title, 120), agent: cutText(session.agent, 40),
      } : null,
      started_at: now(),
      finished_at: null,
      outcome: 'running',
      steps_total: total,
      steps_done: 0,
      from: first,
      failed: null,
      vars: [...new Set(names)],
    };
    map[id] = [run, ...(map[id] || [])];
    writeRuns(map);
    if (owner) owners.set(runId, String(owner));
    live.set(runId, { at: now(), step: 0 });
    settingChanged('browser-workflows');
    return present(run);
  }

  // `change` is { step } (kept in memory only) or { outcome, steps_done, failed? } (stored). Only the owner (`<task id>|<terminal id>`) may change a run.
  function updateRun(runId, change = {}, { owner = null } = {}) {
    const notFound = () => new WorkflowError('WORKFLOW_RUN_NOT_FOUND');
    if (typeof runId !== 'string' || !RUN_ID.test(runId) || !isObject(change)) throw notFound();
    const map = readRuns();
    const id = Object.keys(map).find(key => Array.isArray(map[key]) && map[key].some(run => run.id === runId));
    if (!id) throw notFound();
    const run = map[id].find(item => item.id === runId);
    const own = ownerOfRun(run);
    if (!own || !owner || own !== String(owner)) throw notFound();
    if (run.outcome !== 'running') return present(run);
    if (change.outcome === undefined) {
      const step = change.step;
      if (!Number.isInteger(step) || step < 1 || step > run.steps_total) throw new WorkflowError('VALIDATION_FAILED', 'step must be a whole number between 1 and the number of steps');
      live.set(runId, { at: now(), step });
      return present(run);
    }
    if (!OUTCOMES.includes(change.outcome) || change.outcome === 'running') throw new WorkflowError('VALIDATION_FAILED', `outcome must be one of ${OUTCOMES.slice(1).join(', ')}`);
    const done = Number.isInteger(change.steps_done) ? Math.min(Math.max(change.steps_done, 0), run.steps_total) : run.steps_done;
    let failed = null;
    if (change.failed !== undefined && change.failed !== null) {
      if (!isObject(change.failed)) throw new WorkflowError('VALIDATION_FAILED', 'failed must be an object');
      const message = redactDeep(cutText(change.failed.message, LIMITS.default));
      failed = {
        step: Number.isInteger(change.failed.step) && change.failed.step >= 1 ? Math.min(change.failed.step, run.steps_total) : done + 1,
        code: cutText(change.failed.code, 60),
        message: cutText(message, 200),
      };
    }
    Object.assign(run, { outcome: change.outcome, steps_done: done, finished_at: now(), failed });
    writeRuns(map);
    live.delete(runId);
    owners.delete(runId);
    settingChanged('browser-workflows');
    return present(run);
  }

  // ---- Settings sync (registry entry 'browser-workflows', scope 'shared') ----
  // The whole shared set: every workflow, the tombstones and the run records. Merged per workflow on import, so two devices that each edit a
  // different workflow keep both. Old tombstones are pruned so the set does not grow without bound.
  function exportForSync() {
    const workflows = {};
    for (const id of allIds()) {
      const item = readRow(id);
      if (item) workflows[id] = item;
    }
    const tombstones = {};
    const cutoff = now() - LIMITS.tombstoneMaxAgeMs;
    let pruned = false;
    for (const [id, meta] of Object.entries(readTombstones())) {
      const at = Number(meta && meta.updated_at) || 0;
      if (workflows[id] || at < cutoff) { pruned = true; continue; }
      tombstones[id] = { updated_at: at, updated_by: meta.updated_by || null };
    }
    if (pruned) writeTombstones(tombstones);
    const runMap = pruneRuns(readRuns(), new Set(Object.keys(workflows)));
    if (!Object.keys(workflows).length && !Object.keys(tombstones).length && !Object.keys(runMap).length) return null;
    return { workflows, tombstones, runs: runMap };
  }

  // A run record from a peer, cleaned; null when it is not a run.
  function cleanRun(value, id) {
    if (!isObject(value) || typeof value.id !== 'string' || !RUN_ID.test(value.id) || value.workflow_id !== id) return null;
    if (!OUTCOMES.includes(value.outcome)) return null;
    const count = (number, max) => (Number.isInteger(number) && number >= 0 ? Math.min(number, max) : 0);
    const info = isObject(value.engine) ? value.engine : {};
    const session = isObject(value.session) ? value.session : null;
    let failed = null;
    if (isObject(value.failed)) failed = { step: count(value.failed.step, LIMITS.steps), code: cutText(value.failed.code, 60), message: cutText(redactDeep(cutText(value.failed.message, 200)), 200) };
    return {
      id: value.id,
      workflow_id: id,
      workflow_version: count(value.workflow_version, 1000000000),
      engine: { instance_id: typeof info.instance_id === 'string' ? cutText(info.instance_id, 80) : null, name: cutText(info.name, 60) },
      session: session ? { key: cutText(session.key, 200), name: cutText(session.name, 80), task_title: cutText(session.task_title, 120), agent: cutText(session.agent, 40) } : null,
      started_at: Number(value.started_at) || 0,
      finished_at: Number.isFinite(Number(value.finished_at)) && value.finished_at !== null ? Number(value.finished_at) : null,
      outcome: value.outcome,
      steps_total: count(value.steps_total, LIMITS.steps),
      steps_done: count(value.steps_done, LIMITS.steps),
      from: Math.max(1, count(value.from, LIMITS.steps)),
      failed,
      vars: Array.isArray(value.vars) ? value.vars.filter(name => typeof name === 'string' && VAR_NAME.test(name)).slice(0, LIMITS.vars) : [],
    };
  }

  // Applies a peer's set: per id, the newest of (local workflow, local tombstone, incoming workflow, incoming tombstone) wins; runs are the union.
  // Never calls settingChanged (the sync forwards applied values itself). Returns true when anything changed. A null or a value of another shape
  // changes nothing.
  function importFromSync(value) {
    if (!isObject(value)) return false;
    const incomingWorkflows = isObject(value.workflows) ? value.workflows : {};
    const incomingTombs = isObject(value.tombstones) ? value.tombstones : {};
    const incomingRuns = isObject(value.runs) ? value.runs : {};
    const tombstones = readTombstones();
    let changed = false;

    const localVersion = id => {
      const item = readRow(id);
      if (item) return { meta: item };
      if (tombstones[id]) return { meta: tombstones[id] };
      return { meta: { updated_at: 0, updated_by: '' } };
    };

    for (const [id, incoming] of Object.entries(incomingWorkflows)) {
      if (!WORKFLOW_ID.test(id) || !isObject(incoming)) continue;
      const { workflow, problems } = validateWorkflow({ ...incoming, id });
      if (problems.length || secretPath(workflow)) continue; // a peer that sent something invalid or secret-looking is not trusted: dropped
      const meta = { updated_at: Number(incoming.updated_at) || 0, updated_by: typeof incoming.updated_by === 'string' ? incoming.updated_by : '' };
      if (!newer(meta, localVersion(id).meta)) continue;
      writeRow(id, {
        ...workflow, id, created_at: Number(incoming.created_at) || meta.updated_at, updated_at: meta.updated_at, updated_by: meta.updated_by,
        version: Number.isInteger(incoming.version) && incoming.version >= 1 ? incoming.version : 1,
      });
      if (tombstones[id]) delete tombstones[id];
      changed = true;
    }
    for (const [id, meta] of Object.entries(incomingTombs)) {
      if (!WORKFLOW_ID.test(id) || !isObject(meta)) continue;
      const stamp = { updated_at: Number(meta.updated_at) || 0, updated_by: typeof meta.updated_by === 'string' ? meta.updated_by : null };
      if (!newer(stamp, localVersion(id).meta)) continue;
      deleteRow(id);
      tombstones[id] = stamp;
      changed = true;
    }
    if (changed) writeTombstones(tombstones);

    // Runs: the union per run id; a record with finished_at replaces one without. Then the newest 10, the age limit, and none of a deleted workflow.
    const before = readRuns();
    const merged = {};
    for (const [id, items] of Object.entries(before)) if (Array.isArray(items)) merged[id] = [...items];
    for (const [id, items] of Object.entries(incomingRuns)) {
      if (!WORKFLOW_ID.test(id) || !Array.isArray(items)) continue;
      const mine = merged[id] || (merged[id] = []);
      for (const raw of items.slice(0, 50)) {
        const run = cleanRun(raw, id);
        if (!run) continue;
        const at = mine.findIndex(item => item.id === run.id);
        if (at === -1) mine.push(run);
        else if (mine[at].finished_at === null && run.finished_at !== null) mine[at] = run;
        else if (mine[at].finished_at !== null && run.finished_at !== null && run.finished_at > mine[at].finished_at) mine[at] = run;
      }
    }
    const live_ids = new Set(allIds());
    const after = pruneRuns(merged, live_ids);
    const kept = JSON.stringify(pruneRuns(before, live_ids));
    if (JSON.stringify(after) !== kept) changed = true;
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      writeRunsRaw(after);
    }
    return changed;
  }

  return {
    list, get, save, patch, remove, runs, startRun, updateRun, exportForSync, importFromSync, runPrompt, summaryOf,
  };
}

let shared = null;
function getBrowserWorkflows() {
  if (!shared) shared = createBrowserWorkflows();
  return shared;
}

// A service bound to a given db (for settings-sync, which passes its own db, and for tests). Cached per db.
const byDb = new WeakMap();
function workflowsFor(db) {
  if (!db) return getBrowserWorkflows();
  let service = byDb.get(db);
  if (!service) { service = createBrowserWorkflows({ db }); byDb.set(db, service); }
  return service;
}

// The settings-sync registry adapters (group "browser-workflows"): `module().exportForSync(deps, owner)` and `importFromSync(deps, owner, value)`.
// The value is the whole shared set, merged per workflow on import: a null from a peer that never had the feature is a no-op, never a wipe.
const exportForSync = deps => workflowsFor(deps && deps.db).exportForSync();
const importFromSync = (deps, owner, value) => workflowsFor(deps && deps.db).importFromSync(value);

module.exports = {
  CAPABILITY, createBrowserWorkflows, getBrowserWorkflows, workflowsFor, exportForSync, importFromSync, runPrompt, ROW_PREFIX, TOMBSTONES_KEY, RUNS_KEY,
};
