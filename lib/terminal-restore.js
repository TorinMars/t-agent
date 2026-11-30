// Bringing the terminals back after a service restart ("Sessions after a service restart" in docs/design/terminals.md). Pure parts, so the rules can be
// tested with an injected clock and timer; routes/terminal.js holds the list of remembered terminals and starts the shells.

const nodeTimers = require('node:timers');

const MAX_RESTORED = 12;                      // sessions started by one restart; the rest wait for a page to open them
const START_INTERVAL_MS = 1500;               // one start every 1.5 s, so a restart never floods the machine
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;   // nothing that was last used longer ago than this is restored
const SETTLE_MS = 20000;                      // the output of a restored shell's first seconds (an agent drawing its screen) is not "work" for the activity tracker

// entries: [{ key, task, id, lastUsed }]; check(task, id) answers null when the terminal may be restored, else a short reason.
// Answers { restore: entries newest first (at most `limit`), skipped: { reason: count }, forget: keys that can never be restored (too old, or the
// terminal is gone), waiting: how many are left over the limit }.
function planRestore(entries, { now, check, limit = MAX_RESTORED, maxAge = MAX_AGE_MS }) {
  const restore = [];
  const skipped = {};
  const forget = [];
  let waiting = 0;
  const count = reason => { skipped[reason] = (skipped[reason] || 0) + 1; };
  for (const entry of [...entries].sort((a, b) => b.lastUsed - a.lastUsed)) {
    if (!(now - entry.lastUsed <= maxAge)) { count('older than 7 days'); forget.push(entry.key); continue; }
    const reason = check(entry.task, entry.id);
    if (reason) { count(reason); forget.push(entry.key); continue; }
    if (restore.length >= limit) { waiting += 1; continue; }
    restore.push(entry);
  }
  return { restore, skipped, forget, waiting };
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

module.exports = { MAX_RESTORED, START_INTERVAL_MS, MAX_AGE_MS, SETTLE_MS, planRestore, runRestore };
