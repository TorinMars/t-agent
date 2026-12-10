'use strict';
// The pure comparison of two versions of a prototype, shared by the page (scripts/h5-shell/prototypes-model.mjs, the compare view) and `tcli proto diff`
// (scripts/tcli-proto.js): which screens were added, removed or changed, and a compact unified diff of a text. See "Versions and comparison" in
// docs/design/prototypes.md. No Node module, no DOM: it also runs in the browser.

const STATUS = Object.freeze({ added: 'added', removed: 'removed', changed: 'changed', unchanged: 'unchanged' });
const REASONS = Object.freeze({ html: 'html', name: 'name', css: 'css' });

const screensOf = snapshot => (snapshot && Array.isArray(snapshot.screens) ? snapshot.screens : []);
const cssOf = snapshot => (snapshot && typeof snapshot.css === 'string' ? snapshot.css : '');

// `a` and `b` are two snapshots (or prototypes): { screens: [{ id, name, html }], css, start?, title?, device? }. `a` is the older side, `b` the newer.
// Returns { screens: [{ id, name, nameA, nameB, status, reasons }], counts, cssChanged, changed, start: { from, to } | null, device: { from, to } | null }.
//   The screens are those of `b` in its order, then the ones only `a` has (removed) in its order.
//   A screen in both is `changed` when its html or its name differs (reasons 'html', 'name'), or when the shared css differs (reason 'css', for every screen
//   that is in both versions); `unchanged` otherwise.
function compareSnapshots(a, b) {
  const before = screensOf(a);
  const after = screensOf(b);
  const cssChanged = cssOf(a) !== cssOf(b);
  const byIdBefore = new Map(before.map(screen => [screen.id, screen]));
  const byIdAfter = new Map(after.map(screen => [screen.id, screen]));
  const screens = [];
  for (const screen of after) {
    const old = byIdBefore.get(screen.id);
    if (!old) { screens.push({ id: screen.id, name: screen.name, nameA: '', nameB: screen.name, status: STATUS.added, reasons: [] }); continue; }
    const reasons = [];
    if (old.html !== screen.html) reasons.push(REASONS.html);
    if (old.name !== screen.name) reasons.push(REASONS.name);
    if (cssChanged) reasons.push(REASONS.css);
    screens.push({ id: screen.id, name: screen.name, nameA: old.name, nameB: screen.name, status: reasons.length ? STATUS.changed : STATUS.unchanged, reasons });
  }
  for (const screen of before) {
    if (!byIdAfter.has(screen.id)) screens.push({ id: screen.id, name: screen.name, nameA: screen.name, nameB: '', status: STATUS.removed, reasons: [] });
  }
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  for (const screen of screens) counts[screen.status] += 1;
  const moved = (from, to) => (from !== to ? { from: from == null ? '' : from, to: to == null ? '' : to } : null);
  return {
    screens, counts, cssChanged,
    changed: counts.added + counts.removed + counts.changed > 0 || cssChanged,
    start: moved(a && a.start, b && b.start),
    device: moved(a && a.device, b && b.device),
  };
}

// ---- A compact unified diff of two texts ----
const MAX_CELLS = 2500000; // the line-by-line table of the middle part; a bigger one is shown as "all replaced"
const LINE_CHARS = 160; // a long line (minified html) is cut for the diff

function linesOf(text) {
  const lines = String(text == null ? '' : text).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// The edit script of two arrays of lines: [{ t: ' ' | '-' | '+', line }].
function editScript(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const head = a.slice(0, start).map(line => ({ t: ' ', line }));
  const tail = a.slice(endA).map(line => ({ t: ' ', line }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  let middle = [];
  if (n && m && (n + 1) * (m + 1) <= MAX_CELLS) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { middle.push({ t: ' ', line: midA[i] }); i += 1; j += 1; } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { middle.push({ t: '-', line: midA[i] }); i += 1; } else { middle.push({ t: '+', line: midB[j] }); j += 1; }
    }
    while (i < n) { middle.push({ t: '-', line: midA[i] }); i += 1; }
    while (j < m) { middle.push({ t: '+', line: midB[j] }); j += 1; }
  } else {
    middle = [...midA.map(line => ({ t: '-', line })), ...midB.map(line => ({ t: '+', line }))];
  }
  return [...head, ...middle, ...tail];
}

// A unified diff of two texts: { text, added, removed, truncated }. `text` is '' when they are equal. `context`: unchanged lines around a change; `maxLines`: the
// longest text, counted in lines of the diff (the rest is summed up in one line); `labelA` / `labelB`: the two header lines.
function unifiedDiff(textA, textB, { context = 3, maxLines = 60, labelA = 'a', labelB = 'b' } = {}) {
  const ops = editScript(linesOf(textA), linesOf(textB));
  const added = ops.filter(op => op.t === '+').length;
  const removed = ops.filter(op => op.t === '-').length;
  if (!added && !removed) return { text: '', added: 0, removed: 0, truncated: false };
  const keep = new Uint8Array(ops.length);
  ops.forEach((op, k) => {
    if (op.t === ' ') return;
    for (let j = Math.max(0, k - context); j <= Math.min(ops.length - 1, k + context); j += 1) keep[j] = 1;
  });
  const posA = [];
  const posB = [];
  let lineA = 1;
  let lineB = 1;
  ops.forEach((op, k) => {
    posA[k] = lineA;
    posB[k] = lineB;
    if (op.t !== '+') lineA += 1;
    if (op.t !== '-') lineB += 1;
  });
  const cut = line => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}...` : line);
  const out = [`--- ${labelA}`, `+++ ${labelB}`];
  let k = 0;
  while (k < ops.length) {
    if (!keep[k]) { k += 1; continue; }
    let end = k;
    while (end < ops.length && keep[end]) end += 1;
    const slice = ops.slice(k, end);
    const countA = slice.filter(op => op.t !== '+').length;
    const countB = slice.filter(op => op.t !== '-').length;
    out.push(`@@ -${countA ? posA[k] : posA[k] - 1},${countA} +${countB ? posB[k] : posB[k] - 1},${countB} @@`);
    for (const op of slice) out.push(`${op.t}${cut(op.line)}`);
    k = end;
  }
  let truncated = false;
  if (out.length > maxLines + 2) {
    const rest = out.length - (maxLines + 2);
    out.length = maxLines + 2;
    out.push(`... ${rest} more diff line${rest === 1 ? '' : 's'} (${added} added, ${removed} removed in all)`);
    truncated = true;
  }
  return { text: out.join('\n'), added, removed, truncated };
}

module.exports = { STATUS, REASONS, compareSnapshots, unifiedDiff, editScript };
