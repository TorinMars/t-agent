import { useEffect, useState } from 'react';
import Backdrop from '@mui/material/Backdrop';
import Box from '@mui/material/Box';
import { createPortal } from 'react-dom';
import { NavMenuButton } from './NavMenuButton.jsx';
import { SheetHandle, useSwipeUp } from './top-sheet.jsx';

// The scrim and the grip of the mind maps layer ("The layers" in docs/design/page-navigation.md). The view itself is a plain element (`#h5-mindmap`, public/js/mindmap.js, placed by h5.js
// `fitMindmapView`: at most 88% of the window high on a phone; on a computer the whole height and the whole width right of the rail, the same rectangle as the Prototypes layer); it takes its look from here:
// a 32% scrim of the theme over the session page (a tap on it closes the layer), and on a phone a grip strip right under the box (a swipe up on it follows the finger and closes the layer, the box moves with it).
// The box and the grip leave through the same short slide (motion.mjs `layerOut`); the scrim fades.
const GONE_MS = 260; // the longest of the layer's exit (DURATION.layerOut) with a margin: the scrim and the grip are taken away after it
const BASE = { position: 'fixed', zIndex: 1249, bottom: 'var(--h5-listen-bar, 0px)', left: 0, right: 0, '@media (min-width: 900px)': { left: 'var(--h5-nav-width, 0px)', bottom: 0 } };

export function MindmapLayer({ state, ui }) {
  const open = Boolean(state.app && state.app.id === 'maps');
  const [kept, setKept] = useState(open);
  useEffect(() => {
    if (open) { setKept(true); return undefined; }
    const timer = setTimeout(() => setKept(false), GONE_MS);
    return () => clearTimeout(timer);
  }, [open]);
  const swipe = useSwipeUp(() => ui.actions.closeMindmaps(), () => [document.getElementById('h5-mindmap'), document.getElementById('h5-mindmap-grip')].filter(Boolean));
  if (!open && !kept) return null;
  return (
    <>
      {/* A phone: the menu button of every destination's page, in the place the view keeps for it at the left of its list's title row (mindmap.js `start`). */}
      {!state.wide && state.mindmapMenuHost ? createPortal(<NavMenuButton ui={ui} id="h5-mindmap-menu" />, state.mindmapMenuHost) : null}
      <Backdrop id="h5-mindmap-scrim" open={open} onClick={() => ui.actions.closeMindmaps()} invisible={Boolean(state.wide)} sx={state.wide ? [BASE, { zIndex: 1199 }] : [BASE, theme => ({ backgroundColor: theme.layerScrim })]} />
      {state.wide ? null : (
        <Box id="h5-mindmap-grip" aria-hidden="true" {...swipe} data-no-edge-swipe=""
          sx={{ position: 'fixed', zIndex: 1251, left: 0, right: 0, top: 'var(--h5-map-height, 0px)', maxWidth: 840, mx: 'auto', bgcolor: 'background.default', borderRadius: '0 0 8px 8px', opacity: open ? 1 : 0, transition: 'opacity 150ms' }}>
          <SheetHandle />
        </Box>
      )}
    </>
  );
}
