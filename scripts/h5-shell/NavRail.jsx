import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import { alpha } from '@mui/material/styles';
import { waitingCount } from './waiting.mjs';
import { needsTotal } from './attention-browser-requests.mjs';
import { PulseBadge, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { UpdateButton } from './Update.jsx';
import { countRender, useStore } from './use-store.mjs';
import { isApp, shallowEqual } from './store.mjs';
import { APP_CLOSERS, APP_DOORS } from './app-doors.mjs';
import { LAYER_IDS } from './layers-model.mjs';
import { chooseLayer, leaveFirst } from './layers-actions.mjs';
import { goToPhoneView } from './phone-nav.mjs';
import { measureTerminalBox } from './terminal-box.mjs';
import { DRAWER_RAIL_ITEM_PX, DRAWER_RAIL_PX, NAV_WIDTH, NAV_WIDTH_COMPACT, RAIL_APPS_ITEM, RAIL_DESTINATIONS, appsIsCurrent, railApps, railFit, railKey, railView } from './nav-model.mjs';
import { overlay } from './overlay.mjs';
import { COMPACT, isCompact } from './theme.mjs';

// The navigation rail of the page (a nav landmark "Views"; MD2 navigation rail). Two places, one component:
//  - the wide layout: fixed at the left edge, NAV_WIDTH px wide in touch input mode and NAV_WIDTH_COMPACT with icons only on a computer. The element keeps the id
//    `#h5-columns-nav` from the time the multi-column view had it too (many test scripts and the usage recorder use it). It stays mounted on a narrow screen, hidden
//    (`display: none`), holding only the updater, so its one poll goes on across a resize;
//  - a phone (`drawer`, `#h5-drawer-rail`): the column at the left of the navigation drawer (TaskDrawer.jsx), 48px wide with 44px items, icons only, each with its
//    name as `aria-label` and `title`. There is no bottom navigation. A choice closes the drawer and shows the destination (phone-nav.mjs).
// Destinations: Sessions (with a red badge of the other sessions that wait for the person), Attention (shows or hides the T-Attention panel, current while it is open,
// with a red badge of the items that need the person), every app that is on and has a screen of its own (the pinned ones first; each opens its panel over the rest;
// on the wide layout a second press closes it) as far as the height allows, and the Apps button (`#h5-nav-apps`: the panel of every app, AllApps.jsx; on a phone its
// bottom sheet over the page, the drawer closed), which is current while the open app is one that did not fit. The height of the apps' box is measured (`railFit`);
// nothing scrolls. At the bottom: Update (wide only; a phone has it in the header's More menu) and Settings (current while Settings is open). The current page is in
// the primary colour with a 3px indicator and `aria-current="page"`; choosing any destination while Settings is open closes Settings first. Each destination is a Tab
// stop; the arrow keys and Home / End move between them (`railKey`); Enter or Space opens one. See "Navigation rail" in docs/design/page-navigation.md.
const NAV = state => ({
    wide: state.wide, compact: isCompact(state), learn: state.learnEnabled !== false, pins: state.appPins, on: state.appsOn, appsOpen: Boolean(state.allApps),
    // T-Attention's panel is a destination like the apps'.
    view: !state.settingsOpen && !state.app && state.attention && state.attention.open ? 'attention' : railView({ settingsOpen: state.settingsOpen, app: state.app }),
    attentionOpen: Boolean(state.attention && state.attention.open),
    // T-Attention's "Needs you", browser requests included.
    attentionNeeds: needsTotal(state.attention && state.attention.needs, state.browserRequests),
    // Sessions other than the shown one that wait for the person (waiting.mjs), on the Sessions destination.
    sessionsWaiting: waitingCount(state.terminalActivity, state.shownTarget),
});
// An item: in touch input mode 72 x 56 with its label under the icon; on a computer (`compact`) 48 x 40 with the icon alone, its name the tooltip,
// and the current one also tinted.
const RAIL_ITEM_SX = (current, active, compact, drawer) => theme => {
  const primary = theme.palette.primary.main;
  const tinted = active || (compact && current);
  const tint = compact ? 0.16 : theme.palette.action.selectedOpacity;
  return {
    position: 'relative', width: compact ? NAV_WIDTH_COMPACT : NAV_WIDTH, height: drawer ? DRAWER_RAIL_ITEM_PX : compact ? COMPACT.railItem : 56, flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5,
    color: current || active ? primary : theme.palette.text.secondary,
    backgroundColor: tinted ? alpha(primary, tint) : 'transparent',
    '@media (hover: hover)': { '&:hover': { backgroundColor: tinted ? alpha(primary, tint + theme.palette.action.hoverOpacity) : theme.palette.action.hover } },
    '&.Mui-focusVisible': { outline: `2px solid ${primary}`, outlineOffset: -2 },
    '&::before': { content: '""', position: 'absolute', left: 0, top: compact ? 6 : 8, bottom: compact ? 6 : 8, width: 3, borderRadius: '0 3px 3px 0', bgcolor: current ? primary : 'transparent' },
    '& .h5-nav-label': compact ? { display: 'none' } : null,
  };
};
const RAIL_ACTION_SX = { flex: '0 0 auto', width: 48, height: 48, color: 'text.secondary' };
export function NavRail({ ui, drawer = false }) {
  const state = useStore(ui, NAV, shallowEqual);
  countRender('NavRail');
  const shown = drawer || state.wide;
  // In the drawer the rail is the computer's: icons only, 48px wide.
  const compact = drawer || state.compact;
  const width = compact ? NAV_WIDTH_COMPACT : NAV_WIDTH;
  const gap = compact ? 0 : 0.5;
  useLayoutEffect(() => {
    if (drawer) return undefined; // the rail of the drawer moves nothing
    document.documentElement.toggleAttribute('data-nav-rail', shown);
    measureTerminalBox(); // the page moved right by the rail's width, in the same frame
    return () => document.documentElement.removeAttribute('data-nav-rail');
  }, [shown, drawer]);
  // Settings and the open app (Learn, Prototypes, Mail, the mind maps ...) go away before any other destination is shown.
  const leaveSettings = () => { if (ui.get().settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings(); };
  const leaveApp = except => {
    const open = ui.get().app;
    if (open && open.id !== except && APP_CLOSERS[open.id] && ui.actions[APP_CLOSERS[open.id]]) ui.actions[APP_CLOSERS[open.id]]();
  };
  // The height left for the apps and the Apps button, measured before the first paint and on every change (a resize of the window, the safe areas, the Update button).
  const box = useRef(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const read = () => setRoom(el.clientHeight);
    read();
    if (typeof ResizeObserver !== 'function') return undefined;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [shown]);
  const apps = railApps({ pins: state.pins, on: state.on, learnOn: state.learn });
  const drawn = apps.slice(0, railFit(room, apps.length, drawer ? { item: DRAWER_RAIL_ITEM_PX, gap: 0 } : compact ? { item: COMPACT.railItem, gap: 0 } : undefined));
  const choose = item => {
    if (drawer) { goToPhoneView(ui, item.view); return; }
    if (item.view === 'apps') { if (ui.actions.toggleAllApps) ui.actions.toggleAllApps(); return; }
    leaveFirst(ui, () => go(item));
  };
  const go = item => {
    // Mind maps, Prototypes and Learn are layers over the session page (layers-actions.mjs): a tap opens one, or closes it when it is the open one.
    if (LAYER_IDS.includes(item.view)) { chooseLayer(ui, item.view); return; }
    const settings = ui.get().settingsOpen;
    leaveSettings();
    // An app (every one with a door of app-doors.mjs): a press on the current one closes it; another one takes its place in the panel (panels.mjs).
    if (APP_DOORS[item.view]) {
      if (isApp(ui.get(), item.view)) { leaveApp(null); return; }
      leaveApp(item.view);
      if (ui.actions[APP_DOORS[item.view]]) ui.actions[APP_DOORS[item.view]]();
      return;
    }
    leaveApp(null);
    const attention = Boolean(ui.get().attention && ui.get().attention.open);
    if (item.view === 'attention') {
      if (attention && !settings) ui.actions.closeAttention();
      else if (!attention) ui.actions.openAttention();
    } else if (attention) ui.actions.closeAttention();
  };
  const onKeyDown = event => {
    const buttons = [...event.currentTarget.querySelectorAll('.h5-nav-item')];
    const at = buttons.indexOf(document.activeElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = railKey(event.key, at, buttons.length);
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus();
  };
  // A click on the red count of Attention opens the Needs you side sheet (NeedsSheet.jsx), not the T-Attention page the item itself opens; the shortcut (Cmd or
  // Ctrl+Shift+Y) is the way for a keyboard.
  const needsClick = event => { event.stopPropagation(); if (ui.actions.toggleNeeds) ui.actions.toggleNeeds(); };
  const needsOnBadge = !drawer; // a 16px badge is no target for a finger: in the drawer the item opens T-Attention, whose first group is "Needs you"
  const needsWords = (count, one, many) => (count === 1 ? t(one) : t(many.replace('{1}', count)));
  const settingsLabel = t('Settings');
  const settingsCurrent = state.view === 'settings';
  const appsCurrent = appsIsCurrent(state.view, drawn.map(item => item.view));
  const render = item => {
    const isApps = item.view === 'apps';
    const current = isApps ? appsCurrent : state.view === item.view;
    const active = Boolean((item.toggle && state.attentionOpen) || (isApps && state.appsOpen));
    const badge = item.view === 'attention' ? state.attentionNeeds : item.view === 'sessions' ? state.sessionsWaiting : 0;
    const label = t(item.label);
    const name = t(item.name || item.label);
    const words = !badge ? '' : item.view === 'sessions' ? needsWords(badge, '1 session needs you', '{1} sessions need you') : needsWords(badge, '1 item needs you', '{1} items need you');
    return (
      <ButtonBase key={item.view} id={item.id} className="h5-nav-item" data-view={item.view} data-pinned={item.pinned ? '' : undefined}
        aria-current={current ? 'page' : undefined} aria-expanded={isApps ? state.appsOpen : item.toggle ? state.attentionOpen : undefined} aria-haspopup={isApps ? 'dialog' : undefined} data-active={active ? '' : undefined}
        aria-label={words ? `${name}, ${words}` : name} title={compact || item.name ? name : undefined} onClick={() => choose(item)} sx={RAIL_ITEM_SX(current, active && isApps, compact, drawer)}>
        <PulseBadge className="h5-nav-badge" badgeContent={badge} max={99} color="error" invisible={!badge} overlap="circular"
          slotProps={{ badge: { 'aria-hidden': 'true', id: item.view === 'attention' ? 'h5-nav-attention-count' : item.view === 'sessions' ? 'h5-nav-waiting' : undefined,
            ...(item.view === 'attention' && badge && needsOnBadge ? { title: t('Needs you'), onClick: needsClick, sx: { cursor: 'pointer' } } : {}) } }}>
          <Icon name={item.icon} size={24} />
        </PulseBadge>
        <Box component="span" className="h5-nav-label" aria-hidden="true" sx={theme => ({ ...theme.typography.caption, fontWeight: 500, lineHeight: '16px', letterSpacing: '0.4px' })}>{label}</Box>
      </ButtonBase>
    );
  };
  // A press anywhere else on the rail closes the panel of the apps (it is beside the rail, not over it).
  const closePanel = event => { if (state.appsOpen && !event.target.closest('#h5-nav-apps') && ui.actions.closeAllApps) ui.actions.closeAllApps(); };
  const settingsItem = (
    <ButtonBase id="h5-nav-settings" className="h5-nav-item" data-view="settings" {...named(settingsLabel)} aria-current={settingsCurrent ? 'page' : undefined}
      onClick={() => (drawer ? goToPhoneView(ui, 'settings') : leaveFirst(ui, () => chooseLayer(ui, 'settings')))}
      sx={theme => ({ ...RAIL_ACTION_SX, borderRadius: '50%', ...(compact ? { height: drawer ? DRAWER_RAIL_ITEM_PX : COMPACT.railItem, borderRadius: 0 } : {}), color: settingsCurrent ? theme.palette.primary.main : theme.palette.text.secondary,
        backgroundColor: settingsCurrent ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent',
        '@media (hover: hover)': { '&:hover': { backgroundColor: theme.palette.action.hover } },
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}>
      <Icon name="setting" size={22} />
    </ButtonBase>
  );
  return (
    <Box component="nav" id={drawer ? 'h5-drawer-rail' : 'h5-columns-nav'} aria-label={t('Views')} onKeyDown={onKeyDown} onClickCapture={drawer ? undefined : closePanel}
      sx={theme => ({ boxSizing: 'border-box', display: shown ? 'flex' : 'none', flexDirection: 'column', alignItems: 'center', pt: drawer ? 1 : 'max(8px, env(safe-area-inset-top))', pb: drawer ? 1 : 'max(8px, env(safe-area-inset-bottom))', gap, // the drawer's paper keeps the safe areas itself (.h5-sheet-panel)
        bgcolor: 'background.paper', borderRight: 1, borderColor: 'divider', overflow: 'hidden', color: theme.palette.text.secondary,
        ...(drawer ? { position: 'static', flex: `0 0 ${DRAWER_RAIL_PX}px`, width: DRAWER_RAIL_PX, height: '100%', minHeight: 0, bgcolor: 'transparent' }
          : { position: 'fixed', left: 0, top: 0, bottom: 0, zIndex: 1260, width, backgroundImage: overlay(1) }) })}>
      {/* The Mac app's merged title bar: the window buttons lie over the rail's top row, which drags the window (h5.css shows it then). */}
      {drawer ? null : <Box className="h5-nav-drag" data-window-drag aria-hidden="true" />}
      {shown ? RAIL_DESTINATIONS.map(render) : null}
      {shown && apps.length ? <Divider className="h5-nav-divider" aria-hidden="true" sx={{ width: 32, flex: '0 0 auto', my: 0.5 }} /> : null}
      {shown ? (
        <Box ref={box} className="h5-nav-apps-box" sx={{ flex: '1 1 0', minHeight: drawer ? DRAWER_RAIL_ITEM_PX : compact ? COMPACT.railItem : 56, width, display: 'flex', flexDirection: 'column', alignItems: 'center', gap, overflow: 'hidden' }}>
          {drawn.map(render)}
          {render(RAIL_APPS_ITEM)}
        </Box>
      ) : null}
      {/* The updater of the page (polling, the dialog, the silent reload after "Update all"): one, in the wide rail's element, on every layout (hidden with the rail on a
          narrow screen, where the header's "More" menu opens its dialog through ui.actions.openUpdate). The drawer's rail has none. */}
      {drawer ? null : (
        <Box className="h5-nav-update" sx={{ display: 'flex', '& #h5-update': compact ? { ...RAIL_ACTION_SX, height: COMPACT.railItem, borderRadius: 0 } : RAIL_ACTION_SX, '& #h5-update svg': { fontSize: 22 } }}>
          <UpdateButton ui={ui} />
        </Box>
      )}
      {shown ? settingsItem : null}
    </Box>
  );
}
