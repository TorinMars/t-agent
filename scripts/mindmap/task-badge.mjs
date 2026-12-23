// The pure parts of "Topics linked to tasks" in the editor (docs/design/mind-maps.md): what the mark of a linked topic shows, its tooltip, the filter of
// the link dialog, and what a save sends. Nothing here touches the page or the task service: `resolved` is what `options.tasks.resolve(ref)` returned.

// The words of the T-Attention statuses (the same as `STATUS_LABELS` of scripts/h5-shell/attention-model.mjs).
export const STATUS_WORDS = { todo: 'To do', working: 'Working', waiting_user: 'Needs you', review: 'Review', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
// What each status looks like. `word`: shown beside the mark (only the states that need the eye). `tone`: the colour (TASK_COLORS in editor.js).
const LOOKS = {
  todo: { mark: 'dot', tone: 'grey' },
  working: { mark: 'dot', tone: 'working', word: true },
  waiting_user: { mark: 'dot', tone: 'notice', word: true },
  review: { mark: 'dot', tone: 'notice', word: true },
  done: { mark: 'check', tone: 'done' },
  failed: { mark: 'dot', tone: 'failed', word: true },
  cancelled: { mark: 'dash', tone: 'grey' },
};
const NEUTRAL = { mark: 'ring', tone: 'grey', word: null };

// `resolved`: { state, item } or null; `available`: false when the page cannot reach tasks now. Returns { key, mark, tone, word }.
export function badgeOf(resolved, available = true) {
  const state = available && resolved ? resolved.state : 'unknown';
  if (state === 'missing') return { key: 'missing', mark: 'warning', tone: 'missing', word: 'Task not found' };
  if (state !== 'ok') return { key: ['loading', 'offline', 'unsupported'].includes(state) ? state : 'unknown', ...NEUTRAL };
  const status = resolved.item && resolved.item.status;
  const look = Object.prototype.hasOwnProperty.call(LOOKS, status) ? LOOKS[status] : null;
  if (!look) return { key: 'unknown', ...NEUTRAL };
  return { key: status, mark: look.mark, tone: look.tone, word: look.word ? STATUS_WORDS[status] : null };
}

// The one short line that says where the task stands, in the language of the page (`t`).
export function statusText(resolved, t, available = true) {
  const badge = badgeOf(resolved, available);
  if (badge.key === 'missing') return t('Task not found');
  if (badge.key === 'loading') return t('Loading...');
  if (badge.key === 'offline') return t('Offline');
  if (badge.key === 'unsupported') return t('This engine is too old to show the task');
  if (badge.key === 'unknown') return t('Task status unknown');
  return t(STATUS_WORDS[badge.key]);
}

// The tooltip of a linked topic: the task's title, its status and custom status, the result, the schedule, and for an unreachable owner what the old
// copy said.
export function tooltipText(resolved, t, available = true) {
  const item = available && resolved && resolved.state !== 'missing' ? resolved.item : null;
  const lines = [];
  if (item && item.title) lines.push(String(item.title));
  const offline = item && resolved.state === 'offline';
  const word = item && STATUS_WORDS[item.status];
  const status = offline && word ? `${statusText(resolved, t, available)} \u00b7 ${t(word)}` : statusText(resolved, t, available);
  lines.push(item && item.customStatus ? `${status} \u00b7 ${item.customStatus}` : status);
  if (item && item.result) lines.push(String(item.result));
  if (item && item.scheduleText) lines.push(String(item.scheduleText));
  if (offline) lines.push(t('As of an older copy'));
  return lines.join('\n');
}

// The mark's accessible name: a reader hears the status with the topic.
export const accessibleName = (resolved, t, available = true) => `${t('Task')}: ${statusText(resolved, t, available)}`;

// The tasks of the link dialog that match what was typed: every word somewhere in the title or the custom status, any case. The order stays.
export function filterTasks(items, query) {
  const words = String(query || '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return (Array.isArray(items) ? items : []).filter(item => {
    if (!item || !item.ref) return false;
    const text = `${item.title || ''} ${item.customStatus || ''}`.toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}

export const TASK_TITLE_MAX = 300; // characters: the task service's limit (`LIMITS.title` in services/attention.js)
export const REASON_MAX = 200;
export const clipTaskTitle = text => Array.from(String(text || '').trim()).slice(0, TASK_TITLE_MAX).join('').trim();

// A save of this editor says it keeps the `task`, `session` and `sent` fields of topics, so the service does not have to guard them against an older page.
export const SAVE_FEATURES = ['task', 'session', 'done'];
export const saveBody = body => ({ ...body, features: [...SAVE_FEATURES] });
