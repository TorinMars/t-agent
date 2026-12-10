import { useLayoutEffect, useRef } from 'react';
import { DURATION, EASING, ROW_SHIFT_PX, arrive, canAnimate, isOurs, play, prefersReducedMotion } from './motion.mjs';
import { planListMotion, remainingOffset } from './list-motion-plan.mjs';

// The motion of a list whose rows come, go and change places while it is shown ("List motion" in docs/design/page-motion.md): the task list
// and its sessions, the Recent tab, T-Attention's groups. One hook, one way: a row that comes fades in from 4px above, a row that goes fades out where
// it was, and the rows around slide to their new places (FLIP: their places are measured once after each drawing, then a transform slides them from
// where they were seen; no height, top or margin is animated). A task's sessions that open or close are the same: the session rows come or go and the
// tasks below slide. The plan (which rows, how far) is list-motion-plan.mjs.
//
// spec:
//   rows    a selector of the rows (rows inside rows, such as session rows in a task row, are found and move with their parent)
//   key     el -> the row's stable key (a data attribute)
//   quiet   a value that changes when the list changes for a reason that must not animate: a search typed, a filter or a tab chosen. While it
//           changes, the list changes at once.
//   strip   attributes taken off a leaving row's copy, so nothing that looks for the rows finds it (its ids always go)
//   scroller  a selector of the box the list scrolls in, when it is not the list itself (only the rows near the shown part animate)
// The list element (`listRef`) holds the rows and is `position: relative` (a leaving row is drawn in it at its old place).
//
// Nothing animates on the first drawing, on a hidden page, with more than LIST_MOTION_MAX rows to animate (the list changes at once), while a row is
// dragged (list-drag.jsx owns the motion then, and its own slide after a drop is left alone), or after the list's width changed. Reduce motion: rows
// that come fade in, rows that go and rows that move change at once.
const moves = new WeakMap(); // row element -> { animation, from }: its running slide
const ARRIVE_AFTER_MS = 120; // rows that come into an empty list more than this after it was first drawn: a placeholder was seen, so they fade in

function measure(list, selector, keyOf) {
  const rows = new Map();
  for (const el of list.querySelectorAll(selector)) {
    if (el.closest('[data-motion-ghost]')) continue;
    const key = keyOf(el);
    if (key == null || rows.has(key)) continue;
    let top = 0;
    let left = 0;
    let node = el;
    while (node && node !== list) { top += node.offsetTop; left += node.offsetLeft; node = node.offsetParent; }
    if (node !== list) { // the list is not the offset parent: from the boxes (a transform running on the row counts then)
      const box = el.getBoundingClientRect();
      const frame = list.getBoundingClientRect();
      top = box.top - frame.top - list.clientTop + list.scrollTop;
      left = box.left - frame.left - list.clientLeft + list.scrollLeft;
    }
    const outer = el.parentElement && el.parentElement.closest(selector);
    rows.set(key, { top, left, width: el.offsetWidth, height: el.offsetHeight, parent: outer && list.contains(outer) ? keyOf(outer) : null, node: el });
  }
  return rows;
}

// How far a row still is from its place by a slide of ours that runs.
function slidBy(el) {
  const running = moves.get(el);
  if (!running || running.animation.playState !== 'running') return 0;
  return remainingOffset(running.from, running.animation.effect.getComputedTiming().progress);
}
function stopMove(el) {
  const running = moves.get(el);
  if (running) { running.animation.cancel(); moves.delete(el); }
}
// Another slide runs on the row (list-drag.jsx after a drop): leave the row to it.
const busy = el => el.getAnimations().some(animation => !isOurs(animation) && animation.playState === 'running' && !('transitionProperty' in animation));

function moveRow(el, from) {
  stopMove(el);
  if (busy(el)) return;
  // A row that still fades in ends its fade now: two slides of one transform at once would leave the compositor (and jump).
  for (const animation of el.getAnimations()) if (isOurs(animation, 'row-enter')) animation.finish();
  const animation = play(el, 'row-move', [{ transform: `translate3d(0, ${from}px, 0)` }, { transform: 'none' }], { duration: DURATION.rowMove, easing: EASING.standard });
  if (!animation) return;
  moves.set(el, { animation, from });
  animation.onfinish = animation.oncancel = () => { if (moves.get(el)?.animation === animation) moves.delete(el); };
}

function enterRow(el, opacity = 0) {
  return play(el, 'row-enter', [{ opacity, transform: `translate3d(0, ${-ROW_SHIFT_PX}px, 0)` }, { opacity: 1, transform: 'none' }], { duration: DURATION.rowEnter, easing: EASING.decelerate });
}

// A row that went: its own element (React is done with it) is drawn again where it was, under the rows, and fades out; then it is gone. It is inert,
// hidden from assistive technology, and keeps no id or key attribute, so nothing that looks for rows finds it.
function leaveRow(list, row, strip, ghosts, key) {
  const el = row.node;
  if (el.isConnected || prefersReducedMotion()) return;
  for (const node of [el, ...el.querySelectorAll('[id]')]) node.removeAttribute('id');
  for (const node of [el, ...el.querySelectorAll(strip.map(name => `[${name}]`).join(',') || '*:not(*)')]) for (const name of strip) node.removeAttribute(name);
  el.setAttribute('data-motion-ghost', '');
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  Object.assign(el.style, {
    position: 'absolute', top: `${row.top}px`, left: `${row.left}px`, width: `${row.width}px`, height: `${row.height}px`, margin: '0', boxSizing: 'border-box', pointerEvents: 'none',
  });
  list.insertBefore(el, list.firstChild); // first: the rows that slide over its place are drawn above it
  const animation = play(el, 'row-exit', [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.rowExit, easing: EASING.accelerate, exit: true });
  if (!animation) { el.remove(); return; }
  ghosts.set(key, { el, animation });
  const done = () => { el.remove(); if (ghosts.get(key)?.el === el) ghosts.delete(key); };
  animation.onfinish = animation.oncancel = done;
}

// The part of the list that is shown, in its own coordinates: its own scroll, or that of the box it scrolls in (`spec.scroller`, a selector).
function shownPart(list, scroller) {
  if (!scroller || scroller === list) return { top: list.scrollTop, bottom: list.scrollTop + list.clientHeight };
  const top = scroller.getBoundingClientRect().top + scroller.clientTop - list.getBoundingClientRect().top;
  return { top, bottom: top + scroller.clientHeight };
}

export function useListMotion(listRef, spec) {
  const memo = useRef({ list: null, rows: null, quiet: undefined, width: 0, since: 0, ghosts: new Map() });
  useLayoutEffect(() => {
    const list = listRef.current;
    const m = memo.current;
    if (!list) { m.list = null; m.rows = null; return; }
    if (m.list !== list) { m.list = list; m.rows = null; m.since = performance.now(); }
    const before = m.rows;
    const after = measure(list, spec.rows, spec.key);
    const width = list.clientWidth;
    const calm = !before || m.quiet !== spec.quiet || m.width !== width || !canAnimate(list) || list.querySelector('[data-drag-slot]');
    m.rows = after;
    m.quiet = spec.quiet;
    m.width = width;
    if (calm) return;
    if (!before.size) { // rows came into an empty list (the first answer after a placeholder, or a first row)
      if (after.size && performance.now() - m.since > ARRIVE_AFTER_MS) arrive(list);
      return;
    }
    const shown = new Map();
    for (const [key, row] of after) { const by = slidBy(row.node); if (by) shown.set(key, by); }
    const plan = planListMotion(before, after, { view: shownPart(list, spec.scroller ? list.closest(spec.scroller) : null), shown });
    for (const key of plan.stop) stopMove(after.get(key).node);
    if (plan.tooMany) return;
    for (const key of plan.leave) leaveRow(list, before.get(key), spec.strip || [], m.ghosts, key);
    for (const { key, from } of plan.move) moveRow(after.get(key).node, from);
    for (const key of plan.enter) {
      const ghost = m.ghosts.get(key); // the row comes back while its copy still fades (Undo): it starts from the copy's opacity
      let opacity = 0;
      if (ghost) { opacity = Number(getComputedStyle(ghost.el).opacity) || 0; ghost.animation.cancel(); }
      enterRow(after.get(key).node, opacity);
    }
  });
}
