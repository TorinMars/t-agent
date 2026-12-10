import { useEffect, useLayoutEffect, useRef } from 'react';
import { SPRING_EASING, prefersReducedMotion } from './motion.mjs';
import { velocityOf } from './sheet-drag.mjs';
import { PAGER, claimPager, pagerOpacity, releasePager, translateXOf } from './drag-model.mjs';

// The T-Attention calendar of a phone, turned by a finger ("The calendar follows the finger" in docs/design/page-attention-calendar.md): a sideways swipe on
// the grid moves the grid with the finger (`transform` and `opacity` only), and on let-go it either leaves the rest of the way and the next or previous
// period comes in from the other side, or it springs back. A finger that lands while the grid moves takes it over where it is: it keeps following, and
// a let-go decides by where the grid is (a step still on its way out goes on past a fifth of the width, else it comes back). Up and down stay the
// grid's own scroll (the week and day views scroll their hours); a block that is lifted to be moved (a long press) keeps its finger. With reduced
// motion the grid still follows the finger and the new period is there at once. The same numbers as the sheets (drag-model.mjs).
//
// `node`: the element that moves (the calendar's content under its toolbar); `onStep(+1 | -1)`: the next or previous period (the calendar's `go`);
// `tick`: a value that changes when the period does (the view and the selected day), so the new period's arrival is animated once it is drawn.
export function usePager({ node, enabled, onStep, tick }) {
  const run = useRef({ g: null, phase: 'idle', delta: 0, token: 0, onStep, enabled }); // phase: idle | drag | exit | wait | enter | back
  run.current.onStep = onStep;
  run.current.enabled = enabled;

  useEffect(() => {
    if (!node || !enabled) return undefined;
    const r = run.current;
    const width = () => node.offsetWidth || 1;
    const clear = () => { node.style.transition = ''; node.style.transform = ''; node.style.opacity = ''; r.phase = 'idle'; };
    const offsetNow = () => translateXOf(getComputedStyle(node).transform);
    const put = x => {
      node.style.transition = 'none';
      node.style.transform = `translate(${x}px, 0px)`;
      node.style.opacity = String(pagerOpacity(x, width()));
    };
    // Moves the grid to `to` (px) and `opacity`, then calls `done(instant)` once (`transitionend`; at once with reduced motion). A newer move or a finger
    // that takes the grid over (`cancelRun`) makes the older `done` never come.
    const animate = (to, opacity, ms, easing, done) => {
      const mine = ++r.token;
      if (prefersReducedMotion()) { done(true); return; }
      node.style.transition = `transform ${ms}ms ${easing}, opacity ${ms}ms ${easing}`;
      node.style.transform = `translate(${to}px, 0px)`;
      node.style.opacity = String(opacity);
      node.addEventListener('transitionend', function ended(event) {
        if (event.target !== node || event.propertyName !== 'transform') return;
        node.removeEventListener('transitionend', ended);
        if (mine === r.token) done(false);
      });
    };
    const back = () => {
      r.phase = 'back';
      animate(0, 1, PAGER.settle, SPRING_EASING, () => { if (r.phase === 'back') clear(); });
    };
    r.cancelRun = () => { // a finger lands: whatever was on its way stops where it is
      r.token += 1;
      const x = offsetNow();
      node.style.transition = 'none';
      node.style.transform = `translate(${x}px, 0px)`;
      node.style.opacity = String(pagerOpacity(x, width()));
    };
    const leave = delta => { // the grid goes the rest of the way out, then the period changes and the next one comes in
      r.phase = 'exit';
      r.delta = delta;
      const w = width();
      animate(-delta * w, 0, PAGER.out, 'ease-in', instant => {
        if (r.phase !== 'exit') return; // a finger took it over meanwhile
        r.phase = 'wait'; // the new period is drawn by the calendar; the layout effect below brings it in
        r.onStep(delta);
        if (instant) { clear(); return; }
        requestAnimationFrame(() => { if (r.phase === 'wait') clear(); }); // the period did not change (nothing to show): do not stay out
      });
    };

    const onStart = event => {
      if (!r.enabled) return;
      if (r.g && event.touches.length > 1) { r.g = null; if (r.phase !== 'idle') { r.cancelRun(); back(); } return; }
      r.g = null;
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest('[data-no-pager]') || document.querySelector('.h5-cal-lifted')) return;
      const touch = event.touches[0];
      const base = r.phase === 'idle' ? 0 : offsetNow();
      const held = r.phase !== 'idle' && Math.abs(base) > 0.5;
      const was = held ? r.phase : 'idle';
      if (held) r.cancelRun();
      r.g = { id: touch.identifier, x0: touch.clientX, y0: touch.clientY, base, x: base, mode: null, samples: [], held, was };
    };
    const onMove = event => {
      const g = r.g;
      if (!g || g.mode === 'native') return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      const dx = touch.clientX - g.x0;
      const dy = touch.clientY - g.y0;
      if (!g.mode) {
        g.mode = document.querySelector('.h5-cal-lifted') ? 'native' : claimPager({ dx, dy });
        if (!g.mode) return;
        if (g.mode === 'native') { if (g.held) { r.g = null; back(); } return; } // a caught grid that goes up or down comes back
        r.phase = 'drag';
      }
      event.stopPropagation(); // the grid's own handling (a tap on a day, a slot) does not see it
      if (event.cancelable) event.preventDefault();
      g.x = g.base + dx;
      g.samples.push({ t: event.timeStamp || performance.now(), offset: g.x });
      if (g.samples.length > 12) g.samples.shift();
      put(g.x);
    };
    const onEnd = event => {
      const g = r.g;
      r.g = null;
      if (!g) return;
      if (g.mode !== 'pager') {
        if (g.held) { // caught and let go without a drag: a step on its way out goes on, else it comes in
          r.phase = g.was;
          const choice = g.was === 'exit' ? releasePager({ dx: g.base, width: width() }) : 'stay';
          if (choice !== 'stay') leave(choice === 'next' ? 1 : -1); else back();
        }
        return;
      }
      event.stopPropagation();
      if (event.cancelable) event.preventDefault(); // no click after a swipe
      const lifted = event.type === 'touchend';
      const velocity = velocityOf(g.samples, event.timeStamp || performance.now());
      // A grid already coming in (its step is done) is judged by the finger's own drag; one on its way out by where it is.
      const dx = g.was === 'exit' ? g.x : g.x - g.base;
      const choice = lifted ? releasePager({ dx, width: width(), velocity }) : 'stay';
      if (choice === 'stay') { back(); return; }
      leave(choice === 'next' ? 1 : -1);
    };
    node.addEventListener('touchstart', onStart, { passive: true });
    node.addEventListener('touchmove', onMove, { passive: false });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);
    return () => {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
      clear();
    };
  }, [node, enabled]);

  // The new period is drawn: it comes in from the side the old one left to.
  useLayoutEffect(() => {
    const r = run.current;
    if (!node || r.phase !== 'wait') return;
    const w = node.offsetWidth || 1;
    if (prefersReducedMotion()) { node.style.transition = ''; node.style.transform = ''; node.style.opacity = ''; r.phase = 'idle'; return; }
    r.phase = 'enter';
    const mine = ++r.token;
    node.style.transition = 'none';
    node.style.transform = `translate(${r.delta * w}px, 0px)`;
    node.style.opacity = '0';
    node.getBoundingClientRect(); // the start is drawn before the move
    node.style.transition = `transform ${PAGER.settle}ms ${SPRING_EASING}, opacity ${PAGER.settle}ms ${SPRING_EASING}`;
    node.style.transform = 'translate(0px, 0px)';
    node.style.opacity = '1';
    node.addEventListener('transitionend', function ended(event) {
      if (event.target !== node || event.propertyName !== 'transform') return;
      node.removeEventListener('transitionend', ended);
      if (mine === r.token && r.phase === 'enter') { node.style.transition = ''; node.style.transform = ''; node.style.opacity = ''; r.phase = 'idle'; }
    });
  }, [tick, node]);
}
