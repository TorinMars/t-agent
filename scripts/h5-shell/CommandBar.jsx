import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, named, t, useShared, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { DENSE_SIZES, MotionSlide, TopSlide, TOUCH } from './theme.mjs';
import { useStoreKeys } from './use-store.mjs';
import { APPS_RECENT_KEY, cleanRecent, noteAppOpened } from './apps-recent.mjs';
import { actionOf, appRows, emptyState, moveRow, searchCommands, sessionEntries } from './command-index.mjs';
import { appsUrl, inAndroidApp } from './android-apps.mjs';
import { readPluginEntries } from './catalogue-read.mjs';
import { openApp, openAppSettings, showSessions } from './app-open.mjs';
import { AppMenu, useAppActions, usePressMenu } from './AppMenu.jsx';
import { PINNED_MARK } from './all-apps-model.mjs';
import { cutTitleProps } from './cut-title.mjs';

// The search and command bar ("The search and command bar" and "Built in step 4" in docs/design/apps-built-steps-1-5.md): one field that finds apps, sessions, tasks and
// settings by their names and titles (command-index.mjs), and, while the field is empty, the Recent apps and the grid of the apps that are on. Opened by the search icon
// of the header, Ctrl or Cmd+K and the pull down of a phone (CommandGestures.jsx); `state.commandBar` is `{ seq }` while it is open. It is a MUI Dialog (so the back button,
// Escape and the focus trap are the page's): on a phone a full-screen page that slides in from the top (the top sheet look), on a computer a 640px dialog under the top edge that slides down from it and goes back up.
// What a row does: an app opens through its door (`ui.actions.openMindmaps`, `openLearn`, `openPrototypes`, `openMail`; an app with no page of its own, Settings), and an app
// that is off is turned on first (PUT /api/apps/<id>, the same call as the switch of "Apps and plugins"); a session or a task opens through `ui.actions.openRow`; a setting through
// `ui.actions.openSettings(id)`. Arrow keys move the selection, Enter opens it. Typing never animates (a search changes the list at once).
// With a pointer (not touch input mode) a result is one line, 32px (the name, then what is under it in touch mode, cut with an ellipsis and in a tooltip while cut), the
// headings are 28px and the computer dialog is 760px instead of 640px. The row, icon and button sizes are the theme's (`DENSE_SIZES`); the widths and headings are this popup's own.

const BAR_KEYS = ['commandBar', 'wide', 'input'];
const LIVE_KEYS = ['taskList', 'recent', 'wide', 'input', 'terminalActivity', 'shownTarget'];
const WIDE_WIDTH = 640; // px: the dialog on a computer, touch input
const DENSE_WIDTH = 760; // px: the same with a pointer, so a one-line result stays readable (never more than the window less 32px)
const ROW_ID = index => `h5-cmd-row-${index}`;

export function CommandBar({ state, ui }) {
  const open = Boolean(state.commandBar);
  // The body is drawn again from scratch at each opening (the text, the selection) and stays as it was while the bar goes.
  const seq = useRef(0);
  const restore = useRef(true); // the focus goes back to where it was on Escape, not after a result was chosen (that result takes the focus)
  if (state.commandBar && seq.current !== state.commandBar.seq) { seq.current = state.commandBar.seq; restore.current = true; }
  const wide = Boolean(state.wide);
  const close = () => ui.actions.closeCommandBar();
  const touch = state.input !== 'pointer';
  return (
    <Dialog
      id="h5-command-bar" open={open} onClose={close} fullScreen={!wide} maxWidth={false} disableRestoreFocus={!restore.current}
      slots={{ transition: wide ? TopSlide : MotionSlide }}
      slotProps={{ transition: wide ? {} : { direction: 'down' }, paper: { className: 'h5-command-paper', 'aria-label': t('Search'), sx: wide ? { ...WIDE_PAPER, width: touch ? WIDE_WIDTH : DENSE_WIDTH } : PHONE_PAPER } }}
      sx={wide ? { '& .MuiDialog-container': { alignItems: 'flex-start' } } : undefined}
    >
      <Body key={seq.current} ui={ui} wide={wide} touch={touch} close={close} chosen={() => { restore.current = false; }} />
    </Dialog>
  );
}

const WIDE_PAPER = { width: WIDE_WIDTH, maxWidth: 'calc(100% - 32px)', maxHeight: 'min(560px, 76vh)', m: 0, mt: '12vh', backgroundImage: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden' };
const PHONE_PAPER = { backgroundImage: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden' };

function perform(ui, action) {
  if (action.type === 'app') openApp(ui, action);
  else if (action.type === 'session' || action.type === 'task') { showSessions(ui); ui.actions.openRow(action.ref, action.row); }
  else if (action.type === 'link') ui.actions.openTaskLink(action.ref, action.url);
  else if (action.type === 'setting') ui.actions.openSettings(action.section);
  else if (action.type === 'all-apps') ui.actions.openAllApps({ how: 'bar' });
  else if (action.type === 'suggestion') suggest(ui, action.id);
}
// The doors of "Suggestions": a session for the shown task, or a new task when none is shown. (A new mind map has no door: see "Built in step 5".)
function suggest(ui, id) {
  showSessions(ui);
  const shown = ui.get().shownTarget;
  if (id === 'new-session' && shown && shown.sourceKey && shown.taskId && ui.actions.addSession) ui.actions.addSession(`${shown.sourceKey}|${shown.taskId}`);
  else if (ui.actions.openNewTask) ui.actions.openNewTask();
}

function Body({ ui, wide, touch, close, chosen }) {
  const live = useStoreKeys(ui, LIVE_KEYS);
  const [text, setText] = useState('');
  const [selected, setSelected] = useState(0);
  const [data, setData] = useState(null); // GET /api/apps; null until read, and when an older engine does not have it (every app is then on, as by default)
  const [busy, setBusy] = useState(false);
  const [plugins, setPlugins] = useState([]); // the plugins, found by name like the apps
  const [menu, setMenu] = useState(null); // { id, anchor }: the app whose menu is open (AppMenu.jsx)
  const actions = useAppActions(ui, answer => { if (answer) setData(answer); });
  const recentText = useShared(APPS_RECENT_KEY);
  const recent = useMemo(() => cleanRecent(recentText), [recentText]);
  const listRef = useRef(null);
  // The field has the focus once the bar is up, also over a page that moves the focus to its own title when its own transition ends (Settings): checked again after the slide.
  useEffect(() => {
    const focusField = () => {
      const input = document.getElementById('h5-command-input');
      const paper = document.getElementById('h5-command');
      if (document.getElementById('h5-app-menu')) return; // an app's menu is open (Cmd or Ctrl+P at once): it keeps the focus
      if (input && document.activeElement !== input && !(paper && paper.contains(document.activeElement))) input.focus({ preventScroll: true });
    };
    const timers = [setTimeout(focusField, 60), setTimeout(focusField, 400)];
    return () => timers.forEach(clearTimeout);
  }, []);
  useEffect(() => {
    let alive = true;
    api('GET', appsUrl()).then(answer => { if (alive) setData(answer); if (ui.actions.setAppsData) ui.actions.setAppsData(answer); }, () => {});
    void readPluginEntries(api, { t }).then(entries => { if (alive) setPlugins(entries.filter(entry => !entry.feature)); });
    return () => { alive = false; };
  }, []);
  const apps = useMemo(() => appRows(data, { android: inAndroidApp() }), [data]);
  const tasks = live.taskList && Array.isArray(live.taskList.tasks) ? live.taskList.tasks : [];
  const sessions = useMemo(() => sessionEntries({ recent: live.recent, tasks }), [live.recent, live.taskList]); // eslint-disable-line react-hooks/exhaustive-deps
  const links = useMemo(() => (ui.actions.linkIndex ? ui.actions.linkIndex().map(entry => ({ ...entry, host: window.TaskLink.host(entry.url) })) : []), [live.taskList]); // eslint-disable-line react-hooks/exhaustive-deps
  const query = text.trim();
  const model = useMemo(() => (query
    ? { empty: false, ...searchCommands(query, { apps, plugins, sessions, tasks, links, recent, t }) }
    : { empty: true, ...emptyState({ apps, recent, activity: live.terminalActivity, sessions, shown: live.shownTarget, t }) }), [query, apps, plugins, sessions, tasks, links, recent, live.terminalActivity, live.shownTarget]);
  const rows = model.rows;
  const active = Math.min(selected, Math.max(0, rows.length - 1));
  // The selected row stays in view (the list scrolls; the page does not).
  useEffect(() => {
    const list = listRef.current;
    const row = list && list.querySelector(`#${ROW_ID(active)}`);
    if (!list || !row) return;
    const box = list.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top) list.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom;
  }, [active, rows.length]);

  const run = async item => {
    const action = actionOf(item);
    if (!action || busy) return;
    if (action.type === 'app' && action.turnOn) {
      setBusy(true);
      try {
        const answer = await api('PUT', appsUrl(`/api/apps/${encodeURIComponent(action.id)}`), { on: true });
        if (ui.actions.setAppsData) ui.actions.setAppsData(answer);
        if (action.id === 'learn' && ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(true);
      } catch (error) {
        setBusy(false);
        ui.notify(`${t('Failed')}: ${errorText(error)}`, 'error');
        return;
      }
    }
    chosen();
    close();
    perform(ui, action);
  };
  // The menu of an app row (Open, Pin or Unpin, App settings, Turn off): from the ⋯ button, a long press, a right click and Cmd or Ctrl+P on the selected row.
  const menuApp = menu ? apps.find(app => app.id === menu.id) || null : null;
  const openMenu = (item, anchor) => { if (item && item.kind === 'app' && anchor) setMenu({ id: item.id, anchor }); };
  const pickMenu = id => {
    const app = menuApp;
    setMenu(null);
    if (!app) return;
    if (id === 'open') void run(rows.find(row => row.kind === 'app' && row.id === app.id) || { kind: 'app', id: app.id, off: false, opens: app.opens, settingsId: app.settingsId });
    else if (id === 'pin') void actions.pin(app, data);
    else if (id === 'unpin') void actions.unpin(app, data);
    else if (id === 'settings') { chosen(); close(); openAppSettings(ui, { settingsId: app.settingsAt }); }
    else if (id === 'off') void actions.turnOff(app);
    else if (id === 'on') void actions.turnOn(app);
  };
  const onKeyDown = event => {
    if (event.nativeEvent && event.nativeEvent.isComposing) return;
    if (!event.currentTarget.contains(event.target)) return; // a key inside the app menu (a portal) bubbles through React to here: the menu keeps it
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'p') {
      if (rows[active] && rows[active].kind === 'app') { event.preventDefault(); openMenu(rows[active], document.getElementById(ROW_ID(active))); }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter') { event.preventDefault(); if (rows[active]) void run(rows[active]); return; }
    // Left, Right, Home and End move the caret while there is text; with an empty field they walk the grid.
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && text) return;
    const next = moveRow(active, event.key, rows.length);
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
  };

  const field = (
    <Box className="h5-command-field" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, minHeight: 56, px: wide ? 2 : 0.5, borderBottom: 1, borderColor: 'divider', pt: wide ? 0 : 'env(safe-area-inset-top)' }}>
      {wide ? <Box aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name="search" size={22} /></Box> : (
        <IconButton id="h5-command-back" {...named(t('Close search'))} onClick={close} sx={{ color: 'text.secondary' }}><Icon name="back" size={22} /></IconButton>
      )}
      <InputBase
        id="h5-command-input" autoFocus fullWidth value={text} placeholder={t('Search apps, sessions, tasks and settings')} onChange={event => { setText(event.target.value); setSelected(0); }}
        slotProps={{ input: { role: 'combobox', 'aria-label': t('Search'), 'aria-expanded': true, 'aria-controls': 'h5-command-list', 'aria-activedescendant': rows.length ? ROW_ID(active) : undefined, 'aria-autocomplete': 'list', autoComplete: 'off', autoCapitalize: 'none', spellCheck: false, enterKeyHint: 'go' } }}
        sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 44, typography: 'body1', fontSize: 18, '& input': { textOverflow: 'ellipsis' } }}
      />
      {text ? <IconButton id="h5-command-clear" {...named(t('Clear'))} onClick={() => { setText(''); setSelected(0); const input = document.getElementById('h5-command-input'); if (input) input.focus(); }} sx={{ color: 'text.secondary' }}><Icon name="close" size={22} /></IconButton> : null}
      {wide && !text ? <Box component="kbd" aria-hidden="true" sx={{ flex: '0 0 auto', px: 1, py: 0.25, borderRadius: 1, bgcolor: 'action.selected', typography: 'caption', color: 'text.secondary', fontFamily: 'inherit' }}>Esc</Box> : null}
    </Box>
  );
  return (
    <Box id="h5-command" className="h5-command" data-layout={wide ? 'wide' : 'phone'} data-empty={model.empty ? '' : undefined} onKeyDown={onKeyDown} sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
      {field}
      <Box ref={listRef} id="h5-command-list" role="listbox" aria-label={t('Search results')} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 'env(safe-area-inset-bottom)' }}>
        {model.empty ? <EmptyState model={model} active={active} onPick={run} onMenu={openMenu} touch={touch} /> : <Results model={model} active={active} onPick={run} onMenu={openMenu} touch={touch} />}
      </Box>
      <AppMenu anchorEl={menu ? menu.anchor : null} open={Boolean(menu && menuApp)} app={menuApp} onClose={() => setMenu(null)} onPick={pickMenu} />
      {wide ? (
        <Box className="h5-command-keys" sx={{ flex: '0 0 auto', px: 2, py: 1, borderTop: 1, borderColor: 'divider', typography: 'caption', color: 'text.secondary' }}>
          {t('↑ ↓ to move · Enter to open · Esc to close')}
        </Box>
      ) : null}
    </Box>
  );
}

// The title with the pieces the text matched in the primary colour.
function Title({ pieces }) {
  return (
    <>
      {pieces.map((piece, index) => (piece.hit ? <Box key={index} component="span" className="h5-command-hit" sx={{ color: 'primary.light' }}>{piece.text}</Box> : <Fragment key={index}>{piece.text}</Fragment>))}
    </>
  );
}

const ICON_BOX = { flex: '0 0 auto', width: 40, height: 40, borderRadius: 1, bgcolor: 'action.selected', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'text.primary' };
const ROW_SX = theme => ({
  width: '100%', minHeight: 56, px: 2, py: 1, gap: 2, justifyContent: 'flex-start', textAlign: 'left',
  userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', // a long press opens the app's menu, not a text selection
  [TOUCH]: { minHeight: 56 },
  '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
  '&[aria-selected="true"]': { bgcolor: theme.palette.action.selected, boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const DENSE_ROW_SX = theme => ({ ...ROW_SX(theme), minHeight: DENSE_SIZES.row, py: 0, gap: 1.5 });
const rowSx = touch => (touch ? ROW_SX : DENSE_ROW_SX);
const DENSE_ICON_BOX = { ...ICON_BOX, width: 24, height: 24 };
// The name and the line under it (touch), or both on one line (a pointer): the name keeps its width up to 70% of the line.
function RowText({ title, sub, off = false, touch, own = false }) {
  return (
    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', ...(touch ? { flexDirection: 'column', alignItems: 'flex-start' } : { alignItems: 'baseline', gap: 1.5 }) }}>
      <Typography component="span" variant="body1" noWrap className="h5-command-title" translate={own ? 'no' : undefined} sx={{ maxWidth: '100%', color: off ? 'text.secondary' : 'text.primary', ...(touch ? null : { typography: 'body2', flex: '0 1 auto', minWidth: 0, maxWidth: '70%' }) }}>{title}</Typography>
      {sub ? <Typography component="span" variant="body2" color="text.secondary" noWrap className="h5-command-sub" sx={{ maxWidth: '100%', ...(touch ? null : { typography: 'caption', flex: '1 1 0', minWidth: 0 }) }}>{sub}</Typography> : null}
    </Box>
  );
}
// `own`: the title is the person's (a session's or a task's name), never translated.
const OWN_KINDS = new Set(['session', 'task', 'link']);
const rowTip = (title, sub, own = false) => cutTitleProps(sub ? `${own ? keep(title) : title} \u2014 ${sub}` : own ? keep(title) : title);
const rowIcon = (icon, touch, color) => (
  <Box component="span" aria-hidden="true" sx={{ ...(touch ? ICON_BOX : DENSE_ICON_BOX), ...(color ? { color } : null) }}><Icon name={icon} size={touch ? 24 : DENSE_SIZES.icon} /></Box>
);

// The ⋯ button of an app's row or tile (a mouse and the keyboard; hidden in touch mode, where touch and hold opens the menu). It sits beside the row, not inside it.
function MoreButton({ item, onMenu, wrap, sx }) {
  return (
    <IconButton
      className="h5-command-more" size="small" {...named(`${item.title}: ${t('Actions')}`)} aria-haspopup="menu" tabIndex={-1} onClick={() => onMenu(item, wrap.current.querySelector('.h5-command-row, .h5-command-tile'))}
      sx={{ position: 'absolute', color: 'text.secondary', opacity: 0, '&:focus-visible': { opacity: 1 }, [TOUCH]: { display: 'none' }, ...sx }}
    >
      <Icon name="taskMore" size={18} />
    </IconButton>
  );
}
const SHOW_MORE = { '&:hover .h5-command-more, &:focus-within .h5-command-more': { opacity: 1 } };

// One result row. An app's row has a menu (the ⋯ button, touch and hold, a right click) and a Pinned mark; a session, task or setting row only opens.
function ResultRow({ item, at, active, onPick, onMenu, touch }) {
  const isApp = item.kind === 'app';
  const wrap = useRef(null);
  const press = usePressMenu(element => onMenu(item, element));
  const sub = item.off ? `${t('Off')} \u00b7 ${t('Enter turns it on')}` : item.subtitle;
  const body = (
    <ButtonBase
      key={item.key} component="div" id={ROW_ID(at)} role="option" aria-selected={at === active} className="h5-command-row" data-kind={item.kind} data-id={item.id || undefined} data-off={item.off ? 'true' : undefined}
      data-pinned={isApp && item.pinned ? 'true' : undefined} {...(isApp ? press.props : {})} {...(touch ? null : rowTip(item.title, sub, OWN_KINDS.has(item.kind)))}
      onClick={() => { if (isApp && press.clicked()) return; onPick(item); }} sx={rowSx(touch)} tabIndex={-1}
    >
      {rowIcon(item.icon, touch, item.off ? 'text.disabled' : 'text.primary')}
      <RowText title={<Title pieces={item.pieces} />} sub={sub} off={item.off} touch={touch} own={OWN_KINDS.has(item.kind)} />
      {item.off ? <Pill className="h5-command-off" label={t('Off')} sx={{ flex: '0 0 auto' }} /> : null}
      {isApp && item.pinned ? <Pill className="h5-command-pinned" label={t(PINNED_MARK)} tone="primary" sx={{ flex: '0 0 auto', height: 20, fontSize: 12 }} /> : null}
      {!touch && at === active ? <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', color: 'text.secondary' }}><Icon name="keyEnter" size={20} /></Box> : null}
      {isApp && !touch ? <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', width: 32 }} /> : null}
    </ButtonBase>
  );
  if (!isApp) return body;
  return (
    <Box ref={wrap} sx={{ position: 'relative', ...SHOW_MORE }}>
      {body}
      <MoreButton item={item} onMenu={onMenu} wrap={wrap} sx={{ right: 8, top: '50%', transform: 'translateY(-50%)' }} />
    </Box>
  );
}

const HEADING = { px: 2, pt: 2, pb: 0.5, display: 'block' };
const DENSE_HEADING = { ...HEADING, pt: 0.5, lineHeight: '20px' };
const headingSx = touch => (touch ? HEADING : DENSE_HEADING);

function Results({ model, active, onPick, onMenu, touch }) {
  if (!model.rows.length) return <Typography id="h5-command-none" variant="body2" color="text.secondary" sx={{ py: 4, px: 2, textAlign: 'center' }}>{t('No results')}</Typography>;
  let index = 0;
  return model.groups.map(group => (
    <Box key={group.id} role="group" aria-label={t(group.title)} className="h5-command-group" data-group={group.id}>
      <Typography variant="overline" component="div" color="text.secondary" sx={headingSx(touch)}>{t(group.title)}</Typography>
      {group.rows.map(item => {
        const at = index;
        index += 1;
        return <ResultRow key={item.key} item={item} at={at} active={active} onPick={onPick} onMenu={onMenu} touch={touch} />;
      })}
    </Box>
  ));
}

// One app of the empty state: a tile with its icon over its name (and the Pinned mark, the menu as in a result row). The All apps tile has no menu.
function Tile({ item, at, active, onPick, onMenu, group, touch }) {
  const isApp = item.kind === 'app';
  const wrap = useRef(null);
  const press = usePressMenu(element => onMenu(item, element));
  return (
    <Box ref={wrap} sx={{ position: 'relative', ...SHOW_MORE }}>
      <ButtonBase
        component="div" id={ROW_ID(at)} role="option" aria-selected={at === active} className="h5-command-tile" data-kind={item.kind} data-id={item.id} data-group={group}
        data-pinned={isApp && item.pinned ? 'true' : undefined} {...(isApp ? press.props : {})} onClick={() => { if (isApp && press.clicked()) return; onPick(item); }} tabIndex={-1}
        sx={theme => ({
          width: '100%', flexDirection: 'column', gap: 0.75, minHeight: 88, px: 0.5, py: 1, borderRadius: 1, justifyContent: 'flex-start', alignItems: 'center', textAlign: 'center',
          userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
          '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
          '&[aria-selected="true"]': { bgcolor: theme.palette.action.selected, boxShadow: `inset 0 0 0 2px ${theme.palette.primary.main}` },
          '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
        })}
      >
        <Box component="span" aria-hidden="true" sx={{ ...ICON_BOX, width: 48, height: 48 }}><Icon name={item.icon} size={26} /></Box>
        <Typography component="span" variant="caption" sx={{ maxWidth: '100%', overflowWrap: 'anywhere', lineHeight: 1.25, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.title}</Typography>
        {isApp && item.pinned ? <Pill className="h5-command-pinned" label={t(PINNED_MARK)} tone="primary" sx={{ height: 18, fontSize: 11, px: 0.75 }} /> : null}
      </ButtonBase>
      {isApp && !touch ? <MoreButton item={item} onMenu={onMenu} wrap={wrap} sx={{ right: 0, top: 0 }} /> : null}
    </Box>
  );
}

// A list row of the empty state that is not an app: a session to jump back to, or a suggestion.
function PlainRow({ item, at, active, onPick, touch }) {
  return (
    <ButtonBase
      component="div" id={ROW_ID(at)} role="option" aria-selected={at === active} className="h5-command-row" data-kind={item.kind} data-id={item.id || undefined} data-status={item.status || undefined}
      {...(touch ? null : rowTip(item.title, item.subtitle, OWN_KINDS.has(item.kind)))} onClick={() => onPick(item)} sx={rowSx(touch)} tabIndex={-1}
    >
      {rowIcon(item.icon, touch)}
      <RowText title={item.title} sub={item.subtitle} touch={touch} own={OWN_KINDS.has(item.kind)} />
      {!touch && at === active ? <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', color: 'text.secondary' }}><Icon name="keyEnter" size={20} /></Box> : null}
    </ButtonBase>
  );
}

// The empty field: the apps opened last (when there are any), every app that is on with the All apps tile and the link "All apps ›", the sessions that wait or run
// ("Jump back to") and the suggestions. Row numbers run in this order (command-index.mjs `emptyState`).
function EmptyState({ model, active, onPick, onMenu, touch }) {
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(84px, 1fr))', gap: 0.5, px: 1.5, pb: 1 };
  const recentCount = model.recent.length;
  const allAt = recentCount;
  const tileAt = allAt + model.all.length;
  const jumpAt = tileAt + 1;
  const ideasAt = jumpAt + model.jump.length;
  return (
    <>
      {recentCount ? (
        <Box role="group" aria-label={t('Recent apps')} className="h5-command-group" data-group="recent">
          <Typography variant="overline" component="div" color="text.secondary" sx={headingSx(touch)}>{t('Recent apps')}</Typography>
          <Box sx={grid}>{model.recent.map((item, at) => <Tile key={item.key} item={item} at={at} active={active} onPick={onPick} onMenu={onMenu} group="recent" touch={touch} />)}</Box>
        </Box>
      ) : null}
      <Box role="group" aria-label={t('All apps')} className="h5-command-group" data-group="all">
        <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', pr: 1 }}>
          <Typography variant="overline" component="div" color="text.secondary" sx={headingSx(touch)}>{t('All apps')}</Typography>
          <ButtonBase id="h5-command-all" className="h5-command-all-link" onClick={() => onPick(model.allTile)} sx={{ typography: 'caption', color: 'primary.light', px: 1, minHeight: touch ? 32 : DENSE_SIZES.button, borderRadius: 1, [TOUCH]: { minHeight: 44 } }}>{`${t('All apps')} \u203a`}</ButtonBase>
        </Box>
        <Box sx={grid}>
          {model.all.map((item, at) => <Tile key={item.key} item={item} at={allAt + at} active={active} onPick={onPick} onMenu={onMenu} group="all" touch={touch} />)}
          <Tile item={model.allTile} at={tileAt} active={active} onPick={onPick} onMenu={onMenu} group="all" touch={touch} />
        </Box>
        {!model.all.length ? <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>{t('No apps')}</Typography> : null}
      </Box>
      {model.jump.length ? (
        <Box role="group" aria-label={t('Jump back to')} className="h5-command-group" data-group="jump">
          <Typography variant="overline" component="div" color="text.secondary" sx={headingSx(touch)}>{t('Jump back to')}</Typography>
          {model.jump.map((item, at) => <PlainRow key={item.key} item={item} at={jumpAt + at} active={active} onPick={onPick} touch={touch} />)}
        </Box>
      ) : null}
      <Box role="group" aria-label={t('Suggestions')} className="h5-command-group" data-group="suggestions">
        <Typography variant="overline" component="div" color="text.secondary" sx={headingSx(touch)}>{t('Suggestions')}</Typography>
        {model.suggestions.map((item, at) => <PlainRow key={item.key} item={item} at={ideasAt + at} active={active} onPick={onPick} touch={touch} />)}
      </Box>
    </>
  );
}
