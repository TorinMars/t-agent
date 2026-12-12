import { useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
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
import { PINNED_HINT, PINNED_MARK, tilesOf } from './all-apps-model.mjs';
import { actionOf, appRows } from './command-index.mjs';
import { appsUrl, inAndroidApp } from './android-apps.mjs';
import { openApp, openAppSettings } from './app-open.mjs';
import { STALE_MARK, staleIds } from './apps-usage-model.mjs';

// All apps ("Navigation (layout C)" and "Built in step 5" in docs/design/apps-built-steps-1-5.md): the page behind the search and command bar's "All apps ›" and the row "All apps" of
// Manage apps. The grid of the apps that are on (the registry's apps that have a screen on this platform, from GET /api/apps; the core entries are not tiles), a "Pinned" mark on
// the pinned ones, the hint "Pinned: 1 on the phone bar, 3 on the rail" and an "Add apps" tile that lists the apps that are off (turn on with PUT /api/apps/<id> { on: true }, the
// same call as Manage apps). A tap opens the app through its door (open-app: `openMindmaps`, `openLearn`, `openPrototypes`, `openMail`, or its settings page for an app with no
// page of its own); touch and hold, a right click, the ⋯ button and the context key open the app's menu (AppMenu.jsx): Open, Pin to bar or rail (Unpin), App settings, Turn off.
// An app that is on and has not been opened in 30 days (and recording has covered those days: apps-usage-model.mjs) is marked "Not opened in 30 days" with a text button Turn off
// (the suggestion; nothing is turned off by itself). Pin, unpin and turn off run at once with an Undo capsule (apps-actions.mjs). A MUI Dialog, as the search bar and Mail are: full screen on a phone (the back button and Escape
// close it, like any dialog), a centred 720px dialog on a computer, so the page needs no room beside the rail. `state.allApps` is `{ seq }` while it is open.

const WIDE_PAPER = { width: 720, maxWidth: 'calc(100% - 32px)', height: 'min(640px, calc(100dvh - 64px))', backgroundImage: 'none' };
const PHONE_PAPER = { backgroundImage: 'none' };
const GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 1, px: 1.5, pt: 1.5, pb: 1 };

export function AllApps({ state, ui }) {
  const open = Boolean(state.allApps);
  const wide = Boolean(state.wide);
  // The body is drawn again from scratch at each opening, and stays as it was while the dialog fades out.
  const seq = useRef(0);
  if (state.allApps && seq.current !== state.allApps.seq) seq.current = state.allApps.seq;
  const close = () => ui.actions.closeAllApps();
  return (
    <Dialog
      id="h5-all-apps" open={open} onClose={close} fullScreen={!wide} fullWidth={wide} maxWidth={false} aria-labelledby="h5-all-apps-title"
      slotProps={{ paper: { className: 'h5-sheet-panel h5-all-apps-paper', sx: wide ? WIDE_PAPER : PHONE_PAPER } }}
    >
      <Body key={seq.current} ui={ui} wide={wide} touch={state.input !== 'pointer'} close={close} />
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

  return (
    <>
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton id="h5-all-apps-close" {...named(t('Close All apps'))} onClick={close} sx={{ color: 'text.secondary' }}><Icon name={wide ? 'close' : 'back'} size={22} /></IconButton>
          <Typography id="h5-all-apps-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('All apps')}</Typography>
        </Toolbar>
      </AppBar>
      <Box className="h5-all-apps-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 'env(safe-area-inset-bottom)' }}>
        {data === null && !failed ? <Typography id="h5-all-apps-loading" variant="body2" color="text.secondary" sx={{ p: 2 }}>{t('Loading…')}</Typography> : (
          <>
            <Box id="h5-all-apps-grid" role="list" aria-label={t('Apps')} sx={GRID}>
              {tiles.on.map(app => <AppTile key={app.id} app={app} touch={touch} stale={stale.has(app.id)} onOpen={() => openIt(app)} onMenu={anchor => setMenu({ id: app.id, anchor })} onOff={() => void actions.turnOff(app)} />)}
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

const TILE_SX = theme => ({
  flexDirection: 'column', gap: 0.75, minHeight: 104, width: '100%', px: 0.5, py: 1.25, borderRadius: 1, justifyContent: 'flex-start', alignItems: 'center', textAlign: 'center',
  userSelect: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none',
  [TOUCH]: { minHeight: 112 },
  '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const ICON_BOX = { flex: '0 0 auto', width: 56, height: 56, borderRadius: 1, bgcolor: 'action.selected', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'text.primary' };
const NAME_SX = { maxWidth: '100%', overflowWrap: 'anywhere', lineHeight: 1.25, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' };

// One app: its icon over its name, the Pinned mark, the "Not opened in 30 days" mark with its Turn off button, and the ⋯ button for a mouse and the keyboard (hidden in touch mode,
// where the touch and hold is the way).
function AppTile({ app, touch, stale, onOpen, onMenu, onOff }) {
  const press = usePressMenu(element => onMenu(element));
  const wrap = useRef(null);
  return (
    <Box ref={wrap} role="listitem" className="h5-all-apps-tile" data-id={app.id} data-pinned={app.pinned ? 'true' : 'false'} data-stale={stale ? 'true' : 'false'} sx={{ position: 'relative', display: 'flex', flexDirection: 'column', '&:hover .h5-all-apps-more, &:focus-within .h5-all-apps-more': { opacity: 1 } }}>
      <ButtonBase
        className="h5-all-apps-open" aria-label={[t(app.title), app.pinned ? t(PINNED_MARK) : '', stale ? t(STALE_MARK) : ''].filter(Boolean).join(', ')} sx={[TILE_SX, { flex: '1 1 auto' }]} {...press.props}
        onClick={() => { if (!press.clicked()) onOpen(); }}
      >
        <Box component="span" aria-hidden="true" sx={ICON_BOX}><Icon name={app.icon} size={28} /></Box>
        <Typography component="span" variant="body2" sx={NAME_SX}>{t(app.title)}</Typography>
        {app.pinned ? <Pill className="h5-all-apps-pinned" label={t(PINNED_MARK)} tone="primary" sx={{ height: 20, fontSize: 12 }} /> : null}
        {stale ? <Typography component="span" variant="caption" color="text.secondary" className="h5-all-apps-stale" sx={{ lineHeight: 1.25 }}>{t(STALE_MARK)}</Typography> : null}
      </ButtonBase>
      {stale ? (
        <Button className="h5-all-apps-stale-off" size="small" onClick={onOff} aria-label={t(`Turn off ${app.title}`)} sx={{ alignSelf: 'center', minHeight: 36, [TOUCH]: { minHeight: 44 } }}>{t('Turn off')}</Button>
      ) : null}
      {!touch ? (
        <IconButton
          className="h5-all-apps-more" size="small" {...named(`${t(app.title)}: ${t('Actions')}`)} aria-haspopup="menu" onClick={() => onMenu(wrap.current.querySelector('.h5-all-apps-open'))}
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
