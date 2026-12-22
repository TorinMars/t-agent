import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { MotionSlide, DIALOG_RADIUS } from './theme.mjs';
import { SHEET_HEADER_SX, SheetHandle, useSwipeUp } from './top-sheet.jsx';
import { trackSub } from './layer-subs.mjs';

// The shared frame of a top layer ("The layers" in docs/design/page-navigation.md): Settings, Mind maps (their own frame, MindmapLayer.jsx, with the same look), Prototypes and
// Learn are pulled down from the top over the session page. It is MUI's Drawer from the top (like the design document and the file tree sheets: `top-sheet.jsx`), so the
// scrim (the theme's 32% black), the focus trap, Escape, a tap beside it and the system's Back (back.mjs) all come with it. The session page stays as it is under it:
// no scroll lock and no resize, so the terminal keeps its size and keeps running, and the draft is untouched.
//
// Phone: 88dvh high over the full width, with the title row (title, close button at the top right) and the grip at the bottom edge (a swipe up on the header or the grip follows the
// finger and closes it); the root ends above the bottom navigation, so the bar stays usable and shows. Computer: centred, up to 840px wide, right of the rail (the rail stays
// usable); the close button, Escape and a click beside it close it (no grip). `full` (Prototypes; Mind maps has the same rectangle with its own frame): on a computer the sheet takes
// the whole height and the whole width right of the rail, with square corners; a phone ignores it.
//
// A sub-page is not a layer in a layer: `sub` (a node, `LayerSub`) lies over the whole sheet and slides in from the right, with its own back arrow in its title row. One step at a
// time: Escape and the system's Back go to `onStep` first (the sub-page's back) and close the layer when no sub-page is open.
export const LAYER_WIDTH = 840;

const ROOT_SX = {
  transform: 'translateZ(0)', // the containing block of the fixed paper: the root ends above the bar, and so does the sheet
  bottom: 'calc(var(--h5-bnav-space, 0px) + var(--h5-listen-bar, 0px))',
  '@media (min-width: 900px)': { left: 'var(--h5-nav-width, 0px)' },
  // Learn's side panels on a computer (Ask, 380px; Listen, 400px; LearnAsk.jsx, LearnListen.jsx) lie at the right edge of the window: the sheet moves left of them instead of lying under them.
  '@media (min-width: 1200px)': {
    'body:has(#h5-learn-ask[data-layout="side"]) & .h5-layer:not([data-full])': { ml: 'auto', mr: '380px' },
    'body:has(#h5-learn-listen[data-layout="side"]) & .h5-layer:not([data-full])': { ml: 'auto', mr: '400px' },
  },
};
const PAPER_SX = {
  height: 'min(88dvh, 100%)', maxHeight: 'none', width: '100%', maxWidth: LAYER_WIDTH, mx: 'auto', borderRadius: `0 0 ${DIALOG_RADIUS}px ${DIALOG_RADIUS}px`, backgroundImage: 'none',
  display: 'flex', flexDirection: 'column', overflow: 'hidden', pt: 'env(safe-area-inset-top)', color: 'text.primary',
  // Learn's own letter keyboard (a phone) replaces the bottom bar and sits at the bottom edge of the screen: the layer then fills the screen height, so the keyboard does too.
  'html[data-learn-keys] &': { height: '100%', borderRadius: 0 },
};

// A full layer on a computer: it fills its root (which starts right of the rail and ends above the Listen mini bar), and keeps clear of a tablet's safe areas.
const FULL_SX = { height: '100%', maxWidth: 'none', borderRadius: 0, boxShadow: 'none', pr: 'env(safe-area-inset-right)', pb: 'env(safe-area-inset-bottom)' };

// A sub-page reads whether the layer around it is a phone's (`wide` false), so its own header keeps the bar's look.
const LayerContext = createContext({ wide: false });
export const useLayer = () => useContext(LayerContext);

// `bar`: false leaves the title row to the content (a screen with a title row of its own); `title` / `titleId` / `closeId` name the row it draws; `extra`: nodes before the close button.
export function TopLayer({ id, surface, open, onClose, onStep, onExited, wide = false, full = false, title = '', titleId = `${id}-title`, closeId = `${id}-close`, label = '', bar = true, extra = null,
  sub = null, paperClassName = '', paperSx = null, rootProps = null, children }) {
  const swipe = useSwipeUp(() => onClose());
  const context = useMemo(() => ({ wide }), [wide]);
  const covering = wide && full;
  const handle = (event, reason) => {
    if (reason === 'backdropClick') { onClose(); return; }
    if (!onStep) { onClose(); return; }
    // Escape (and the back button, back.mjs) took a step inside the layer, not the layer: back.mjs is told (`h5Step`) and keeps the layer's history entry.
    const native = event && event.nativeEvent ? event.nativeEvent : event;
    if (native && typeof native === 'object') native.h5Step = true;
    onStep();
  };
  // On a computer the focus is not held inside (the rail stays usable), and a button that goes away (a card's grade) leaves it on the page: Escape then still goes to the layer when it
  // is the top modal and the key was not taken by a field or a menu (the old pages did the same with a listener on the document).
  const latest = useRef(null);
  latest.current = handle;
  useEffect(() => {
    if (!wide || !open) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const root = document.getElementById(id);
      if (!root || root.contains(event.target)) return; // inside: the Drawer took it
      const modals = [...document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)')];
      if (modals[modals.length - 1] !== root) return;
      latest.current(event, 'escapeKeyDown');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [wide, open, id]);
  return (
    <Drawer
      anchor="top" id={id} {...rootProps} data-surface={surface} data-layer={surface} data-layout={wide ? 'wide' : undefined} open={open} onClose={handle} sx={ROOT_SX}
      ModalProps={{ disableScrollLock: true, closeAfterTransition: false, ...(wide ? { disableEnforceFocus: true } : {}) }}
      slotProps={{
        transition: { onExited },
        paper: { className: `h5-layer ${paperClassName}`.trim(), role: 'dialog', 'aria-modal': 'true', ...(bar ? { 'aria-labelledby': titleId } : { 'aria-label': label || title }), ...(covering ? { 'data-full': '' } : {}), ...swipe, sx: [PAPER_SX, covering && FULL_SX, paperSx].filter(Boolean) },
      }}
    >
      <LayerContext.Provider value={context}>
        <Box className="h5-layer-body" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
          {bar ? (
            <Box className="h5-layer-bar" data-layer-bar sx={SHEET_HEADER_SX}>
              <Typography id={titleId} variant="h6" component="h1" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{title}</Typography>
              {extra}
              <IconButton id={closeId} onClick={() => onClose()} {...named(t('Close'))}><Icon name="close" size={22} /></IconButton>
            </Box>
          ) : null}
          {children}
          {sub}
        </Box>
        {wide ? null : <SheetHandle />}
      </LayerContext.Provider>
    </Drawer>
  );
}

// The sub-page of a layer (a group of Settings, a prototype in the viewer, a mode of Learn): it covers the whole sheet above the grip, slides in from the right and out again, and is
// drawn only while it is open or sliding. It has its own header (a back arrow), so the layer's title row is under it. `onExited` lets the owner forget what it showed.
export function LayerSub({ id, open, onExited, onEntered, keepMounted = false, surface, label, labelledBy, className = '', children }) {
  useEffect(() => (open ? trackSub() : undefined), [open]); // one more step for the back button while it is open (layer-subs.mjs)
  return (
    <MotionSlide in={open} direction="left" mountOnEnter={!keepMounted} unmountOnExit={!keepMounted} appear onEntered={onEntered} onExited={onExited}>
      <Box id={id} data-surface={surface} data-sub="" data-open={open ? '' : undefined} role="region" aria-label={label} aria-labelledby={labelledBy} className={`h5-layer-sub ${className}`.trim()}
        sx={{ position: 'absolute', inset: 0, zIndex: 1, display: 'flex', flexDirection: 'column', bgcolor: 'background.default', color: 'text.primary' }}>
        {children}
      </Box>
    </MotionSlide>
  );
}
