import { useEffect, useLayoutEffect, useState } from 'react';
import { DURATION, EASING, prefersReducedMotion } from './motion.mjs';
import { HOLD, letsGo, liftFor } from './prototype-hold.mjs';

// The viewer's view while a comment or a reply is written on a touch device ("A comment being written on a phone" in docs/design/prototypes.md). The keyboard
// shortens the window, and the screen was fitted again to what was left: smaller, elsewhere and under the sheet. So the stage keeps the height it had at the
// tap, and the screen is only moved (a transform) when the sheet or the keyboard would cover the pin.

const seen = () => ({ width: window.innerWidth, seen: window.visualViewport ? window.visualViewport.height : window.innerHeight });
function onViewport(run) {
  const viewport = window.visualViewport;
  window.addEventListener('resize', run);
  viewport?.addEventListener('resize', run);
  viewport?.addEventListener('scroll', run);
  return () => {
    window.removeEventListener('resize', run);
    viewport?.removeEventListener('resize', run);
    viewport?.removeEventListener('scroll', run);
  };
}

// The height the stage keeps, or 0. `active`: a sheet or card with a field is open over the stage. It is taken in the commit that opens it, before the keyboard
// has resized anything, and let go when that is closed and the keyboard is gone.
export function useHeldStage(stage, active) {
  const [held, setHeld] = useState(null); // { height, width, seen }
  useLayoutEffect(() => {
    if (active && stage && !held) setHeld({ height: stage.offsetHeight, ...seen() });
    else if (!stage && held) setHeld(null);
  }, [active, stage]); // eslint-disable-line react-hooks/exhaustive-deps -- `held` is taken once
  useEffect(() => {
    if (!held) return undefined;
    const check = () => { if (letsGo({ active, held, now: seen() })) setHeld(null); };
    check();
    const stop = onViewport(check);
    const timer = active ? 0 : setTimeout(() => setHeld(null), HOLD.releaseMs);
    return () => { stop(); clearTimeout(timer); };
  }, [active, held]);
  return held ? held.height : 0;
}

// Moves `node` (around the device frame, inside the zoomed wrapper) so that the pin being written stays in sight above the sheet and the keyboard; back to its
// place when `active` ends.
export function usePinLift({ node, stage, active }) {
  useEffect(() => {
    const move = y => {
      const el = node.current;
      if (!el) return;
      const text = y ? `translateY(${y.toFixed(2)}px)` : '';
      if (el.style.transform === text) return;
      el.style.transition = prefersReducedMotion() ? 'none' : `transform ${DURATION.rowMove}ms ${EASING.standard}`;
      el.style.transform = text;
    };
    if (!active || !stage) { move(0); return undefined; }
    let frame = 0;
    let watched = null;
    const sizes = new ResizeObserver(() => later());
    const place = () => {
      frame = 0;
      const el = node.current;
      const pin = el && el.querySelector('.h5-proto-pin-pending');
      const sheet = document.querySelector('#h5-proto-compose-sheet .MuiDrawer-paper');
      if (!pin || !sheet) return;
      if (watched !== sheet) { watched = sheet; sizes.observe(sheet); } // the field grows with its lines
      const viewport = window.visualViewport;
      const offset = viewport ? viewport.offsetTop : 0;
      const box = el.getBoundingClientRect();
      const dot = pin.getBoundingClientRect();
      const at = stage.getBoundingClientRect();
      // Where the pin rests: its place inside the moved box, on the box's own place (the parent does not move).
      const rest = el.parentElement.getBoundingClientRect().top + (dot.top + dot.height / 2 - box.top);
      const top = Math.max(at.top, offset);
      const bottom = Math.min(at.bottom, stage.parentElement.getBoundingClientRect().bottom, offset + (viewport ? viewport.height : window.innerHeight),
        document.documentElement.clientHeight - sheet.offsetHeight);
      const zoomedBy = el.offsetWidth ? box.width / el.offsetWidth : 1;
      move(liftFor({ pin: rest, top, bottom }) / (zoomedBy || 1));
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place); }); };
    sizes.observe(stage);
    const stop = onViewport(later);
    later();
    return () => { stop(); sizes.disconnect(); cancelAnimationFrame(frame); };
  });
}

// Keeps what `node` holds (a reply field and its buttons) in sight in the list that scrolls it, when the window changes under an open field.
export function useRevealOnResize(node, active) {
  useEffect(() => {
    if (!active) return undefined;
    let frame = 0;
    const reveal = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => node.current?.scrollIntoView({ block: 'nearest' })); };
    const stop = onViewport(reveal);
    return () => { stop(); cancelAnimationFrame(frame); };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps -- `node` is a ref
}
