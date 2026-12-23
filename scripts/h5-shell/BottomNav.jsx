import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { PulseBadge, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { overlay } from './overlay.mjs';
import { appsIsCurrent, phoneDestinations, phoneView, railKey } from './nav-model.mjs';
import { needsTotal } from './attention-browser-requests.mjs';
import { waitingCount } from './waiting.mjs';
import { measureTerminalBox } from './terminal-box.mjs';
import { isApp, shallowEqual } from './store.mjs';
import { APP_CLOSERS, APP_DOORS } from './app-doors.mjs';
import { LAYER_IDS } from './layers-model.mjs';
import { chooseLayer } from './layers-actions.mjs';
import { visiblePins } from './apps-nav.mjs';
import { countRender, useStore } from './use-store.mjs';

// The phone's bottom navigation (#h5-bnav, a nav landmark "Views"): the phone counterpart of the navigation rail (NavRail.jsx), on the narrow
// layout only. An MD2 bottom navigation bar, 56px plus the bottom safe-area inset, fixed at the bottom of the window (z-index 1150:
// under MUI's modals, so the drawer, a dialog or a deeper full-screen page such as a plugin page of Settings lies over it, while the four destination
// pages end above it and leave it free): Sessions (the terminal page), Attention (`#h5-attention` on a touch screen, `#h5-bnav-attention` with a
// mouse, whose "More tools" menu keeps `#h5-attention`; with the red count of the T-Attention items that
// need the person), the pinned app (the first pin, `state.appPins`: `#h5-bnav-maps`, `#h5-bnav-learn`, `#h5-bnav-protos` or `#h5-bnav-mail`; none when nothing is pinned, so three
// items) and Settings, each an icon over a label, the shown one in the primary colour with `aria-current="page"`. The destinations other than Sessions are pages over the
// terminal page that end above the bar (h5.css `html[data-bnav]`, h5.js `bottomNavSpace`); one is
// open at a time, choosing another closes it, Sessions closes them all, and the back button closes the open one (back.mjs: each is a layer), which is
// Sessions again. A second tap on Sessions while it is shown opens the Sessions drawer. The arrow keys move between the items (`railKey`).
// The bar steps aside while it would be in the way: while the terminal's own keyboard (Osk) or the Learn page's (`state.learnKeys`) is shown, while the
// English coach chat is open (`state.learnCoach`: its input sits at the bottom, the header's back arrow returns), while the draft box has the focus and while the
// system keyboard is up (`state.softKeyboard`, h5.js `fitViewport`); it comes back RETURN_MS after. While the task drawer is open it lies under the
// drawer's scrim and is inert. `html[data-bnav]`
// is set while it is shown: the page (`.h5-app`) keeps its room free at the bottom, so the terminal refits when it comes or goes.
// See "Bottom navigation" in docs/design/page-navigation.md.
// In a chat the focus of the box alone does not take the bar away (there is no PTY to give the room to, and keeping the room empty left a hole under the
// composer): only the system keyboard does, so a tap into the box moves nothing before the keyboard rises.
const BNAV = state => ({
  narrow: !state.wide, pointer: state.input === 'pointer', learn: state.learnEnabled !== false, pins: state.appPins, appsOpen: Boolean(state.allApps),
  // The coach chat takes the bar's room like a keyboard does (no `data-bnav-room`): the page ends at the bottom of the window.
  osk: Boolean(state.osk || state.learnKeys || state.learnCoach), typing: (state.keyboard === 'draft' && !state.chat) || Boolean(state.softKeyboard), soft: Boolean(state.softKeyboard),
  under: Boolean(state.tasksOpen),
  view: phoneView({ settingsOpen: state.settingsOpen, attentionOpen: Boolean(state.attention && state.attention.open), app: state.app }),
  // The T-Attention count, browser requests included (their cards are the first of "Needs you").
  needs: needsTotal(state.attention && state.attention.needs, state.browserRequests),
  // Sessions other than the shown one that wait for the person (waiting.mjs): the badge of Sessions (not the T-Attention count).
  waiting: waitingCount(state.terminalActivity, state.shownTarget),
});

// Shows one destination of the phone: the page that is open goes away first; Sessions closes every one of them. Choosing the one shown does nothing,
// except Sessions: a second tap on it, while the terminal page is shown, opens the Sessions drawer (the list of sessions, in reach of the thumb).
export function choosePhoneView(ui, view) {
  // Apps opens the sheet of every app over whatever is shown, and closes it again (AllApps.jsx).
  if (view === 'apps') { if (ui.actions.toggleAllApps) ui.actions.toggleAllApps(); return; }
  const sheet = Boolean(ui.get().allApps);
  if (sheet && ui.actions.closeAllApps) ui.actions.closeAllApps();
  const state = ui.get();
  const attentionOpen = Boolean(state.attention && state.attention.open);
  if (view === 'sessions' && phoneView({ settingsOpen: state.settingsOpen, attentionOpen, app: state.app }) === 'sessions') {
    if (!sheet && !state.tasksOpen && ui.actions.openTasks) ui.actions.openTasks();
    return;
  }
  // Inside the phone apps Settings is the app's native screen: the page stays as it is under it (h5.js openSettings).
  if (view === 'settings' && !state.settingsOpen && ui.actions.settingsInApp && ui.actions.settingsInApp()) { ui.actions.openSettings(); return; }
  // Settings and the apps that are layers (Mind maps, Prototypes, Learn) open over the session page, or close when they are the open one (layers-actions.mjs).
  if (LAYER_IDS.includes(view)) { chooseLayer(ui, view); return; }
  if (view !== 'settings' && state.settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
  if (view !== 'attention' && attentionOpen && ui.actions.closeAttention) ui.actions.closeAttention();
  // The open app goes away before another destination is shown (a pinned app, Mail included: it is a dialog over the page).
  if (state.app && state.app.id !== view && APP_CLOSERS[state.app.id] && ui.actions[APP_CLOSERS[state.app.id]]) ui.actions[APP_CLOSERS[state.app.id]]();
  if (view === 'settings' && !state.settingsOpen) ui.actions.openSettings();
  else if (view === 'attention' && !attentionOpen) ui.actions.openAttention();
  else if (APP_DOORS[view] && !isApp(state, view) && ui.actions[APP_DOORS[view]]) ui.actions[APP_DOORS[view]]();
}

const ITEM_SX = current => theme => ({
  flex: '1 1 0', minWidth: 0, maxWidth: 168, height: 56, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5,
  color: current ? theme.palette.primary.main : theme.palette.text.secondary,
  '@media (hover: hover)': { '&:hover': { backgroundColor: theme.palette.action.hover } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const LABEL_SX = theme => ({ ...theme.typography.caption, maxWidth: '100%', whiteSpace: 'nowrap', fontWeight: 500, lineHeight: '16px', letterSpacing: '0.4px', '@media (max-width: 359.98px)': { fontSize: 11, letterSpacing: 0 } });
const BADGE_SX = { '& .MuiBadge-badge': { typography: 'caption', fontSize: 10, fontWeight: 500, height: 16, minWidth: 16, px: 0.5, pointerEvents: 'none' } };

// The hidden button that opens the Needs you sheet: out of sight (the swipe does it for a finger), a chip above the bar's right end while it has the keyboard focus.
const NEEDS_BUTTON_SX = theme => ({
  position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', right: 8, bottom: 'calc(100% + 8px)',
  '&.Mui-focusVisible': { width: 'auto', height: 44, clip: 'auto', px: 2, borderRadius: '22px', display: 'inline-flex', alignItems: 'center', typography: 'button', bgcolor: 'background.paper',
    color: theme.palette.primary.main, boxShadow: theme.shadows[8], outline: `2px solid ${theme.palette.primary.main}` },
});

// After the draft box or the system keyboard hid it, the bar comes back this long after they went away (it goes at once): a tap that blurs the draft
// box lands where the finger is, before the page below it moves.
const RETURN_MS = 250;
export function BottomNav({ ui }) {
  const state = useStore(ui, BNAV, shallowEqual);
  countRender('BottomNav');
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (state.typing) { setReturning(true); return undefined; }
    const timer = setTimeout(() => setReturning(false), RETURN_MS);
    return () => clearTimeout(timer);
  }, [state.typing]);
  const phone = state.narrow;
  const shown = phone && !state.osk && !state.typing && !returning;
  // Away for typing (the draft box, and the moment after it or the system keyboard) while no system keyboard is up: the page keeps the bar's room
  // (`data-bnav-room`), so the terminal keeps its size and its PTY is not resized for one message. With the system keyboard up the room is not kept
  // (the keyboard covers it; h5.js pins the terminal as before). The terminal keyboard is a real change of the layout: its room is the keyboard's.
  const room = phone && !shown && !state.osk && !state.soft;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute('data-bnav', shown);
    root.toggleAttribute('data-bnav-room', room);
    measureTerminalBox(); // the terminal area got or gave back the bar's room, in the same frame
    if (ui.actions.fitAboveBottomNav) ui.actions.fitAboveBottomNav();
    return () => { root.removeAttribute('data-bnav'); root.removeAttribute('data-bnav-room'); };
  }, [shown, room, ui]);
  // Over T-Attention and Settings (MUI modals that end above the bar), the bar stays usable: it is a child of <body> of its own (a portal), so it
  // can be kept out of what the open modal hides from assistive technology (MUI sets `aria-hidden` on the other children of <body>), and a focus
  // that comes into it is not pulled back into the modal (the modal's focus trap listens for `focusin` on the document).
  const nav = useRef(null);
  const exposed = shown && !state.under && (state.view !== 'sessions' || state.appsOpen);
  useEffect(() => {
    const el = nav.current;
    if (!el || !exposed) return undefined;
    const expose = () => { if (el.getAttribute('aria-hidden') === 'true') el.removeAttribute('aria-hidden'); };
    expose();
    const watch = new MutationObserver(expose);
    watch.observe(el, { attributes: true, attributeFilter: ['aria-hidden'] });
    const keep = event => event.stopPropagation();
    el.addEventListener('focusin', keep);
    return () => { watch.disconnect(); el.removeEventListener('focusin', keep); };
  }, [exposed]);
  const onKeyDown = event => {
    const buttons = [...event.currentTarget.querySelectorAll('.h5-bnav-item')];
    const at = buttons.indexOf(document.activeElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = railKey(event.key, at, buttons.length);
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus();
  };
  const items = phoneDestinations(visiblePins(state.pins, state.learn));
  return createPortal(
    <Box component="nav" id="h5-bnav" ref={nav} aria-label={t('Views')} onKeyDown={onKeyDown} inert={state.under || undefined} data-under={state.under ? '' : undefined}
      // While the sheet of the apps is open the bar lies over its lower edge (a Drawer is at 1200, its menu at 1300): a second tap on Apps closes it.
      sx={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: state.appsOpen ? 1201 : 1150, display: shown ? 'flex' : 'none', justifyContent: 'center',
        boxSizing: 'border-box', height: 'calc(56px + env(safe-area-inset-bottom))', pb: 'env(safe-area-inset-bottom)', px: 'env(safe-area-inset-left)', touchAction: 'none', // the bar never scrolls: a swipe up from it is the Needs you sheet's (BarGestures.jsx)
        bgcolor: 'background.paper', backgroundImage: overlay(1), borderTop: 1, borderColor: 'divider' }}>
      {items.map(item => {
        const apps = item.view === 'apps';
        const current = apps ? appsIsCurrent(state.view, items.map(other => other.view)) : state.view === item.view;
        const attention = item.view === 'attention';
        const sessions = item.view === 'sessions';
        const badge = attention ? state.needs : sessions ? state.waiting : 0;
        const label = t(item.label);
        // Attention keeps the name of the T-Attention button it replaces ("Attention (1)"): its count is in the name.
        const full = t(item.name || item.label);
        const name = attention && badge ? `${label} (${badge})` : sessions && badge ? `${label}, ${t(badge === 1 ? '1 session needs you' : `${badge} sessions need you`)}` : full;
        // In pointer input (a narrow computer window) the bottom area's "More tools" menu keeps `#h5-attention` (always mounted): the bar's item has its own id.
        const id = attention && state.pointer ? 'h5-bnav-attention' : item.id;
        return (
          <ButtonBase key={item.view} id={id} className="h5-bnav-item" data-view={item.view} data-action={attention ? 'attention' : undefined}
            aria-current={current ? 'page' : undefined} aria-label={name} title={attention || item.name ? name : undefined} aria-haspopup={apps ? 'dialog' : undefined} aria-expanded={apps ? state.appsOpen : undefined}
            onClick={() => choosePhoneView(ui, item.view)} sx={ITEM_SX(apps ? current || state.appsOpen : current && !state.appsOpen)}>
            <PulseBadge className={attention ? 'h5-attention-badge' : sessions ? 'h5-waiting-badge' : undefined} badgeContent={badge || undefined} max={99} color="error" invisible={!badge} overlap="circular" sx={BADGE_SX}>
              <Icon name={item.icon} size={24} />
            </PulseBadge>
            <Box component="span" className="h5-bnav-label" aria-hidden="true" sx={LABEL_SX}>{label}</Box>
          </ButtonBase>
        );
      })}
      {/* The way to the Needs you sheet without the swipe (BarGestures.jsx): a button for a keyboard or a screen reader, seen only while it has the focus. */}
      <ButtonBase id="h5-bnav-needs" className="h5-bnav-needs" aria-haspopup="dialog" aria-label={state.needs ? `${t('Needs you')} (${state.needs})` : t('Needs you')} onClick={() => { if (ui.actions.closeAllApps) ui.actions.closeAllApps(); if (ui.actions.openNeeds) ui.actions.openNeeds(); }}
        sx={theme => NEEDS_BUTTON_SX(theme)}>
        {t('Needs you')}{state.needs ? ` (${state.needs})` : ''}
      </ButtonBase>
    </Box>,
    document.body,
  );
}
