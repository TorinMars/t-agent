// A finger that starts on a part of the page and pulls a sheet up from the bottom: the phone's bottom bar (BarGestures.jsx, the Needs you sheet) and a
// chat's composer (ComposerGestures.jsx, the Recent sessions sheet). One decision for both ("Gestures of the phone" in docs/design/apps-and-navigation.md):
// touch events on the document, in the capture phase, nothing running while nothing moves. The first move that is upward opens the sheet (`claimGesture`
// of sheet-drag.mjs); from then on the finger puts the sheet where it is (`sheetControl`), and the let-go is the sheet's own decision by the position and
// the speed (`releaseStops`). A sheet that is not there yet when the finger lifts (its chunk is slow) is left to `unfollowed`. A cancelled touch leaves the
// sheet open at its resting place.
import { claimGesture, risenOffset, sheetControl, velocityOf } from './sheet-drag.mjs';

// `start(event)` -> null (not ours), or `{ may, hold }` of this touch: `may(event)` is asked at the claim and may still give the touch back; `hold` keeps
// the browser from starting a scroll or a pan of its own while an upward move is not decided yet. `open()` opens the sheet. -> a function that stops it.
export function pullSheetUp({ doc = document, sheetId, start, open, unfollowed = () => {} }) {
  let g = null; // { id, x0, y0, mode: null | 'sheet', began, risen, samples, may, hold, target }
  // An element that the page removes during the touch still gets its events, but they no longer reach the document.
  const unwatch = () => {
    if (!g || !g.target) return;
    for (const [type, handler] of detached) g.target.removeEventListener(type, handler);
  };
  const drop = () => { unwatch(); g = null; };
  const onStart = event => {
    drop();
    if (event.touches.length !== 1) return;
    const found = start(event);
    if (!found) return;
    const touch = event.touches[0];
    g = { ...found, id: touch.identifier, x0: touch.clientX, y0: touch.clientY, mode: null, began: false, risen: 0, samples: [], target: event.target };
    for (const [type, handler] of detached) g.target.addEventListener(type, handler, { passive: false });
  };
  // The sheet where the finger is, once its chunk has drawn it (before that the finger's place is kept and used as soon as it is there).
  const follow = time => {
    if (!g || g.mode !== 'sheet') return;
    const control = sheetControl(sheetId);
    if (!control) return;
    if (!g.began) { control.begin(); g.began = true; }
    control.follow(risenOffset(control.size(), g.risen), time);
  };
  const onMove = event => {
    if (!g) return;
    const touch = [...event.touches].find(item => item.identifier === g.id);
    if (!touch) return;
    const dx = touch.clientX - g.x0;
    const dy = touch.clientY - g.y0;
    if (!g.mode) {
      // Up is the sheet's; down and sideways stay the page's (a tap, a scroll).
      const mode = claimGesture({ dx, toward: dy, grip: false, atEdge: false, offset: 1 });
      if (!mode) { if (g.hold && dy < 0 && -dy >= Math.abs(dx) && event.cancelable) event.preventDefault(); return; }
      if (mode === 'native' || (g.may && !g.may(event))) { drop(); return; }
      g.mode = 'sheet';
      open();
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
    drop();
    if (!done || done.mode !== 'sheet') return;
    // The end event is not stopped: the control under the finger gets it and lets go of its pressed state (the ripple); `touchmove` stays ours, `preventDefault` stops the click.
    if (event.cancelable) event.preventDefault(); // no click after a drag
    // A click that the browser still makes at the let-go (a quick flick, where the sheet was drawn under the finger) must not reach the sheet's scrim and close it.
    const swallow = click => { click.stopPropagation(); click.preventDefault(); };
    doc.addEventListener('click', swallow, true);
    setTimeout(() => doc.removeEventListener('click', swallow, true), 350);
    const control = sheetControl(sheetId);
    if (!control || !done.began) { unfollowed(); return; }
    // The speed toward closing is the finger's (px/ms; up is negative): the sheet may have been drawn only a moment ago, with too few moves of its own.
    control.end(event, event.type === 'touchend', -velocityOf(done.samples, event.timeStamp || performance.now()));
  };
  const gone = handler => event => { if (g && g.target && !g.target.isConnected) handler(event); };
  const detached = [['touchmove', gone(onMove)], ['touchend', gone(onEnd)], ['touchcancel', gone(onEnd)]];
  doc.addEventListener('touchstart', onStart, { capture: true, passive: true });
  doc.addEventListener('touchmove', onMove, { capture: true, passive: false });
  doc.addEventListener('touchend', onEnd, { capture: true });
  doc.addEventListener('touchcancel', onEnd, { capture: true });
  return () => {
    drop();
    doc.removeEventListener('touchstart', onStart, true);
    doc.removeEventListener('touchmove', onMove, true);
    doc.removeEventListener('touchend', onEnd, true);
    doc.removeEventListener('touchcancel', onEnd, true);
  };
}
