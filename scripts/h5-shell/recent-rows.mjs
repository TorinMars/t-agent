// The rows of the "Recent" tab of the task list ("Recent tab" in docs/design/page-task-list.md): the recent sessions of the switcher
// (recent-sessions.mjs) with their task, device, state and the time they were last used, and what the search field keeps. Pure
// functions, used only by the tab's lazy chunk (RecentList.jsx), so the first screen does not carry them.
import { recentKey, recentTaskRef, switcherCards } from './recent-sessions.mjs';
import { backendOf } from './agent-backend.mjs';
import { kindName } from './session-kind.mjs';

// The rows of the tab: the switcher's cards in their order (the shown session first, then the others, most recently used first), each with what the
// task list knows of its task (`tasks`: the rows of `state.taskList.tasks`; `taskTitle`, `device` when the list tags its rows) and its live state
// (`statusOf(entry)`: 'running' | 'waiting' | 'idle', the header's rule; `kindOf(entry)`: the kind of the question it waits at, 'select' | 'accept' or
// null), and whether its process runs (`openOf(entry)`; `open` on the row, `offline` when its engine is). `name` is the session's name, else (`named` false) its kind in English, which the page translates.
// `taskIdentity` names the task the same way on every device and engine, `<engine instance id>:<task id>` (`sources`: `state.sources`, which has this
// machine's id too), and is left out while the instance id is not known.
export function recentRows(list, { shown = null, tasks = [], sources = [], statusOf = () => 'idle', kindOf = () => null, openOf = () => false } = {}) {
  const byRef = new Map((Array.isArray(tasks) ? tasks : []).map(row => [`${row.source}|${row.id}`, row]));
  return switcherCards(list, shown).map(entry => {
    const ref = recentTaskRef(entry);
    const task = byRef.get(ref);
    const source = (Array.isArray(sources) ? sources : []).find(item => item && item.key === entry.sourceKey);
    const instance = (source && source.instanceId) || (task && task.device && task.device.instanceId) || null;
    return {
      key: recentKey(entry), ref, sourceKey: entry.sourceKey, taskId: entry.taskId, terminalId: entry.terminalId, agent: entry.agent, ...(entry.ui === 'chat' ? { ui: 'chat' } : {}), backend: backendOf(entry), // 'deepseek' or 'glm' (the blue tag); the stored 'official' is never drawn
      name: entry.title || kindName(entry) || 'Terminal', named: Boolean(entry.title), taskTitle: (task && task.title) || '', ...(instance ? { taskIdentity: `${instance}:${entry.taskId}` } : {}), device: (task && task.device) || null,
      status: statusOf(entry) || 'idle', waiting: kindOf(entry) || null, ...(openOf(entry) ? { open: true } : {}), ...(task && task.device && task.device.offline ? { offline: true } : {}), current: entry.current, lastUsed: entry.lastUsed || null,
    };
  });
}

// The rows a search keeps: it matches the session's name or its task's name (any case). Order is kept.
export function filterRecent(rows, query = '') {
  const needle = String(query || '').trim().toLowerCase();
  return (Array.isArray(rows) ? rows : []).filter(row => !needle || row.name.toLowerCase().includes(needle) || row.taskTitle.toLowerCase().includes(needle));
}

// When a session was last used, in English pieces the page translates: { count, word } for "2 min ago" (count 2, word 'min ago'), "1 h ago", "2 days
// ago", or { count: 0, word } for "just now" and "yesterday" (the saved commands' steps, command-recency.mjs `usedLabel`); null without a time.
export function recentWhen(at, now = Date.now()) {
  const time = Number(at);
  if (!Number.isFinite(time) || time <= 0) return null;
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1) return { count: 0, word: 'just now' };
  if (minutes < 60) return { count: minutes, word: 'min ago' };
  if (minutes < 1440) return { count: Math.floor(minutes / 60), word: 'h ago' };
  const days = Math.floor(minutes / 1440);
  return days === 1 ? { count: 0, word: 'yesterday' } : { count: days, word: 'days ago' };
}
