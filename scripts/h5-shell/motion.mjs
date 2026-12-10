// The one door of the page to the system's "reduce motion" setting (`prefers-reduced-motion: reduce`; "Motion" in docs/design/page-shell-and-columns.md).
// Every part of the page asks here instead of reading the media query itself (test/reduced-motion.test.js fails otherwise; the only other place is the
// global rule of public/css/h5.css). One media query list and one listener for the whole page: the theme (PageTheme.jsx) switches with it, and so does
// every part that decides in code (a glide, a spring, a smooth scroll).
//
// What the setting does: what moves or scales goes, what fades stays (short), and what follows the finger keeps following it (direct manipulation is
// not animation). The exceptions where motion carries the meaning (a progress spinner, the terminal's cursor) are named in the global rule of h5.css.
import { useSyncExternalStore } from 'react';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
// The key of an `sx` (or styled) block that applies only with reduced motion: `{ transition: 'transform 120ms', [REDUCED]: { transition: 'none' } }`.
export const REDUCED = `@media ${REDUCED_MOTION_QUERY}`;
// The short opacity fade that replaces a slide, a grow or a zoom with reduced motion (dialogs, menus, popovers, sheets, snackbars, tooltips; theme.mjs
// `SoftFade`), in ms: long enough not to pop, too short to read as motion.
export const SOFT_FADE = { enter: 150, exit: 100 };
// A sheet that springs back to its place after a short drag, or settles after a drag that did not close it (sheet-drag.mjs); none with reduced motion.
export const SPRING_MS = 200;
export const SPRING_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

let list = null; // the MediaQueryList, made on first use
const listeners = new Set();
function changed() { for (const listener of [...listeners]) listener(); }
function media() {
  if (list) return list;
  const match = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia : null;
  if (!match) return null;
  try { list = match.call(globalThis, REDUCED_MOTION_QUERY); } catch { return null; }
  if (!list) return null;
  if (typeof list.addEventListener === 'function') list.addEventListener('change', changed);
  else if (typeof list.addListener === 'function') list.addListener(changed); // Safari before 14
  return list;
}

// Is reduce motion on now? false where the browser cannot say (no matchMedia: a test, an old engine).
export function prefersReducedMotion() {
  const query = media();
  return Boolean(query && query.matches);
}

// Calls `listener` whenever the setting changes; returns the function that stops it.
export function subscribeReducedMotion(listener) {
  media();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// The setting in a component, drawn again when it changes while the page is open.
export function useReducedMotion() {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
}

// For tests: forget the media query list, so the next question makes a new one (a fake `matchMedia`).
export function resetReducedMotionForTests() {
  if (list) {
    if (typeof list.removeEventListener === 'function') list.removeEventListener('change', changed);
    else if (typeof list.removeListener === 'function') list.removeListener(changed);
  }
  list = null;
  listeners.clear();
}

// The plain scripts of the page (public/js/h5.js) ask through `window.TAMotion`: the shell module runs before them (h5.html).
if (typeof window !== 'undefined') window.TAMotion = { reduced: prefersReducedMotion, subscribe: subscribeReducedMotion };
