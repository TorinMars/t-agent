// The title of a mind map follows its root topic while the two are the same ("The title follows the root topic" in docs/design/mind-maps.md).
// One pure rule for the two places that apply it, so they never disagree: the page (scripts/mindmap/app.js, bundled by esbuild), when the editor
// reports a change, and the server (services/mindmap.js `update`), for a save that sends map data without a title (`tcli mindmap topic edit <map> root`
// and every other topic command). Node built-ins only, no dependencies.
//
// Rule: when the root topic's text changes and the title was equal to the old root text (both as a title: one line, trimmed, at most 200
// characters), the title becomes the new root text. A title the person set to something else stays (the two are independent until they are made
// equal again); an empty root never empties the title. A rename never changes the root.
'use strict';

const TITLE_CHARS = 200;
const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

// Text as a map title: line breaks become spaces, trimmed, at most 200 characters (code points). Empty when nothing is left.
function clipTitle(value) {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  return [...text.replace(LINE_BREAKS, ' ').trim()].slice(0, TITLE_CHARS).join('').trim();
}

// The root topic's text of a stored map document; `fallback` (the title) for a map the page never saved (no data: its root is the title).
function rootTextOf(data, fallback = '') {
  if (!data || typeof data !== 'object') return String(fallback || '');
  const root = data.nodeData;
  return root && typeof root.topic === 'string' ? root.topic : '';
}

// The title after the root topic's text went from `oldRoot` to `newRoot`.
function titleAfterRootEdit(title, oldRoot, newRoot) {
  const next = clipTitle(newRoot);
  if (!next) return title;
  if (clipTitle(title) !== clipTitle(oldRoot)) return title;
  return next;
}

module.exports = { TITLE_CHARS, clipTitle, rootTextOf, titleAfterRootEdit };
