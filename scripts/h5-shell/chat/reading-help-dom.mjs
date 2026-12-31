// The drawn text of an answer as one string, and the places in it (reading help; "Reading help" in docs/design/claude-chat-page.md). Nothing here
// changes the page: React owns the answer's DOM.
import { WORD, placeItems, sentenceRange, wordMatches } from './reading-help.mjs';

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

// ---- Tap and selection translation (docs/design/claude-chat-tap-translate.md) ----
const squeeze = text => text.replace(/\s+/g, ' ').trim();

// The run of parts of one block around a place: { from, to }.
function blockSpan(found, offset) {
  const at = found.parts.findIndex(part => offset >= part.start && offset < part.start + part.node.length);
  const { block } = found.parts[at];
  let first = at;
  let last = at;
  while (first > 0 && found.parts[first - 1].block === block) first -= 1;
  while (last < found.parts.length - 1 && found.parts[last + 1].block === block) last += 1;
  return { from: found.parts[first].start, to: found.parts[last].start + found.parts[last].node.length };
}

// What the card of the word { start, end, word } of an answer's box shows: the three levels with their places, and the word's mark when reading help
// has one for it. `words`: the marks of the turn.
export function spotOf(root, found, { start, end, word }, words = []) {
  const paragraph = blockSpan(found, start);
  const block = found.text.slice(paragraph.from, paragraph.to).replace(/\n/g, ' ');
  const around = sentenceRange(block, start - paragraph.from);
  const sentence = { start: paragraph.from + around.from, end: paragraph.from + around.to };
  const mark = placeItems(found.text, words, skippedAt(found)).find(place => place.start === start);
  const trimmed = span => {
    let { start: a, end: b } = span;
    while (a < b && /\s/.test(found.text[a])) a += 1;
    while (b > a && /\s/.test(found.text[b - 1])) b -= 1;
    return { start: a, end: b };
  };
  const spans = [{ start, end }, trimmed(sentence), trimmed({ start: paragraph.from, end: paragraph.to })];
  const own = squeeze(block.slice(around.from, around.to));
  return {
    root, word, spans,
    texts: [word, squeeze(found.text.slice(spans[1].start, spans[1].end)), squeeze(found.text.slice(spans[2].start, spans[2].end))],
    sentence: mark ? mark.item.sentence : own,
    nth: mark ? undefined : wordMatches(block, word, around.from, start - paragraph.from).length,
    mark: mark ? mark.item : null,
    // For "Ask about it" (English learning mode).
    drawn: own, drawnNth: wordMatches(block, word, around.from, start - paragraph.from).length, around: block,
  };
}

const LEFT_OUT = [['code blocks', '.h5-chat-code'], ['your messages', '.h5-chat-user'], ['steps', '.h5-chat-tool, .h5-chat-fold, .h5-chat-thinking, .h5-chat-todos']];

// What a selection holds of Claude's replies inside `area`: { paragraphs, left: the kinds left out, spot: the first piece's box and places }.
export function selectionParts(area, range) {
  const paragraphs = [];
  let spot = null;
  let last = null; // where the selected reply text ends: [node, offset]
  for (const box of area.querySelectorAll('.h5-chat-answer-text')) {
    if (!range.intersectsNode(box)) continue;
    const found = collect(box);
    let block = null;
    for (const part of found.parts) {
      if (!range.intersectsNode(part.node)) continue;
      const from = part.node === range.startContainer ? range.startOffset : 0;
      const to = part.node === range.endContainer ? range.endOffset : part.node.length;
      if (to <= from) continue;
      const text = part.node.data.slice(from, to);
      if (part.block === block) paragraphs[paragraphs.length - 1] += text;
      else paragraphs.push(text);
      block = part.block;
      last = [part.node, to];
      if (!spot && /[A-Za-z]/.test(text)) {
        const lead = text.length - text.trimStart().length;
        spot = { box, found, start: part.start + from + lead, end: part.start + from + lead + text.trim().length, word: text.trim() };
      }
    }
  }
  // A triple click ends its range at the start of what follows the paragraph, behind the steps in between: those are not selected.
  const taken = range.cloneRange();
  if (last && range.endOffset === 0) taken.setEnd(...last);
  const left = LEFT_OUT.filter(([, selector]) => [...area.querySelectorAll(selector)].some(node => taken.intersectsNode(node))).map(([name]) => name);
  return { paragraphs: paragraphs.map(squeeze).filter(text => /[A-Za-z]/.test(text)), left, spot };
}
