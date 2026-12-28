// What rewind and find read from the conversation's items (chat-state.mjs). No DOM.
import { changedFiles } from './chat-format.mjs';

const persons = item => item.kind === 'user' && !item.parent && !item.pending;

// The person's messages that are loaded, newest first, each with the number of files Claude changed from it on.
export function messagesToRewind(state) {
  const out = [];
  let calls = [];
  for (let index = state.items.length - 1; index >= 0; index -= 1) {
    const item = state.items[index];
    if (item.kind === 'tool') calls.push(item);
    if (!persons(item)) continue;
    const changed = changedFiles(calls);
    out.push({ id: item.id, text: item.text, at: item.at, images: item.images || 0, files: changed ? changed.files.length : 0 });
  }
  return out;
}

// The line counts of the files Claude changed from the message `id` on, by path: { plus, minus } of its edits.
export function countsFrom(state, id) {
  const from = state.items.findIndex(item => item.kind === 'user' && item.id === id);
  if (from < 0) return new Map();
  const changed = changedFiles(state.items.slice(from).filter(item => item.kind === 'tool'));
  return new Map((changed ? changed.files : []).map(file => [file.path, file]));
}

// The counts of a file the preview lists (absolute) among those of the calls (as the calls named them).
export function countOf(counts, path) {
  if (counts.has(path)) return counts.get(path);
  for (const [name, count] of counts) if (path.endsWith(`/${name}`)) return count;
  return null;
}

// The item a search result is in: the call of a tool match, else the block of that message.
export function itemOfMatch(state, match) {
  if (match.tool_use_id) {
    const call = state.items.find(item => item.kind === 'tool' && item.id === match.tool_use_id);
    if (call) return call;
  }
  return state.items.find(item => (item.kind === 'user' ? item.id === match.uuid : item.uuid === match.uuid && item.kind === 'text')) || null;
}

// The row that shows `item`, and what has to be opened for it: { open: [keys], key, bg, grouped } or null. `rowsWith(keys)`: the rows with those opened too.
export function rowOfItem(state, rowsWith, item) {
  if (!item) return null;
  const open = item.kind === 'tool' ? [item.key] : [];
  for (let parent = item.parent; parent; ) {
    const call = state.items.find(entry => entry.kind === 'tool' && entry.id === parent);
    if (!call) break;
    open.push(call.key);
    parent = call.parent;
  }
  let rows = rowsWith(open);
  const fold = rows.find(row => row.type === 'fold' && row.tools.some(tool => tool.key === item.key));
  if (fold) { open.push(fold.key); rows = rowsWith(open); }
  const row = rows.find(entry => entry.key === item.key && entry.type !== 'fold');
  return row ? { open, key: row.key, bg: row.bg || null, grouped: Boolean(row.grouped) } : null;
}
