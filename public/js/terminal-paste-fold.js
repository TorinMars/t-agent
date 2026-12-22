// A long paste in the text box of the bottom bar is folded into a short marker, as Claude Code's own prompt does ("Pasted text in the text box" in
// docs/design/page-terminal-and-bottom-bar.md). The box holds the marker as plain text, the same in every interface language because a draft is shared between
// devices; the pasted text is kept beside the box as a block ({ "<n>": text }). Pure rules only; h5.js wires them (`TAPasteFold`).
// The marker of a block is derived from its number and its text, so a marker edited by hand, or one without a block, is plain text.
(function (root) {
  const PASTE_FOLD_LINES = 4; // a paste with more lines than this is folded
  const PASTE_FOLD_CHARS = 800; // so is a paste with more characters than this
  const ANY_MARKER = /\[Pasted text #([1-9]\d{0,3})(?: \+\d+ lines)?\]/g;

  const normalize = raw => String(raw).replace(/\r\n?|\u2028|\u2029/g, '\n');
  function folds(raw) {
    const text = normalize(raw);
    return text.length > PASTE_FOLD_CHARS || text.replace(/\n$/, '').split('\n').length > PASTE_FOLD_LINES;
  }
  function markerFor(n, block) {
    const breaks = normalize(block).split('\n').length - 1;
    return breaks ? `[Pasted text #${n} +${breaks} lines]` : `[Pasted text #${n}]`;
  }
  const owns = (blocks, n) => Boolean(blocks) && Object.prototype.hasOwnProperty.call(blocks, n);
  // The markers of `text` that have their block: [{ n, from, to }].
  function find(text, blocks) {
    const out = [];
    for (const match of String(text).matchAll(ANY_MARKER)) {
      const n = match[1];
      if (owns(blocks, n) && markerFor(n, blocks[n]) === match[0]) out.push({ n, from: match.index, to: match.index + match[0].length });
    }
    return out;
  }
  // The blocks whose marker is in the text: what is sent and what goes into the draft. A block whose marker is gone is not in it.
  function attached(text, blocks) {
    const out = {};
    for (const { n } of find(text, blocks)) out[n] = blocks[n];
    return out;
  }
  // Every block at the place of its marker, in one pass (a marker written inside a block stays as it is).
  function expand(text, blocks) {
    const source = String(text);
    let out = '';
    let done = 0;
    for (const { n, from, to } of find(source, blocks)) { out += source.slice(done, from) + blocks[n]; done = to; }
    return out + source.slice(done);
  }
  // The box without its markers, for what keeps the person's sentence (the study cards).
  function strip(text, blocks) {
    const source = String(text);
    let out = '';
    let done = 0;
    for (const { from, to } of find(source, blocks)) { out += source.slice(done, from); done = to; }
    return done ? (out + source.slice(done)).replace(/[ \t]{2,}/g, ' ').trim() : source;
  }
  // A new block for a paste into `box`. `blocks` keeps the dropped ones too (undo may bring a marker back), so numbers go on from the highest; after the box
  // was emptied (`emptied`) and while no marker of an old block is in it, they start again at 1. { blocks, marker }.
  function add(box, blocks, emptied, raw) {
    const kept = emptied && !find(box, blocks).length ? {} : { ...blocks };
    const n = Object.keys(kept).reduce((most, key) => Math.max(most, Number(key)), 0) + 1;
    const block = normalize(raw);
    kept[n] = block;
    return { blocks: kept, marker: markerFor(n, block) };
  }
  // The marker that ends at the caret (`backward`, for Backspace) or starts at it (Delete): { from, to }, or null.
  function markerAt(text, caret, blocks, backward) {
    const hit = find(text, blocks).find(item => (backward ? item.to : item.from) === caret);
    return hit ? { from: hit.from, to: hit.to } : null;
  }
  // The translation of a box with markers: each marker of the source is in it as often as in the source, so no block goes twice; one that the translator lost
  // or changed is added at the end on a line of its own, so nothing is lost.
  function restore(translation, source, blocks) {
    const wanted = new Map();
    for (const { n } of find(source, blocks)) wanted.set(n, (wanted.get(n) || 0) + 1);
    const text = String(translation);
    let out = '';
    let done = 0;
    for (const { n, from, to } of find(text, blocks)) {
      const left = wanted.get(n);
      if (left === undefined) continue; // not a marker of this source: left as written
      if (left > 0) { wanted.set(n, left - 1); continue; }
      out += text.slice(done, from);
      done = to;
    }
    out += text.slice(done);
    for (const [n, left] of wanted) if (left > 0) out = `${out.replace(/\n+$/, '')}\n${markerFor(n, blocks[n])}`;
    return out;
  }

  const pure = { PASTE_FOLD_LINES, PASTE_FOLD_CHARS, normalize, folds, markerFor, find, attached, expand, strip, add, markerAt, restore };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  else root.TAPasteFold = pure;
}(typeof window !== 'undefined' ? window : globalThis));
