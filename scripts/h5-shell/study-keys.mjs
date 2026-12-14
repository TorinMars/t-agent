// The physical keyboard of the study bubble ("The physical keyboard" in docs/design/study-spelling.md). Pure: no React, no DOM (test/study-keys.test.js).
// `keyAction(event, ctx)` turns one keydown into what the bubble does with it, or null when the key is not the bubble's (the browser keeps it).
//   event: the keydown's { key, keyCode, ctrlKey, metaKey, altKey, isComposing, repeat }.
//   ctx:   { phase (the session's phase), word (the word state shown, or null), target: 'container' (the bubble itself or something that is not a control),
//          'next' (the "Next word" button) or 'control' (any other button or field of the bubble) }.
// Answers: { type: 'char', ch } (a letter or a digit: the tile, or a wrong try), { type: 'undo' } (Backspace), { type: 'next' } (Enter on a finished word),
// { type: 'close' } (Escape), { type: 'tab', back } (Tab or Shift+Tab: the focus moves among the bubble's buttons and wraps, `tabTarget`), { type: 'skip' } / { type: 'back' }
// (ArrowRight / ArrowLeft: the wheel's two steps, while a word is shown), { type: 'swallow' } (the bubble's own key that does nothing now: it must not leak to the
// terminal or the page) or null.
import { isFinished } from './study-round-model.mjs';

const LETTER = /^[\p{L}\p{N}]$/u;

// A key the bubble never takes: with Ctrl, Meta or Alt held, while an input method composes, and the keys that are not its own (Home, Delete, function keys, ...).
const composing = event => event.isComposing === true || event.key === 'Process' || event.keyCode === 229;
const chord = event => Boolean(event.ctrlKey || event.metaKey || event.altKey);

export function keyAction(event, ctx) {
  if (!event || typeof event.key !== 'string' || chord(event) || composing(event)) return null;
  const { phase, word, target = 'container' } = ctx || {};
  const key = event.key;
  const round = phase === 'round' && word;
  // Tab moves the focus among the bubble's buttons (a small loop, like a dialog); a held Tab keeps moving, like the browser's own.
  if (key === 'Tab') return { type: 'tab', back: event.shiftKey === true };
  // A held key repeats: it is the bubble's key still, but it does nothing again (so holding a letter never burns the three tries).
  const act = action => (event.repeat ? { type: 'swallow' } : action);
  // The wheel's two steps on the arrows, only while a word is shown (the end screen and the others leave the arrows to the page).
  if (key === 'ArrowRight' || key === 'ArrowLeft') return round && !event.shiftKey ? act({ type: key === 'ArrowRight' ? 'skip' : 'back' }) : null;
  const named = key === 'Backspace' || key === 'Enter' || key === 'Escape';
  const single = [...key].length === 1;
  if (!named && !single) return null; // function keys, Shift on its own, Dead, ...
  // A held Enter or Space on a button would press it again and again (and on the button that the focus just moved to): it does nothing.
  if ((key === 'Enter' || key === ' ') && event.repeat && (target === 'control' || target === 'next')) return { type: 'swallow' };
  if (key === 'Escape') return act({ type: 'close' });
  if (key === 'Backspace') return round ? act({ type: 'undo' }) : null;
  if (key === 'Enter') {
    if (target === 'control') return null; // a button keeps its own Enter
    if (!round) return null;
    return isFinished(word) ? act({ type: 'next' }) : null; // while the word is spelled, Enter does nothing
  }
  // A character. Space on a button presses the button; everywhere else the characters belong to the bubble only while a word is shown.
  if (key === ' ' && (target === 'control' || target === 'next')) return null;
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

// The order of the tab stops of the bubble (the DOM order differs: the header's buttons come first there). While a word is spelled: the hint, I don't know, the speaker,
// the close button and "Next word"; the end screen: Done, Another round, the close button. Unknown ids go just before the close button.
export const STOP_ORDER = [
  'h5-study-hint', 'h5-study-idk', 'h5-study-speak', 'h5-study-more', 'h5-study-done', 'h5-study-another', 'h5-study-close-empty', 'h5-study-error-close', 'h5-study-retry',
  'h5-study-close', 'h5-study-next-word',
];
export function orderStops(ids) {
  const close = STOP_ORDER.indexOf('h5-study-close');
  const rank = id => { const at = STOP_ORDER.indexOf(id); return at < 0 ? close - 0.5 : at; };
  return [...ids].map((id, index) => ({ id, index })).sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index).map(item => item.id);
}
// Where Tab (or Shift+Tab with `back`) goes from the control `active` (an id, or null when the focus is on the bubble itself or on something that is no tab stop): the next
// stop of the order, wrapping at the ends; from nowhere the first (the last with Shift). null when there is no stop.
export function tabTarget(ids, active, back) {
  const order = orderStops(ids);
  if (!order.length) return null;
  const at = order.indexOf(active);
  if (at < 0) return back ? order[order.length - 1] : order[0];
  return order[(at + (back ? order.length - 1 : 1)) % order.length];
}

// The shortcut that opens the closed bubble (or takes it out of its chip) from anywhere on a computer while Study mode is on: Ctrl+Shift+S ("The open shortcut" in
// docs/design/study-spelling.md). `key` is the character, so a layout that moves the letter still works. Shift must be held; Meta and Alt never.
export const OPEN_SHORTCUT = 'Ctrl+Shift+S';
export function isOpenShortcut(event) {
  if (!event || typeof event.key !== 'string' || composing(event)) return false;
  return event.ctrlKey === true && event.shiftKey === true && !event.metaKey && !event.altKey && event.key.toLowerCase() === 's';
}
