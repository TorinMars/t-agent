// Sessions that wait for the person ("Waiting badge" in docs/design/page-terminal-and-bottom-bar.md). The same state the task list draws as the waiting
// (orange) dot and the "Needs you" chip uses: a terminal at a question ('select' / 'accept') or finished and not seen yet ('done') in the pushed terminal
// activity (`state.terminalActivity` of h5.js: { sourceKey: { taskId: { terminalId: 'running' | 'select' | 'accept' | 'done' } } }). It is NOT the
// T-Attention count.
const WAITING = new Set(['select', 'accept', 'done']);
export const waitKey = entry => `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}`;

// The sessions that wait, other than the shown one (`shown`: { sourceKey, taskId, terminalId } or null), across all tasks and engines, in the order
// of the activity object.
export function waitingSessions(activity, shown = null) {
  const out = [];
  const own = shown ? waitKey({ sourceKey: shown.sourceKey, taskId: shown.taskId, terminalId: shown.terminalId }) : null;
  for (const sourceKey of Object.keys(activity || {})) {
    const tasks = activity[sourceKey] || {};
    for (const taskId of Object.keys(tasks)) {
      const terminals = tasks[taskId] || {};
      for (const terminalId of Object.keys(terminals)) {
        if (!WAITING.has(terminals[terminalId])) continue;
        const entry = { sourceKey, taskId, terminalId, kind: terminals[terminalId] === 'done' ? null : terminals[terminalId] };
        if (waitKey(entry) !== own) out.push(entry);
      }
    }
  }
  return out;
}
export const waitingCount = (activity, shown = null) => waitingSessions(activity, shown).length;

// When each waiting session was first seen waiting: `before` is the last map ({ key: ms }), the result keeps the times of sessions that still wait,
// stamps new ones with `now` and drops the rest. Returns `before` itself when nothing changed.
export function trackWaiting(before, activity, now) {
  const old = before || {};
  const next = {};
  for (const entry of waitingSessions(activity)) { const key = waitKey(entry); next[key] = old[key] === undefined ? now : old[key]; }
  const keys = Object.keys(next);
  return keys.length === Object.keys(old).length && keys.every(key => old[key] === next[key]) ? old : next;
}

// The session that has waited longest (the earliest stamp; ties and sessions without a stamp keep the activity order), or null.
export function nextWaiting(activity, shown, since = {}) {
  let best = null;
  let bestAt = Infinity;
  for (const entry of waitingSessions(activity, shown)) {
    const at = Number((since || {})[waitKey(entry)]);
    const rank = Number.isFinite(at) ? at : Infinity;
    if (!best || rank < bestAt) { best = entry; bestAt = rank; }
  }
  return best;
}

// The row "Next session that needs you · <session name>" of the Recent sessions list and the switcher: the session that has waited longest (not the shown
// one), as { key, ref, terminalId, name }, or null. `ref` is what h5.js `openRow` takes (`<source>|<task>`); `name` is the session's title from the recent
// list, else from `waitNames` (h5.js `nameWaiting` reads the titles of a task's sessions), '' when neither knows it (the caller says "Session").
export function nextWaitingRow({ terminalActivity, shownTarget, waitSince, recent, waitNames }) {
  const next = nextWaiting(terminalActivity, shownTarget, waitSince);
  if (!next) return null;
  const key = waitKey(next);
  const known = (Array.isArray(recent) ? recent : []).find(entry => waitKey(entry) === key);
  return { key, ref: `${next.sourceKey}|${next.taskId}`, terminalId: String(next.terminalId), name: (known && known.title) || (waitNames && waitNames[key]) || '' };
}
