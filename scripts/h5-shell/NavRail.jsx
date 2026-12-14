import { Fragment, useLayoutEffect } from 'react';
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
import { visiblePins } from './apps-nav.mjs';
import { measureTerminalBox } from './terminal-box.mjs';
import { NAV_WIDTH, railDestinations, railKey, railView } from './nav-model.mjs';
import { columnStatus } from './session-state.mjs';
import { needsCount } from './columns.mjs';
import { overlay } from './overlay.mjs';

// The navigation rail of the page (#h5-columns-nav, a nav landmark "Views", NAV_WIDTH px, full height; MD2 navigation rail), shown on the wide layout in
// the single view and in the columns view alike, at the left edge (fixed, above the columns view). Destinations with an icon over a caption label:
// Sessions (the single view; in the columns view it leaves the view), Columns and Mind maps (the two tabs of the columns view; Columns carries a red
// badge with the number of open columns that need the person), and Attention (shows or hides the T-Attention panel on the right, active while it is
// open, with a red badge of the items that need the person). At the bottom: Update (the page's one updater, `UpdateButton`, with its red dot) and
// Settings (current while Settings is open). The current page is in the primary colour with a 3px indicator and `aria-current="page"`; choosing any
// destination while Settings is open closes Settings first. Each destination is a Tab stop; the arrow keys and Home / End move between them
// (`railKey`); Enter or Space opens one. The element stays mounted on a narrow screen, hidden (`display: none`), so the updater inside it keeps its one
// poll across a resize; a pane has no rail. See "Navigation rail" in docs/design/page-navigation.md.
const NAV = state => {
  const columns = state.columns;
  const shown = Boolean(columns && columns.shown);
  const live = { activity: state.terminalActivity, items: state.attention && state.attention.items };
  return {
    wide: state.wide, pane: state.pane, canColumns: Boolean(columns), learn: state.learnEnabled !== false, pins: state.appPins,
    view: railView({ settingsOpen: state.settingsOpen, app: state.app, columns }),
    attentionOpen: Boolean(state.attention && state.attention.open),
    // T-Attention's "Needs you", browser requests included.
    attentionNeeds: needsTotal(state.attention && state.attention.needs, state.browserRequests),
    // Sessions other than the shown one that wait for the person (waiting.mjs), on the Sessions destination.
    sessionsWaiting: waitingCount(state.terminalActivity, state.shownTarget),
    // Only while the view is shown: the panes' titles are what the count is about.
    columnsNeeds: shown ? needsCount(columns.ids.filter(id => !columns.closing.includes(id)), id => columnStatus(columns.titles[id], live)) : 0,
  };
};
const RAIL_ITEM_SX = (current, active) => theme => ({
  position: 'relative', width: NAV_WIDTH, height: 56, flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5,
  color: current || active ? theme.palette.primary.main : theme.palette.text.secondary,
  backgroundColor: active ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent',
  '@media (hover: hover)': { '&:hover': { backgroundColor: active ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity + theme.palette.action.hoverOpacity) : theme.palette.action.hover } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
  '&::before': { content: '""', position: 'absolute', left: 0, top: 8, bottom: 8, width: 3, borderRadius: '0 3px 3px 0', bgcolor: current ? theme.palette.primary.main : 'transparent' },
});
const RAIL_ACTION_SX = { flex: '0 0 auto', width: 48, height: 48, color: 'text.secondary' };
export function NavRail({ ui }) {
  const state = useStore(ui, NAV, shallowEqual);
  countRender('NavRail');
  const shown = state.wide && !state.pane;
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-nav-rail', shown);
    measureTerminalBox(); // the page moved right by the rail's width, in the same frame
    return () => document.documentElement.removeAttribute('data-nav-rail');
  }, [shown]);
  if (state.pane) return null;
  // Settings and the open app (Learn, Prototypes, Mail or the full-window mind maps) go away before any other destination is shown.
  const leaveSettings = () => { if (ui.get().settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings(); };
  const leaveApp = except => {
    const open = ui.get().app;
    // The mind maps are the columns view's tab (a destination of its own, `showView`) or, where there is no such view, the full-window view that a click on Mind maps
    // opens; neither closes when another destination is chosen (as before), the other apps do.
    if (open && open.id !== except && open.id !== 'maps' && APP_CLOSERS[open.id] && ui.actions[APP_CLOSERS[open.id]]) ui.actions[APP_CLOSERS[open.id]]();
  };
  const choose = item => {
    const settings = ui.get().settingsOpen;
    leaveSettings();
    // A pinned app that is a page of its own over the rest: the other app goes first, then this one opens (a second press while it is open does nothing).
    // (Every app with a door of app-doors.mjs but the mind maps, which are the columns view's tab: Learn, Prototypes, Mail, Usage time and Memories.)
    if (item.view !== 'maps' && APP_DOORS[item.view]) { leaveApp(item.view); if (!isApp(ui.get(), item.view) && ui.actions[APP_DOORS[item.view]]) ui.actions[APP_DOORS[item.view]](); return; }
    leaveApp(null);
    if (item.view === 'attention') {
      const open = Boolean(ui.get().attention && ui.get().attention.open);
      if (open && !settings) ui.actions.closeAttention();
      else if (!open) ui.actions.openAttention();
      return;
    }
    if (state.canColumns && ui.actions.showView) { ui.actions.showView(item.view); return; }
    if (item.view === 'maps' && ui.actions.openMindmaps) ui.actions.openMindmaps(); // no columns view here: the mind maps over the whole window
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
  const needsWords = (count, one, many) => (count === 1 ? t(one) : t(many.replace('{1}', count)));
  const settingsLabel = t('Settings');
  const settingsCurrent = state.view === 'settings';
  return (
    <Box component="nav" id="h5-columns-nav" aria-label={t('Views')} onKeyDown={onKeyDown}
      sx={theme => ({ position: 'fixed', left: 0, top: 0, bottom: 0, zIndex: 1260, width: NAV_WIDTH, boxSizing: 'border-box', display: shown ? 'flex' : 'none',
        flexDirection: 'column', alignItems: 'center', pt: 'max(8px, env(safe-area-inset-top))', pb: 'max(8px, env(safe-area-inset-bottom))', gap: 0.5,
        bgcolor: 'background.paper', backgroundImage: overlay(1), borderRight: 1, borderColor: 'divider', overflowY: 'auto', overflowX: 'hidden',
        scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' }, color: theme.palette.text.secondary })}>
      {railDestinations(state.canColumns, visiblePins(state.pins, state.learn)).map((item, index, items) => {
        // The columns view's Mind maps tab with no Mind maps item on the rail (the app is not pinned): the Columns item stands for the view.
        const current = state.view === item.view || (item.view === 'columns' && state.view === 'maps' && !items.some(other => other.view === 'maps'));
        const first = Boolean(item.pinned) && !items[index - 1].pinned; // the divider between the core items and the pinned apps
        const active = Boolean(item.toggle && state.attentionOpen);
        const badge = item.view === 'columns' ? state.columnsNeeds : item.view === 'attention' ? state.attentionNeeds : item.view === 'sessions' ? state.sessionsWaiting : 0;
        const label = t(item.label);
        const words = !badge ? '' : item.view === 'columns' ? needsWords(badge, '1 needs you', '{1} need you') : item.view === 'sessions' ? needsWords(badge, '1 session needs you', '{1} sessions need you') : needsWords(badge, '1 item needs you', '{1} items need you');
        return (
          <Fragment key={item.view}>
          {first ? <Divider className="h5-nav-divider" aria-hidden="true" sx={{ width: 32, flex: '0 0 auto', my: 0.5 }} /> : null}
          <ButtonBase id={item.id} className="h5-nav-item" data-view={item.view} data-pinned={item.pinned ? '' : undefined} data-tab={state.canColumns && (item.view === 'columns' || item.view === 'maps') ? item.view : undefined}
            aria-current={current ? 'page' : undefined} aria-expanded={item.toggle ? state.attentionOpen : undefined} data-active={active ? '' : undefined}
            aria-label={words ? `${label}, ${words}` : label} onClick={() => choose(item)} sx={RAIL_ITEM_SX(current, active)}>
            <PulseBadge className="h5-nav-badge" badgeContent={badge} max={99} color="error" invisible={!badge} overlap="circular"
              slotProps={{ badge: { 'aria-hidden': 'true', id: item.view === 'columns' ? 'h5-nav-needs' : item.view === 'attention' ? 'h5-nav-attention-count' : item.view === 'sessions' ? 'h5-nav-waiting' : undefined,
                ...(item.view === 'attention' && badge ? { title: t('Needs you'), onClick: needsClick, sx: { cursor: 'pointer' } } : {}) } }}>
              <Icon name={item.icon} size={24} />
            </PulseBadge>
            <Box component="span" className="h5-nav-label" aria-hidden="true" sx={theme => ({ ...theme.typography.caption, fontWeight: 500, lineHeight: '16px', letterSpacing: '0.4px' })}>{label}</Box>
          </ButtonBase>
          </Fragment>
        );
      })}
      <Box sx={{ flex: '1 1 auto' }} />
      {/* The updater of the page (polling, the dialog, the silent reload after "Update all"): one, here, on every layout (hidden with the rail on a
          narrow screen, where the header's "More" menu opens its dialog through ui.actions.openUpdate). */}
      <Box className="h5-nav-update" sx={{ display: 'flex', '& #h5-update': RAIL_ACTION_SX, '& #h5-update svg': { fontSize: 22 } }}>
        <UpdateButton ui={ui} />
      </Box>
      <ButtonBase id="h5-nav-settings" className="h5-nav-item" data-view="settings" {...named(settingsLabel)} aria-current={settingsCurrent ? 'page' : undefined}
        onClick={() => { leaveApp(null); if (!ui.get().settingsOpen) ui.actions.openSettings(); }}
        sx={theme => ({ ...RAIL_ACTION_SX, borderRadius: '50%', color: settingsCurrent ? theme.palette.primary.main : theme.palette.text.secondary,
          backgroundColor: settingsCurrent ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent',
          '@media (hover: hover)': { '&:hover': { backgroundColor: theme.palette.action.hover } },
          '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}>
        <Icon name="setting" size={22} />
      </ButtonBase>
    </Box>
  );
}
