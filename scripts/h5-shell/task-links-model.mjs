// The pure parts of the page's task links ("The page" in docs/design/task-links.md): how many items fit the link bar, and the rows of the Links
// dialog. No React, no requests (test/task-links-page.test.js). The URL rules are window.TaskLink (public/js/task-link.js), passed in as `rules`.

// The number of items of the bar that are shown, given their widths and the room. All when they fit; else as many as fit beside the "+N" pill.
export function fitCount(widths, room, { gap = 0, pill = 0 } = {}) {
  const sum = n => widths.slice(0, n).reduce((total, width) => total + width, 0) + gap * Math.max(0, n - 1);
  if (sum(widths.length) <= room) return widths.length;
  let count = 0;
  while (count < widths.length - 1 && sum(count + 1) + gap + pill <= room) count += 1;
  return count;
}

// Who added a link, in the words of the dialog ('' for the person).
export const addedByWords = by => (by === 'claude' ? 'added by Claude' : by === 'codex' ? 'added by Codex' : by === 'agent' ? 'added by an agent' : '');

// The dialog's rows from the links it loaded. `key` names a row on the page (a new row has no id yet).
export const rowsOfLinks = links => (Array.isArray(links) ? links : []).map(link => ({ key: `l${link.id}`, id: link.id, url: link.url, name: link.name, added_by: link.added_by || '' }));

let added = 0;
// The text of the paste field taken apart: the new rows (at most to MAX_LINKS), what stays in the field, and the line to report.
export function takeLines(rows, text, rules) {
  const { links, rejected } = rules.parseLines(text);
  const room = Math.max(0, rules.MAX_LINKS - rows.length);
  const next = links.slice(0, room).map(link => ({ key: `n${added += 1}`, url: link.url, name: link.name || rules.defaultName(link.url), added_by: '' }));
  const over = links.slice(room).map(link => (link.name ? `${link.url} ${link.name}` : link.url));
  return { rows: next.length ? [...rows, ...next] : rows, rest: [...rejected, ...over].join('\n'), bad: rejected[0] || '', full: over.length > 0 };
}

// Whether the rows differ from what was loaded (an id, a URL, a name or the order).
const shape = rows => JSON.stringify(rows.map(row => [row.id || 0, row.url, row.name]));
export const rowsChanged = (before, rows) => shape(before) !== shape(rows);

// The body of the save: a PUT with every row and the ids the dialog loaded. An empty name is saved as the default name.
export function saveBody(loaded, rows, rules) {
  return {
    links: rows.map(row => ({ ...(row.id ? { id: row.id } : {}), url: row.url.trim(), name: row.name.trim() || rules.defaultName(row.url.trim()) })),
    seen: loaded.map(row => row.id),
  };
}

// `key` moved to position `index` among the other rows (a drag or an arrow key).
export function moveRow(rows, key, index) {
  const row = rows.find(item => item.key === key);
  if (!row) return rows;
  const others = rows.filter(item => item !== row);
  others.splice(Math.max(0, Math.min(others.length, index)), 0, row);
  return others;
}
