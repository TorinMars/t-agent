// The physical keyboard of the study bubble ("The physical keyboard" in docs/design/study-spelling.md). Pure: no React, no DOM (test/study-keys.test.js).
// `keyAction(event, ctx)` turns one keydown into what the bubble does with it, or null when the key is not the bubble's (the browser keeps it).
//   event: the keydown's { key, keyCode, ctrlKey, metaKey, altKey, isComposing, repeat }.
//   ctx:   { phase (the session's phase), word (the word state shown, or null), target: 'container' (the bubble itself or something that is not a control),
//          'next' (the "Next word" button) or 'control' (any other button or field of the bubble) }.
// Answers: { type: 'char', ch } (a letter or a digit: the tile, or a wrong try), { type: 'undo' } (Backspace), { type: 'next' } (Enter on a finished word),
// { type: 'close' } (Escape), { type: 'swallow' } (the bubble's own key that does nothing now: it must not leak to the terminal or the page) or null.
import { isFinished } from './study-round-model.mjs';

const LETTER = /^[\p{L}\p{N}]$/u;

// A key the bubble never takes: with Ctrl, Meta or Alt held, while an input method composes, and the keys of moving around (Tab, arrows, function keys, ...).
const composing = event => event.isComposing === true || event.key === 'Process' || event.keyCode === 229;
const chord = event => Boolean(event.ctrlKey || event.metaKey || event.altKey);

export function keyAction(event, ctx) {
  if (!event || typeof event.key !== 'string' || chord(event) || composing(event)) return null;
  const { phase, word, target = 'container' } = ctx || {};
  const key = event.key;
  const round = phase === 'round' && word;
  const named = key === 'Backspace' || key === 'Enter' || key === 'Escape';
  const single = [...key].length === 1;
  if (!named && !single) return null; // Tab, the arrows, function keys, Shift on its own, Dead, ...
  // A held key repeats: it is the bubble's key still, but it does nothing again (so holding a letter never burns the three tries).
  const act = action => (event.repeat ? { type: 'swallow' } : action);
  if (key === 'Escape') return act({ type: 'close' });
  if (key === 'Backspace') return round ? act({ type: 'undo' }) : null;
  if (key === 'Enter') {
    if (target === 'control') return null; // a button keeps its own Enter
    if (!round) return null;
    return isFinished(word) ? act({ type: 'next' }) : null; // while the word is spelled, Enter does nothing
  }
  // A character. Space on a button presses the button; everywhere else the characters belong to the bubble only while a word is shown.
  if (key === ' ' && target === 'control') return null;
  if (!round) return null;
  if (!LETTER.test(key) || isFinished(word)) return { type: 'swallow' };
  return act({ type: 'char', ch: key });
}

// Which part of the bubble the keydown came from: the "Next word" button, another control, or the bubble (or a plain part of it).
export function targetKind(node, root, nextId = 'h5-study-next-word') {
  if (!node || node === root) return 'container';
  if (node.id === nextId) return 'next';
  const control = typeof node.closest === 'function' ? node.closest('button, a, input, select, textarea, [role="button"]') : null;
  return control && control !== root ? 'control' : 'container';
}
