import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';
import { claimGesture, releaseSheet, sheetOffset, translateYOf, velocityOf } from './sheet-drag.mjs';
import { TOUCH } from './theme.mjs';

// A phone's bottom sheet ("Bottom sheets" in docs/design/page-dialogs.md): MUI's Drawer from the bottom (the modal: focus trap, Escape, the scrim, the
// system's Back through back.mjs, labelled by the caller's title), with the project's look (8px top corners, the grip at the top edge on a touch screen)
// and a finger that moves it: a drag down moves the sheet 1:1, let go past a distance or quickly it closes, else it springs back. A touch while it is
// still rising takes it over. Content that scrolls keeps scrolling: only a drag that starts on the grip or the header (`data-sheet-grip`), or in content
// scrolled to its top, moves the sheet. With reduced motion the drag still follows the finger and the let-go has no spring. A mouse does nothing new.
//
// The props are the Drawer's (`anchor` is always "bottom"); `onClose(event, reason)` also gets the reason 'swipe'. A close it refuses (a guard that
// asks first) leaves the sheet open, and the sheet goes back to its place. `grip`: false leaves the grip out; an object is the grip's `sx` (its place in
// a padded sheet).
export function BottomSheet({ open, onClose, grip = true, slotProps = {}, children, ...props }) {
  const [paper, setPaper] = useState(null);
  useSheetDrag(paper, { open, onClose });
  const own = slotProps.paper || {};
  return (
    <Drawer
      {...props} anchor="bottom" open={open} onClose={onClose}
      slotProps={{
        ...slotProps,
        paper: { ...own, ref: setPaper, 'data-sheet': 'bottom', sx: [SHEET_PAPER, ...(Array.isArray(own.sx) ? own.sx : [own.sx])] },
      }}
    >
      {grip ? <SheetGrip sx={grip === true ? undefined : grip} /> : null}
      {children}
    </Drawer>
  );
}

const SHEET_PAPER = { borderTopLeftRadius: 8, borderTopRightRadius: 8, overscrollBehavior: 'contain' };

// The grip: a 32 x 4px bar centred at the top edge, on a touch screen only (a computer closes with its buttons, Escape or a click beside the sheet).
// A drag that starts on it always moves the sheet.
export function SheetGrip({ sx }) {
  return (
    <Box className="h5-sheet-grip" data-sheet-grip="" aria-hidden="true" sx={{ display: 'none', flex: '0 0 auto', justifyContent: 'center', pt: 1, pb: 0.5, [TOUCH]: { display: 'flex' }, ...sx }}>
      <Box sx={{ width: 32, height: 4, borderRadius: 2, bgcolor: 'text.disabled' }} />
    </Box>
  );
}

// Where a drag may not start: a field (its caret and selection), a slider.
const NO_DRAG = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [data-sheet-grip="off"]';

// Every scrolling box from the touched element up to the sheet: at its top (nothing to scroll back first)?
function scrolledToTop(target, sheet) {
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
    if (el === sheet) break; // the sheet itself may scroll (a Drawer's paper does)
  }
  return true;
}

// The finger on a sheet at the bottom of the screen (`node`: the element that moves, the Drawer's paper or a sheet of its own). Touch events, not
// pointer events: only a non-passive touchmove can keep the browser from scrolling once the sheet has the gesture (iOS Safari included).
// `scrim`: the element that dims the page, faded with the drag (the Drawer's backdrop by default). A close by a drag starts where the finger left the
// sheet: MUI's Slide goes on from there, and with reduced motion the theme's fade (theme.mjs `SoftFade`) fades it there and then takes the move off.
export function useSheetDrag(node, { open, onClose, scrim = defaultScrim }) {
  const latest = useRef({ open, onClose, scrim });
  latest.current = { open, onClose, scrim };
  const timer = useRef(0); // the end of a spring back
  useEffect(() => {
    if (!node) return undefined;
    let g = null; // the gesture: { id, x, y, start, offset, samples, mode: null | 'sheet' | 'native', grip, held }
    const shade = () => latest.current.scrim(node);
    const place = offset => {
      node.style.transition = 'none';
      node.style.transform = `translate(0px, ${offset}px)`; // the form MUI's Slide keeps when the sheet closes from here (its exit starts where the finger left it)
      const back = shade();
      if (back) { back.style.transition = 'none'; back.style.opacity = String(Math.max(0, 1 - offset / Math.max(1, node.offsetHeight))); }
    };
    const springBack = () => {
      clearTimeout(timer.current);
      const back = shade();
      if (prefersReducedMotion()) { settle(); return; }
      const ease = `${SPRING_MS}ms ${SPRING_EASING}`;
      node.style.transition = `transform ${ease}`;
      node.style.transform = 'none';
      if (back) { back.style.transition = `opacity ${ease}`; back.style.opacity = ''; }
      timer.current = setTimeout(settle, SPRING_MS + 40);
    };
    const settle = () => {
      clearTimeout(timer.current);
      if (g && g.mode === 'sheet') return; // a new drag has it
      node.style.transition = '';
      node.style.transform = 'none';
      const back = shade();
      if (back) { back.style.transition = ''; back.style.opacity = ''; }
    };
    const onStart = event => {
      if (event.touches.length !== 1) { g = null; return; }
      const target = event.target;
      if (!(target instanceof Element) || !node.contains(target) || target.closest(NO_DRAG)) { g = null; return; }
      const touch = event.touches[0];
      // Still rising (or springing back): the finger catches it where it is.
      const offset = Math.max(0, translateYOf(getComputedStyle(node).transform));
      const held = offset > 0.5;
      if (held) { clearTimeout(timer.current); place(offset); }
      g = { id: touch.identifier, x: touch.clientX, y: touch.clientY, offset, current: offset, samples: [], mode: null, grip: Boolean(target.closest('[data-sheet-grip]')), target, held };
    };
    const onMove = event => {
      if (!g || g.mode === 'native') return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      const toward = touch.clientY - g.y;
      if (!g.mode) {
        const atEdge = scrolledToTop(g.target, node);
        g.mode = claimGesture({ dx: touch.clientX - g.x, toward, grip: g.grip, atEdge, offset: g.offset });
        // Not decided yet, but heading down where the sheet would take it: the browser must not start a scroll or a bounce meanwhile (after one
        // uncancelled move it may refuse to stop it).
        if (!g.mode) { if (toward > 0 && (g.grip || atEdge) && event.cancelable) event.preventDefault(); return; }
        if (g.mode === 'native') { if (g.held) springBack(); return; }
      }
      if (event.cancelable) event.preventDefault();
      g.current = sheetOffset(g.offset, toward);
      g.samples.push({ t: event.timeStamp || performance.now(), offset: g.current });
      if (g.samples.length > 12) g.samples.shift();
      place(g.current);
    };
    const onEnd = event => {
      const done = g;
      g = null;
      if (!done || done.mode === 'native') return;
      if (done.mode !== 'sheet') { if (done.held) springBack(); return; } // a tap: a caught sheet goes on to its place
      const lifted = event.type === 'touchend';
      const choice = lifted ? releaseSheet({ offset: done.current, size: node.offsetHeight, velocity: velocityOf(done.samples, event.timeStamp || performance.now()) }) : 'stay';
      if (choice !== 'close') { springBack(); return; }
      latest.current.onClose(event, 'swipe'); // its closing (a slide, or the fade with reduced motion) starts where the finger left it
      // A close that was refused (the sheet is still open a moment later): back to its place.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (node.isConnected && latest.current.open) springBack(); }));
    };
    node.addEventListener('touchstart', onStart, { passive: true });
    node.addEventListener('touchmove', onMove, { passive: false });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);
    return () => {
      clearTimeout(timer.current);
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
    };
  }, [node]);
}

// The Drawer's backdrop: the paper's sibling in the modal.
function defaultScrim(node) {
  const modal = node.parentElement;
  return modal ? [...modal.children].find(child => child.classList.contains('MuiBackdrop-root')) || null : null;
}
