// The parts every top sheet shares (the design document, the file tree and the layers of TopLayer.jsx): the paper, the header row, the grip and the swipe up that closes it.
import { useRef } from 'react';
import Box from '@mui/material/Box';
import { DIALOG_RADIUS } from './theme.mjs';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';

// The file sheets (the design document, the file viewer and the file tree) slide down from the top on every screen width: one look, 88% of the height. They
// are modals, so the page behind (sidebar, terminal, bottom bar) is dimmed and not resized. On a phone a sheet is the full width of the window. On a wide
// screen it has the left edge and the width of the terminal area, as measured by terminal-box.mjs (the 900px is the breakpoint of h5.css and `wideQuery`).
export const TOP_SHEET_PAPER = {
  height: '88dvh', maxWidth: 1200, width: '100%', mx: 'auto', borderRadius: `0 0 ${DIALOG_RADIUS}px ${DIALOG_RADIUS}px`, backgroundImage: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden', pt: 'env(safe-area-inset-top)',
  '@media (min-width: 900px)': { left: 'var(--h5-terminal-left, 0px)', right: 'auto', width: 'var(--h5-terminal-width, 100%)', maxWidth: 'none', mx: 0 },
};

// The header of a sheet or side panel (the file sheets here and in FileTree.jsx; T-Attention draws the same): 56px high, the title in h6 with a caption
// line under it, the icon buttons at the end ("One dialog pattern" in docs/design/page-dialogs.md).
export const SHEET_HEADER_SX = { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 56, boxSizing: 'border-box', pl: 2, pr: 1, py: 0.5, borderBottom: 1, borderColor: 'divider' };

// The grip at the bottom edge of a top sheet (phone only: a computer has the Close button, Escape and a click beside the sheet).
// A finger on the grip must stay on it. Chrome does not always give a touch to the element under the finger: it aims it at the best element near the finger
// that answers one (a button, a list row, the scrim). The grip needs both of these to win ("The layers" in docs/design/page-navigation.md):
// - an `:active` style (the bar gets brighter while the finger is on it), so that Chrome counts it as answering a touch; without one the scrim wins beside it;
// - `position: relative`, so that it is painted with the positioned boxes and above what the list above it has clipped away under it (its rows are
//   positioned); without it a row that ends at the grip's top edge wins.
export function SheetHandle() {
  return (
    <Box className="h5-design-handle" aria-hidden="true" sx={{ position: 'relative', flex: '0 0 auto', display: 'flex', justifyContent: 'center', pt: 0.5, pb: 1, '&:active > *': { bgcolor: 'text.secondary' } }}>
      <Box sx={{ width: 36, height: 4, borderRadius: 2, bgcolor: 'text.disabled' }} />
    </Box>
  );
}

// True when the touch began inside a scrolling box (the document, the tree, a table). The box counts whatever its position: at its end, or with too little
// content to scroll, a finger moving up is still someone scrolling the list, and the sheet must not follow it.
export function inScrollingBox(node, paper) {
  for (let el = node; el && el !== paper; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

// A swipe up closes the top sheet (what MUI's SwipeableDrawer did, in a few lines and without its 7 KB). The finger moves the sheet with it; letting go
// after 25% of the sheet's height, or after a quick flick up, closes it, else it slides back. Only a swipe that starts outside the scrolling content
// (the header, the handle at the bottom edge, a note) moves the sheet. The sheet's closing slide starts from where the finger left it.
export function useSwipeUp(onClose, moved = null) {
  const drag = useRef(null);
  const paper = event => event.currentTarget;
  // `moved(event)`: the elements the finger moves (the layer of the mind map moves its box and its grip together); the paper that was touched when not given.
  const nodes = event => (moved ? moved(event) : [paper(event)]);
  const onTouchStart = event => {
    if (event.touches.length !== 1) { drag.current = null; return; }
    // A touch in the outline list (a drawer of its own, whose React events still bubble through the sheet) never drags the sheet.
    if (!event.currentTarget.contains(event.target)) { drag.current = null; return; }
    if (inScrollingBox(event.target, event.currentTarget)) { drag.current = null; return; }
    drag.current = { y: event.touches[0].clientY, x: event.touches[0].clientX, t: performance.now(), dy: 0, active: false };
  };
  const onTouchMove = event => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - event.touches[0].clientY; // how far up the finger has moved
    const dx = event.touches[0].clientX - d.x;
    if (!d.active) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { drag.current = null; return; } // down or sideways: a scroll, not a swipe
      d.active = true;
    }
    d.dy = Math.max(0, dy);
    for (const node of nodes(event)) {
      node.style.transition = 'none';
      node.style.transform = `translateY(${-d.dy}px)`;
    }
  };
  const onTouchEnd = event => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.active) return;
    const list = nodes(event);
    const node = list[0];
    const speed = d.dy / Math.max(1, performance.now() - d.t); // px per ms
    for (const item of list) item.style.transition = '';
    if (d.dy > node.offsetHeight * 0.25 || (speed > 0.6 && d.dy > 40)) { onClose(); return; } // the closing slide starts from here
    for (const item of list) {
      item.style.transition = prefersReducedMotion() ? 'none' : `transform ${SPRING_MS}ms ${SPRING_EASING}`; // no spring with reduced motion
      item.style.transform = 'none';
    }
  };
  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: onTouchEnd };
}
