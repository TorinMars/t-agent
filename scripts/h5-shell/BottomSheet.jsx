import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import { alpha, getOverlayAlpha } from '@mui/material/styles';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';
import { claimGesture, registerSheetControl, releaseSheet, releaseStops, sheetOffset, translateYOf, velocityOf } from './sheet-drag.mjs';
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
//
// `stops` (the Needs you sheet; "Two stops" in docs/design/page-dialogs.md): a sheet that rests at half height or at full height. `{ id, half, full,
// footer, footerHeight, onChange }`: `half` and `full` are CSS heights (the sheet is as tall as `full` and sits lower at its half stop), `footer` a node
// that stays at the bottom of the screen while the sheet moves between its stops, `footerHeight` its height in px, `id` names the sheet for the finger
// that drives it from outside (`sheetControl` of sheet-drag.mjs: a chat's composer, ComposerGestures.jsx) and `onChange(stop)` hears 'half' or 'full'.
// It opens at half. A drag up from half goes to full, a drag down from full goes to half and further closes it; where the content scrolls it keeps
// scrolling (at full, a drag up; at half, only a drag that starts on the grip or the header, or in content at its top, moves the sheet down). A sheet
// without `stops` keeps its one stop.
// It lies at the z-index of a modal, like the phone's navigation drawer (TaskDrawer.jsx): a sheet that opens while the drawer is open (a notice's tap, the drawer's own
// menu) is the later one in the page and so on top of it, never under it. A caller's `sx` can raise it further.
const ROOT_SX = { zIndex: theme => theme.zIndex.modal };

export function BottomSheet({ open, onClose, grip = true, stops = null, slotProps = {}, sx = null, children, ...props }) {
  const [paper, setPaper] = useState(null);
  useSheetDrag(paper, { open, onClose, stops });
  const own = slotProps.paper || {};
  const gripNode = grip ? <SheetGrip sx={grip === true ? undefined : grip} /> : null;
  return (
    <Drawer
      {...props} anchor="bottom" open={open} onClose={onClose} sx={[ROOT_SX, ...(Array.isArray(sx) ? sx : [sx])]}
      slotProps={{
        ...slotProps,
        paper: {
          ...own, ref: setPaper, 'data-sheet': 'bottom', ...(stops ? { 'data-sheet-id': stops.id } : {}),
          sx: [SHEET_PAPER, ...(stops ? [stopsPaper(stops)] : []), ...(Array.isArray(own.sx) ? own.sx : [own.sx])],
        },
      }}
    >
      {stops ? (
        <>
          <Box data-sheet-probe="" aria-hidden="true" sx={{ position: 'absolute', left: 0, bottom: 0, width: 0, height: stops.half, visibility: 'hidden', pointerEvents: 'none' }} />
          <Box data-sheet-body="" data-stop="half" data-room="half" sx={stopsBody(stops)}>
            {gripNode}
            {children}
          </Box>
          {stops.footer ? <Box data-sheet-footer="" sx={stopsFooter(stops)}>{stops.footer}</Box> : null}
        </>
      ) : (
        <>
          {gripNode}
          {children}
        </>
      )}
    </Drawer>
  );
}

const SHEET_PAPER = { borderTopLeftRadius: 8, borderTopRightRadius: 8, overscrollBehavior: 'contain' };

// A sheet with stops: the paper is as tall as the full stop and has no surface of its own (a touch above the body goes through to the scrim, whose tap
// closes the sheet); the body is the surface (the Drawer's own elevation 16 and corners) and sits `full - half` lower at its half stop (`data-stop`); the footer stays at
// the bottom of the screen. `data-room` is the room the content has: at the half stop the body's bottom is `full - half` below the screen, so the room ends above
// the screen's bottom edge (the bottom padding takes that off); it is the full one while the sheet moves (BottomSheet.jsx `useSheetDrag`).
const footerSpace = stops => `calc(${stops.footerHeight || 0}px + env(safe-area-inset-bottom))`;
const stopsPaper = stops => ({ '--sheet-full': stops.full, '--sheet-half': stops.half, '--sheet-gap': 'calc(var(--sheet-full) - var(--sheet-half))', height: 'var(--sheet-full)', maxHeight: 'var(--sheet-full)', backgroundColor: 'transparent', backgroundImage: 'none', boxShadow: 'none', pointerEvents: 'none', overflow: 'visible', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' });
const stopsBody = stops => theme => {
  const overlay = alpha('#fff', Number(getOverlayAlpha(16)));
  return {
    pointerEvents: 'auto', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
    backgroundColor: theme.palette.background.paper, backgroundImage: `linear-gradient(${overlay}, ${overlay})`, boxShadow: theme.shadows[16],
    borderTopLeftRadius: 8, borderTopRightRadius: 8, paddingBottom: footerSpace(stops),
    '&[data-stop="half"]': { transform: 'translateY(var(--sheet-gap))' },
    '&[data-room="half"]': { paddingBottom: `calc(${footerSpace(stops)} + var(--sheet-gap))` },
  };
};
const stopsFooter = stops => theme => ({
  position: 'absolute', left: 0, right: 0, bottom: 0, boxSizing: 'border-box', pointerEvents: 'auto', pb: 'env(safe-area-inset-bottom)', minHeight: stops.footerHeight || 0,
  backgroundColor: theme.palette.background.paper, backgroundImage: `linear-gradient(${alpha('#fff', Number(getOverlayAlpha(16)))}, ${alpha('#fff', Number(getOverlayAlpha(16)))})`,
  borderTop: 1, borderColor: 'divider',
});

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
// `stops`: the sheet has two stops (`BottomSheet`): T, the px below its full place, is the body's move up to the gap between the stops and the paper's
// move beyond it, so a finger moves the whole sheet 1:1; the let-go is `releaseStops` (full, half or closed) and a finger on another part of the page drives the
// same sheet through `sheetControl`.
export function useSheetDrag(node, { open, onClose, scrim = defaultScrim, stops = null }) {
  const latest = useRef({ open, onClose, scrim, stops });
  latest.current = { open, onClose, scrim, stops };
  const timer = useRef(0); // the end of a spring back
  useEffect(() => {
    if (!node) return undefined;
    const twoStops = Boolean(latest.current.stops);
    let g = null; // the gesture: { id, x, y, start, offset, samples, mode: null | 'sheet' | 'native', grip, held }
    let drive = null; // a finger that is not on the sheet (on the composer) moves it: { current, samples }
    const shade = () => latest.current.scrim(node);
    const body = () => node.querySelector(':scope > [data-sheet-body]');
    const gap = () => { const probe = node.querySelector(':scope > [data-sheet-probe]'); return probe ? Math.max(0, node.offsetHeight - probe.offsetHeight) : 0; };
    // T now: the paper's move (the opening slide) and the body's.
    const positionNow = () => {
      const inner = body();
      return Math.max(0, translateYOf(getComputedStyle(node).transform)) + (inner ? Math.max(0, translateYOf(getComputedStyle(inner).transform)) : 0);
    };
    const place = offset => {
      const back = shade();
      if (twoStops) {
        const inner = body();
        const between = gap();
        if (inner) { inner.style.transition = 'none'; inner.style.transform = `translate(0px, ${Math.min(offset, between)}px)`; }
        node.style.transition = 'none';
        node.style.transform = `translate(0px, ${Math.max(0, offset - between)}px)`;
        if (back) { back.style.transition = 'none'; back.style.opacity = String(Math.max(0, 1 - Math.max(0, offset - between) / Math.max(1, node.offsetHeight - between))); }
        return;
      }
      node.style.transition = 'none';
      node.style.transform = `translate(0px, ${offset}px)`; // the form MUI's Slide keeps when the sheet closes from here (its exit starts where the finger left it)
      if (back) { back.style.transition = 'none'; back.style.opacity = String(Math.max(0, 1 - offset / Math.max(1, node.offsetHeight))); }
    };
    const springBack = (stop = 0) => {
      clearTimeout(timer.current);
      const back = shade();
      if (twoStops) { glide(stop); return; }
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
    // Two stops: the sheet goes to a stop (0: full, 1: half) with the short ease (at once with reduced motion), then the page's own style takes it over
    // (the body's `data-stop`, its room `data-room`): what the gesture set is cleared at the same moment.
    const stopValue = index => (index === 0 ? 'full' : 'half');
    const glide = index => {
      clearTimeout(timer.current);
      const inner = body();
      const back = shade();
      const settleStop = () => {
        clearTimeout(timer.current);
        if (g && g.mode === 'sheet') return;
        if (inner) { inner.style.transition = ''; inner.style.transform = ''; inner.setAttribute('data-stop', stopValue(index)); inner.setAttribute('data-room', stopValue(index)); }
        node.style.transition = '';
        node.style.transform = 'none';
        if (back) { back.style.transition = ''; back.style.opacity = ''; }
        drive = null;
      };
      const to = index === 0 ? 0 : gap();
      if (!inner || prefersReducedMotion()) { settleStop(); return; }
      const ease = `${SPRING_MS}ms ${SPRING_EASING}`;
      inner.style.transition = `transform ${ease}`;
      inner.style.transform = `translate(0px, ${to}px)`;
      node.style.transition = `transform ${ease}`;
      node.style.transform = 'none';
      if (back) { back.style.transition = `opacity ${ease}`; back.style.opacity = ''; }
      timer.current = setTimeout(settleStop, SPRING_MS + 40);
    };
    // The nearest stop to T (0: full, 1: half), where a gesture that is not decided goes back to.
    const nearest = offset => (twoStops && Math.abs(offset - gap()) < Math.abs(offset) ? 1 : 0);
    const startFrom = offset => {
      const inner = body();
      if (inner) inner.setAttribute('data-room', 'full'); // while it moves the room is the whole body: what is below the screen's edge shows when it comes up
      place(offset);
    };
    // The let-go of a gesture at T = `current`, moving at `velocity`: a stop, or closed.
    const finish = (event, current, velocity, from) => {
      if (twoStops) {
        const between = gap();
        const choice = releaseStops({ offset: current, stops: [0, between], size: node.offsetHeight, velocity });
        if (choice !== 'close') { if (latest.current.stops.onChange) latest.current.stops.onChange(stopValue(choice)); glide(choice); return; }
        latest.current.onClose(event, 'swipe'); // its closing (a slide, or the fade with reduced motion) starts where the finger left it
        requestAnimationFrame(() => requestAnimationFrame(() => { if (node.isConnected && latest.current.open) glide(from); }));
        return;
      }
      const choice = releaseSheet({ offset: current, size: node.offsetHeight, velocity });
      if (choice !== 'close') { springBack(); return; }
      latest.current.onClose(event, 'swipe'); // its closing (a slide, or the fade with reduced motion) starts where the finger left it
      // A close that was refused (the sheet is still open a moment later): back to its place.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (node.isConnected && latest.current.open) springBack(); }));
    };
    const onStart = event => {
      if (event.touches.length !== 1) { g = null; return; }
      const target = event.target;
      if (!(target instanceof Element) || !node.contains(target) || target.closest(NO_DRAG)) { g = null; return; }
      const touch = event.touches[0];
      // Still rising (or springing back): the finger catches it where it is.
      const offset = twoStops ? positionNow() : Math.max(0, translateYOf(getComputedStyle(node).transform));
      const rest = twoStops ? (body() && body().getAttribute('data-stop') === 'full' ? 0 : gap()) : 0;
      const held = Math.abs(offset - rest) > 0.5;
      if (held) { clearTimeout(timer.current); startFrom(offset); }
      g = { id: touch.identifier, x: touch.clientX, y: touch.clientY, offset, current: offset, samples: [], mode: null, grip: Boolean(target.closest('[data-sheet-grip]')), target, held, from: nearest(offset) };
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
        if (g.mode === 'native') { if (g.held) springBack(g.from); return; }
        if (twoStops && !g.held) startFrom(g.offset);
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
      if (done.mode !== 'sheet') { if (done.held) springBack(done.from); return; } // a tap: a caught sheet goes on to its place
      const lifted = event.type === 'touchend';
      if (!lifted) { springBack(done.from); return; } // the page took the touch away: back where it was
      finish(event, done.current, velocityOf(done.samples, event.timeStamp || performance.now()), done.from);
    };
    node.addEventListener('touchstart', onStart, { passive: true });
    node.addEventListener('touchmove', onMove, { passive: false });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);
    // A finger elsewhere on the page drives a sheet with two stops (sheet-pull.mjs): `begin` takes the sheet where it is, `follow` puts it where the finger
    // is (T), `end(event, lifted, velocity)` lets go (a stop or closed, by the position and the speed: the caller's, px/ms toward closing, or the sheet's own), `cancel` puts it at its stop again.
    const unregister = twoStops ? registerSheetControl(node.dataset.sheetId, {
      size: () => node.offsetHeight,
      gap,
      begin: () => { drive = { current: node.offsetHeight, samples: [] }; clearTimeout(timer.current); startFrom(node.offsetHeight); },
      follow: (offset, time) => {
        if (!drive) return;
        drive.current = Math.max(0, offset);
        drive.samples.push({ t: time || performance.now(), offset: drive.current });
        if (drive.samples.length > 12) drive.samples.shift();
        place(drive.current);
      },
      end: (event, lifted, velocity = null) => {
        const done = drive;
        if (!done) return;
        if (!lifted) { glide(1); return; }
        finish(event, done.current, velocity === null ? velocityOf(done.samples, event.timeStamp || performance.now()) : velocity, 1);
      },
    }) : node.dataset.sheetId ? registerSheetControl(node.dataset.sheetId, {
      // One stop, driven by a finger that is not on the sheet (a chat's composer, ComposerGestures.jsx): the same calls and the same let-go rule
      // (`releaseStops` with the one stop); a sheet that is not kept glides down to where it came from and closes.
      size: () => node.offsetHeight,
      begin: () => { drive = { current: node.offsetHeight, samples: [] }; clearTimeout(timer.current); place(node.offsetHeight); },
      follow: offset => { if (drive) { drive.current = Math.max(0, offset); place(drive.current); } },
      end: (event, lifted, velocity = 0) => {
        const done = drive;
        drive = null;
        if (!done) return;
        const size = node.offsetHeight;
        if (!lifted || releaseStops({ offset: done.current, stops: [0], size, velocity }) !== 'close') { springBack(); return; }
        if (prefersReducedMotion()) { latest.current.onClose(event, 'swipe'); return; }
        const ease = `${SPRING_MS}ms ${SPRING_EASING}`;
        const back = shade();
        node.style.transition = `transform ${ease}`;
        node.style.transform = `translate(0px, ${size}px)`;
        if (back) { back.style.transition = `opacity ${ease}`; back.style.opacity = '0'; }
        timer.current = setTimeout(() => latest.current.onClose(event, 'swipe'), SPRING_MS);
      },
    }) : null;
    return () => {
      clearTimeout(timer.current);
      if (unregister) unregister();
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
