import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { BottomSheet } from './BottomSheet.jsx';
import List from '@mui/material/List';
import ListItemText from '@mui/material/ListItemText';
import ListItemButton from '@mui/material/ListItemButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import MenuList from '@mui/material/MenuList';
import Paper from '@mui/material/Paper';
import Popper from '@mui/material/Popper';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { MotionFade, TOUCH, DENSE_SIZES } from './theme.mjs';
import { menuDetail } from './usage-track.mjs';
import { trackSub } from './layer-subs.mjs';

const POPUP_MARGIN = 8; // the popup keeps this far from the edges of what can be seen
const SUBMENU_ROOM = 240; // the submenu opens beside the popup only where a side has this much room; else its items take the popup's place
const HOVER_OPEN = 150; // ms a pointer rests on "More" before the submenu opens
const HOVER_CLOSE = 300; // ms after the pointer went to another item: long enough to cross it on the way into the submenu
// An item with `rule` has a divider above it: the one before it draws the line.
const ruledAfter = (items, at) => Boolean(items[at + 1] && items[at + 1].rule);
const byKeyboard = event => event.type.startsWith('key') || event.detail === 0;
const touchInput = () => document.documentElement.dataset.input === 'touch';
// Below the button, or above it when it does not fit there and there is more room above. The visible area is the visual viewport, so the on-screen
// keyboard counts as the end of the screen. What fits in neither place scrolls inside its maximum height.
function popupPlace(anchor, height) {
  const viewport = window.visualViewport;
  const top = viewport ? viewport.offsetTop : 0;
  const bottom = top + (viewport ? viewport.height : window.innerHeight);
  const box = anchor.getBoundingClientRect();
  const below = bottom - box.bottom - POPUP_MARGIN;
  const above = box.top - top - POPUP_MARGIN;
  const flip = height > below && above > below;
  return { flip, maxHeight: Math.max(flip ? above : below, 0) };
}

const ROW = { px: 1.5, fontSize: 14, whiteSpace: 'normal', overflowWrap: 'anywhere', [TOUCH]: { minHeight: 44 } };
const CHEVRON_END = { display: 'inline-flex', ml: 'auto', pl: 2, color: 'text.secondary' };
// The place of the tick, kept by every item of a level that has choices to tick, so their words line up.
const TICK_SLOT = { display: 'inline-flex', flex: '0 0 auto', width: 18, mr: 1.5, color: 'primary.main' };
// The submenu's first item is level with "More" (the list's 4px padding with a pointer), and it turns to the left where the right has no room.
const SUBMENU_PLACE = { strategy: 'fixed' };
// The boundary is the window: the popup's paper, which the submenu is drawn in, clips nothing of it (the submenu is fixed).
const submenuModifiers = () => {
  const inWindow = { boundary: document.documentElement, padding: POPUP_MARGIN };
  return [
    { name: 'offset', options: { offset: [-DENSE_SIZES.menuPad, 0] } },
    { name: 'flip', options: { ...inWindow, fallbackPlacements: ['left-start'] } },
    { name: 'preventOverflow', options: inWindow },
  ];
};

// The actions of a session row: a popup right under its "⋯" (`menu.anchor`), right-aligned to it, so the choices appear where the person tapped. It is
// a modal menu, so the back button (back.mjs) and a tap beside it close it like any other layer. Nothing behind it moves, so a scroll or a drag can only
// mean the person has moved on: it closes then too, and when its row has gone.
//
// A session row's menu has two levels (`sessionMenu` in h5.js): the items with `level` 1 are behind the "More" row. A task's menu (h5.js `taskMore`) has
// the same two, its level behind "Move to": the groups, the current one ticked (`checked`, a radio item), then the steps in the order. With a pointer they open in a submenu
// beside the popup (on hover, a click, ArrowRight or Enter; ArrowLeft or Escape closes only it). With touch input, or where neither side has room, they
// take the popup's place under a "Back" row. The submenu is a Popper inside the popup's paper, so it is one modal with one focus trap. The system's Back
// (back.mjs) takes the same one step as Escape: the second level counts as a sub-page (layer-subs.mjs), so it has a history entry of its own.
function SessionPopup({ menu, ui, keepFocus }) {
  const anchor = menu ? menu.anchor : null;
  const open = Boolean(menu);
  const paperRef = useRef(null);
  const [place, setPlace] = useState({ flip: false, maxHeight: undefined });
  const positionRef = useRef(null);
  const subRef = useRef(null);
  const timer = useRef(0);
  const [moreNode, setMoreNode] = useState(null);
  // The second level while it is open: { anchor, beside, focus: the keyboard asked for it }.
  const [second, setSecond] = useState(null);
  const [returned, setReturned] = useState(null); // where the focus goes after "Back": { focus }
  const level = second && second.anchor === anchor ? second : null;
  const beside = Boolean(level && level.beside);
  const within = Boolean(level && !level.beside);
  const deeper = Boolean(level);
  useLayoutEffect(() => (deeper ? trackSub() : undefined), [deeper]);
  const measure = useCallback(paper => {
    paperRef.current = paper;
    if (!paper || !anchor) return;
    const next = popupPlace(anchor, paper.scrollHeight);
    setPlace(last => (last.flip === next.flip && last.maxHeight === next.maxHeight ? last : next));
  }, [anchor]);
  // Popover shifts a paper that does not fit, but never turns it over; a change of the visible area (the keyboard going away) can change the side.
  useEffect(() => {
    if (!open) return undefined;
    const again = () => measure(paperRef.current);
    const viewport = window.visualViewport;
    window.addEventListener('resize', again);
    viewport?.addEventListener('resize', again);
    return () => {
      window.removeEventListener('resize', again);
      viewport?.removeEventListener('resize', again);
    };
  }, [open, measure]);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => ui.actions.menuCancel();
    const inside = event => Boolean(paperRef.current) && paperRef.current.contains(event.target);
    // Only what carries the button counts: the terminal beside the list scrolls by itself whenever it prints.
    const scrolled = event => { if (!inside(event) && event.target.contains && event.target.contains(anchor)) close(); };
    const dragged = event => { if (!inside(event)) close(); };
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('wheel', dragged, { capture: true, passive: true });
    window.addEventListener('touchmove', dragged, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('wheel', dragged, { capture: true });
      window.removeEventListener('touchmove', dragged, { capture: true });
    };
  }, [open, anchor, ui]);
  // Its row was removed (the list was read again, the sidebar folded): nothing is left to point at.
  useEffect(() => { if (open && anchor && !anchor.isConnected) ui.actions.menuCancel(); });
  // "More". `focus`: asked for with the keys, so the focus moves into the second level.
  const openSecond = focus => {
    clearTimeout(timer.current);
    const box = paperRef.current.getBoundingClientRect();
    const room = !touchInput() && Math.max(window.innerWidth - box.right, box.left) - POPUP_MARGIN >= SUBMENU_ROOM;
    setReturned(null);
    setSecond(last => (last && last.anchor === anchor && last.focus && !focus ? last : { anchor, beside: room, focus }));
  };
  // Closes the submenu; the focus it held goes back to "More".
  const closeSubmenu = () => {
    clearTimeout(timer.current);
    if (subRef.current && subRef.current.contains(document.activeElement)) moreNode?.focus();
    setSecond(null);
  };
  const back = focus => { setSecond(null); setReturned({ focus }); };
  const hover = item => {
    if (touchInput()) return;
    clearTimeout(timer.current);
    if (item.kind === 'more') timer.current = setTimeout(() => openSecond(false), HOVER_OPEN);
    else if (beside) timer.current = setTimeout(closeSubmenu, HOVER_CLOSE);
  };
  useEffect(() => () => clearTimeout(timer.current), [open]);
  useEffect(() => { if (!open) { setSecond(null); setReturned(null); } }, [open]);
  useEffect(() => {
    if (beside && level.focus) subRef.current?.querySelector('[role^="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [beside, level]);
  // In place, the list changed: the popup takes its new height and side, and the focus its new row (the list itself after a tap or a click, so no row
  // looks chosen).
  const swapped = within ? level : returned;
  useLayoutEffect(() => {
    if (!open || !swapped || !paperRef.current) return;
    measure(paperRef.current);
    positionRef.current?.updatePosition();
    const list = paperRef.current.querySelector('[role="menu"]');
    const row = within ? list.querySelector('[role="menuitem"]') : list.querySelector('[aria-haspopup="menu"]');
    (swapped.focus && row ? row : list).focus({ preventScroll: true });
  }, [swapped]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (open) positionRef.current?.updatePosition(); }, [place]); // eslint-disable-line react-hooks/exhaustive-deps
  // An action that ends without closing anything (a confirmation answered with Cancel) closes the popup as well. Rename replaces the menu state with the
  // field, so it is left alone.
  const run = index => {
    ui.actions.menuRun(index);
    if (ui.get().menu === menu) ui.actions.menuCancel();
  };
  const entries = menu ? menu.items.map((item, index) => ({ ...item, index })) : [];
  const first = entries.filter(item => !item.level);
  const rare = entries.filter(item => item.level);
  const moreItem = first.find(item => item.kind === 'more');
  const moreLabel = moreItem ? t(moreItem.label) : undefined;
  const moreKeys = event => { if (event.key === 'ArrowRight') { event.preventDefault(); openSecond(true); } };
  // One step back from the second level; the focus goes to "More".
  const stepBack = () => {
    if (within) { back(true); return; }
    moreNode?.focus();
    closeSubmenu();
  };
  // The modal's own close: a tap beside it, or Escape that no row took (back.mjs sends one to the modal for the system's Back). On the second level that
  // Escape is a step, not the end: `h5Step` tells back.mjs that the menu stays.
  const close = (event, reason) => {
    if (reason !== 'escapeKeyDown' || !level) { ui.actions.menuCancel(); return; }
    (event.nativeEvent || event).h5Step = true;
    stepBack();
  };
  // ArrowLeft and Escape leave the second level only, wherever the focus is in the popup (a resting pointer opens the submenu and leaves the focus).
  const popupKeys = event => {
    if (!level || (event.key !== 'ArrowLeft' && event.key !== 'Escape')) return;
    event.preventDefault();
    event.stopPropagation();
    stepBack();
  };
  // Keys inside the submenu are its own: the popup's list behind it must not move, and Escape must not close both. Tab leaves the menu as always.
  const submenuKeys = event => {
    if (event.key === 'Tab') return;
    event.stopPropagation();
    if (event.key === 'ArrowLeft' || event.key === 'Escape') { event.preventDefault(); moreNode?.focus(); setSecond(null); }
  };
  const row = (item, list, at, inFirst) => {
    const isMore = item.kind === 'more';
    const choice = item.checked !== null;
    const ticks = list.some(other => other.checked !== null);
    return (
      <MenuItem
        key={`${item.index}:${item.label}`} ref={isMore ? setMoreNode : undefined} className={item.kind === 'danger' ? 'danger' : undefined} divider={ruledAfter(list, at)} disabled={item.disabled}
        onClick={isMore ? event => openSecond(byKeyboard(event)) : () => run(item.index)} onKeyDown={isMore ? moreKeys : undefined}
        onMouseEnter={inFirst ? () => hover(item) : undefined} onFocus={inFirst && !isMore ? () => { if (beside) setSecond(null); } : undefined}
        aria-haspopup={isMore ? 'menu' : undefined} aria-expanded={isMore ? beside : undefined} selected={isMore && beside}
        role={choice ? 'menuitemradio' : 'menuitem'} aria-checked={choice ? item.checked : undefined}
        data-track="h5-menu-action" data-track-detail={menuDetail(item)}
        sx={[ROW, { color: item.kind === 'danger' ? 'error.main' : undefined }]}
      >
        {ticks ? <Box component="span" aria-hidden="true" sx={TICK_SLOT}>{item.checked ? <Icon name="check" size={18} /> : null}</Box> : null}
        {item.kind === 'raw' ? <span translate="no">{item.label}</span> : item.hint ? <ListItemText primary={t(item.label)} secondary={t(item.hint)} slotProps={{ secondary: { sx: { whiteSpace: 'normal', maxWidth: 260 } } }} sx={{ my: 0 }} /> : t(item.label)}
        {isMore ? <Box component="span" aria-hidden="true" sx={CHEVRON_END}><Icon name="treeChevron" size={12} /></Box> : null}
      </MenuItem>
    );
  };
  return (
    <Menu
      id="h5-session-menu" anchorEl={anchor} open={open} onClose={close} marginThreshold={POPUP_MARGIN} action={positionRef}
      anchorOrigin={{ vertical: place.flip ? 'top' : 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: place.flip ? 'bottom' : 'top', horizontal: 'right' }}
      // It fades in and does not grow (Menu's default): an item that moves under a pointer gets the mouse-down while the next item gets the mouse-up, and the
      // browser then sends the click to the list, so the press is lost. It goes at once: its items are gone with the state, and the rename field must be
      // alone when it takes the focus.
      slots={{ transition: MotionFade }}
      transitionDuration={{ enter: 120, exit: 0 }}
      // "Rename" hands the focus to the name field in the task list: the "⋯" that opened the popup must not take it back.
      disableRestoreFocus={keepFocus}
      slotProps={{
        paper: { ref: measure, onKeyDown: popupKeys, className: 'h5-session-menu-paper', sx: { minWidth: 160, maxWidth: `calc(100vw - ${POPUP_MARGIN * 2}px)`, maxHeight: place.maxHeight } },
        list: { id: 'h5-session-menu-actions', 'aria-label': menu ? menu.title : undefined },
      }}
    >
      {within ? (
        <MenuItem key="back" onClick={event => back(byKeyboard(event))} data-track="h5-menu-action" data-track-detail="Back" sx={ROW}>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', mr: 1, color: 'text.secondary' }}><Icon name="chevronLeft" size={12} /></Box>
          {t('Back')}
        </MenuItem>
      ) : null}
      {(within ? rare : first).map((item, at, list) => row(item, list, at, !within))}
      {beside ? (
        <Box component="li" key="submenu" role="none" onKeyDown={submenuKeys} onMouseEnter={() => clearTimeout(timer.current)}>
          <Popper open anchorEl={moreNode} placement="right-start" disablePortal transition popperOptions={SUBMENU_PLACE} modifiers={submenuModifiers()} sx={{ zIndex: 1 }}>
            {({ TransitionProps }) => (
              <MotionFade {...TransitionProps} timeout={{ enter: 120, exit: 0 }}>
                <Paper ref={subRef} elevation={8} className="h5-session-submenu-paper" sx={{ minWidth: 160, maxWidth: SUBMENU_ROOM + 40, maxHeight: `calc(100vh - ${POPUP_MARGIN * 2}px)`, overflowY: 'auto' }}>
                  <MenuList id="h5-session-submenu" aria-label={moreLabel}>{rare.map((item, at, list) => row(item, list, at, false))}</MenuList>
                </Paper>
              </MotionFade>
            )}
          </Popper>
        </Box>
      ) : null}
    </Menu>
  );
}

// The sheet from the bottom with the actions of a chat or of a task ("⋯"); the actions of a session row are a popup under its "⋯" (`SessionPopup`). The
// New session dialog of the "+" of a task (`menu.naming`, `NewSessionDialog`) and the rename field (`menu.rename`, drawn in the task list where the person
// tapped) are not shown here (TaskDrawer.jsx).
// On a phone it is as wide as the window (at most 480px, centred). Beside the permanent sidebar it rises inside the sidebar's width, under the "⋯" that
// opened it, instead of floating over the middle of the window far from it.
export function TermMenu({ state, ui }) {
  const shown = state.menu && !state.menu.naming && !state.menu.rename ? state.menu : null;
  const menu = shown && !shown.anchor ? shown : null;
  const keepFocus = Boolean(state.menu && state.menu.rename);
  const placement = state.wide ? { width: 320, maxWidth: 320, left: 0, right: 'auto', mx: 0 } : { maxWidth: 480, width: '100%', mx: 'auto' };
  return (
    <>
      <SessionPopup menu={shown && shown.anchor ? shown : null} ui={ui} keepFocus={keepFocus} />
      <BottomSheet
        id="h5-term-menu" open={Boolean(menu)} onClose={() => ui.actions.menuCancel()} grip={{ mt: -1, pt: 1, pb: 1 }}
        slotProps={{ paper: { className: 'h5-menu-panel', sx: { ...placement, p: 1.5, backgroundImage: 'none', maxHeight: '80vh' } } }}
        aria-labelledby="h5-term-menu-title"
        ModalProps={{ disableRestoreFocus: keepFocus }}
      >
        {menu ? (
          <>
            <Typography id="h5-term-menu-title" variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 1, overflowWrap: 'anywhere' }}>{menu.title}</Typography>
            <List id="h5-term-menu-actions" className="h5-menu-actions" disablePadding sx={{ overflowY: 'auto' }}>
              {menu.items.map((item, index) => (
                <ListItemButton key={`${index}:${item.label}`} component="button" className={item.kind === 'danger' ? 'danger' : undefined} divider={ruledAfter(menu.items, index)} disabled={Boolean(item.disabled)} onClick={() => ui.actions.menuRun(index)} data-track="h5-menu-action" data-track-detail={menuDetail(item)}
                  sx={{ width: '100%', borderRadius: 1, color: item.kind === 'danger' ? 'error.main' : undefined, overflowWrap: 'anywhere', textAlign: 'left' }}>
                  {item.kind === 'raw' ? <span translate="no">{item.label}</span> : item.hint ? <ListItemText primary={t(item.label)} secondary={t(item.hint)} /> : t(item.label)}
                </ListItemButton>
              ))}
            </List>
            <Button id="h5-term-menu-cancel" className="h5-menu-cancel" onClick={() => ui.actions.menuCancel()} fullWidth sx={{ mt: 1 }}>{t('Cancel')}</Button>
          </>
        ) : null}
      </BottomSheet>
    </>
  );
}
