import { useEffect, useLayoutEffect, useRef } from 'react';
import { DURATION, EASING, SPRING_EASING, SPRING_MS, play, prefersReducedMotion } from './motion.mjs';
import { velocityOf } from './sheet-drag.mjs';
import { OUT, claimSwipe, readSwipe, releaseSwipe, swipeOffset } from './prototype-swipe.mjs';

// The swipe between the screens of a prototype ("Swipe between screens" in docs/design/prototypes.md): the device frame follows the finger 1:1 (`transform`
// only, no transition while the finger is down, also with reduced motion: direct manipulation is not animation) and on let-go either goes the rest of the way
// (it slides on a little and fades out in 90 ms, then the neighbour comes in from the other side: MD2 shared axis X) or springs back. At the first or last
// screen the frame only gives a little (a rubber band) and springs back. With reduced motion nothing slides: the new screen is there at once and fades in.
//
// Two sources of the finger: a touch that starts on the stage around the frame (native touch events here) and one that starts inside the sandboxed screen
// (the page cannot see those: the screen's bridge reports the drag with postMessage and `handle(data)` takes it). Both end in the same four steps.
//
// `stage`: the element whose own touches count; `nodeRef`: the element that moves (the frame's wrapper); `enabled`: where the swipe is on (swipeAllowed);
// `current`: the shown screen's id (when it changes, the new screen comes in); `links`: { previous, next } ids or null; `width`: the frame's width on screen;
// `onStep(id, delta)`: goes to that screen (delta -1 or 1). Returns { handle(data) }: what a screen's message says.
export function useScreenSwipe({ stage, nodeRef, enabled, current, links, width, onStep }) {
  const latest = useRef({});
  latest.current = { enabled, links, width, onStep };
  const run = useRef({ phase: 'idle', token: 0, timer: 0, sign: 0, cleanup: null }); // phase: idle | drag | exit | wait | back
  const api = useRef(null);

  if (!api.current) {
    const r = run.current;
    const node = () => nodeRef.current;
    const mark = phase => { r.phase = phase; const el = node(); if (el) { if (phase === 'idle') el.removeAttribute('data-swipe'); else el.setAttribute('data-swipe', phase); } };
    const clear = () => {
      clearTimeout(r.timer);
      r.token += 1;
      const el = node();
      if (el) { el.style.transition = ''; el.style.transform = ''; el.style.opacity = ''; }
      mark('idle');
    };
    // Runs `done` once when the move of `el` ends (transitionend), or after `ms` + a margin when it never comes (a hidden page); a newer move voids it.
    const settle = (ms, done) => {
      const mine = ++r.token;
      const el = node();
      clearTimeout(r.timer);
      const finish = () => { if (mine !== r.token) return; clearTimeout(r.timer); r.token += 1; done(); };
      if (el) el.addEventListener('transitionend', function ended(event) {
        if (event.target !== el || event.propertyName !== 'transform') return;
        el.removeEventListener('transitionend', ended);
        finish();
      });
      r.timer = setTimeout(finish, ms + 80);
    };
    const place = (x, opacity = '') => {
      const el = node();
      if (!el) return;
      el.style.transition = 'none';
      el.style.transform = `translateX(${x}px)`;
      el.style.opacity = opacity;
    };
    const springBack = () => {
      const el = node();
      if (!el || prefersReducedMotion()) { clear(); return; }
      mark('back');
      el.getBoundingClientRect(); // where the frame is now is drawn before it moves back
      el.style.transition = `transform ${SPRING_MS}ms ${SPRING_EASING}`;
      el.style.transform = 'translateX(0px)';
      settle(SPRING_MS, clear);
    };
    const commit = choice => {
      const { links: now, onStep: step } = latest.current;
      const id = choice === 'next' ? now.next : now.previous;
      r.sign = choice === 'next' ? -1 : 1;
      if (!id) { springBack(); return; }
      mark('wait'); // the new screen is drawn by the page; the layout effect below brings it in
      step(id, choice === 'next' ? 1 : -1);
      clearTimeout(r.timer);
      r.timer = setTimeout(() => { if (r.phase === 'wait') clear(); }, 150); // the screen did not change (it was gone): do not stay out
    };
    api.current = {
      begin() {
        if (!latest.current.enabled || r.phase === 'exit' || r.phase === 'wait') return false;
        const el = node();
        if (!el) return false;
        if (r.phase === 'back') clear(); // a finger that lands on a frame that springs back: it goes on from the place (the start is near it)
        for (const animation of el.getAnimations ? el.getAnimations() : []) animation.cancel(); // the arrival of the last screen
        mark('drag');
        return true;
      },
      move(dx) {
        if (r.phase !== 'drag') return;
        place(swipeOffset(dx, { hasPrevious: Boolean(latest.current.links.previous), hasNext: Boolean(latest.current.links.next) }));
      },
      end(dx, velocity) {
        if (r.phase !== 'drag') return;
        const { links: now, width: size } = latest.current;
        const choice = releaseSwipe({ dx, width: size, velocity, hasPrevious: Boolean(now.previous), hasNext: Boolean(now.next) });
        if (choice === 'stay') { springBack(); return; }
        if (prefersReducedMotion()) { commit(choice); return; }
        const el = node();
        const here = swipeOffset(dx, { hasPrevious: true, hasNext: true });
        mark('exit');
        el.getBoundingClientRect();
        el.style.transition = `transform ${OUT.ms}ms ${EASING.accelerate}, opacity ${OUT.ms}ms ${EASING.accelerate}`;
        el.style.transform = `translateX(${here + (choice === 'next' ? -OUT.shift : OUT.shift)}px)`;
        el.style.opacity = '0';
        settle(OUT.ms, () => commit(choice));
      },
      cancel() { if (r.phase === 'drag') springBack(); },
      clear,
    };
    api.current.handle = data => {
      const message = readSwipe(data);
      if (!message) return;
      if (message.phase === 'start') { if (api.current.begin()) api.current.move(message.dx); }
      else if (message.phase === 'move') api.current.move(message.dx);
      else if (message.phase === 'end') api.current.end(message.dx, message.velocity);
      else api.current.cancel();
    };
  }

  // The new screen is drawn: it comes in from the side the old one left to (a fade only with reduced motion).
  useLayoutEffect(() => {
    const r = run.current;
    const el = nodeRef.current;
    if (r.phase !== 'wait' || !el) return;
    const sign = r.sign;
    api.current.clear();
    play(el, 'proto-swipe-in', [{ opacity: 0, transform: `translateX(${-sign * OUT.shift}px)` }, { opacity: 1, transform: 'none' }], { duration: DURATION.pageIn, easing: EASING.decelerate });
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps -- `nodeRef` and `api` are fixed

  // Where the swipe turns off (a mode of the page), a drag that is on stops and the frame comes back.
  useEffect(() => { if (!enabled) api.current.cancel(); }, [enabled]);
  useEffect(() => () => { api.current.clear(); }, []);

  // The finger on the stage around the frame (the bezel and the room beside it): native touch events, non-passive only to keep the page from scrolling
  // once the swipe has the touch. A touch on a button, a link or a pin is theirs.
  useEffect(() => {
    if (!stage) return undefined;
    let g = null;
    const own = target => !(target instanceof Element) || !target.closest('button, a, input, textarea, select, [role="button"], [role="slider"], .h5-proto-pin');
    const onStart = event => {
      if (g && g.mode === 'swipe') api.current.cancel();
      g = null;
      if (!latest.current.enabled || event.touches.length !== 1 || !own(event.target)) return;
      const touch = event.touches[0];
      g = { id: touch.identifier, x: touch.clientX, y: touch.clientY, mode: null, samples: [] };
    };
    const onMove = event => {
      if (!g || g.mode === 'native') return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      const dx = touch.clientX - g.x;
      if (!g.mode) {
        g.mode = claimSwipe({ dx, dy: touch.clientY - g.y });
        if (!g.mode) return;
        if (g.mode === 'swipe' && !api.current.begin()) g.mode = 'native';
        if (g.mode === 'native') return;
      }
      if (event.cancelable) event.preventDefault();
      g.samples.push({ t: event.timeStamp || performance.now(), offset: touch.clientX });
      if (g.samples.length > 12) g.samples.shift();
      g.dx = dx;
      api.current.move(dx);
    };
    const onEnd = event => {
      const gesture = g;
      g = null;
      if (!gesture || gesture.mode !== 'swipe') return;
      if (event.cancelable) event.preventDefault(); // no click after a swipe
      if (event.type === 'touchcancel') { api.current.cancel(); return; }
      api.current.end(gesture.dx || 0, velocityOf(gesture.samples, event.timeStamp || performance.now()));
    };
    stage.addEventListener('touchstart', onStart, { passive: true });
    stage.addEventListener('touchmove', onMove, { passive: false });
    stage.addEventListener('touchend', onEnd, { passive: false });
    stage.addEventListener('touchcancel', onEnd, { passive: false });
    return () => {
      stage.removeEventListener('touchstart', onStart);
      stage.removeEventListener('touchmove', onMove);
      stage.removeEventListener('touchend', onEnd);
      stage.removeEventListener('touchcancel', onEnd);
      if (g && g.mode === 'swipe') api.current.cancel();
    };
  }, [stage]);

  return { handle: api.current.handle, cancel: api.current.cancel };
}
