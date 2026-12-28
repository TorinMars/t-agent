// The finger on a phone's side panel of a chat ("The side panel" in docs/design/claude-chat-page.md), the twin at the right of DrawerGestures.jsx: a
// swipe to the left that starts a little inside the right edge pulls it out, a swipe to the right on the open panel or its scrim pushes it away, and
// the panel follows the finger. The numbers are the drawer's (drag-model.mjs). It never starts on the Recent row, the mouse handle, the floating
// window, something that scrolls sideways (a code block), a focused field, selected text, or under a dialog, sheet or menu.
import { useEffect } from 'react';
import { EDGE, claimEdge, drawerOffset, releaseDrawer, translateXOf } from '../drag-model.mjs';
import { velocityOf } from '../sheet-drag.mjs';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from '../motion.mjs';
import { phoneViewOf } from '../phone-nav.mjs';

const NO_START = '#h5-mouse-handle, #h5-mouse-ball, #h5-recent-row, #h5-float-keys, [id^="h5-study"], [data-no-edge-swipe], #h5-voice, [data-voice-mic], textarea:focus, input:not([type="file"]), [role="slider"]';

export const inRightStrip = (x, width) => width - x >= EDGE.from && width - x <= EDGE.to;

const scrollsSideways = (target, moved) => {
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if ((!moved || el.scrollLeft > 0) && el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
};

function allowed(state, target) {
  if (state.wide || state.tasksOpen || state.commandBar || !(target instanceof Element) || !target.closest('#h5-app') || target.closest(NO_START)) return false;
  if (phoneViewOf(state) !== 'sessions' || document.querySelector('#h5-switcher, dialog[open], .MuiModal-root:not(.MuiModal-hidden)')) return false;
  if (String(window.getSelection?.() || '') !== '' || document.querySelector('.h5-voice.starting, .h5-voice.listening')) return false;
  return !scrollsSideways(target, false);
}

function partsOf() {
  const paper = document.querySelector('.h5-chat-panel.MuiDrawer-paper');
  const root = paper && paper.parentElement;
  const scrim = root && [...root.children].find(child => child.classList.contains('MuiBackdrop-root'));
  return paper ? { paper, scrim: scrim || null } : null;
}

// The panel `offset` px right of its open place: the finger moves it, so no transition.
function place({ paper, scrim }, offset, size) {
  paper.style.transition = 'none';
  paper.style.transform = `translate(${offset}px, 0px)`;
  if (scrim) { scrim.style.transition = 'none'; scrim.style.opacity = String(Math.max(0, 1 - offset / Math.max(1, size))); }
}

// Back to the open place with a short ease, or at once with reduced motion.
function glide({ paper, scrim }, from) {
  const clear = () => {
    paper.style.transition = '';
    paper.style.transform = 'none';
    if (scrim) { scrim.style.transition = ''; scrim.style.opacity = ''; }
  };
  if (from < 0.5 || prefersReducedMotion()) { clear(); return; }
  const ease = `${SPRING_MS}ms ${SPRING_EASING}`;
  paper.style.transition = `transform ${ease}`;
  paper.style.transform = 'none';
  if (scrim) { scrim.style.transition = `opacity ${ease}`; scrim.style.opacity = '1'; }
  paper.addEventListener('transitionend', function done(event) {
    if (event.target !== paper) return;
    paper.removeEventListener('transitionend', done);
    clear();
  });
}

export function usePanelSwipe({ ui, panel, enabled }) {
  useEffect(() => {
    if (!enabled) return undefined;
    let g = null; // { opening, id, x0, y0, dx, size, start, current, claimed, samples, parts }
    const follow = time => {
      if (!g) return;
      g.parts = g.parts || partsOf();
      if (g.parts) g.size = g.parts.paper.offsetWidth;
      const size = g.size || Math.min(320, window.innerWidth - 56);
      g.current = drawerOffset(g.opening ? size : g.start, g.dx, size);
      if (time !== undefined) {
        g.samples.push({ t: time, offset: g.current });
        if (g.samples.length > 12) g.samples.shift();
      }
      if (g.parts) place(g.parts, g.current, size);
    };
    const finish = (event, lifted) => {
      const done = g;
      g = null;
      if (!done || !done.claimed) return;
      if (event.cancelable) event.preventDefault(); // no click after a drag
      const parts = done.parts || partsOf();
      const size = done.size || (parts ? parts.paper.offsetWidth : 320);
      const origin = done.opening ? 'closed' : 'open';
      const choice = lifted ? releaseDrawer({ offset: done.current, size, velocity: velocityOf(done.samples, event.timeStamp || performance.now()), origin }) : done.opening ? 'close' : 'open';
      if (choice === 'close') panel.close(); // MUI's slide goes on from where the finger left it
      else if (parts) glide(parts, done.current);
    };
    const onStart = event => {
      if (g && event.touches.length > 1) { finish(event, false); return; }
      g = null;
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      const target = event.target;
      const base = { id: touch.identifier, x0: touch.clientX, y0: touch.clientY, dx: 0, size: 0, start: 0, current: 0, claimed: false, samples: [], parts: null };
      if (panel.get()) {
        const parts = partsOf();
        if (!parts || !(target instanceof Element) || !(parts.paper.contains(target) || target === parts.scrim) || scrollsSideways(target, true)) return;
        const size = parts.paper.offsetWidth;
        const start = Math.min(size, Math.max(0, translateXOf(getComputedStyle(parts.paper).transform)));
        g = { ...base, opening: false, parts, size, start, current: start };
      } else if (inRightStrip(touch.clientX, window.innerWidth) && allowed(ui.get(), target)) g = { ...base, opening: true };
    };
    const onMove = event => {
      if (!g) return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      g.dx = touch.clientX - g.x0;
      if (!g.claimed) {
        const claim = claimEdge({ dx: g.opening ? -g.dx : g.dx, dy: touch.clientY - g.y0 });
        if (!claim) return;
        if (claim === 'native') { g = null; return; } // the touch stays the page's
        g.claimed = true;
        if (g.opening) { panel.open(); queueMicrotask(() => follow()); }
      }
      event.stopPropagation();
      if (event.cancelable) event.preventDefault();
      follow(event.timeStamp || performance.now());
    };
    const onEnd = event => finish(event, event.type === 'touchend');
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: false });
    document.addEventListener('touchend', onEnd, { capture: true });
    document.addEventListener('touchcancel', onEnd, { capture: true });
    return () => {
      document.removeEventListener('touchstart', onStart, true);
      document.removeEventListener('touchmove', onMove, true);
      document.removeEventListener('touchend', onEnd, true);
      document.removeEventListener('touchcancel', onEnd, true);
    };
  }, [ui, panel, enabled]);
}
