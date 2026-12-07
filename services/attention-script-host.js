// Scripts of the main engine's scheduled tasks that run on this engine ("A script on another engine" in docs/design/attention-schedule-runs.md).
// With the tasks on the main engine, a task's script still runs on the engine that holds the task it names (`then_action.instance`). The main
// asks this engine to start it (POST /v1/attention/script-runs) and then asks for its end (GET /v1/attention/script-runs/:id?wait=20, a long poll; the id is
// the run id or, for a run in a terminal, the terminal id). The run itself is the same as a local one: a background process when the main asks for it
// (`background: true`, capability attention:background-script; routes/terminal.js runBackgroundScript, answer { run_id }), else a new terminal of the task
// (runScript, answer { terminal_id }: an older main only knows that); this module only keeps each run's end until the main has read it.
//
// A start may carry `grant` (the schedule grant of the script, "Schedule grants" in docs/design/attention-schedule-runs.md): this engine makes it when it has none,
// runs the script with its token (TA_SCHEDULE_TOKEN) and answers `grant: { id, change, scopes }`; the end of the run carries the tcli refusals of the run.
//
// createScriptHost({ sessions: { runBackground, runScript, scriptTaskState, removeTerminal }, grants, now }) -> { start(body), status(id, waitMs), size() }.
// The runs live in memory: a restart of this engine ends its shells, and the main then hears 404 and ends the run as stopped.

const CAPABILITY = 'attention:remote-script';
// attention:background-script: `background: true` in POST /v1/attention/script-runs runs the script as a background process and answers { run_id } (no terminal);
// the main asks for it, and an engine without the capability ignores the field and answers { terminal_id }.
const BACKGROUND_CAPABILITY = 'attention:background-script';
const KEEP_MS = 6 * 60 * 60 * 1000; // an ended run is kept this long for the main to read
const MAX_RUNS = 200;
const MAX_WAIT_MS = 25_000;
const MAX_REMOVE = 20;
const TERMINAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_ID = /^\d{1,15}$/;

class ScriptHostError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.code = code; this.statusCode = statusCode; }
}

// The body of POST /script-runs, checked: { task_id, script (1..4000), timeout_min (1..720), title (≤ 80), remove: [{ task_id, terminal_id }] (≤ 20), background? }.
function cleanStart(body) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (!TASK_ID.test(String(given.task_id))) throw new ScriptHostError('VALIDATION_FAILED', 'A script needs the task it runs in');
  if (typeof given.script !== 'string' || !given.script.trim() || given.script.length > 4000) throw new ScriptHostError('VALIDATION_FAILED', 'A script is 1 to 4000 characters');
  const timeout = Number(given.timeout_min);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 720) throw new ScriptHostError('VALIDATION_FAILED', 'The time limit is 1 to 720 minutes');
  const title = typeof given.title === 'string' ? given.title.slice(0, 80) : 'Script';
  const remove = (Array.isArray(given.remove) ? given.remove : []).slice(0, MAX_REMOVE)
    .filter(entry => entry && TASK_ID.test(String(entry.task_id)) && TERMINAL_ID.test(String(entry.terminal_id)))
    .map(entry => ({ task_id: Number(entry.task_id), terminal_id: String(entry.terminal_id) }));
  // The grant of the script, when the main engine sent one (an older main sends none: the run has no grant of its own).
  let grant = null;
  if (given.grant !== undefined && given.grant !== null) {
    try { grant = require('./schedule-grants').cleanRequest(given.grant); } catch (error) { throw new ScriptHostError('VALIDATION_FAILED', error.message); }
  }
  return { task_id: Number(given.task_id), script: given.script, timeout_min: timeout, title, remove, grant, background: given.background === true };
}
// The refusals of a run as the main reads them: [{ at, code, scope, message }], at most 20, no more than the fields of a refusal.
const cleanRefusals = list => (Array.isArray(list) ? list : []).slice(0, 20).map(entry => ({
  at: String((entry && entry.at) || '').slice(0, 30), code: String((entry && entry.code) || '').slice(0, 40), scope: entry && entry.scope ? String(entry.scope).slice(0, 20) : null, message: String((entry && entry.message) || '').slice(0, 300),
}));

function createScriptHost({ sessions, grants = null, now = () => Date.now() } = {}) {
  const runs = new Map(); // run id or terminal id -> { ended: null | result, endedAt, waiters: Set }
  const prune = () => {
    const at = now();
    for (const [id, run] of runs) if (run.ended && at - run.endedAt > KEEP_MS) runs.delete(id);
    // Over the cap: the oldest ended runs go first (a running one is never dropped).
    for (const [id, run] of runs) { if (runs.size <= MAX_RUNS) break; if (run.ended) runs.delete(id); }
  };

  // Starts a run -> { run_id } (in the background) or { terminal_id } (in a terminal). The earlier terminals of the item (`remove`) go first, as for a local run.
  function start(body) {
    const order = cleanStart(body);
    const adapter = sessions && (typeof sessions === 'function' ? sessions() : sessions);
    const background = Boolean(adapter) && order.background && typeof adapter.runBackground === 'function';
    if (!adapter || (!background && typeof adapter.runScript !== 'function')) throw new ScriptHostError('SCRIPT_HOST_UNAVAILABLE', 'Scripts cannot run on this device', 503);
    const state = typeof adapter.scriptTaskState === 'function' ? adapter.scriptTaskState(order.task_id) : 'ok';
    if (state === 'archived') throw new ScriptHostError('SCRIPT_TASK_ARCHIVED', 'The task the script runs in is archived', 409);
    if (state !== 'ok') throw new ScriptHostError('SCRIPT_TASK_NOT_FOUND', 'The task the script runs in does not exist on this device', 404);
    for (const old of order.remove) { try { adapter.removeTerminal(old.task_id, old.terminal_id); } catch { /* gone already */ } }
    prune();
    const run = { ended: null, endedAt: 0, waiters: new Set() };
    let early = null; // an end that came before runScript returned (a shell that could not start)
    let runKey = null;
    const onEnd = result => {
      const ended = { outcome: result.outcome, exit: Number.isInteger(result.exit) ? result.exit : null, duration_ms: Number.isFinite(result.duration_ms) ? result.duration_ms : null, log: result.log || null };
      if (typeof result.signal === 'string' && result.signal) ended.signal = result.signal.slice(0, 20);
      const refusals = cleanRefusals(result.refusals);
      if (refusals.length) ended.refusals = refusals; // only a run that tcli refused has the field
      if (!runKey) { early = ended; return; }
      run.ended = ended;
      run.endedAt = now();
      for (const wake of run.waiters) wake();
      run.waiters.clear();
    };
    // The grant: made now when it is missing here (an old schedule, or one saved while this engine was away).
    let grant = null;
    const service = typeof grants === 'function' ? grants() : grants;
    if (order.grant && service) {
      try {
        const result = service.ensure(order.grant);
        grant = { id: result.grant.id, change: result.change, scopes: result.grant.scopes };
      } catch (error) { console.warn(`[attention] the grant of a script could not be made: ${error.message}`); }
    }
    let started;
    try {
      started = (background ? adapter.runBackground : adapter.runScript)(order.task_id, { title: order.title, script: order.script, timeoutMs: order.timeout_min * 60 * 1000, onEnd, ...(grant ? { grantId: grant.id } : {}) });
    } catch (error) {
      if (error && error.statusCode === 404) throw new ScriptHostError('SCRIPT_TASK_NOT_FOUND', 'The task the script runs in does not exist on this device', 404);
      if (error && error.statusCode === 409) throw new ScriptHostError('SCRIPT_TASK_ARCHIVED', 'The task the script runs in is archived', 409);
      throw error;
    }
    const key = started && (started.run_id || started.terminal_id);
    if (!key) throw new ScriptHostError('SCRIPT_NOT_STARTED', 'The script did not start', 500);
    runKey = String(key);
    runs.set(runKey, run);
    if (early) onEnd(early);
    return { ...(started.run_id ? { run_id: runKey } : { terminal_id: runKey }), ...(grant ? { grant } : {}) };
  }

  // The state of a run -> { state: 'running' } | { state: 'ended', outcome, exit, duration_ms, log } | null (not known here). Waits up to waitMs for its end.
  async function status(id, waitMs = 0) {
    const run = runs.get(String(id));
    if (!run) return null;
    if (!run.ended && waitMs > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(done, Math.min(MAX_WAIT_MS, waitMs));
        function done() { clearTimeout(timer); run.waiters.delete(done); resolve(); }
        run.waiters.add(done);
      });
    }
    return run.ended ? { state: 'ended', ...run.ended } : { state: 'running' };
  }

  return { start, status, size: () => runs.size };
}

let shared = null;
// The host of this server, over the terminals of routes/terminal.js (required on first use, so this file can be required early).
function getScriptHost() {
  if (!shared) {
    shared = createScriptHost({
      sessions: () => {
        const terminal = require('../routes/terminal');
        return { runBackground: terminal.runBackgroundScript, runScript: terminal.runScript, scriptTaskState: terminal.scriptTaskState, removeTerminal: terminal.removeScriptTerminal };
      },
      grants: () => require('./schedule-grants').getScheduleGrants(),
    });
  }
  return shared;
}

module.exports = { createScriptHost, getScriptHost, cleanStart, ScriptHostError, CAPABILITY, BACKGROUND_CAPABILITY, RUN_ID, KEEP_MS, MAX_WAIT_MS };
