// The pure rules of the Recent row, the last row of the session page in touch input mode ("Recent row" in docs/design/session-switcher.md): the two
// characters of a tile, the order the tiles keep while the page is open, and when there is a row. RecentStrip.jsx draws it.

// Fewer than two recent sessions: there is nothing to switch to, so there is no row.
export const rowShown = ({ input, count }) => input !== 'pointer' && count >= 2;

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = text => (segmenter ? [...segmenter.segment(text)].map(part => part.segment) : Array.from(text));
// Letters, digits and emoji (flags included) are read; spaces, punctuation and other symbols are skipped. A grapheme (a letter with its marks, an emoji
// with its modifiers) counts as one.
const READABLE = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
export const tileChars = text => graphemes(String(text || '').normalize('NFC')).filter(part => READABLE.test(part));

const firstTwo = chars => chars.slice(0, 2).join('');
const same = text => String(text || '').trim().toLowerCase();
// The keys whose label is also another tile's.
function colliding(labels) {
  const count = new Map();
  for (const label of labels.values()) count.set(label, (count.get(label) || 0) + 1);
  return [...labels].filter(([, label]) => count.get(label) > 1).map(([key]) => key);
}

// The two characters of every tile, by key. `list`: [{ key, name, taskTitle }] in the row's order.
//   1. the first two characters of the session's name (of its task's when the name has none, else "?");
//   2. sessions of the row that share a name: the first two of their task's name;
//   3. tiles that still read the same: the first and the last character of the name;
//   4. tiles that still read the same (the same name in the same task): the first character and a number, 1, 2, ... in the row's order.
export function tileLabels(list) {
  const rows = Array.isArray(list) ? list : [];
  const names = new Map(rows.map(row => [row.key, tileChars(row.name)]));
  const tasks = new Map(rows.map(row => [row.key, tileChars(row.taskTitle)]));
  const shared = new Map();
  for (const row of rows) shared.set(same(row.name), (shared.get(same(row.name)) || 0) + 1);
  const labels = new Map(rows.map(row => {
    const task = tasks.get(row.key);
    const name = names.get(row.key);
    const chars = (shared.get(same(row.name)) > 1 && task.length) || !name.length ? task : name;
    return [row.key, firstTwo(chars) || '?'];
  }));
  for (const key of colliding(labels)) {
    const chars = names.get(key);
    if (chars.length) labels.set(key, chars.length > 1 ? `${chars[0]}${chars[chars.length - 1]}` : chars[0]);
  }
  const again = new Set(colliding(labels));
  if (again.size) {
    const taken = new Set([...labels].filter(([key]) => !again.has(key)).map(([, label]) => label));
    const counts = new Map();
    for (const row of rows) {
      if (!again.has(row.key)) continue;
      const first = names.get(row.key)[0] || tasks.get(row.key)[0] || '?';
      let number = counts.get(first) || 0;
      do number += 1; while (taken.has(`${first}${number}`));
      counts.set(first, number);
      labels.set(row.key, `${first}${number}`);
    }
  }
  return labels;
}

// The order of the tiles (keys). `entries`: [{ key, lastUsed }] as the shared Recent list has them, most recently shown first. `before`: the keys as the
// row has them. Until `frozen` (the shared list has not been answered yet, only this device's copy of it is there) the row follows the list; from then on
// a tile keeps its place: a switch moves nothing, one that is gone leaves, and one that joins comes in at the left end. An entry that was last used before
// this page opened is not a new one (the list of another engine that answered late): it goes where the list has it.
export function stableOrder(before, entries, { openedAt = 0, frozen = true } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const keys = list.map(entry => entry.key);
  if (!frozen || !before || !before.length) return keys;
  const present = new Set(keys);
  const order = before.filter(key => present.has(key));
  const have = new Set(order);
  const joined = [];
  list.forEach((entry, index) => {
    if (have.has(entry.key)) return;
    if (Number(entry.lastUsed) >= openedAt) { joined.push(entry.key); have.add(entry.key); return; }
    let at = order.length;
    for (let i = index - 1; i >= 0; i -= 1) {
      const found = order.indexOf(keys[i]);
      if (found >= 0) { at = found + 1; break; }
    }
    if (index === 0) at = 0;
    order.splice(at, 0, entry.key);
    have.add(entry.key);
  });
  return [...joined, ...order];
}

// The session a spoken message goes to, as the message service names it (`<task>:<terminal>`, or `<engine instance>/<task>:<terminal>` for a linked
// engine), or null when the engine of a linked session has no instance id this page knows.
export function voiceTarget(row, sources) {
  const session = `${row.taskId}:${row.terminalId}`;
  if (row.sourceKey === 'local') return session;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === row.sourceKey);
  return source && source.instanceId ? `${source.instanceId}/${session}` : null;
}
