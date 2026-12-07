// The prompt schedules bound to a session or a task, asked before the page deletes the session or deletes or archives the task ("Deleting a session" in
// docs/design/attention-prompt-schedules.md). Pure logic, no DOM and no requests (test/bound-schedules.test.js): h5.js asks `GET .../attention/bound`, and the
// one confirm dialog (Confirm.jsx, `ui.confirm`) shows what this module builds. A prompt schedule that cannot be asked about is told as such, never skipped.
export const BOUND_LIMIT_MS = 3000; // the longest the page waits for the answer before it says it could not check
export const PAUSE_REASON = 'Its session was deleted'; // the reason of the pause "Pause them and delete" makes (the timeline of the schedule shows it)

// The keys the engine of the schedule matches (`<instance>|<task>|<terminal>` and `<instance>|<task>`; the instance is the id of the engine the session is on).
export const sessionKey = (instance, taskId, terminalId) => `${instance || ''}|${taskId}|${terminalId}`;
export const taskKey = (instance, taskId) => `${instance || ''}|${taskId}`;
// The path of the question under an attention base (`/api/attention`, `/api/remote-servers/<id>/attention`): the sessions and the tasks to ask about.
export function boundPath(base, { sessions = [], tasks = [] } = {}) {
  const parts = [];
  if (sessions.length) parts.push(`sessions=${encodeURIComponent(sessions.join(','))}`);
  if (tasks.length) parts.push(`tasks=${encodeURIComponent(tasks.join(','))}`);
  return `${base}/bound${parts.length ? `?${parts.join('&')}` : ''}`;
}
// The answers of several engines as one list: [{ base, items }] -> [{ id, title, next_at, paused, schedule_text, base }], the same schedule (the main engine
// answers through the local route and through its own proxy) only once.
export function mergeBound(answers) {
  const seen = new Set();
  const out = [];
  for (const answer of answers || []) {
    for (const item of (answer && Array.isArray(answer.items) ? answer.items : [])) {
      if (!item || item.id == null) continue;
      const key = `${item.id}|${item.title}|${item.next_at || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: item.id, title: String(item.title || ''), next_at: item.next_at || null, paused: Boolean(item.paused), schedule_text: item.schedule_text || '', base: answer.base });
    }
  }
  return out;
}
const pad2 = n => String(n).padStart(2, '0');
// One line of the list: "<title> · <next run in this device's time>" ("MM-DD HH:mm"), or "<title> · paused" for a paused schedule (`say` translates the word).
export function boundLine(item, say = text => text) {
  const at = Date.parse(item.next_at || '');
  const when = item.paused ? say('Paused') : Number.isFinite(at) ? `${pad2(new Date(at).getMonth() + 1)}-${pad2(new Date(at).getDate())} ${pad2(new Date(at).getHours())}:${pad2(new Date(at).getMinutes())}` : '';
  return when ? `${item.title} · ${when}` : item.title;
}
const KINDS = {
  session: { title: 'Delete this session?', text: 'These scheduled tasks send prompts to this session. After it is deleted they continue the same conversation in a new session.', failed: 'Could not check the scheduled tasks bound to this session.', accept: 'Delete', extra: 'Pause them and delete' },
  'task-delete': { title: 'Delete this task?', text: 'These scheduled tasks send prompts to sessions of this task. After it is deleted they cannot be sent and each needs you at its next time.', failed: 'Could not check the scheduled tasks bound to this task.', accept: 'Delete', extra: 'Pause them and delete' },
  'task-archive': { title: 'Archive this task?', text: 'These scheduled tasks send prompts to sessions of this task. After it is archived they cannot be sent and each needs you at its next time.', failed: 'Could not check the scheduled tasks bound to this task.', accept: 'Archive', extra: 'Pause them and archive' },
};
// The question for the one confirm dialog: null when nothing is bound and the check worked (the delete goes on as before); with items the list, "Pause them and
// <delete>" and the error-coloured accept button; when the check failed (`failed`) one line and Cancel / the accept button. `say` translates, `lead` words
// (the session or task, as the other confirmations name it) come first. -> { title, body, confirmLabel, extraLabel, destructive } for `ui.confirm`, or null.
export function boundQuestion(kind, { items = [], failed = false, lead = [], say = text => text } = {}) {
  const spec = KINDS[kind];
  if (!spec) return null;
  if (!failed && !items.length) return null;
  const body = [...lead];
  if (failed) body.push(say(spec.failed));
  else {
    body.push(say(spec.text));
    for (const item of items) body.push({ raw: boundLine(item, say) });
  }
  return { title: say(spec.title), body, confirmLabel: say(spec.accept), extraLabel: failed ? '' : say(spec.extra), destructive: true };
}
// What "Pause them and delete" tells after the delete (the notice's text): the schedules stay paused when the delete is undone.
export const pausedNote = (count, say = text => text) => (count > 0 ? say('Session deleted. Its scheduled tasks stay paused; Undo does not resume them.') : say('Session deleted'));
