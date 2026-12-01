// The keyboard side of the task list's search field ("Quick switcher" in docs/design/page-task-list.md): which session rows match the typed text, in the
// order the list draws them, and how the highlight moves through them. Pure, so test/h5-search-nav.test.js can run it.

// The tasks the list keeps for a text and a filter (the same rule as `Tasks` in TaskDrawer.jsx): a task whose title matches, or that has a matching session.
// `needle` is trimmed and lower case; `filter` is 'all', 'running' or 'pending' (a count of the task's sessions in that state).
export function keepTask(task, needle, filter) {
  if (!needle && filter === 'all') return true;
  if (filter !== 'all' && !task[filter]) return false;
  const rows = (task.sessions && task.sessions.rows) || [];
  return !needle || task.title.toLowerCase().includes(needle) || rows.some(row => row.title.toLowerCase().includes(needle));
}

// The session rows to move through: [{ key, task, row }] for every kept task in the order drawn, the sessions whose title matches. Empty without a text.
export function searchHits(tasks, needle, filter = 'all') {
  const text = String(needle || '').trim().toLowerCase();
  if (!text) return [];
  const hits = [];
  for (const task of tasks || []) {
    if (!keepTask(task, text, filter)) continue;
    for (const row of (task.sessions && task.sessions.rows) || []) {
      if (row.title.toLowerCase().includes(text)) hits.push({ key: hitKey(task.ref, row), task: task.ref, row });
    }
  }
  return hits;
}
export const hitKey = (taskRef, row) => `${taskRef}\u0000${row.kind}:${row.id}`;

// The index of the highlighted hit: the one with `key`, else the first (a highlight that left the results falls back to the top). -1 without results.
export function hotIndex(hits, key) {
  if (!hits.length) return -1;
  const at = hits.findIndex(hit => hit.key === key);
  return at < 0 ? 0 : at;
}

// Down (+1) and Up (-1) wrap around the ends. Returns the key of the new highlight, or null without results.
export function moveHot(hits, key, step) {
  if (!hits.length) return null;
  const at = hotIndex(hits, key);
  return hits[(at + step + hits.length) % hits.length].key;
}

// The caption under the field: only on the wide layout, while the field has the focus and text.
export const SEARCH_CAPTION = '↑ ↓ to move · Enter to open · Esc to close';
export const showCaption = ({ wide, focused, text }) => Boolean(wide && focused && String(text || '').trim());
