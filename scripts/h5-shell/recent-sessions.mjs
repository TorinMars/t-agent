// The recent sessions of the session switcher ("Session switcher" in docs/design/session-switcher.md): the terminal sessions this page has shown,
// most recently shown first, the same on every device and engine (kept in the shared page state, public/js/page-state.js; docs/design/shared-page-state.md).
// Pure functions: h5.js keeps the list (it sees every change of the shown terminal, by any path) and sends what changed to the shared page state;
// Switcher.jsx draws it as a list in a sheet that rises from the bottom. An entry is
// { sourceKey, taskId, terminalId, title, agent, ui?, backend?, lastUsed? }: the device (source key), the task and the terminal, plus the session's name and agent kind
// as they were when it was last shown (a task that is not selected has no terminal list in the page, so its row shows what was seen then), and when it
// was last used (ms; lists stored before 2026-11-19 have no time, and an entry gets one the next time it is shown or left). The "Recent" tab of the task
// list draws the same list as rows (recent-rows.mjs, RecentList.jsx; "Recent tab" in docs/design/page-task-list.md).

import { backendOf } from './agent-backend.mjs';

// 30 since 2026-12-23 (12 before): the compact list of a computer shows about 22 rows at 900px of height, and more on a taller window.
export const RECENT_MAX = 30;
const AGENTS = new Set(['claude', 'notebook']);
const CLIENTS = new Set(['phone', 'computer', 'mac', 'home']);
const DEVICE = /^[a-z0-9]{8,32}$/;

export const recentKey = entry => `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}`;
// The ref h5.js `openRow` takes for the task of an entry (`taskRef`).
export const recentTaskRef = entry => `${entry.sourceKey}|${entry.taskId}`;

// A well-formed entry, or null. The ids are strings (a task id is a number in the API, a string in a ref).
export function cleanEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const sourceKey = typeof entry.sourceKey === 'string' ? entry.sourceKey : '';
  const taskId = entry.taskId === undefined || entry.taskId === null ? '' : String(entry.taskId);
  const terminalId = entry.terminalId === undefined || entry.terminalId === null ? '' : String(entry.terminalId);
  if (!sourceKey || !taskId || !terminalId || sourceKey.length > 200 || taskId.length > 200 || terminalId.length > 200) return null;
  const title = typeof entry.title === 'string' ? entry.title.slice(0, 120) : '';
  const agent = AGENTS.has(entry.agent) ? entry.agent : null;
  const lastUsed = Number(entry.lastUsed);
  // Where it was noted (`client`, `device`; "The continue hint" in docs/design/continue-and-drafts.md), kept only when present.
  // The backend a Claude session runs on (`deepseek`, `glm`), kept only when there is one: its blue tag in the Recent list (agent-backend.mjs). The explicit
  // `official` is kept too: a session that went back to Official must lose its tag on every device (the merge fills a missing field from an older entry, never this one).
  // The view of a Claude session: `chat`, or the explicit `terminal` of one that was a chat before (stored, never drawn, for the same reason).
  const seen = { ...(entry.ui === 'chat' || (entry.ui === 'terminal' && agent === 'claude') ? { ui: entry.ui } : {}), ...(agent === 'claude' && (backendOf(entry) || entry.backend === 'official') ? { backend: entry.backend } : {}), ...(CLIENTS.has(entry.client) ? { client: entry.client } : {}), ...(typeof entry.device === 'string' && DEVICE.test(entry.device) ? { device: entry.device } : {}) };
  return Number.isFinite(lastUsed) && lastUsed > 0 ? { sourceKey, taskId, terminalId, title, agent, lastUsed, ...seen } : { sourceKey, taskId, terminalId, title, agent, ...seen };
}

// The list after `entry` was shown: it goes first, an older copy of it goes away, at most `max` entries. The same list comes back when nothing changed.
// With `now` the entry is stamped as used then (`lastUsed`), and with `leave` the entry that was first until now too: it was in use until this moment
// (1 ms before; h5.js passes `leave` only once this page has shown that entry itself, so a list from an earlier visit keeps its times).
export function noteRecent(list, entry, max = RECENT_MAX, { now = null, leave = false } = {}) {
  const clean = cleanEntry(entry);
  const before = Array.isArray(list) ? list : [];
  if (!clean) return before;
  const key = recentKey(clean);
  const first = before[0];
  const same = first && recentKey(first) === key;
  // Shown here while another device noted it last: noted again (stamped), so the hint on a third device names this one.
  const moved = same && Boolean(clean.device) && first.device !== clean.device;
  if (same && !moved && first.title === clean.title && first.agent === clean.agent && first.ui === clean.ui && first.backend === clean.backend && before.length <= max) return before;
  const stamp = (item, at) => (now ? { ...item, lastUsed: at } : item);
  const top = same && !moved ? (first.lastUsed ? { ...clean, lastUsed: first.lastUsed } : clean) : stamp(clean, now);
  // The one left was in use until just before (1 ms), so the order by time (the shared list's, docs/design/shared-page-state.md) is this order.
  const rest = before.filter(item => recentKey(item) !== key).map((item, index) => (leave && !same && index === 0 && item === first ? stamp(item, now - 1) : item));
  return [top, ...rest].slice(0, max);
}

// The list with one entry (by `recentKey`) renamed (`title`, a string) or forgotten (`title` null): a session renamed or deleted from a menu. The same
// list comes back when it has no such entry or the name is the same.
export function editRecent(list, key, title) {
  const before = Array.isArray(list) ? list : [];
  const at = before.findIndex(item => recentKey(item) === key);
  if (at < 0) return before;
  if (title === null) return before.filter((item, index) => index !== at);
  const name = String(title).slice(0, 120);
  if (before[at].title === name) return before;
  return before.map((item, index) => (index === at ? { ...item, title: name } : item));
}

// The entry a session made through the fan's New session replaces in the list ("Recent sessions (h5.js)" in docs/design/shared-page-state.md): the one that was
// shown when the fan button was pressed (`oldKey`, by `recentKey`), once the new session (`newKey`) is in the list. Null when there is nothing to take out: the
// key is missing, the new session is the same one (an existing notebook file answers its own row) or is not in the list yet, or the old one is not in it.
export function replacedEntry(list, oldKey, newKey) {
  const before = Array.isArray(list) ? list : [];
  if (!oldKey || !newKey || oldKey === newKey) return null;
  if (!before.some(item => recentKey(item) === newKey)) return null;
  return before.find(item => recentKey(item) === oldKey) || null;
}

// The entries whose session still exists: its task is in the task list (`tasks`: the rows of `state.taskList.tasks`, each with `source` and `id`), and
// when the terminals of that task are known (`terminals`: { '<sourceKey>|<taskId>': [terminal ids] }), the terminal is one of them. Order is kept.
// `proves(entry)`: is the known list of the entry's task newer than what the page knows of the entry? A list read before the page learned of the entry
// cannot say that its session is gone (the session may have been made on another device since that read), so such an entry stays. Without `proves`
// every known list counts ("A session is gone only by a list read after it was known" in docs/design/shared-page-state.md).
export function pruneRecent(list, tasks, terminals = {}, proves = null) {
  const before = Array.isArray(list) ? list : [];
  const listed = new Set((Array.isArray(tasks) ? tasks : []).map(row => `${row.source}|${row.id}`));
  const out = before.filter(entry => {
    const ref = recentTaskRef(entry);
    if (!listed.has(ref)) return false;
    const known = terminals && terminals[ref];
    return !Array.isArray(known) || known.map(String).includes(entry.terminalId) || (typeof proves === 'function' && !proves(entry));
  });
  return out.length === before.length ? before : out;
}

// The stored form (JSON) and back. Bad or foreign data reads as an empty list; duplicates and extra entries are dropped.
export const serializeRecent = list => JSON.stringify((Array.isArray(list) ? list : []).map(cleanEntry).filter(Boolean).slice(0, RECENT_MAX));
export function parseRecent(text) {
  let data = null;
  try { data = typeof text === 'string' && text ? JSON.parse(text) : null; } catch { return []; }
  if (!Array.isArray(data)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of data) {
    const entry = cleanEntry(raw);
    if (!entry || seen.has(recentKey(entry))) continue;
    seen.add(recentKey(entry));
    out.push(entry);
    if (out.length >= RECENT_MAX) break;
  }
  return out;
}

// The rows of the sheet, index 0 first: the shown session first (marked `current`), then the others, most recently shown first. `shown` is
// `state.shownTarget` ({ sourceKey, taskId, terminalId }, null under a chat); when it is not in the list it gets no row of its own.
export function switcherCards(list, shown) {
  const entries = Array.isArray(list) ? list : [];
  const key = shown ? recentKey({ sourceKey: shown.sourceKey, taskId: String(shown.taskId), terminalId: String(shown.terminalId) }) : null;
  const current = key ? entries.find(entry => recentKey(entry) === key) : null;
  const rest = entries.filter(entry => entry !== current);
  return current ? [{ ...current, current: true }, ...rest.map(entry => ({ ...entry, current: false }))] : rest.map(entry => ({ ...entry, current: false }));
}

// Where the sheet opens: the previous session (index 1) when the top row is the current one, else the top row.
export const startIndex = cards => (cards.length > 1 && cards[0].current ? 1 : 0);

// The row selected when the sheet opens. In touch input mode it is the shown session's row, the first one (the owner's decision, 2026-12-25); with a
// pointer, and when the shown session has no row, it is `startIndex`.
export const openingIndex = (cards, { touch = false } = {}) => (touch && cards[0]?.current ? 0 : startIndex(cards));

// The row another press of an opener opens while the sheet is open: the selected one. In touch input mode a selection the person has not moved (`touched`,
// the keys) is on the shown session, so the press means the previous session (`startIndex`).
export const pressTarget = (selected, { touched = false, touch = false, rows = [] } = {}) => (touch && !touched ? startIndex(rows) : selected);

// The selection after a key: `delta` rows down (+1) or up (-1), wrapping at both ends. With no rows it is 0.
export const moveSelection = (index, delta, count) => (count > 0 ? (((Number(index) || 0) + delta) % count + count) % count : 0);

// The selection after the row at `index` was removed from a list that now has `count` rows: the row that took its place, the last row when it was the last.
export const selectionAfterRemove = (index, count) => Math.max(0, Math.min(Math.max(0, count - 1), Number(index) || 0));

// May the row at `index` be removed? Every row but the shown (current) session's.
export const removableAt = (cards, index) => Boolean(cards[index]) && !cards[index].current;
