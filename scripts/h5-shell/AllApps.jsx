import { useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { TOUCH } from './theme.mjs';
import { AppMenu, useAppActions, usePressMenu } from './AppMenu.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { NAV_WIDTH } from './nav-model.mjs';
import { readRecent, recentIds } from './apps-recent.mjs';
import { PINNED_HINT, PINNED_MARK, gridMove, tilesOf } from './all-apps-model.mjs';
import { actionOf, appRows } from './command-index.mjs';
import { appsUrl, inAndroidApp } from './android-apps.mjs';
import { openApp, openAppSettings } from './app-open.mjs';
import { STALE_MARK, staleIds } from './apps-usage-model.mjs';

// The one list of the apps ("Navigation (layout C)" in docs/design/apps-and-navigation.md, "Built in step 5" in docs/design/apps-built-steps-1-5.md): what the Apps button
// of the wide rail and of the phone's bottom bar opens, and also "All apps ›" of the search and command bar, the row of Manage apps and the notices. On a computer it is a
// panel right of the rail, over the page (a MUI Dialog that fills the height, so Escape, a click beside it and the focus trap are its own); on a phone a bottom sheet
// that rests at half height and drags to the full height (BottomSheet.jsx `stops`), above the bottom bar, which stays usable so a second tap on Apps closes it.
//
// Content: a Recent row (up to four, the apps opened last), the apps that are on (the registry's apps that have a screen on this platform, from GET /api/apps; the core
// entries are not tiles; inside the Android app also its native ones) with a "Pinned" mark, and an "Add apps" tile that lists the apps that are off (turn on with
// PUT /api/apps/<id> { on: true }, the same call as Manage apps). A tap opens the app through its door (app-open.mjs); touch and hold, a right click, the ⋯ button and
// the context key open the app's menu (AppMenu.jsx): Open, Pin to bar or rail (Unpin), App settings, Turn off. An app that is on and has not been opened in 30 days (and
// recording has covered those days: apps-usage-model.mjs) is marked "Not opened in 30 days" with a text button Turn off. Pin, unpin and turn off run at once with an
// Undo capsule (apps-actions.mjs). The arrow keys move over the tiles as a grid (`gridMove`). `state.allApps` is `{ seq }` while it is open.

export const APPS_PANEL_WIDTH = 440;
// The phone sheet's two stops; its bottom 56px lie under the bottom bar.
const STOPS = Object.freeze({ id: 'h5-all-apps', half: '60dvh', full: 'calc(100dvh - max(40px, calc(env(safe-area-inset-top) + 8px)))', footerHeight: 56 });
const PANEL_SX = { left: NAV_WIDTH, '& .MuiBackdrop-root': { left: NAV_WIDTH }, '& .MuiDialog-container': { justifyContent: 'flex-start' } };
const PANEL_PAPER = { m: 0, width: APPS_PANEL_WIDTH, maxWidth: 'calc(100% - 32px)', height: '100%', maxHeight: '100%', borderRadius: '0 8px 8px 0', backgroundImage: 'none' };
const gridSx = wide => ({ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: wide ? 1 : 0.5, px: wide ? 1.5 : 1, pt: 1, pb: 1 });

export function AllApps({ state, ui }) {
  const open = Boolean(state.allApps);
  const wide = Boolean(state.wide);
  // The body is drawn again from scratch at each opening, and stays as it was while it closes.
  const seq = useRef(0);
  if (state.allApps && seq.current !== state.allApps.seq) seq.current = state.allApps.seq;
  const close = () => ui.actions.closeAllApps();
  const body = <Body key={seq.current} ui={ui} wide={wide} touch={state.input !== 'pointer'} close={close} />;
  if (!wide) {
    return (
      <BottomSheet
        id="h5-all-apps" open={open} onClose={close} stops={STOPS} ModalProps={{ disableScrollLock: true }}
        sx={state.settingsOpen ? { zIndex: theme => theme.zIndex.modal } : undefined} // "Manage apps" opens it from a page of Settings, which is a dialog
        slotProps={{ paper: { className: 'h5-all-apps-paper', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'h5-all-apps-title' } }}
      >
        {body}
      </BottomSheet>
    );
  }
  return (
    <Dialog
      id="h5-all-apps" open={open} onClose={close} maxWidth={false} aria-labelledby="h5-all-apps-title" sx={PANEL_SX}
      slotProps={{ paper: { className: 'h5-all-apps-paper h5-all-apps-panel', sx: PANEL_PAPER } }}
    >
      {body}
    </Dialog>
  );
}

function Body({ ui, wide, touch, close }) {
  const [data, setData] = useState(null); // GET /api/apps; null until read
  const [failed, setFailed] = useState(false);
  const [menu, setMenu] = useState(null); // { id, anchor }: the app whose menu is open
  const [adding, setAdding] = useState(false);
  const [summary, setSummary] = useState(null); // GET /api/usage-time/summary?range=30d, for the "Not opened in 30 days" marks; null while it is not read or when it fails
  const actions = useAppActions(ui, answer => { if (answer) { setData(answer); setFailed(false); } });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    api('GET', appsUrl()).then(answer => { if (alive.current) setData(answer); if (ui.actions.setAppsData) ui.actions.setAppsData(answer); }, () => { if (alive.current) setFailed(true); });
    api('GET', '/api/usage-time/summary?range=30d').then(answer => { if (alive.current) setSummary(answer); }, () => {}); // no marks without it
  }, []);
  // An older engine does not have the list: every app counts as on, as by default (nothing can be pinned there: the menu's calls say so).
  const rows = useMemo(() => appRows(data, { android: inAndroidApp() }), [data]);
  const tiles = useMemo(() => tilesOf(rows), [rows]);
  const stale = useMemo(() => staleIds(rows, summary), [rows, summary]);
  const byId = useMemo(() => new Map(rows.map(app => [app.id, app])), [rows]);
  // The apps opened last, as they were when this opened (a tile never moves while it is shown).
  const [used] = useState(readRecent);
  const recent = useMemo(() => recentIds(used, tiles.on.map(app => app.id), 4).map(id => byId.get(id)), [used, tiles, byId]);
  const body = useRef(null);
  const ready = data !== null || failed;
  // On a computer the first tile takes the focus once the list is there, so the arrow keys work at once.
  useEffect(() => {
    if (!wide || !ready || !body.current) return;
    const first = body.current.querySelector(TILE_BUTTONS);
    if (first) first.focus({ preventScroll: true });
  }, [wide, ready]);
  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const buttons = [...body.current.querySelectorAll(TILE_BUTTONS)];
    const next = gridMove(event.key, buttons.indexOf(document.activeElement), buttons.map(el => el.getBoundingClientRect()));
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus();
  };
  const menuApp = menu ? byId.get(menu.id) || null : null;

  const openIt = app => { close(); openApp(ui, actionOf({ kind: 'app', id: app.id, off: false, opens: app.opens, settingsId: app.settingsId })); };
  const pick = id => {
    const app = menuApp;
    setMenu(null);
    if (!app) return;
    if (id === 'open') openIt(app);
    else if (id === 'pin') void actions.pin(app, data);
    else if (id === 'unpin') void actions.unpin(app, data);
    else if (id === 'settings') { close(); openAppSettings(ui, { settingsId: app.settingsAt }); }
    else if (id === 'off') void actions.turnOff(app);
    else if (id === 'on') void actions.turnOn(app);
  };

  const tile = (app, recentRow = false) => (
    <AppTile key={app.id} app={app} touch={touch} recent={recentRow} stale={!recentRow && stale.has(app.id)} onOpen={() => openIt(app)} onMenu={anchor => setMenu({ id: app.id, anchor })} onOff={() => void actions.turnOff(app)} />
  );
  return (
    <>
      <Box component="header" className="h5-all-apps-header" data-sheet-grip="" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, minHeight: 56, pl: 2, pr: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id="h5-all-apps-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('All apps')}</Typography>
        <IconButton id="h5-all-apps-close" {...named(t('Close All apps'))} onClick={close} sx={{ color: 'text.secondary' }}><Icon name="close" size={22} /></IconButton>
      </Box>
      <Box ref={body} className="h5-all-apps-body" onKeyDown={onKeyDown} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {!ready ? <Typography id="h5-all-apps-loading" variant="body2" color="text.secondary" sx={{ p: 2 }}>{t('Loading…')}</Typography> : (
          <>
            {recent.length ? (
              <Box id="h5-apps-recent">
                <Typography id="h5-apps-recent-title" variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', px: 2, pt: 1, m: 0 }}>{t('Recent')}</Typography>
                <Box role="list" aria-labelledby="h5-apps-recent-title" sx={{ ...gridSx(wide), pt: 0 }}>{recent.map(app => tile(app, true))}</Box>
                <Divider />
              </Box>
            ) : null}
            <Box id="h5-all-apps-grid" role="list" aria-label={t('Apps')} sx={gridSx(wide)}>
              {tiles.on.map(app => tile(app))}
              <PlainTile id="h5-all-apps-add" icon="add" label={t('Add apps')} badge={tiles.off.length || null} onClick={() => setAdding(true)} />
            </Box>
            <Typography id="h5-all-apps-hint" variant="body2" color="text.secondary" sx={{ px: 2, pt: 1 }}>{t(PINNED_HINT)}</Typography>
            <Typography id="h5-all-apps-how" variant="caption" color="text.secondary" sx={{ px: 2, pt: 0.5, pb: 2, display: 'block' }}>
              {touch ? t('Touch and hold an app for its menu') : t('Right click an app for its menu')}
            </Typography>
            {failed ? <Typography id="h5-all-apps-failed" variant="body2" color="error" sx={{ px: 2, pb: 2 }}>{t('The apps could not be read.')}</Typography> : null}
          </>
        )}
      </Box>
      <AppMenu anchorEl={menu ? menu.anchor : null} open={Boolean(menu && menuApp)} app={menuApp} wide={wide} onClose={() => setMenu(null)} onPick={pick} />
      <AddApps open={adding} wide={wide} apps={tiles.off} onClose={() => setAdding(false)} onTurnOn={app => actions.turnOn(app)} onMarket={() => { close(); ui.actions.openSettings('plugin-market'); }} />
    </>
  );
}

const TILE_BUTTONS = 'button.h5-apps-recent-open, button.h5-all-apps-open';
const TILE_SX = theme => ({
  flexDirection: 'column', gap: 0.75, minHeight: 96, width: '100%', px: 0.5, py: 1.25, borderRadius: 1, justifyContent: 'flex-start', alignItems: 'center', textAlign: 'center',
  userSelect: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none',
  [TOUCH]: { minHeight: 112 },
  '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const ICON_BOX = { flex: '0 0 auto', width: 56, height: 56, borderRadius: 1, bgcolor: 'action.selected', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'text.primary' };
const NAME_SX = { maxWidth: '100%', overflowWrap: 'anywhere', lineHeight: 1.25, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' };

// One app: its icon over its name, the Pinned mark, the "Not opened in 30 days" mark with its Turn off button, and the ⋯ button for a mouse and the keyboard (hidden in touch mode,
// where the touch and hold is the way).
function AppTile({ app, touch, recent = false, stale, onOpen, onMenu, onOff }) {
  const press = usePressMenu(element => onMenu(element));
  const wrap = useRef(null);
  return (
    <Box ref={wrap} role="listitem" className={recent ? 'h5-apps-recent-tile' : 'h5-all-apps-tile'} data-id={app.id} data-pinned={app.pinned ? 'true' : 'false'} data-stale={stale ? 'true' : 'false'} sx={{ position: 'relative', display: 'flex', flexDirection: 'column', '&:hover .h5-all-apps-more, &:focus-within .h5-all-apps-more': { opacity: 1 } }}>
      <ButtonBase
        className={recent ? 'h5-apps-recent-open' : 'h5-all-apps-open'} aria-label={[t(app.title), app.pinned ? t(PINNED_MARK) : '', stale ? t(STALE_MARK) : ''].filter(Boolean).join(', ')} sx={[TILE_SX, { flex: '1 1 auto' }]} {...press.props}
        onClick={() => { if (!press.clicked()) onOpen(); }}
      >
        <Box component="span" aria-hidden="true" sx={ICON_BOX}><Icon name={app.icon} size={28} /></Box>
        <Typography component="span" variant="body2" sx={NAME_SX}>{t(app.title)}</Typography>
        {app.pinned && !recent ? <Pill className="h5-all-apps-pinned" label={t(PINNED_MARK)} tone="primary" sx={{ height: 20, fontSize: 12 }} /> : null}
        {stale ? <Typography component="span" variant="caption" color="text.secondary" className="h5-all-apps-stale" sx={{ lineHeight: 1.25 }}>{t(STALE_MARK)}</Typography> : null}
      </ButtonBase>
      {stale ? (
        <Button className="h5-all-apps-stale-off" size="small" onClick={onOff} aria-label={t(`Turn off ${app.title}`)} sx={{ alignSelf: 'center', minHeight: 36, [TOUCH]: { minHeight: 44 } }}>{t('Turn off')}</Button>
      ) : null}
      {!touch ? (
        <IconButton
          className="h5-all-apps-more" size="small" {...named(`${t(app.title)}: ${t('Actions')}`)} aria-haspopup="menu" onClick={() => onMenu(wrap.current.querySelector('button'))}
          sx={{ position: 'absolute', top: 2, right: 2, color: 'text.secondary', opacity: 0, '&:focus-visible': { opacity: 1 }, [TOUCH]: { display: 'none' } }}
        >
          <Icon name="taskMore" size={18} />
        </IconButton>
      ) : null}
    </Box>
  );
}

// A tile that is not an app: Add apps, with the number of apps that are off.
function PlainTile({ id, icon, label, badge, onClick }) {
  return (
    <Box role="listitem" sx={{ position: 'relative' }}>
      <ButtonBase id={id} className="h5-all-apps-open" sx={TILE_SX} onClick={onClick}>
        <Box component="span" aria-hidden="true" sx={{ ...ICON_BOX, border: 1, borderStyle: 'dashed', borderColor: 'divider', bgcolor: 'transparent' }}><Icon name={icon} size={28} /></Box>
        <Typography component="span" variant="body2" sx={NAME_SX}>{label}</Typography>
        {badge ? <Pill className="h5-all-apps-count" label={String(badge)} sx={{ height: 20, fontSize: 12 }} /> : null}
      </ButtonBase>
    </Box>
  );
}

// "Add apps": the apps that are off, each with a Turn on button (the same call as Manage apps). One that is turned on joins the grid at once.
function AddApps({ open, wide, apps, onClose, onTurnOn, onMarket }) {
  const [busy, setBusy] = useState('');
  const turn = async app => { setBusy(app.id); try { await onTurnOn(app); } finally { setBusy(''); } };
  return (
    <Dialog
      id="h5-add-apps" open={open} onClose={onClose} fullScreen={!wide} fullWidth={wide} maxWidth="xs" aria-labelledby="h5-add-apps-title"
      slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none' } } }}
    >
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton id="h5-add-apps-close" {...named(t('Back'))} onClick={onClose} sx={{ color: 'text.secondary' }}><Icon name="back" size={22} /></IconButton>
          <Typography id="h5-add-apps-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Add apps')}</Typography>
        </Toolbar>
      </AppBar>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
        {apps.length ? (
          <List id="h5-add-apps-list" disablePadding aria-label={t('Apps that are off')}>
            {apps.map(app => (
              <ListItem key={app.id} className="h5-add-apps-row" data-id={app.id} divider sx={{ gap: 2, minHeight: 72, py: 1 }}>
                <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name={app.icon} size={24} /></Box>
                <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
                  <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>{t(app.title)}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{t(app.summary)}</Typography>
                </Box>
                <Button className="h5-add-apps-on" variant="outlined" disabled={busy === app.id} onClick={() => void turn(app)} sx={{ flex: '0 0 auto', minHeight: 40, [TOUCH]: { minHeight: 44 } }}>{t('Turn on')}</Button>
              </ListItem>
            ))}
          </List>
        ) : <Typography id="h5-add-apps-none" variant="body2" color="text.secondary" sx={{ p: 2 }}>{t('Every app is on.')}</Typography>}
        <Box sx={{ px: 1, pt: 1 }}><Button id="h5-add-apps-market" onClick={onMarket} sx={{ minHeight: 40, [TOUCH]: { minHeight: 44 } }}>{t('Open the plugin market')}</Button></Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2, py: 1.5 }}>{t('Apps you turn off keep their data, and agent sessions can still use them with tcli. The same choice applies on every linked device.')}</Typography>
      </Box>
    </Dialog>
  );
}
