import { useEffect } from 'react';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';
import { claimGesture, velocityOf } from './sheet-drag.mjs';
import { appOffset, claimContent, claimEdge, drawerOffset, inEdge, releaseDrawer, rightOfEdge, translateXOf } from './drag-model.mjs';
import { phoneViewOf } from './phone-nav.mjs';

// The finger on the Sessions drawer of a phone ("The Sessions drawer follows the finger" in docs/design/page-navigation.md): a swipe from the left
// edge pulls it out, a swipe to the left pushes it away, and a finger that lands while it opens or closes takes it over where it is. It is the
// sideways twin of the bottom sheet's drag (BottomSheet.jsx `useSheetDrag`; the numbers are sheet-drag.mjs's and drag-model.mjs's): touch events on the
// document, the drawer's paper and scrim moved directly with `transform` and `opacity` only, nothing running while nothing moves.
//
// The drawer stays MUI's modal Drawer (focus trap, Escape, Back through back.mjs): the first move that is the drawer's opens it (`ui.actions.openTasks`),
// and the finger places its paper from then on; a let-go that does not open it closes it the way a close button does, and MUI's slide goes on from
// where the finger left it. A finger that lands on a drawer that is closing opens it again at once and holds it, so it can be taken either way.
//
// The drawer opens over every destination's page, not only Sessions: the swipe starts over a page's frame (`data-nav-page`: TopLayer.jsx, AppSheet.jsx, T-Attention,
// Mail) and over the mind maps' list, as long as no page inside it is open (a Settings group, a Learn mode, a prototype's viewer: `data-sub`, and a map's editor),
// where only the back arrow leads out. Where it does not start (the touch stays the page's): under any dialog, sheet or menu, on the wide layout, on the mouse
// handle or the ball, on something that scrolls sideways and is not at its start, and on a terminal that is panned sideways (its own pan goes back). It starts in
// a strip a little inside the edge (`EDGE` in drag-model.mjs): the first 24px are the system's back swipe.
//
// A second start, for a phone browser whose back swipe owns the edge (iOS Safari, the Home Screen app) and whose menu button is far from the thumb: a swipe to the
// right that starts on the terminal's icon row, on the input row over the prompt (not in its text while that has the focus: the finger moves the caret) or on a
// chat's status line (`ROW_STARTS`; not the key row, which scrolls sideways) pulls the drawer out the same
// way. It is claimed only when the first 6px go mostly sideways to the right, and never starts while text is selected, on a slider, on something that scrolls
// sideways, or on the voice button or while it listens.
//
// A third start, the main one on a phone (the owner's decision, 2026-12-31: the far left stays the system's Back): a swipe to the right that starts on
// the session's content, right of the strip (`CONTENT`: a terminal in Fit mode, a chat's conversation, a notebook's cells). The person scrolls there, so it
// is claimed only when the first 6px go right and at least twice as far sideways as up or down (`claimContent`). It never starts on anything that scrolls
// sideways, at its start or not, on a terminal in Wide mode (its own pan has the sideways drag), while text is selected, in a field or on a slider, on the
// voice button or while it listens, with anything open over the page, or on what is drawn over or beside the content (it is not inside `CONTENT`).
//
// In the Android app with "Left edge opens the task list" on (docs/design/android-edge-drawer.md) the app sets `window.tagentEdge` and the strip starts
// at 0; a swipe the system took as a Back gesture drives the same drawer through `window.h5EdgeDrawer`.

const ROOT = 'h5-tasks';
const DRAWER_WIDTH = 320; // px: the drawer's width on a wide phone, min(320px, 100vw - 56px) in h5.css
// The width the page gives the drawer, for the moments before its paper is drawn.
const drawerWidth = () => Math.min(DRAWER_WIDTH, window.innerWidth - 56);
const NO_EDGE = '#h5-mouse-handle, #h5-mouse-ball, #h5-recent-row, [data-no-edge-swipe]'; // the Recent row scrolls sideways and records; a notice is swept sideways
const ROW_STARTS = '#h5-actions, .h5-chat-statusrow, #h5-chat-footer, #h5-bottom[data-block] #h5-translate, #h5-row-prompt, #h5-bottom[data-block="chat"] .h5-composer';
// The session's content: where the swipe on the page may start. Only what is inside these counts, so a bar, a pill, a card or a handle that lies over
// them does not. A terminal counts in Fit mode only (`.h5-wide`: it is wider than the screen and pans itself); `.h5-chat-hello` is a new chat's empty
// conversation.
const CONTENT = '#h5-terminal .h5-xterm:not(.h5-wide), #h5-terminal .h5-chat-scroll, #h5-terminal .h5-chat-hello, #h5-notebook .nb-scroll';
// What keeps its own touch inside the content.
const NO_CONTENT = `${NO_EDGE}, #h5-voice, [data-voice-mic], textarea, input:not([type="file"]), [contenteditable]:not([contenteditable="false"]), [role="slider"]`;

// The drawer's root, paper and scrim, or null while none is drawn.
function partsOf() {
  const root = document.getElementById(ROOT);
  if (!root || !root.classList.contains('MuiModal-root')) return null;
  const paper = [...root.children].find(child => child.classList.contains('MuiDrawer-paper'));
  const scrim = [...root.children].find(child => child.classList.contains('MuiBackdrop-root'));
  return paper ? { root, paper, scrim: scrim || null } : null;
}

// Is a box between `target` and the page scrollable sideways and, with `atStart` false, not at its start (so a swipe to the right is its own)?
function scrolledSideways(target, { anyScroll = false } = {}) {
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if ((anyScroll || el.scrollLeft > 0) && el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

// Is the wide terminal panned (its screen moved left, h5.js `setOffset`)?
const terminalPanned = () => [...document.querySelectorAll('.h5-terminal .xterm-screen')].some(screen => /translateX\(-/.test(screen.style.transform));

// What the Android app says: `{ on, keyboard }`, undefined anywhere else.
const appEdge = () => window.tagentEdge;
// The Android app's `tagentApp` listener (the iPhone app has a script message instead, so nothing is posted there).
const androidApp = () => (Object.prototype.hasOwnProperty.call(window, 'tagentApp') ? window.tagentApp : null);

// Is what lies over the session page only pages the drawer may open over: no dialog, sheet or menu, and no page inside a page?
function onlyPages() {
  if (document.querySelector('#h5-switcher, dialog[open]')) return false;
  const modals = [...document.querySelectorAll(`.MuiModal-root:not(.MuiModal-hidden):not(#${ROOT})`)];
  if (modals.some(modal => !modal.matches('[data-nav-page]') && !modal.querySelector(':scope > [data-nav-page]'))) return false;
  if (modals.some(modal => modal.querySelector('[data-sub][data-open]'))) return false;
  // The mind maps are a plain view: its editor is a page inside it, and its own dialogs lie over it.
  return !document.querySelector('#h5-mindmap:not([hidden]) .mm-editor:not([hidden]), #h5-mindmap:not([hidden]) .mm-dialog-wrap');
}

// May a touch in the edge strip start the drawer now?
function edgeAllowed(state, target) {
  if (state.wide || state.tasksOpen || !onlyPages()) return false;
  if (appEdge()?.on && appEdge().keyboard) return false; // the on-screen keyboard is up: the edge does nothing
  if (!(target instanceof Element) || target.closest(NO_EDGE) || scrolledSideways(target)) return false;
  return !(phoneViewOf(state) === 'sessions' && terminalPanned());
}

// Is the Sessions page shown with nothing open over it, no text selected (the terminal's own selection too) and nothing listening?
function quietSession(state) {
  if (state.wide || state.tasksOpen || phoneViewOf(state) !== 'sessions' || !onlyPages() || document.querySelector('.MuiModal-root:not(.MuiModal-hidden)')) return false;
  if (String(window.getSelection?.() || '') !== '' || document.querySelector('.h5-xterm:not([hidden]) .xterm-selection > div')) return false;
  return !document.querySelector('.h5-voice.starting, .h5-voice.listening');
}

// May a touch on the terminal's icon row or a chat's status line start it?
function rowAllowed(state, target) {
  if (!(target instanceof Element) || !target.closest(ROW_STARTS) || !quietSession(state)) return false;
  // (A file input is a button: it lies over its icon.)
  if (target.closest(`${NO_EDGE}, #h5-voice, [data-voice-mic], textarea:focus, [role="slider"], input:not([type="file"])`)) return false;
  return !scrolledSideways(target, { anyScroll: true });
}

// May a touch on the session's content start it?
function contentAllowed(state, target) {
  if (!(target instanceof Element) || !target.closest(CONTENT) || target.closest(NO_CONTENT) || !quietSession(state)) return false;
  return !scrolledSideways(target, { anyScroll: true });
}

// The drawer at `offset` px from its open place: the finger moves it, so no transition.
function place(parts, offset, size) {
  parts.paper.style.transition = 'none';
  parts.paper.style.transform = `translate(${-offset}px, 0px)`; // the form MUI's Slide keeps when the drawer closes from here
  if (parts.scrim) { parts.scrim.style.transition = 'none'; parts.scrim.style.opacity = String(Math.max(0, 1 - offset / Math.max(1, size))); }
}

// The drawer goes from `from` to its open place (to == 0) with a short ease, or at once with reduced motion or when it is there already; the end
// clears what the gesture set (`transitionend`, so nothing waits on a timer).
function glide(parts, from) {
  const { paper, scrim } = parts;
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

export function DrawerGestures({ ui }) {
  useEffect(() => {
    let g = null; // { kind: 'edge' | 'paper', content, id, x0, y0, dx, size, offset, current, origin, held, closing, samples, mode, parts, target }
    // A terminal's output and a reply that is being written replace the text under the finger, and the events of a touch on a node that left the page
    // reach that node only, never `document`: the node is listened to as well, for that case alone.
    let watched = null;
    const unwatch = () => {
      if (!watched) return;
      watched.removeEventListener('touchmove', onLostMove);
      watched.removeEventListener('touchend', onLostEnd);
      watched.removeEventListener('touchcancel', onLostEnd);
      watched = null;
    };
    const watch = target => {
      unwatch();
      watched = target;
      target.addEventListener('touchmove', onLostMove, { passive: false });
      target.addEventListener('touchend', onLostEnd);
      target.addEventListener('touchcancel', onLostEnd);
    };
    const onLostMove = event => { if (!event.currentTarget.isConnected) onMove(event); };
    const onLostEnd = event => { if (!event.currentTarget.isConnected) onEnd(event); };
    // The drawer's parts, once it is drawn (one that has just been opened is found by the next move, or the microtask after it).
    const attach = () => {
      if (!g) return false;
      if (g.parts) return true;
      const parts = partsOf();
      if (!parts) return false;
      g.parts = parts;
      g.size = parts.paper.offsetWidth;
      return true;
    };
    // The drawer where the finger puts it. Until its paper is drawn (a drawer that has just been opened) the width is the one the page gives it
    // (h5.css `--h5-drawer-width`), so the first move still counts for the speed of the let-go.
    const follow = time => {
      if (!g) return;
      const size = g.size || drawerWidth();
      g.current = g.kind === 'edge' ? drawerOffset(size, -g.dx, size) : drawerOffset(g.offset, -g.dx, size);
      if (time !== undefined) {
        g.samples.push({ t: time, offset: g.current });
        if (g.samples.length > 12) g.samples.shift();
      }
      if (attach()) place(g.parts, g.current, g.size);
    };
    // A caught drawer that the finger did not claim goes on: out when it was closing, else to its open place.
    const goOn = held => {
      if (!held || !held.held || !held.parts) return;
      if (held.closing) { ui.actions.closeTasks(); return; }
      glide(held.parts, Math.max(0, -translateXOf(getComputedStyle(held.parts.paper).transform)));
    };
    // The let-go (or the end of a touch the page took away): open or close, from where the finger left it.
    const finish = (event, lifted) => {
      const done = g;
      g = null;
      if (!done) return;
      if (done.mode === 'drawer' || done.mode === 'sheet') {
        // The end event is not stopped: the control under the finger gets it and lets go of its pressed state (the ripple); `touchmove` stays ours, `preventDefault` stops the click.
        if (event.cancelable) event.preventDefault(); // no click after a drag
        const attached = done.parts || partsOf();
        const size = done.size || (attached ? attached.paper.offsetWidth : drawerWidth());
        const velocity = velocityOf(done.samples, event.timeStamp || performance.now());
        const choice = lifted ? releaseDrawer({ offset: done.current, size, velocity, origin: done.origin }) : done.origin === 'open' ? 'open' : 'close';
        if (choice === 'open') {
          if (!ui.get().tasksOpen) ui.actions.openTasks();
          if (attached) glide(attached, done.current);
        } else if (ui.get().tasksOpen) ui.actions.closeTasks(); // MUI's slide goes on from where the finger left it
        return;
      }
      if (done.mode !== 'native') goOn(done); // a tap on a caught drawer: it goes on
    };
    const onStart = event => {
      if (g && event.touches.length > 1) { finish(event, false); return; } // a second finger ends the drag where it is
      g = null;
      if (event.touches.length !== 1) return;
      const state = ui.get();
      if (state.wide) return;
      const touch = event.touches[0];
      const target = event.target;
      const parts = partsOf();
      if (parts) {
        if (!(target instanceof Element) || !parts.paper.contains(target)) return; // the scrim: its tap closes the drawer
        // The open drawer, or one that is still opening or closing: the finger catches it where it is.
        const size = parts.paper.offsetWidth;
        const offset = Math.min(size, Math.max(0, -translateXOf(getComputedStyle(parts.paper).transform)));
        const closing = !state.tasksOpen;
        g = { kind: 'paper', id: touch.identifier, x0: touch.clientX, y0: touch.clientY, dx: 0, size, offset, current: offset, origin: 'open', held: offset > 0.5 || closing, closing, samples: [], mode: null, parts, target };
        if (closing) { // it was on its way out: open again at once and hold it where it is
          ui.actions.openTasks();
          queueMicrotask(() => follow());
        } else if (g.held) place(parts, offset, size);
        return;
      }
      const strip = (inEdge(touch.clientX, Boolean(appEdge()?.on)) && edgeAllowed(state, target)) || rowAllowed(state, target);
      const content = !strip && rightOfEdge(touch.clientX) && contentAllowed(state, target);
      if (!strip && !content) return;
      watch(target);
      g = { kind: 'edge', content, id: touch.identifier, x0: touch.clientX, y0: touch.clientY, dx: 0, size: 0, offset: 0, current: 0, origin: 'closed', held: false, closing: false, samples: [], mode: null, parts: null, target };
    };
    const onMove = event => {
      if (!g || g.mode === 'native') return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      g.dx = touch.clientX - g.x0;
      const dy = touch.clientY - g.y0;
      if (!g.mode) {
        if (g.kind === 'edge') {
          g.mode = (g.content ? claimContent : claimEdge)({ dx: g.dx, dy });
          if (g.content && g.mode === 'drawer' && !quietSession(ui.get())) g.mode = 'native'; // a long press selected text or opened something meanwhile
        }
        else if (document.body.classList.contains('h5-task-float-lifted')) g.mode = 'native'; // a row is lifted: the list drag has the finger
        else g.mode = claimGesture({ dx: dy, toward: -g.dx, grip: false, atEdge: true, offset: g.offset });
        if (!g.mode) return;
        if (g.mode === 'native') { // the touch stays the page's; a caught drawer goes on
          const held = g;
          if (g.kind === 'edge') g = null;
          goOn(held);
          return;
        }
        if (g.kind === 'edge') { // the first move that is the drawer's: open it; its paper is placed as soon as it is drawn
          ui.actions.openTasks();
          queueMicrotask(() => follow());
        }
      }
      event.stopPropagation(); // the terminal's own touch handling and xterm do not see it
      if (event.cancelable) event.preventDefault();
      follow(event.timeStamp || performance.now());
    };
    const onEnd = event => finish(event, event.type === 'touchend');
    // The Android app's Back gesture from the left edge: 'start', 'move' (x: the finger, progress: the system's), 'commit', 'cancel', and 'open' for a
    // Back that came without them. Answers 'ok' or, when the edge may not open the drawer here, 'no'.
    let driven = null; // { current, size, parts, x, progress }
    const drawn = () => {
      if (!driven) return;
      driven.parts = driven.parts || partsOf();
      driven.size = driven.parts ? driven.parts.paper.offsetWidth : drawerWidth();
      driven.current = appOffset({ x: driven.x, progress: driven.progress, size: driven.size });
      if (driven.parts) place(driven.parts, driven.current, driven.size);
    };
    // The drawer may be on its way because of this very swipe: the page saw its first moves before the system took the touch.
    const takeOver = y => {
      const state = ui.get();
      const own = g && g.kind === 'edge' && g.mode === 'drawer';
      if (own) g = null;
      else if (!edgeAllowed(state, document.elementFromPoint(1, Math.max(0, y)) || document.body)) return false;
      if (!ui.get().tasksOpen) ui.actions.openTasks();
      return true;
    };
    window.h5EdgeDrawer = (step, x = 0, y = 0, progress = 0) => {
      if (step === 'start') {
        driven = null;
        if (!takeOver(y)) return 'no';
        driven = { current: 0, size: 0, parts: null, x, progress };
        drawn();
        queueMicrotask(drawn);
        return 'ok';
      }
      if (step === 'open') {
        const parts = partsOf();
        const from = g && g.kind === 'edge' && g.mode === 'drawer' ? g.current : null;
        if (!takeOver(y)) return 'no';
        if (parts && from !== null) glide(parts, from); // else MUI's own slide opens it
        return 'ok';
      }
      const done = driven;
      if (!done) return 'no';
      if (step === 'move') {
        done.x = x;
        done.progress = progress;
        drawn();
        return 'ok';
      }
      driven = null;
      if (step === 'commit') {
        if (!ui.get().tasksOpen) ui.actions.openTasks();
        const parts = done.parts || partsOf();
        if (parts) glide(parts, done.current);
      } else if (ui.get().tasksOpen) ui.actions.closeTasks(); // MUI's slide goes on from where the gesture left it
      return 'ok';
    };
    androidApp()?.postMessage('edge:ready');
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: false });
    document.addEventListener('touchend', onEnd, { capture: true });
    document.addEventListener('touchcancel', onEnd, { capture: true });
    return () => {
      delete window.h5EdgeDrawer;
      unwatch();
      document.removeEventListener('touchstart', onStart, true);
      document.removeEventListener('touchmove', onMove, true);
      document.removeEventListener('touchend', onEnd, true);
      document.removeEventListener('touchcancel', onEnd, true);
    };
  }, [ui]);
  return null;
}
