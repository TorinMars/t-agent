// Bringing the terminals back after a service restart ("Sessions after a service restart" in docs/design/terminals.md). Pure parts, so the rules can be
// tested with an injected clock and timer; routes/terminal.js holds the list of remembered terminals and starts the shells.

const nodeTimers = require('node:timers');

const MAX_RESTORED = 12;                      // sessions started by one restart; the rest wait for a page to open them
const START_INTERVAL_MS = 1500;               // one start every 1.5 s, so a restart never floods the machine
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;   // nothing that was last used longer ago than this is restored
const SETTLE_MS = 20000;                      // the output of a restored shell's first seconds (an agent drawing its screen) is not "work" for the activity tracker

// Continuing an interrupted turn ("Continuing an interrupted turn" in docs/design/terminals.md).
const CONTINUE_TEXT = 'The service restarted and your last turn was cut off. Check what was already done and continue from where you stopped.';
const CONTINUE_MAX_AGE_MS = 30 * 60 * 1000;   // a turn cut off longer ago than this before the restore is not continued (a crash found long after)
const CONTINUE_INTERVAL_MS = 3000;            // at most one continue every 3 s, so the agents do not all start working at once
const CONTINUE_QUIET_MS = 2000;               // the resumed agent must have drawn nothing for this long before the prompt is typed
const CONTINUE_MIN_AGE_MS = 5000;             // and its shell must be at least this old
const CONTINUE_WAIT_MIN = 3;                  // minutes the agent has to become ready; then the terminal is "not continued"
const TURN_KEY_PATTERN = /^\d+:[a-zA-Z0-9_-]{1,64}$/;
const TURN_STATES = ['running', 'waiting'];

// entries: [{ key, task, id, lastUsed }]; check(task, id) answers null when the terminal may be restored, else a short reason.
// Answers { restore: entries newest first (at most `limit`), skipped: { reason: count }, forget: keys that can never be restored (too old, or the
// terminal is gone), waiting: how many are left over the limit, over: those entries }.
function planRestore(entries, { now, check, limit = MAX_RESTORED, maxAge = MAX_AGE_MS }) {
  const restore = [];
  const skipped = {};
  const forget = [];
  const over = [];
  let waiting = 0;
  const count = reason => { skipped[reason] = (skipped[reason] || 0) + 1; };
  for (const entry of [...entries].sort((a, b) => b.lastUsed - a.lastUsed)) {
    if (!(now - entry.lastUsed <= maxAge)) { count('older than 7 days'); forget.push(entry.key); continue; }
    const reason = check(entry.task, entry.id);
    if (reason) { count(reason); forget.push(entry.key); continue; }
    if (restore.length >= limit) { waiting += 1; over.push(entry); continue; }
    restore.push(entry);
  }
  return { restore, skipped, forget, waiting, over };
}

// Starts the planned terminals one by one: the first at once (on the next turn of the event loop), then one every `intervalMs`. `start(entry)` answers
// 'started' | 'running' (a page opened it first) or throws / answers an error text. Answers { cancel, done: Promise<{ started, failed }> }.
function runRestore(entries, start, { intervalMs = START_INTERVAL_MS, setTimer = nodeTimers.setTimeout, clearTimer = nodeTimers.clearTimeout, log = () => {} } = {}) {
  const result = { started: 0, running: 0, failed: 0 };
  let timer = null;
  let cancelled = false;
  let settle;
  const done = new Promise(resolve => { settle = resolve; });
  const step = index => {
    timer = null;
    if (cancelled) return settle(result);
    if (index >= entries.length) return settle(result);
    const entry = entries[index];
    try {
      const answer = start(entry);
      if (answer === 'started') result.started += 1;
      else if (answer === 'running') result.running += 1;
      else { result.failed += 1; log(`[terminal] restore of ${entry.key} skipped: ${String(answer).slice(0, 200)}`); }
    } catch (error) {
      result.failed += 1;
      log(`[terminal] restore of ${entry.key} failed: ${String(error && error.message).slice(0, 200)}`);
    }
    if (index + 1 >= entries.length) return settle(result);
    timer = setTimer(() => step(index + 1), intervalMs);
    if (timer && timer.unref) timer.unref();
    return undefined;
  };
  if (!entries.length) settle(result);
  else { timer = setTimer(() => step(0), 0); if (timer && timer.unref) timer.unref(); }
  return { cancel() { cancelled = true; if (timer) clearTimer(timer); settle(result); }, done };
}

// What is remembered per terminal about its agent's turn, system_state `live_turns_v1`: { "<task>:<terminal>": { state, at, continued? } }. `state` is
// 'running' (the agent was in the middle of a turn) or 'waiting' (it waited for an answer or an approval), `at` the last time it was seen so (ms), `continued`
// the time the continue prompt was typed (kept until the next change of the agent's state, so a second restart right after never types it again). A
// terminal with nothing to remember has no entry. Unreadable parts are dropped; an engine that does not know the key never reads it.
function readTurns(raw) {
  const map = new Map();
  let value = raw;
  if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { value = null; } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return map;
  for (const [key, entry] of Object.entries(value)) {
    if (!TURN_KEY_PATTERN.test(key) || !entry || typeof entry !== 'object') continue;
    const state = TURN_STATES.includes(entry.state) ? entry.state : null;
    const at = Number.isFinite(entry.at) ? entry.at : 0;
    const continued = Number.isFinite(entry.continued) ? entry.continued : 0;
    if (!state && !continued) continue;
    map.set(key, { state, at, ...(continued ? { continued } : {}), ...(state && entry.subagents === true ? { subagents: true } : {}) });
  }
  return map;
}
function writeTurns(map) {
  const out = {};
  for (const [key, entry] of map) out[key] = { ...(entry.state ? { state: entry.state } : {}), at: entry.at, ...(entry.continued ? { continued: entry.continued } : {}), ...(entry.subagents ? { subagents: true } : {}) };
  return out;
}

// Whether text a page sent to a terminal is typing (a key, a paste), not the page's own reply to the program (a focus report, a cursor position, a device
// attribute answer: escape sequences only).
const isTyped = text => String(text).replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '').replace(/\x1bP[^\x1b]*(?:\x1b\\)?/g, '').length > 0;

// Whether the terminal's recent output says Claude Code refused to resume (the conversation runs as a background session): the shell prompt is showing, so
// nothing may be typed there.
const resumeRefused = text => /That session is running in the background/.test(String(text));

// What the activity tracker's state means for the remembered turn: 'running' | 'waiting' | null. `state`: the tracker's state, `awaiting`: it waits for an
// answer (awaitingAnswer()), `agent`: only a Claude terminal has a turn that can be continued.
function turnStateOf({ agent, state, awaiting }) {
  if (agent !== 'claude') return null;
  if (state === 'running') return 'running';
  if (state === 'done' && awaiting) return 'waiting';
  return null;
}

// What a restart does with one remembered terminal. entry: from readTurns. Answers { outcome, reason } where outcome is null (nothing was interrupted),
// 'continue' (type the prompt), 'waiting' (it waited for the person: the question is gone, the person answers), 'not_continued' (a turn was cut off but is not
// continued: `reason`) or 'off' (the switch is off). A turn that was not running (finished, a plain shell) never gets here: it has no entry.
function decideContinue(entry, { now, enabled, resumable, maxAge = CONTINUE_MAX_AGE_MS }) {
  if (!entry || !entry.state) return { outcome: null };
  if (entry.continued && entry.continued >= entry.at) return { outcome: null }; // the continue of this interruption was typed already (an earlier restart)
  if (!enabled) return { outcome: 'off' };
  if (entry.state === 'waiting') return { outcome: 'waiting' };
  if (!(now - entry.at <= maxAge)) return { outcome: 'not_continued', reason: 'cut off too long ago' };
  if (!resumable) return { outcome: 'not_continued', reason: 'the conversation cannot be resumed' };
  return { outcome: 'continue' };
}

// When the next continue may be typed: not before `readyAt` and not sooner than `intervalMs` after the previous one (`last`, 0 for none).
const nextContinueAt = ({ last = 0, readyAt = 0, intervalMs = CONTINUE_INTERVAL_MS }) => Math.max(last ? last + intervalMs : 0, readyAt);

// Whether the resumed agent may be typed to now: its shell is old enough and has drawn nothing for CONTINUE_QUIET_MS.
const continueReady = ({ now, startedAt, lastOutputAt, minAgeMs = CONTINUE_MIN_AGE_MS, quietMs = CONTINUE_QUIET_MS }) => now - startedAt >= minAgeMs && now - (lastOutputAt || 0) >= quietMs;

// The sessions nobody handled yet, system_state `restart_unsettled_v1`: { "<task>:<terminal>": { outcome, reason?, kind, at, subagents?, boot, since } }.
// The next restart adds them to its own list ("Sessions of an earlier restart" in docs/design/terminals.md). `since`: when the restart that cut the session
// off ran; an entry older than UNSETTLED_MAX_AGE_MS is dropped. A continue that was still waiting to be typed counts as not continued.
const UNSETTLED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const OUTCOMES = ['pending', 'continued', 'waiting', 'not_continued', 'off'];
function readUnsettled(raw, now = Date.now()) {
  let value = raw;
  if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { value = null; } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).filter(([key, entry]) => TURN_KEY_PATTERN.test(key) && entry && typeof entry === 'object' && OUTCOMES.includes(entry.outcome)
    && Number.isFinite(entry.since) && now - entry.since < UNSETTLED_MAX_AGE_MS).map(([key, entry]) => ({
    key,
    outcome: entry.outcome === 'pending' ? 'not_continued' : entry.outcome,
    reason: entry.outcome === 'pending' ? 'the service stopped' : typeof entry.reason === 'string' ? entry.reason : null,
    kind: entry.kind === 'chat' ? 'chat' : 'terminal', at: Number.isFinite(entry.at) ? entry.at : 0, subagents: entry.subagents === true,
    boot: typeof entry.boot === 'string' ? entry.boot : '', since: entry.since,
  }));
}
const writeUnsettled = rows => Object.fromEntries(rows.map(row => [row.key, {
  outcome: row.outcome, ...(row.reason ? { reason: row.reason } : {}), kind: row.kind, at: row.at, ...(row.subagents ? { subagents: true } : {}), boot: row.boot, since: row.since,
}]));

// What one restart found, for the person ("Telling the person" in docs/design/terminals.md): one entry per interrupted terminal with its outcome
// 'pending' (a continue waits to be typed) | 'continued' | 'waiting' | 'not_continued' | 'off'. `markers` are the sessions that still carry "Interrupted by a
// restart": until the person opens them or their next turn starts (`clear`). `view()` is null with no interrupted session.
// `carried`: the entries of earlier restarts (readUnsettled); `onChange` is called after an entry was added, changed or settled.
function createRestartReport({ bootId, now = Date.now(), enabled = true, carried = [], onChange = () => {} } = {}) {
  const entries = new Map(); // key -> { task, terminal, outcome, reason, kind, at, subagents, boot, since, earlier? }
  const marked = new Set();
  let finished = false;
  const split = key => { const cut = key.indexOf(':'); return { task: key.slice(0, cut), terminal: key.slice(cut + 1) }; };
  for (const { key, ...entry } of carried) { entries.set(key, { ...split(key), ...entry, earlier: true }); marked.add(key); }
  return {
    enabled,
    // `about`: what the list of interrupted sessions shows besides the outcome: kind 'terminal' | 'chat', `at` the time it was last seen running,
    // `subagents` that its main turn was over while sub-agents or background work still ran.
    add(key, outcome, reason = null, { kind = 'terminal', at = 0, subagents = false } = {}) {
      entries.set(key, { ...split(key), outcome, reason, kind, at, subagents, boot: bootId, since: now }); // a new interruption replaces an earlier one
      marked.add(key);
      onChange();
    },
    set(key, outcome, reason = null) { const entry = entries.get(key); if (entry) { entry.outcome = outcome; entry.reason = reason; onChange(); } },
    outcome: key => (entries.has(key) ? entries.get(key).outcome : null),
    finish() { finished = true; },
    // `turn`: cleared because a turn started. A continued session whose sub-agents were stopped stays until the person opens it: the continue's own turn
    // does not bring them back.
    // `quiet`: not stored yet (the caller stores it later, when the service is surely not stopping).
    clear(key, { turn = false, quiet = false } = {}) {
      const entry = entries.get(key);
      if (turn && entry && entry.subagents && ['pending', 'continued'].includes(entry.outcome)) return false;
      const removed = marked.delete(key);
      if (removed && !quiet) onChange();
      return removed;
    },
    // Settles what is older than a day.
    expire(time = Date.now()) {
      let removed = false;
      for (const key of marked) if (time - entries.get(key).since >= UNSETTLED_MAX_AGE_MS) { marked.delete(key); removed = true; }
      if (removed) onChange();
    },
    // What the next restart takes over: the entries that are not settled and still need someone. A session that went on by itself needs nobody,
    // unless its sub-agents were stopped.
    stored: () => [...marked].map(key => ({ key, ...entries.get(key) })).filter(entry => entry.outcome !== 'continued' || entry.subagents),
    marked: key => marked.has(key),
    // One row per interrupted terminal, the settled ones too: [{ key, task, terminal, kind, outcome, reason, at, subagents, settled }].
    rows: () => [...entries].map(([key, entry]) => ({ key, ...entry, settled: !marked.has(key) })),
    // { [task]: { [terminal]: outcome } } of the sessions that still carry the marker, for the tasks asked (null: all).
    markers(taskIds = null) {
      const wanted = taskIds ? new Set([...taskIds].map(String)) : null;
      const out = {};
      for (const key of marked) {
        const entry = entries.get(key);
        if (!entry || (wanted && !wanted.has(entry.task))) continue;
        (out[entry.task] ||= {})[entry.terminal] = entry.outcome;
      }
      return out;
    },
    // done: nothing is waiting to be typed any more (the notice can be shown).
    view() {
      if (!entries.size) return null;
      const all = [...entries.values()];
      const count = outcome => all.filter(entry => entry.outcome === outcome).length;
      const pending = count('pending');
      return {
        boot_id: bootId, at: now, enabled, done: finished && pending === 0, interrupted: all.length,
        continued: count('continued'), waiting: count('waiting') + count('not_continued'),
      };
    },
  };
}

// The outcomes that need the person: the session does not go on until they look.
const NEEDS_PERSON = ['waiting', 'not_continued', 'off'];

module.exports = {
  NEEDS_PERSON, UNSETTLED_MAX_AGE_MS, readUnsettled, writeUnsettled,
  MAX_RESTORED, START_INTERVAL_MS, MAX_AGE_MS, SETTLE_MS, planRestore, runRestore,
  CONTINUE_TEXT, CONTINUE_MAX_AGE_MS, CONTINUE_INTERVAL_MS, CONTINUE_QUIET_MS, CONTINUE_MIN_AGE_MS, CONTINUE_WAIT_MIN,
  isTyped, resumeRefused, readTurns, writeTurns, turnStateOf, decideContinue, nextContinueAt, continueReady, createRestartReport,
};
