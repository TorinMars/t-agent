// Prompts of the main engine's scheduled tasks that are delivered to a session of this engine ("Delivering a prompt" and "Another engine" in
// docs/design/attention-prompt-schedules.md). With the tasks on the main engine, a prompt still goes to the engine that holds the session
// (`then_action.instance`). The main asks this engine to deliver it (POST /v1/attention/prompt-runs) and then asks for the end with a long poll
// (GET /v1/attention/prompt-runs/:id?wait=20); the person can stop the wait (DELETE /v1/attention/prompt-runs/:id). The delivery itself is
// services/prompt-delivery.js (the same code as a local one); this module only keeps each run's state until the main has read it.
//
// createPromptHost({ delivery, now }) -> { start(body), status(id, waitMs), cancel(id), size() }.
// The runs live in memory: a restart of this engine ends them, and the main then hears 404 and ends the run as failed.
const CAPABILITY = 'attention:prompt-delivery';
const KEEP_MS = 6 * 60 * 60 * 1000; // an ended run is kept this long for the main to read
const MAX_RUNS = 200;
const PROMPT_TEXT_MAX = 21000; // a message sent from a mind map (20000 characters and its origin line; docs/design/mind-map-session-links.md)
const MAX_WAIT_MS = 25_000;
const TERMINAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_ID = /^\d{1,15}$/;
const RUN_ID = /^pr_[0-9a-f]{16}$/;

class PromptHostError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.code = code; this.statusCode = statusCode; }
}

// The body of POST /prompt-runs, checked: { task_id, terminal_id, text (1..21000), agent_session?: { agent, id }, busy_wait_min? (0..240), title? (<= 80),
// open?: false (`tcli session send --no-open`: a session that is not running is not opened, the run fails with 'not_open') }.
function cleanStart(body) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (!TASK_ID.test(String(given.task_id)) || typeof given.terminal_id !== 'string' || !TERMINAL_ID.test(given.terminal_id)) throw new PromptHostError('VALIDATION_FAILED', 'A prompt needs the session it is sent to');
  if (typeof given.text !== 'string' || !given.text.trim() || given.text.length > PROMPT_TEXT_MAX) throw new PromptHostError('VALIDATION_FAILED', `A prompt is 1 to ${PROMPT_TEXT_MAX} characters`);
  let wait = 30;
  if (given.busy_wait_min !== undefined && given.busy_wait_min !== null) {
    if (!Number.isInteger(given.busy_wait_min) || given.busy_wait_min < 0 || given.busy_wait_min > 240) throw new PromptHostError('VALIDATION_FAILED', 'The wait is 0 to 240 minutes');
    wait = given.busy_wait_min;
  }
  let agentSession = null;
  if (given.agent_session !== undefined && given.agent_session !== null) {
    const entry = given.agent_session;
    if (!entry || typeof entry !== 'object' || entry.agent !== 'claude' || typeof entry.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,80}$/.test(entry.id)) throw new PromptHostError('VALIDATION_FAILED', 'The conversation must be a Claude session');
    agentSession = { agent: 'claude', id: entry.id };
  }
  const title = typeof given.title === 'string' && given.title.trim() ? given.title.trim().slice(0, 40) : null;
  const order = { task_id: Number(given.task_id), terminal_id: given.terminal_id, text: given.text, agent_session: agentSession, busy_wait_min: wait, title };
  if (Number.isFinite(given.wait_until_ms)) order.wait_until_ms = given.wait_until_ms;
  if (given.open === false) order.open = false;
  if (given.rebound && typeof given.rebound === 'object' && typeof given.rebound.from === 'string' && TERMINAL_ID.test(given.rebound.from)) order.rebound = { from: given.rebound.from, resumed: given.rebound.resumed === true };
  return order;
}

function createPromptHost({ delivery, now = () => Date.now(), randomId = () => `pr_${require('node:crypto').randomBytes(8).toString('hex')}` } = {}) {
  const runs = new Map(); // run id -> { view, handle, endedAt, waiters: Set }
  const prune = () => {
    const at = now();
    for (const [id, run] of runs) if (run.endedAt && at - run.endedAt > KEEP_MS) runs.delete(id);
    for (const [id, run] of runs) { if (runs.size <= MAX_RUNS) break; if (run.endedAt) runs.delete(id); }
  };
  const wakeAll = run => { for (const wake of [...run.waiters]) wake(); run.waiters.clear(); };

  function start(body) {
    const order = cleanStart(body);
    const engine = typeof delivery === 'function' ? delivery() : delivery;
    if (!engine) throw new PromptHostError('PROMPT_HOST_UNAVAILABLE', 'Prompts cannot be delivered on this device', 503);
    prune();
    const id = randomId();
    const run = { view: { state: 'waiting', terminal_id: order.terminal_id, rebound: false, resumed: false, wait_until: null }, handle: null, endedAt: 0, waiters: new Set() };
    runs.set(id, run);
    const hooks = {
      onProgress: info => { run.view = { ...run.view, wait_until: info.wait_until || run.view.wait_until, terminal_id: info.terminal_id || run.view.terminal_id, ...(info.rebound_from ? { rebound: true, rebound_from: info.rebound_from, resumed: info.resumed === true } : {}) }; wakeAll(run); },
      onEnd: result => {
        run.view = {
          state: result.state === 'sent' ? 'sent' : 'failed', terminal_id: result.terminal_id, rebound: Boolean(result.rebound), rebound_from: result.rebound_from || null, resumed: Boolean(result.resumed),
          ...(result.started ? { started: true } : {}),
          agent_session: result.agent_session || null, wait_until: result.wait_until || run.view.wait_until,
          ...(result.state === 'sent' ? {} : { reason: result.reason || 'open_failed', ...(result.minutes ? { minutes: result.minutes } : {}), ...(result.message ? { message: String(result.message).slice(0, 200) } : {}) }),
        };
        run.endedAt = now();
        wakeAll(run);
      },
    };
    run.handle = engine.start(order, hooks);
    return { run_id: id };
  }

  // The state of a run -> { state: 'waiting' | 'sent' | 'failed', ... } or null (not known here). Waits up to waitMs for a change.
  async function status(id, waitMs = 0) {
    const run = runs.get(String(id));
    if (!run) return null;
    if (run.view.state === 'waiting' && waitMs > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(done, Math.min(MAX_WAIT_MS, waitMs));
        function done() { clearTimeout(timer); run.waiters.delete(done); resolve(); }
        run.waiters.add(done);
      });
    }
    return { ...run.view };
  }
  // The person stopped the wait: -> true when a wait was open.
  function cancel(id) {
    const run = runs.get(String(id));
    if (!run || run.view.state !== 'waiting' || !run.handle) return false;
    run.handle.cancel();
    return true;
  }

  return { start, status, cancel, size: () => runs.size };
}

let shared = null;
function getPromptHost() {
  if (!shared) shared = createPromptHost({ delivery: () => require('./prompt-delivery').getPromptDelivery() });
  return shared;
}

module.exports = { createPromptHost, getPromptHost, cleanStart, PromptHostError, CAPABILITY, RUN_ID, KEEP_MS, MAX_WAIT_MS };
