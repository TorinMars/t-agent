import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { NavMenuButton } from './NavMenuButton.jsx';
import { MotionSlide, DIALOG_RADIUS, dense, DENSE_SIZES } from './theme.mjs';
import { SHEET_HEADER_SX, SheetHandle, useSwipeUp } from './top-sheet.jsx';
import { trackSub } from './layer-subs.mjs';
import { PanelDrop } from './PanelDrop.jsx';

// The shared frame of a top layer ("The layers" and "The panel" in docs/design/page-navigation.md): MUI's Drawer from the top (like the design document and the file tree
// sheets: `top-sheet.jsx`), so the focus trap, Escape and the system's Back (back.mjs) come with it. The session page stays as it is under it: no scroll lock and no
// resize, so the terminal keeps its size and keeps running, and the draft is untouched.
//
// Computer (`wide`): THE panel every app has, T-Attention, Settings and the pages over it included: the whole height and the whole width right of the rail (the rail
// stays usable), square corners, a title row with the close button at the top right (40px with a pointer, 56px in touch input mode), no grip. It is a layer over the
// terminal: it comes down from the top and goes back up (PanelDrop.jsx), with the Drawer's shadow under its lower edge while it travels. There is no other size: an app's
// screen uses this frame and draws none of its own (test/app-frame.test.js). Mind maps has the same rectangle with its own frame (MindmapLayer.jsx). One panel taking
// another's place slides down over it, and the old one stays still under it until the new one has arrived.
// Phone (every destination's and app's page: Settings, T-Attention, Mail, Prototypes, Learn, the Editor and the other apps): 88dvh high over the full width, with the title row and the grip at the bottom edge (a swipe up on the header or the grip
// follows the finger and closes it); the root ends above the Listen mini bar. A tap beside it closes it. The title row starts with the phone's menu button, which
// opens the navigation drawer over the sheet; a sheet with a title row of its own draws it there itself.
//
// A sub-page is not a layer in a layer: `sub` (a node, `LayerSub`) lies over the whole sheet and slides in from the right, with its own back arrow in its title row. One step at a
// time: Escape and the system's Back go to `onStep` first (the sub-page's back) and close the layer when no sub-page is open.
export const LAYER_WIDTH = 840; // a phone's sheet on a screen nearly as wide as the computer layout
// The column of a panel's forms and text, left aligned under the title ("The panel" in docs/design/page-navigation.md); the charts of Usage time and Memories are wider.
export const PANEL_CONTENT_WIDTH = 720;
export const PANEL_CHART_WIDTH = 960;

// Learn's side panels on a computer (Ask, 380px; Listen, 400px; LearnAsk.jsx, LearnListen.jsx) lie at the right edge of the window under the title row: what is in the
// panel moves left of them, and the panel keeps its rectangle.
const SIDE = '.h5-layer-body > :not(.h5-layer-bar)';
const ROOT_SX = {
  transform: 'translateZ(0)', // the containing block of the fixed paper: the root ends above the Listen mini bar, and so does the sheet
  bottom: 'var(--h5-listen-bar, 0px)',
  '@media (min-width: 900px)': { left: 'var(--h5-nav-width, 0px)' },
  '@media (min-width: 1200px)': {
    [`body:has(#h5-learn-ask[data-layout="side"]) &#h5-learn ${SIDE}`]: { marginRight: '380px' },
    [`body:has(#h5-learn-listen[data-layout="side"]) &#h5-learn ${SIDE}`]: { marginRight: '400px' },
  },
};
// The panel's root is the rectangle it travels in: nothing of it (its shadow included) is drawn over the rail or the Listen mini bar.
const WIDE_ROOT_SX = { overflow: 'hidden' };
const PAPER_SX = {
  height: 'min(88dvh, 100%)', maxHeight: 'none', width: '100%', maxWidth: LAYER_WIDTH, mx: 'auto', borderRadius: `0 0 ${DIALOG_RADIUS}px ${DIALOG_RADIUS}px`, backgroundImage: 'none',
  display: 'flex', flexDirection: 'column', overflow: 'hidden', pt: 'env(safe-area-inset-top)', color: 'text.primary',
  // Learn's own letter keyboard (a phone) replaces the terminal's bottom area and sits at the bottom edge of the screen: the layer then fills the screen height, so the keyboard does too.
  'html[data-learn-keys] &': { height: '100%', borderRadius: 0 },
};

// The panel of a computer: it fills its root (which starts right of the rail and ends above the Listen mini bar), and keeps clear of a tablet's safe areas.
const PANEL_SX = { height: '100%', maxWidth: 'none', borderRadius: 0, pr: 'env(safe-area-inset-right)', pb: 'env(safe-area-inset-bottom)' };

// A phone's title row: the menu button 4px from the edge, its 24px icon then where the title was.
const PHONE_BAR_SX = { pl: 0.5 };
// The panel's title row with a pointer: 40px, the title in subtitle1, 32px icon buttons with their icons as they are.
const PANEL_BAR_SX = dense({ minHeight: DENSE_SIZES.titleRow, paddingTop: 0, paddingBottom: 0, '& .MuiIconButton-root': { width: DENSE_SIZES.field, height: DENSE_SIZES.field, padding: 0 } });

// A sub-page reads whether the layer around it is a phone's (`wide` false), so its own header keeps the bar's look.
const LayerContext = createContext({ wide: false });
const PHONE_SCRIM = theme => ({ backgroundColor: theme.layerScrim });
export const useLayer = () => useContext(LayerContext);

// `bar`: false leaves the title row to the content (a screen with a title row of its own); `title` / `titleId` / `closeId` name the row it draws; `start`: nodes at its left end, before the
// title; `extra`: nodes before the close button; `onCloseButton`: what the close button does when it is not `onClose` (Escape and the system's Back stay `onClose`);
// `afterTitle`: nodes right after the title (T-Attention's view toggle), the rest then stands at the end.
export function TopLayer({ id, menuId, surface, open, onClose, onStep, onExited, wide = false, title = '', titleId = `${id}-title`, closeId, titleClass, closeClass, translate, label = '', bar = true, start = null, extra = null, afterTitle = null, onCloseButton = null,
  sub = null, paperClassName = '', paperProps = null, rootProps = null, zIndex = 0, restoreFocus = false, children }) {
  const swipe = useSwipeUp(() => onClose());
  const context = useMemo(() => ({ wide }), [wide]);
  const handle = (event, reason) => {
    if (reason === 'backdropClick') { onClose(); return; }
    if (!onStep) { onClose(); return; }
    // Escape (and the back button, back.mjs) took a step inside the layer, not the layer: back.mjs is told (`h5Step`) and keeps the layer's history entry.
    const native = event && event.nativeEvent ? event.nativeEvent : event;
    if (native && typeof native === 'object') native.h5Step = true;
    onStep();
  };
  // On a computer the Drawer gives no focus back by itself (it would put it on the rail button that opened it): panels.mjs does. `restoreFocus`: a page over
  // Settings gives it back to its row there.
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
      anchor="top" id={id} {...rootProps} data-nav-page={wide ? undefined : ''} data-surface={surface} data-layer={surface} data-layout={wide ? 'wide' : undefined} open={open} onClose={handle} sx={[ROOT_SX, wide && WIDE_ROOT_SX, zIndex ? { zIndex: theme => theme.zIndex.drawer + zIndex } : null]}
      {...(wide ? { slots: { transition: PanelDrop } } : {})}
      ModalProps={{ disableScrollLock: true, closeAfterTransition: false, ...(wide ? { disableEnforceFocus: true, disableRestoreFocus: !restoreFocus } : {}) }}
      slotProps={{
        // A phone's layer also comes down when it is mounted already open, which is how every lazy screen mounts (MUI's Drawer skips that).
        transition: { onExited, ...(wide ? {} : { appear: true }) },
        // The panel covers all the scrim would dim: none is drawn, so it slides over the session page itself.
        ...(wide ? { backdrop: { invisible: true, transitionDuration: 0 } } : { backdrop: { sx: PHONE_SCRIM } }),
        paper: { className: `h5-layer ${paperClassName}`.trim(), role: 'dialog', 'aria-modal': 'true', ...(bar ? { 'aria-labelledby': titleId } : { 'aria-label': label || title }), ...(wide ? { 'data-full': '' } : {}), ...paperProps, ...swipe, sx: [PAPER_SX, wide && PANEL_SX].filter(Boolean) },
      }}
    >
      <LayerContext.Provider value={context}>
        <Box className="h5-layer-body" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
          {bar ? (
            <Box className="h5-layer-bar" data-layer-bar sx={[SHEET_HEADER_SX, wide && PANEL_BAR_SX, !wide && PHONE_BAR_SX]}>
              {/* A phone: the menu button of every destination's page (NavMenuButton.jsx). */}
              {wide ? null : <NavMenuButton id={menuId || `${id}-menu`} />}
              {start}
              <Typography id={titleId} className={titleClass} variant="h6" component="h1" noWrap translate={translate} sx={[{ flex: afterTitle ? '0 1 auto' : '1 1 auto', minWidth: 0 }, wide && dense({ typography: 'subtitle1' })]}>{title}</Typography>
              {afterTitle ? <>{afterTitle}<Box sx={{ flex: '1 1 auto' }} /></> : null}
              {extra}
              <IconButton id={closeId} className={closeClass} onClick={() => (onCloseButton || onClose)()} {...named(t('Close'))}><Icon name="close" size={22} /></IconButton>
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
