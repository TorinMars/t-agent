// The pairs of the whole translation: where each English sentence stands in the drawn reply, and which pair is lit ("Reading help" in
// docs/design/claude-chat-page.md). No React and no page: test/claude-chat-line-translation.test.js runs it in Node.
import { plainSentence, skeleton } from './reading-help.mjs';

const WORDLIKE = /[\p{L}\p{N}]/u;
const END = /[.!?:;,)\]"'\u2019\u201d]/;

// Where each sentence ({ id, en }) stands in the drawn `texts` (one string per answer row, in page order): Map id -> { row, start, end }. The
// sentences come in the order of the reply, so each is looked for after the one before it (then from the start); one that is not there is left out.
export function locate(texts, sentences) {
  const hays = texts.map(skeleton);
  const found = new Map();
  let row = 0;
  let from = 0;
  for (const { id, en } of sentences) {
    const needle = skeleton(plainSentence(en)).out;
    if (!needle) continue;
    const search = (atRow, atPlace) => {
      for (let r = atRow; r < hays.length; r += 1) {
        const { out, at } = hays[r];
        for (let i = out.indexOf(needle, r === atRow ? atPlace : 0); i >= 0; i = out.indexOf(needle, i + 1)) {
          const start = at[i];
          const end = at[i + needle.length - 1] + 1;
          // Not the middle of a word ("yes" in "eyes").
          if (!WORDLIKE.test(texts[r][start - 1] || '') && !WORDLIKE.test(texts[r][end] || '')) return { r, i, start, end };
        }
      }
      return null;
    };
    const hit = search(row, from) || search(0, 0);
    if (!hit) continue;
    let { end } = hit;
    while (end < texts[hit.r].length && END.test(texts[hit.r][end])) end += 1;
    found.set(id, { row: hit.r, start: hit.start, end });
    row = hit.r;
    from = hit.i + needle.length;
  }
  return found;
}

// The sentence that holds the place `offset` of a row, or null.
export function sentenceHolding(places, row, offset) {
  for (const [id, place] of places) if (place.row === row && offset >= place.start && offset < place.end) return id;
  return null;
}

// Every paired sentence of the pieces, with its id "piece.block.sentence", in order.
export function sentencesOf(parts) {
  const list = [];
  parts.forEach((part, p) => (part.type === 'piece' && part.blocks ? part.blocks : []).forEach((block, b) => block.sentences.forEach((sentence, s) => {
    if (sentence.pair) list.push({ id: `${p}.${b}.${s}`, en: sentence.en });
  })));
  return list;
}

// What is lit: the pointed-at pair, else the open word's sentence, else the tapped one.
export const litOf = ({ hover = null, word = null, pin = null }) => hover || word || pin;
// A tap on the pinned pair, or away from every pair, clears it.
export const pinAfterTap = (pin, hit) => (!hit || (pin && pin.id === hit.id) ? null : hit);
// Where the partner is, seen from the conversation's box: 'above', 'below' or ''.
export const outOfView = (rect, view, slack = 8) => (!rect ? '' : rect.bottom < view.top + slack ? 'above' : rect.top > view.bottom - slack ? 'below' : '');

// ---- What the rows and the translation share ----
// The answer boxes of each turn, the lit English sentence, and the hit test of a shown translation.
export function createPairStore() {
  const roots = new Map(); // turn -> Set of elements
  const hits = new Map(); // turn -> (event) => boolean
  const listeners = new Set();
  let lit = null; // { turn, root, start, end }
  const emit = () => { for (const listener of listeners) listener(); };
  return {
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    lit: () => lit,
    light(next) {
      if (lit === next || (lit && next && lit.turn === next.turn && lit.root === next.root && lit.start === next.start && lit.end === next.end)) return;
      lit = next;
      emit();
    },
    add(turn, root) {
      if (!roots.has(turn)) roots.set(turn, new Set());
      roots.get(turn).add(root);
      emit();
      return () => { const set = roots.get(turn); if (set && set.delete(root)) { if (!set.size) roots.delete(turn); emit(); } };
    },
    roots: turn => [...(roots.get(turn) || [])],
    // A tap that falls on a paired sentence is the translation's: the answer's tap menu does not open for it.
    hitTest(turn, test) { hits.set(turn, test); return () => { if (hits.get(turn) === test) hits.delete(turn); }; },
    onSentence: (turn, event) => Boolean(hits.get(turn) && hits.get(turn)(event)),
  };
}
export const pairs = createPairStore();
