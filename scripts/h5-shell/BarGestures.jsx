import { useEffect } from 'react';
import { claimGesture, risenOffset, sheetControl, velocityOf } from './sheet-drag.mjs';
import { NEEDS_STOPS, barSwipeMayStart, onBarArea } from './needs-model.mjs';

// The finger on the phone's bottom bar ("Gestures of the phone" in docs/design/apps-and-navigation.md; "The Needs you sheet" in docs/design/page-attention.md):
// a swipe up that starts on the bar itself pulls the Needs you sheet up from the bottom of the screen. It is the vertical twin of the drawer's edge swipe
// (DrawerGestures.jsx) and uses the same decision of the sheet's gesture (sheet-drag.mjs `claimGesture`): touch events on the document, in the capture
// phase, nothing running while nothing moves.
//
// The bar is the only start (`barSwipeMayStart`, needs-model.mjs): the finger must land on the bar's own area, never on the strip of the system's home
// gesture under it (the bar's bottom padding: the system owns that strip), and never on the terminal or any other content, so an upward drag there scrolls
// as it always did. It is off on the wide layout and in a pane, while the bar is not drawn (a keyboard is up), while the Needs you sheet is open, and under any
// dialog, sheet, menu, the task drawer or a page that is a modal (T-Attention, Settings).
// The first move that is upward opens the sheet (`ui.actions.openNeeds`; its chunk is asked for when a finger touches the bar, lazy-screens.jsx); from then
// on the finger puts the sheet where it is (`sheetControl`, BottomSheet.jsx `stops`), and the let-go picks half, full or closed by the position and the
// speed (`releaseStops`). A sheet that is not there yet when the finger lifts (the chunk is slow) simply opens at half. A cancelled touch puts the sheet at its half stop.

// (The Needs you sheet itself does not count: while it is closing, a new swipe may start at once; its own `needsOpen` is checked apart.)
const modalOpen = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden):not(#h5-needs-sheet), #h5-switcher, dialog[open]'));

export function BarGestures({ ui }) {
  useEffect(() => {
    let g = null; // { id, x0, y0, mode: null | 'sheet', began, risen, samples }
    const onStart = event => {
      g = null;
      if (event.touches.length !== 1) return;
      const state = ui.get();
      if (state.wide || state.pane || !ui.actions.openNeeds) return;
      const nav = document.getElementById('h5-bnav');
      const target = event.target;
      if (!nav || !(target instanceof Element) || !nav.contains(target)) return;
      const touch = event.touches[0];
      const style = getComputedStyle(nav);
      const onBar = onBarArea(nav.getBoundingClientRect(), parseFloat(style.paddingBottom) || 0, { x: touch.clientX, y: touch.clientY });
      if (!barSwipeMayStart({ wide: state.wide, pane: Boolean(state.pane), narrow: !state.wide, barShown: style.display !== 'none', onBar, modalOpen: modalOpen() || Boolean(state.commandBar) || Boolean(state.allApps), needsOpen: Boolean(state.needsOpen) })) return;
      g = { id: touch.identifier, x0: touch.clientX, y0: touch.clientY, mode: null, began: false, risen: 0, samples: [] };
    };
    // The sheet where the finger is, once its chunk has drawn it (before that the finger's place is kept and used as soon as it is there).
    const follow = time => {
      if (!g || g.mode !== 'sheet') return;
      const control = sheetControl(NEEDS_STOPS.id);
      if (!control) return;
      if (!g.began) { control.begin(); g.began = true; }
      control.follow(risenOffset(control.size(), g.risen), time);
    };
    const onMove = event => {
      if (!g) return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      const dy = touch.clientY - g.y0;
      if (!g.mode) {
        // Up is the sheet's; down and sideways stay the page's (the bar's own taps, a scroll).
        const mode = claimGesture({ dx: touch.clientX - g.x0, toward: dy, grip: false, atEdge: false, offset: 1 });
        if (!mode) return;
        if (mode === 'native') { g = null; return; }
        g.mode = 'sheet';
        ui.actions.openNeeds();
      }
      g.risen = Math.max(0, g.y0 - touch.clientY);
      g.samples.push({ t: event.timeStamp || performance.now(), offset: g.risen }); // the finger's own speed, also before the sheet is there to be moved
      if (g.samples.length > 12) g.samples.shift();
      event.stopPropagation(); // the terminal's own touch handling and xterm do not see it
      if (event.cancelable) event.preventDefault();
      follow(event.timeStamp || performance.now());
    };
    const onEnd = event => {
      const done = g;
      g = null;
      if (!done || done.mode !== 'sheet') return;
      // The end event is not stopped: the control under the finger gets it and lets go of its pressed state (the ripple); `touchmove` stays ours, `preventDefault` stops the click.
      if (event.cancelable) event.preventDefault(); // no click after a drag
      // A click that the browser still makes at the let-go (a quick flick, where the sheet was drawn under the finger) must not reach the sheet's scrim and close it.
      const swallow = click => { click.stopPropagation(); click.preventDefault(); };
      document.addEventListener('click', swallow, true);
      setTimeout(() => document.removeEventListener('click', swallow, true), 350);
      const control = sheetControl(NEEDS_STOPS.id);
      if (!control || !done.began) return; // the sheet opens at half by itself
      // The speed toward closing is the finger's (px/ms; up is negative): the sheet may have been drawn only a moment ago, with too few moves of its own.
      control.end(event, event.type === 'touchend', -velocityOf(done.samples, event.timeStamp || performance.now()));
    };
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
  }, [ui]);
  return null;
}
