// The Recent sessions sheet as the unfolded Recent row, in touch input mode ("The sheet and the Recent row" in docs/design/session-switcher.md; used by
// Switcher.jsx). The sheet's place is one number, the px it lies below its open place: 0 open, `travel` in the row's place, where only the row's height
// of it shows (the container clips at the row's bottom) and a still copy of the row's tiles lies on it. Everything that changes with the place is a
// transform or an opacity, written here: the sheet's move, the row's copy (out) then the header (in), the shadow and the scrim. The finger writes the place
// directly; a let-go, the opening by a key and every closing are one short Web Animation (none with reduced motion).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DURATION, SPRING_EASING, SPRING_MS, SOFT_FADE, play, prefersReducedMotion } from './motion.mjs';
import { fadeThrough, pullOffset, rowShare } from './recent-row.mjs';
import { translateYOf } from './sheet-drag.mjs';

// The Recent row as drawn on the page, or null.
export function recentRowNode() {
  const node = document.getElementById('h5-recent-row');
  return node && node.getClientRects().length ? node : null;
}

// A still copy of the row, for the eye only: its tiles in their places and the row's own scroll, without ids, out of the reach of a finger or a reader.
function copyRow(box, row) {
  const rect = row.getBoundingClientRect();
  const copy = row.cloneNode(true);
  copy.removeAttribute('id');
  copy.removeAttribute('role');
  copy.setAttribute('inert', '');
  for (const ghost of copy.querySelectorAll('[data-motion-ghost]')) ghost.remove();
  // The row's own move over the terminal's keyboard is not the copy's: it lies on the sheet.
  Object.assign(copy.style, { transform: 'none', position: 'static', height: `${rect.height}px`, paddingBottom: getComputedStyle(row).paddingBottom });
  box.replaceChildren(copy);
  const strip = row.querySelector('.h5-recent-strip');
  const own = copy.querySelector('.h5-recent-strip');
  if (strip && own) own.scrollLeft = strip.scrollLeft;
  box.style.width = `${rect.width}px`;
  box.style.marginLeft = `${rect.left}px`; // `left` of the box is minus the sheet's own left: together the row's place
}

export function useRowPull({ enabled, ready, pull, closing, ui, onGone }) {
  const nodes = useRef({});
  const [layer, setLayerNode] = useState(null);
  const offset = useRef(null); // the place last written
  const running = useRef([]);
  const started = useRef(false);
  const timer = useRef(0);
  const set = name => node => { nodes.current[name] = node; };
  const setters = useRef(null);
  if (!setters.current) {
    setters.current = {
      setScrim: set('scrim'), setShadow: set('shadow'), setCopy: set('copy'), setSheet: set('sheet'), setHead: set('head'),
      setLayer: node => { nodes.current.layer = node; setLayerNode(node); },
    };
  }

  const stop = () => { for (const animation of running.current) animation.cancel(); running.current = []; };
  // How far the sheet goes from open to the row's place.
  const travel = useCallback(() => {
    const { layer: box } = nodes.current;
    const row = recentRowNode();
    if (!box || !row) return 0;
    return Math.max(0, box.offsetHeight - (box.parentElement.getBoundingClientRect().bottom - row.getBoundingClientRect().top));
  }, []);
  const parts = (at, far) => {
    const { layer: box, scrim, shadow, copy, head } = nodes.current;
    const share = rowShare(at, far);
    const fade = fadeThrough(share);
    return [[box, { transform: `translate(0px, ${at}px)` }], [scrim, { opacity: 1 - share }], [shadow, { opacity: 1 - share }], [head, { opacity: fade.head }], [copy, { opacity: fade.copy }]].filter(([node]) => node);
  };
  const write = (at, far) => {
    stop();
    for (const [node, style] of parts(at, far)) Object.assign(node.style, style);
    offset.current = at;
  };
  // The finger's place.
  const place = useCallback(next => {
    const far = travel();
    const at = Math.max(0, Math.min(far, next));
    const { copy } = nodes.current;
    const row = recentRowNode();
    // Leaving the open place (or the first time): the row as it is now.
    if (copy && row && (!copy.firstChild || offset.current === 0)) copyRow(copy, row);
    write(at, far);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // To a place with the short ease, from where it is seen. `gone`: into the row, where the sheet cross-fades to the real one at the end.
  const glide = useCallback((to, gone = false) => {
    const { layer: box, scrim } = nodes.current;
    if (!box) return;
    const far = travel();
    const from = offset.current === null ? far : translateYOf(getComputedStyle(box).transform);
    const before = parts(to, far).map(([node]) => [node, node === box ? { transform: `translate(0px, ${from}px)` } : { opacity: getComputedStyle(node).opacity }]);
    write(to, far);
    if (prefersReducedMotion()) return;
    const after = parts(to, far);
    before.forEach(([node, frame], index) => {
      const animation = play(node, 'row-pull', [frame, after[index][1]], { duration: SPRING_MS, easing: SPRING_EASING });
      if (animation) running.current.push(animation);
    });
    if (gone) {
      for (const node of [box, scrim]) {
        const fade = play(node, 'row-pull-fade', [{ opacity: getComputedStyle(node).opacity, offset: 0 }, { opacity: getComputedStyle(node).opacity, offset: 0.6 }, { opacity: 0, offset: 1 }], { duration: DURATION.rowMove, easing: 'linear', fill: 'forwards' });
        if (fade) running.current.push(fade);
      }
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The start: under the finger (a pull), or out of the row by itself (a key, or a pull whose chunk came after the let-go).
  useLayoutEffect(() => {
    if (!enabled || !ready || !layer || started.current || closing) return;
    started.current = true;
    const far = travel();
    if (pull) { place(pullOffset(pull.distance, far)); return; }
    place(far);
    if (!prefersReducedMotion()) { glide(0); return; }
    write(0, far);
    play(layer.parentElement, 'row-pull-fade', [{ opacity: 0 }, { opacity: 1 }], { duration: SOFT_FADE.enter });
  }, [enabled, ready, layer]); // eslint-disable-line react-hooks/exhaustive-deps
  // The row's finger moves it and lets it go to the open place; only then the keyboards close and the focus moves (h5.js `settleSwitcher`).
  useLayoutEffect(() => {
    if (!enabled || !pull) return undefined;
    return pull.attach({
      travel: () => (nodes.current.layer ? travel() : null),
      move: distance => { if (started.current) place(pullOffset(distance, travel())); },
      open: () => {
        glide(0);
        if (prefersReducedMotion()) ui.actions.settleSwitcher(pull);
        else timer.current = setTimeout(() => ui.actions.settleSwitcher(pull), SPRING_MS);
      },
    });
  }, [enabled, pull]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closed: back into the row, then gone.
  useLayoutEffect(() => {
    if (!enabled || !closing) return undefined;
    clearTimeout(timer.current);
    const row = recentRowNode();
    if (!row || !started.current || prefersReducedMotion() || document.hidden) { onGone(); return undefined; }
    const { copy } = nodes.current;
    if (copy && offset.current === 0) copyRow(copy, row); // the row as it is now (a switch may have reordered it)
    glide(travel(), true);
    const done = setTimeout(onGone, DURATION.rowMove);
    return () => clearTimeout(done);
  }, [enabled, closing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { clearTimeout(timer.current); }, []);

  const surface = useRef({ place, back: () => glide(0) }).current;
  return { ...setters.current, layer, surface };
}
