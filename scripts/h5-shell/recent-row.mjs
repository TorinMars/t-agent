// The pure rules of the Recent row, the last row of the session page in touch input mode ("Recent row" in docs/design/session-switcher.md): the two
// characters of a tile, when there is a row (the order is that of the Recent list, recent-rows.mjs) and when a swipe up opens the sheet. RecentStrip.jsx
// draws it.
import { SHEET_DRAG, claimGesture } from './sheet-drag.mjs';

// Fewer than two recent sessions: there is nothing to switch to, so there is no row.
export const rowShown = ({ input, count }) => input !== 'pointer' && count >= 2;

// A drag that came down on the row, as far as it has gone: `dx` sideways, `up` upward (px from where the finger came down), `velocity` upward (px/ms),
// `lifted` when the finger has left. -> 'open' (the sheet of the Recent sessions), 'drop' (another gesture: the row's scroll, a move downward, or a
// short drag that ended), or null (not decided yet). `sizes`: theme.recentRow ("Swipe up" in "Recent row").
export function swipeUp({ dx = 0, up = 0, velocity = 0, lifted = false, sizes }) {
  const claim = claimGesture({ dx, toward: up, grip: true, slop: sizes.slop });
  if (claim === 'native') return 'drop';
  if (claim && (up >= sizes.swipe || (lifted && up >= sizes.flick && velocity >= SHEET_DRAG.flick))) return 'open';
  return lifted ? 'drop' : null;
}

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

// The two characters of every tile, by key. `list`: [{ key, name, taskTitle }] in any order: the order changes nothing. `given` (a Map the caller keeps
// while the page is open, filled here) holds the numbers of step 4, so that a session keeps its number.
//   1. the first two characters of the session's name (of its task's when the name has none, else "?");
//   2. sessions of the row that share a name: the first two of their task's name;
//   3. tiles that still read the same: the first and the last character of the name;
//   4. tiles that still read the same (the same name in the same task): the first character and a number, 1, 2, ...: the one it was given, else the
//      lowest free one, handed out in the order of the keys.
export function tileLabels(list, given = new Map()) {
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
    const numbered = rows.filter(row => again.has(row.key)).map(row => ({ key: row.key, first: names.get(row.key)[0] || tasks.get(row.key)[0] || '?' }))
      .sort((a, b) => String(a.key).localeCompare(String(b.key), 'en', { numeric: true }));
    const take = (key, label) => { taken.add(label); labels.set(key, label); given.set(key, label); };
    const fresh = numbered.filter(({ key, first }) => {
      const before = given.get(key);
      if (!before || !before.startsWith(first) || !/^\d+$/.test(before.slice(first.length)) || taken.has(before)) return true;
      take(key, before);
      return false;
    });
    for (const { key, first } of fresh) {
      let number = 1;
      while (taken.has(`${first}${number}`)) number += 1;
      take(key, `${first}${number}`);
    }
  }
  return labels;
}

// The session a spoken message goes to, as the message service names it (`<task>:<terminal>`, or `<engine instance>/<task>:<terminal>` for a linked
// engine), or null when the engine of a linked session has no instance id this page knows.
export function voiceTarget(row, sources) {
  const session = `${row.taskId}:${row.terminalId}`;
  if (row.sourceKey === 'local') return session;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === row.sourceKey);
  return source && source.instanceId ? `${source.instanceId}/${session}` : null;
}
