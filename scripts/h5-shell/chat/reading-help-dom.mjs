// The drawn text of an answer as one string, and the places in it (reading help; "Reading help" in docs/design/claude-chat-page.md). Nothing here
// changes the page: React owns the answer's DOM.
import { WORD } from './reading-help.mjs';

const GONE = '.h5-chat-code, .h5-chat-files'; // not part of the text that is sent
const PLAIN = 'code, pre, a, button, .h5-chat-ref'; // read, but never marked or looked up
const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre, dt, dd';

// -> { text, parts: [{ node, start, block, plain }] }; a new block begins on a new line.
export function collect(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts = [];
  let text = '';
  let last = null;
  const inside = (element, selector) => { const hit = element.closest(selector); return Boolean(hit) && root.contains(hit); };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || inside(parent, GONE)) continue;
    const near = parent.closest(BLOCK);
    const block = near && root.contains(near) ? near : root;
    if (last && block !== last) text += '\n';
    last = block;
    parts.push({ node, start: text.length, block, plain: inside(parent, PLAIN) });
    text += node.data;
  }
  return { text, parts };
}
const partAt = (found, offset) => found.parts.find(part => offset >= part.start && offset < part.start + part.node.length) || null;
export const skippedAt = found => offset => { const part = partAt(found, offset); return !part || part.plain; };

export function rangeOf(found, start, end) {
  const first = partAt(found, start);
  const last = partAt(found, end - 1);
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}
export const rectsOf = (found, start, end) => { const range = rangeOf(found, start, end); return range ? Array.from(range.getClientRects()).filter(rect => rect.width) : []; };

// The English word under a point that may be looked up: { start, end, word, block: { text, offset } }, or null.
export function wordAtPoint(root, x, y) {
  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    if (position) { node = position.offsetNode; offset = position.offset; }
  } else if (document.caretRangeFromPoint) {
    const caret = document.caretRangeFromPoint(x, y);
    if (caret) { node = caret.startContainer; offset = caret.startOffset; }
  }
  if (!node || node.nodeType !== 3 || !root.contains(node)) return null;
  const found = collect(root);
  const part = found.parts.find(entry => entry.node === node);
  if (!part || part.plain) return null;
  for (const match of node.data.matchAll(WORD)) {
    const end = match.index + match[0].length;
    if (offset < match.index || offset > end) continue;
    const start = part.start + match.index;
    // The tap must be on the word itself, not on the empty space that the caret snapped from.
    if (!rectsOf(found, start, part.start + end).some(rect => x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 3 && y <= rect.bottom + 3)) continue;
    const mine = found.parts.filter(entry => entry.block === part.block);
    const from = mine[0].start;
    const text = found.text.slice(from, mine[mine.length - 1].start + mine[mine.length - 1].node.length);
    return { start, end: part.start + end, word: match[0], found, block: { text, offset: start - from } };
  }
  return null;
}
