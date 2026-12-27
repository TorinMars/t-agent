// The pure rules of the assignees of T-Attention ("The page" in docs/design/attention-assignees.md): which tasks are an assignee's, the state and badge of
// its tile, the tasks a command can be filed under, what the capsule says after sending and the default short label. No DOM and no requests
// (test/attention-assignees-model.test.js); attention-assignees-feed.mjs asks the server, AttentionAssignees.jsx draws.
import { CLOSED_STATUSES, contextOf, engineOf, needsCount } from './attention-model.mjs';

export const DEFAULT_LIMITS = Object.freeze({ assignees: 12, name: 24, short: 4, tags: 8, tag: 12, text: 4000 });
export const OPEN_TASKS_MAX = 20;

// The short label of a name that has none: three letters in upper case for a name that starts with an ASCII letter or digit, else its first two characters.
export function defaultShort(name) {
  const text = String(name || '').trim();
  if (!text) return '';
  return /^[A-Za-z0-9]/.test(text) ? [...text].slice(0, 3).join('').toUpperCase().trim() : [...text].slice(0, 2).join('');
}

// The instance id of the engine a task list key names: this machine's own list is `localOwner` (the main engine's while the tasks live there), else the
// source's own instance id.
export function instanceLookup(sources, localOwner = null) {
  const list = Array.isArray(sources) ? sources : [];
  return engine => {
    if (String(engine).startsWith('copy:')) return String(engine).slice(5);
    if (engine === 'local' && localOwner) return localOwner;
    const source = list.find(entry => entry && entry.key === engine);
    return (source && source.instanceId) || null;
  };
}

// The session a task names, as a reference every device reads the same way ({ instance, task, terminal }), or null. A task that moved to another engine
// names its new place; one without `tagent.instance` is a session of the engine that holds it.
export function sessionRefOfItem(item, instanceOf = () => null) {
  const tagent = contextOf(item).tagent;
  if (!tagent) return null;
  const moved = tagent.moved_to;
  const instance = moved ? moved.instance : tagent.instance || instanceOf(engineOf(item));
  const task = moved ? moved.task_id : tagent.task_id;
  const terminal = (moved && moved.terminal_id) || tagent.terminal_id;
  if (!instance || task === undefined || task === null || !terminal) return null;
  return { instance: String(instance), task: String(task), terminal: String(terminal) };
}
const sameSession = (ref, session) => Boolean(ref && session) && ref.instance === String(session.instance) && ref.task === String(session.task) && ref.terminal === String(session.terminal);

export const assigneeIdOf = item => contextOf(item).assignee || null;
export const commandOf = item => contextOf(item).command || null;
// A task made by a command that the session does not have yet.
export const isUnsent = item => {
  const command = commandOf(item);
  return Boolean(command) && !command.sent_at && !CLOSED_STATUSES.includes(item.status);
};

// This assignee's tasks: the ones that name it and the ones of its session.
export function tasksOf(assignee, items, instanceOf) {
  return (Array.isArray(items) ? items : []).filter(item => item && contextOf(item).steward !== true && (assigneeIdOf(item) === assignee.id || sameSession(sessionRefOfItem(item, instanceOf), assignee.session)));
}

// The tasks a command can be filed under: the open ones of the server this page talks to (ids of another engine's own list mean nothing to it),
// newest first. `except`: the id of a task that is not offered (the one being filed).
export function openTasks(assignee, items, instanceOf, { except = null, max = OPEN_TASKS_MAX } = {}) {
  return tasksOf(assignee, items, instanceOf)
    .filter(item => engineOf(item) === 'local' && !item.copy && !CLOSED_STATUSES.includes(item.status) && item.id !== except)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || Number(b.id) - Number(a.id))
    .slice(0, max);
}

// The tile of an assignee. `found`: what the page knows of its session ({ state: 'ok' | 'loading' | 'missing' | 'offline' | 'unsupported', item:
// { activity: 'working' | 'needs' | 'idle', running } | null }, map-session-links.mjs `resolve`). -> { look, word, badge, dim }: `look` as the border of
// a session's state (session-look.mjs: 'need' | 'run' | 'open' | 'off' | null while nothing is known), `word` its English words, `badge` the number of
// its tasks under Needs you, `dim` when the session cannot be found or reached.
export function tileState(assignee, items, instanceOf, found) {
  const tasks = tasksOf(assignee, items, instanceOf);
  const badge = needsCount(tasks);
  const where = found ? found.state : 'loading';
  const session = found && found.item;
  const gone = where === 'missing' || where === 'offline' || where === 'unsupported';
  const asks = badge > 0 || Boolean(session && !gone && session.activity === 'needs');
  let look = null;
  let word = '';
  if (asks) { look = 'need'; word = 'needs you'; }
  else if (gone) { look = 'off'; }
  else if (session) {
    if (session.activity === 'working') { look = 'run'; word = 'running'; }
    else if (session.running) { look = 'open'; word = 'session open'; }
    else { look = 'off'; word = 'stopped'; }
  }
  if (gone) word = where === 'missing' ? 'session not found' : where === 'offline' ? 'engine offline' : 'engine needs an update';
  return { look, word: word || 'loading', badge, dim: gone };
}

// The words of the capsule after a command: `filed` 'new' or 'joined', `waiting` while the session is busy. -> { template, values }: the English text is
// `template` with {1} the assignee's name and {2} the target's title.
export function capsuleWords({ filed, waiting }) {
  const lead = waiting ? 'Waiting for {1} to be free' : 'Sent to {1}';
  return `${lead} · ${filed === 'joined' ? 'added to “{2}”' : 'new task'}`;
}
export function capsuleText(record, hold = value => value) {
  return capsuleWords(record).replace(/\{(\d)\}/g, (all, number) => hold(String((number === '1' ? record.name : record.title) || '')));
}
// The actions of that capsule: filing it elsewhere or back on its own, and Undo only while the delivery waits.
export function capsuleActions({ filed, waiting, event = null }) {
  return [...(filed === 'new' ? ['file'] : event !== null && event !== undefined ? ['split'] : []), ...(waiting ? ['undo'] : [])];
}

// Why a delivery ended without the session having the text.
export function runReason(run) {
  const reason = run && run.reason;
  if (reason === 'busy_timeout' || reason === 'busy') return 'The session stayed busy.';
  if (reason === 'not_found' || reason === 'task_gone') return 'Session not found';
  if (reason === 'task_archived') return 'The task is archived.';
  if (reason === 'unreachable') return 'The engine cannot be reached.';
  if (reason === 'text_too_long') return 'That engine needs an update to take a message this long.';
  if (reason === 'cancelled') return 'The send was cancelled.';
  return 'The session did not take the message.';
}

export const firstLine = text => String(text || '').trim().split('\n')[0].trim();
