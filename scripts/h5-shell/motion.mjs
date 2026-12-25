// The one door of the page to the system's "reduce motion" setting (`prefers-reduced-motion: reduce`; "Motion" in docs/design/page-motion.md).
// Every part of the page asks here instead of reading the media query itself (test/reduced-motion.test.js fails otherwise; the only other place is the
// global rule of public/css/h5.css). One media query list and one listener for the whole page: the theme (PageTheme.jsx) switches with it, and so does
// every part that decides in code (a glide, a spring, a smooth scroll).
//
// What the setting does: what moves or scales goes, what fades stays (short), and what follows the finger keeps following it (direct manipulation is
// not animation). The exceptions where motion carries the meaning (a progress spinner, the terminal's cursor) are named in the global rule of h5.css.
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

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

// ---- The page's motion ("Motion" in docs/design/page-motion.md) ----
// One small set of animations; the same change always moves the same way. The rules (test/motion-rules.test.js checks the sources, and
// scripts/test-h5-motion-browser.cjs the running page):
// - Only `transform` (and its parts `scale`, `translate`) and `opacity` are animated: the compositor draws them with no layout and no paint. A size change
//   (a row that comes or goes, a task's sessions that open) is FLIP: measured once, then the rows slide with a transform (list-motion.mjs).
// - Short and finite: MD2's durations and easing (below), exits shorter than enters. Nothing loops except a progress indicator while work really goes on.
//   An idle page runs no animation and no timer of ours.
// - Web Animations or CSS, never a per-frame script (requestAnimationFrame only follows a finger). No `will-change`: the browser promotes an element
//   while a transform or opacity animation runs on it and lets the layer go after.
// - Interruptible: a change in the middle starts from where things are seen. Never in the way: the state has already changed when motion starts and input
//   is never held; the terminal's own content and scroll never animate; typing never starts motion.
// - Reduce motion: nothing moves or scales, what comes fades in shortly, what goes is gone at once (`play`).

// MD2's easing curves (https://m2.material.io/design/motion/speed.html#easing): standard for a move on screen, decelerate for what comes in, accelerate
// for what goes.
export const EASING = { standard: 'cubic-bezier(0.4, 0, 0.2, 1)', decelerate: 'cubic-bezier(0, 0, 0.2, 1)', accelerate: 'cubic-bezier(0.4, 0, 1, 1)' };
// Durations in ms (MD2: about 100 ms for small feedback, 150 to 250 ms for elements, at most 300 ms for a full-screen change on a phone).
export const DURATION = {
  pulse: 160, // a value that changed (a count badge, a "needs you" mark): one small scale pulse
  rowEnter: 200, // a list row that comes: fades in from 4px above its place
  rowExit: 150, // a list row that goes: fades out where it was
  rowMove: 200, // the rows that make room or close the gap, or take their new places
  arrive: 150, // content that arrives after a placeholder was seen: a fade
  pageIn: 210, // a destination page that comes (MD2 fade through: the incoming part, from 92%)
  dim: 250, // the mouse handle that has rested for a while: it fades to a fainter disc (idle-fade.mjs)
  pageOut: 90, // a destination page that goes (MD2 fade through: the outgoing part)
  layerIn: 225, // a top layer that is pulled down (MD2: a sheet enters with the decelerate curve)
  layerOut: 195, // a top layer that goes back up (the accelerate curve)
};
export const PAGE_SCALE = 0.92; // MD2 fade through: the incoming page grows from 92%
export const ROW_SHIFT_PX = 4; // a row that comes starts this far above its place
// Every animation of ours has this id prefix and its kind (`h5-motion:row-enter`), so a test (and DevTools) tells ours from MUI's and the browser's.
export const MOTION_ID = 'h5-motion';
// Is this Animation one of ours (of `kind`, when given)?
export const isOurs = (animation, kind) => Boolean(animation) && typeof animation.id === 'string' && (kind ? animation.id === `${MOTION_ID}:${kind}` : animation.id.startsWith(`${MOTION_ID}:`));

const TRANSFORMS = new Set(['transform', 'scale', 'translate', 'rotate']);
// Can motion run on this element now? Not on a hidden page (nothing would be seen), not on an element that is not drawn, not without Web Animations.
export function canAnimate(el) {
  if (!el || typeof el.animate !== 'function' || !el.isConnected) return false;
  if (typeof document !== 'undefined' && document.hidden) return false;
  return el.getClientRects().length > 0;
}

// Plays one animation of ours on `el` with Web Animations: `kind` names it, `keyframes` change only transform and opacity. With reduce motion the
// transform keyframes go and what is left is a fade of at most SOFT_FADE.enter (nothing when nothing is left), and an exit (`exit: true`, something
// that goes) is not played at all: it is gone at once. Returns the Animation, or null.
export function play(el, kind, keyframes, { duration, easing = EASING.standard, exit = false, fill } = {}) {
  if (!canAnimate(el)) return null;
  let frames = keyframes;
  let ms = duration;
  if (prefersReducedMotion()) {
    if (exit) return null;
    frames = keyframes.map(frame => Object.fromEntries(Object.entries(frame).filter(([name]) => !TRANSFORMS.has(name))));
    if (!frames.some(frame => 'opacity' in frame)) return null;
    ms = Math.min(duration, SOFT_FADE.enter);
  }
  const animation = el.animate(frames, { duration: ms, easing, ...(fill ? { fill } : {}) });
  animation.id = `${MOTION_ID}:${kind}`;
  return animation;
}
// The animation of that kind of ours that runs on `el`, if any.
export const running = (el, kind) => (el && typeof el.getAnimations === 'function' ? el.getAnimations().find(animation => animation.id === `${MOTION_ID}:${kind}` && animation.playState === 'running') : null) || null;

// A value that changed (a count badge, a "needs you" mark): one small pulse of the element's own `scale` (not `transform`: a badge is placed with one),
// never a loop. A pulse that still runs is not started again.
export function pulse(el) {
  if (!el || running(el, 'pulse')) return null;
  return play(el, 'pulse', [{ scale: '1' }, { scale: '1.25' }, { scale: '1' }], { duration: DURATION.pulse, easing: EASING.standard });
}
// Pulses the element `find()` gives when `value` changes to another value that `when(value, before)` accepts (by default: from one shown value to
// another; the first appearance has MUI's own entrance). Not on the first drawing.
export function usePulse(find, value, when = (now, before) => Boolean(now) && Boolean(before) && now !== before) {
  const last = useRef(value);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = value;
    if (before !== value && when(value, before)) pulse(find());
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps -- `find` and `when` are read when the value changes
}

// Content that arrived after a placeholder was seen: a short fade instead of a pop.
export function arrive(el) {
  return play(el, 'arrive', [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.arrive, easing: EASING.decelerate });
}

// ---- Destination pages: MD2 fade through ----
// A page that comes fades in and grows from 92%; a page that goes fades out quickly where it is. A page that holds terminals (the columns view) only
// fades: scaling their canvases would cost more and blur their text. The page under (Sessions, the terminal) never moves.
export function pageIn(el, { scale = true } = {}) {
  const frames = scale ? [{ opacity: 0, transform: `scale(${PAGE_SCALE})` }, { opacity: 1, transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }];
  return play(el, 'page-in', frames, { duration: DURATION.pageIn, easing: EASING.decelerate });
}
// A top layer drawn as a plain element (the mind map's, "The layers" in docs/design/page-motion.md): it slides down from above its place and fades in with it (only
// `transform` and `opacity`), and goes back up the same way. With reduce motion only the fade is left (`play`).
export function layerIn(el) {
  return play(el, 'layer-in', [{ transform: 'translateY(-100%)', opacity: 0.6 }, { transform: 'none', opacity: 1 }], { duration: DURATION.layerIn, easing: EASING.decelerate });
}
export function layerOut(el) {
  return play(el, 'layer-out', [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0.6 }], { duration: DURATION.layerOut, easing: EASING.accelerate, exit: true });
}
export function pageOut(el) {
  return play(el, 'page-out', [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.pageOut, easing: EASING.accelerate, exit: true });
}

// ---- A computer's panel ("The panel" in docs/design/page-navigation.md) ----
// It comes down from the top edge over the session page and goes back up: only `transform`, the durations and curves of a top layer. The same functions move
// MUI's panels (PanelDrop.jsx), the plate under them (PanelPlate.jsx) and the mind maps' plain view (public/js/h5.js). While an element travels it carries
// `data-panel-moving` (its shadow, where it has none of its own). With reduce motion all of it is immediate (`play` drops the transforms).
const PANEL_ABOVE = 'translateY(-100%)';
const PANEL_UNDER_Z = '1199'; // a panel that is being replaced: under the panels (the theme's drawer, 1200), over the plate (1198)
export const PANEL_HOLD_MS = 4000; // the longest a replaced panel waits for the new one (a screen whose code does not come)
let opening = null; // the plate of the open panel: { plate, covered: a panel has been shown on it }
const held = new Map(); // replaced panels that stay until the new one has arrived: element -> { done, zIndex, timer }

const panelAnimations = el => (typeof el.getAnimations === 'function' ? el.getAnimations().filter(a => isOurs(a, 'panel-in') || isOurs(a, 'panel-out')) : []);
// The transform the element is drawn with now, or null.
function seenTransform(el) {
  const transform = getComputedStyle(el).transform;
  return transform && transform !== 'none' ? transform : null;
}
function travel(el, kind, from, to, options) {
  const animation = play(el, kind, [{ transform: from }, { transform: to }], options);
  if (!animation) return null;
  el.setAttribute('data-panel-moving', '');
  if (animation.addEventListener) animation.addEventListener('finish', () => el.removeAttribute('data-panel-moving'));
  return animation;
}
function unhold(el) {
  const entry = held.get(el);
  if (!entry) return null;
  held.delete(el);
  clearTimeout(entry.timer);
  return entry;
}
// A replaced panel that is opened again before the new one has arrived: it is no longer held. Returns whether it was.
export function panelUnhold(el) {
  const entry = unhold(el);
  if (!entry) return false;
  el.style.zIndex = entry.zIndex;
  el.inert = false;
  return true;
}
// The new panel has arrived: the ones it replaced are taken away (`except`: the element that arrived, which may itself have been replaced meanwhile).
function releaseHeld(except) {
  for (const el of [...held.keys()]) {
    if (except && el.contains(except)) continue;
    unhold(el).done();
  }
}

// The plate of the panel is drawn (`el`) or taken away (null). A plate that comes while no panel was open slides down at once.
export function panelPlate(el, { switching = false } = {}) {
  if (!el) { opening = null; releaseHeld(); return; }
  opening = { plate: el, covered: switching };
  if (!switching) travel(el, 'panel-in', PANEL_ABOVE, 'none', { duration: DURATION.layerIn, easing: EASING.decelerate });
}

// A panel is shown. It comes down from above the window, or from where it is seen when it was on its way up. The first panel of an opening belongs to the
// plate's slide: while that runs it joins it at the same progress, and after it has ended it is shown in place, so the opening is seen once. A panel that takes
// another's place (`switching`) or lies over one (a page over Settings) always slides. `inPlace`: it was held where it is (`panelUnhold`) and stays there.
export function panelIn(el, { switching = false, inPlace = false } = {}) {
  if (!el) return null;
  const mine = panelAnimations(el);
  const from = mine.length ? seenTransform(el) : null;
  for (const animation of mine) animation.cancel();
  el.removeAttribute('data-panel-moving');
  let at = 0;
  let slide = !inPlace || Boolean(from);
  if (slide && !from && !switching && opening) {
    const plate = panelAnimations(opening.plate).find(animation => animation.playState !== 'finished'); // its slide has not ended
    if (plate) at = plate.currentTime || 0;
    else if (!opening.covered) slide = false;
  }
  if (opening) opening.covered = true;
  const animation = slide ? travel(el, 'panel-in', from || PANEL_ABOVE, 'none', { duration: DURATION.layerIn, easing: EASING.decelerate }) : null;
  if (!animation) { releaseHeld(el); return null; }
  if (at) animation.currentTime = at;
  animation.addEventListener?.('finish', () => releaseHeld(el));
  return animation;
}

// A panel is closed: it goes back up out of the top edge and stays there (`fill`) until it is taken away. Returns the Animation, or null (immediate).
export function panelOut(el) {
  if (!el) return null;
  const from = seenTransform(el) || 'none';
  for (const animation of panelAnimations(el)) animation.cancel();
  return travel(el, 'panel-out', from, PANEL_ABOVE, { duration: DURATION.layerOut, easing: EASING.accelerate, exit: true, fill: 'forwards' });
}

// A panel whose place another one takes: it stays where it is, inert and under the new one, until that one has arrived; then `done` takes it away.
export function panelHold(el, done) {
  if (!el || prefersReducedMotion() || (typeof document !== 'undefined' && document.hidden)) { done(); return; }
  unhold(el);
  held.set(el, { done, zIndex: el.style.zIndex, timer: setTimeout(() => { if (unhold(el)) done(); }, PANEL_HOLD_MS) });
  el.inert = true;
  el.style.zIndex = PANEL_UNDER_Z;
}

// A plain element that was taken out of view and stays in the page (the mind map's): nothing of a panel's motion is left on it.
export function panelClear(el) {
  unhold(el);
  for (const animation of panelAnimations(el)) animation.cancel();
  el.removeAttribute('data-panel-moving');
}

// A page that is drawn while it is open and kept for its exit: `present` stays true after `open` turned false until `done()` (its exit ended). With
// reduce motion nothing is kept: an exit is not played, so the page goes with the state, in the same drawing.
export function usePresence(open) {
  const reduce = useReducedMotion();
  const [kept, setKept] = useState(open);
  if (open && !kept) setKept(true);
  if (!open && kept && reduce) setKept(false);
  const done = useCallback(() => setKept(false), []);
  return [open || (kept && !reduce), done];
}

// The motion of a destination page drawn as a plain element (not a MUI modal, which has its transition: theme.mjs `FadeThrough`), found by its id: it
// fades through in when `open` turns on (also when first drawn open) and fades out when `open` turns off, then `done` takes it away. The state has
// changed already; the page that goes is inert. Opened again while it goes, it comes back from where it is seen. `enabled: false` where the same page
// is a MUI modal (a phone).
export function usePageMotion(open, id, done, { scale = true, enabled = true } = {}) {
  useLayoutEffect(() => {
    if (!enabled) return undefined; // drawn as a MUI modal here (a phone): its transition does it
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (open) {
      if (el) {
        el.inert = false;
        const out = running(el, 'page-out');
        if (out) out.reverse(); // back to fully shown from where it is
        else pageIn(el, { scale });
      }
      return undefined;
    }
    const animation = el ? pageOut(el) : null;
    if (!animation) { done(); return undefined; }
    el.inert = true;
    let live = true;
    animation.onfinish = () => { if (live) done(); };
    // Opened again (then `done` changes nothing: it is open) or the page drawn another way meanwhile (the window got wide): it is not kept.
    return () => { if (live) { live = false; done(); } };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- `id`, `done` and `scale` are fixed for a page
}

// A page of a destination that lies over its first page (a group of Settings, a mode of Learn, on a phone): when the destination goes (`open` turns
// off) it fades out with it, inert, instead of staying whole until the destination is taken away.
export function useLeaveWith(open, ids) {
  useLayoutEffect(() => {
    if (open || typeof document === 'undefined') return;
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && getComputedStyle(el).visibility !== 'hidden' && pageOut(el)) el.inert = true; // a page that is not open is left alone
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- the ids are fixed
}

// The plain scripts of the page (public/js/h5.js) ask through `window.TAMotion`: the shell module runs before them (h5.html). `pageIn` / `pageOut`
// give the full-window mind map the destinations' motion.
if (typeof window !== 'undefined') window.TAMotion = { reduced: prefersReducedMotion, subscribe: subscribeReducedMotion, pageIn, pageOut, layerIn, layerOut, panelIn, panelOut, panelHold, panelClear };
