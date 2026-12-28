// "New since you were here" ("Coming back to a session" in docs/design/claude-chat-page.md): where the divider of a visit stands and what it counts.
// `seenAt` is the time until which any page last showed the session; `until` the newest time of the conversation when the visit began, so that what
// arrives afterwards changes nothing. No DOM: test/claude-chat-new-since.test.js.

export const itemTime = item => (item && (item.time || item.at || item.startedAt)) || null;
// The main conversation only: messages, answers and steps.
const main = item => !item.parent && (item.kind === 'user' || item.kind === 'text' || item.kind === 'thinking' || item.kind === 'tool');
// What the numbers count, as the pill "Jump to latest" does: messages and answers.
const counted = item => !item.parent && (item.kind === 'user' || item.kind === 'text');
export const newestTime = state => state.items.reduce((newest, item) => (main(item) ? Math.max(newest, itemTime(item) || 0) : newest), 0);

// -> { key, count, plus } or null. `key`: the item the divider stands before; null while it lies in an older page that is not read (`plus`: there
// may be more than `count`). Nothing new, or a conversation that is all new with nothing older, has no divider.
export function markNew(state, seenAt, until) {
  if (!seenAt || !until) return null;
  const is = item => { const time = itemTime(item); return time !== null && time > seenAt && time <= until; };
  const first = state.items.findIndex(item => main(item) && is(item));
  if (first < 0) return null;
  const count = state.items.filter(item => counted(item) && is(item)).length;
  if (!count) return null;
  const before = state.items.slice(0, first).some(item => main(item) && (itemTime(item) || 0) <= seenAt && itemTime(item) !== null);
  if (before) return { key: state.items[first].key, count, plus: false };
  return state.historyNext ? { key: null, count, plus: true } : null;
}

export const DIVIDER_KEY = 'new-since';
// The rows with the divider in front of the one that holds the item (itself, or a fold of steps).
export function withDivider(rows, mark) {
  if (!mark || !mark.key) return rows;
  const holds = row => row.key === mark.key || (row.tools && row.tools.some(tool => tool.key === mark.key)) || (row.holds && row.holds.split('\n').includes(mark.key));
  const at = rows.findIndex(holds);
  if (at < 0) return rows;
  return [...rows.slice(0, at), { type: DIVIDER_KEY, key: DIVIDER_KEY, count: mark.count, depth: 0, turn: false }, ...rows.slice(at)];
}
