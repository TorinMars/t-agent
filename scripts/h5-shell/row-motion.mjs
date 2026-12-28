import { useEffect, useLayoutEffect, useRef } from 'react';
import { DURATION, EASING, SOFT_FADE, canAnimate, isOurs, play, prefersReducedMotion } from './motion.mjs';

// The motion of the Recent row's tiles when their order changes ("Order" in "Recent row", docs/design/session-switcher.md): FLIP on the horizontal axis,
// the sideways counterpart of list-motion.mjs. After each drawing the tiles' places are read; a tile whose place on the screen changed slides there from
// where it was seen (also out of a slide that still runs), by its `transform` alone, so the compositor moves it while the page is busy. The tile that
// becomes current and comes to the front passes over the others, and a scrolled row goes back to its start in the same movement. A new tile fades in, one
// that went fades out where it was. Reduce motion: everything is in place at once, with a short fade.
//
// Nothing animates on the first drawing, on a hidden page, or right after the page was opened or came back from the background and the person has not
// touched it since (the order then only catches up with the shared list).
const TILE = '.h5-recent-tile';
const CALM_MS = 3000;
const MARGIN_PX = 48;

const shiftOf = node => {
  const value = getComputedStyle(node).transform;
  return value && value !== 'none' ? new DOMMatrixReadOnly(value).m41 : 0;
};
const answered = () => {
  const store = window.TAPageState;
  return !store || !store.answered || store.answered() || (store.supported && store.supported() === false);
};
const slides = node => node.getAnimations().filter(animation => isOurs(animation, 'tile-move'));
function toFront(node) {
  node.setAttribute('data-front', '');
  node.style.zIndex = '1';
}
function fromFront(node) {
  node.removeAttribute('data-front');
  node.style.zIndex = '';
}

// A tile that went: its own element (React is done with it) is drawn again where it was, under the others, and fades out. It keeps nothing a selector or
// assistive technology would find it by.
function leave(box, { node, left }) {
  if (node.isConnected || prefersReducedMotion()) return;
  for (const el of [node, ...node.querySelectorAll('*')]) {
    for (const name of el.getAttributeNames()) if (name.startsWith('aria-') || ['id', 'title', 'data-key', 'data-terminal', 'data-current', 'data-status', 'data-held'].includes(name)) el.removeAttribute(name);
    el.classList.remove('h5-recent-tile', 'h5-recent-circle', 'h5-recent-label');
  }
  fromFront(node);
  node.setAttribute('data-motion-ghost', '');
  node.setAttribute('aria-hidden', 'true');
  node.inert = true;
  Object.assign(node.style, { position: 'absolute', left: `${left}px`, top: '0', pointerEvents: 'none' });
  box.insertBefore(node, box.firstChild);
  const animation = play(node, 'tile-exit', [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.rowExit, easing: EASING.accelerate, exit: true, fill: 'forwards' });
  if (!animation) { node.remove(); return; }
  animation.onfinish = animation.oncancel = () => node.remove();
}

// `boxRef`: the row's scrolling box (`position: relative`); `current`: the key of the current tile. -> { scrolled() }, to be called on every scroll.
export function useRowMotion(boxRef, { current }) {
  const memo = useRef({ tiles: null, scroll: 0, current: '', calmUntil: 0, api: null });
  const m = memo.current;
  if (!m.api) m.api = { scrolled: () => { if (boxRef.current) m.scroll = boxRef.current.scrollLeft; } };
  useEffect(() => {
    const calm = () => { if (!document.hidden) m.calmUntil = performance.now() + CALM_MS; };
    const acted = () => { m.calmUntil = 0; };
    calm();
    document.addEventListener('visibilitychange', calm);
    document.addEventListener('pointerdown', acted, true);
    document.addEventListener('keydown', acted, true);
    return () => {
      document.removeEventListener('visibilitychange', calm);
      document.removeEventListener('pointerdown', acted, true);
      document.removeEventListener('keydown', acted, true);
    };
  }, [m]);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const before = m.tiles;
    const oldScroll = m.scroll;
    const after = new Map();
    for (const node of box.querySelectorAll(TILE)) after.set(node.dataset.key, { node, left: node.offsetLeft });
    // The current tile has come to the front: the row goes back to its start, as part of the same movement.
    if (current && after.keys().next().value === current && m.current !== current) {
      m.current = current;
      if (box.scrollLeft) box.scrollLeft = 0;
    }
    const scroll = box.scrollLeft;
    m.tiles = after;
    m.scroll = scroll;
    if (!before) return;
    const quiet = !canAnimate(box) || performance.now() < m.calmUntil || !answered();
    const reduced = prefersReducedMotion();
    const width = box.clientWidth;
    const seen = x => x > -MARGIN_PX && x < width + MARGIN_PX;
    let index = 0;
    for (const [key, { node, left }] of after) {
      const front = index === 0 && key === current;
      index += 1;
      const was = before.get(key);
      if (!was || was.node !== node) {
        if (!quiet) play(node, 'tile-enter', [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.rowEnter, easing: EASING.decelerate });
        continue;
      }
      if (was.left === left && oldScroll === scroll) continue; // its slide, if one runs, goes on
      const running = slides(node);
      const from = was.left - oldScroll + (running.length ? shiftOf(node) : 0);
      const to = left - scroll;
      for (const animation of running) animation.cancel();
      fromFront(node);
      const dx = from - to;
      if (quiet || Math.abs(dx) < 0.5 || (!seen(from) && !seen(to))) continue;
      if (reduced) {
        play(node, 'tile-fade', [{ opacity: 0.3 }, { opacity: 1 }], { duration: SOFT_FADE.enter, easing: EASING.decelerate });
        continue;
      }
      const animation = play(node, 'tile-move', [{ transform: `translate3d(${dx}px, 0, 0)` }, { transform: 'none' }], { duration: DURATION.tileMove, easing: EASING.standard });
      if (animation && front && dx > 0) {
        toFront(node);
        animation.onfinish = () => fromFront(node);
      }
    }
    for (const [key, tile] of before) if (!after.has(key) && !quiet) leave(box, tile);
  });
  return m.api;
}
