import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, named, t, useShared } from './common.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { MotionFade, MotionSlide, TOUCH } from './theme.mjs';
import { useStoreKeys } from './use-store.mjs';
import { APPS_RECENT_KEY, cleanRecent, noteAppOpened } from './apps-recent.mjs';
import { APP_CLOSERS, APP_DOORS, actionOf, appRows, emptyState, moveRow, searchCommands, sessionEntries } from './command-index.mjs';

// The search and command bar ("The search and command bar" and "Built in step 4" in docs/design/apps-and-navigation.md): one field that finds apps, sessions, tasks and
// settings by their names and titles (command-index.mjs), and, while the field is empty, the Recent apps and the grid of the apps that are on. Opened by the search icon
// of the header, Ctrl or Cmd+K and the pull down of a phone (CommandGestures.jsx); `state.commandBar` is `{ seq }` while it is open. It is a MUI Dialog (so the back button,
// Escape and the focus trap are the page's): on a phone a full-screen page that slides in from the top (the top sheet look), on a computer a 640px dialog under the top edge.
// What a row does: an app opens through its door (`ui.actions.openMindmaps`, `openLearn`, `openPrototypes`, `openMail`; an app with no page of its own, Settings), and an app
// that is off is turned on first (PUT /api/apps/<id>, the same call as Manage apps); a session or a task opens through `ui.actions.openRow`; a setting through
// `ui.actions.openSettings(id)`. Arrow keys move the selection, Enter opens it. Typing never animates (a search changes the list at once).

const BAR_KEYS = ['commandBar', 'wide', 'input'];
const LIVE_KEYS = ['taskList', 'recent', 'wide', 'input'];
const WIDE_WIDTH = 640; // px: the dialog on a computer
const ROW_ID = index => `h5-cmd-row-${index}`;

export function CommandBar({ state, ui }) {
  const open = Boolean(state.commandBar);
  // The body is drawn again from scratch at each opening (the text, the selection) and stays as it was while the bar fades out.
  const seq = useRef(0);
  const restore = useRef(true); // the focus goes back to where it was on Escape, not after a result was chosen (that result takes the focus)
  if (state.commandBar && seq.current !== state.commandBar.seq) { seq.current = state.commandBar.seq; restore.current = true; }
  const wide = Boolean(state.wide);
  const close = () => ui.actions.closeCommandBar();
  return (
    <Dialog
      id="h5-command-bar" open={open} onClose={close} fullScreen={!wide} maxWidth={false} disableRestoreFocus={!restore.current}
      slots={{ transition: wide ? MotionFade : MotionSlide }}
      slotProps={{ transition: wide ? {} : { direction: 'down' }, paper: { className: 'h5-command-paper', 'aria-label': t('Search'), sx: wide ? WIDE_PAPER : PHONE_PAPER } }}
      sx={wide ? { '& .MuiDialog-container': { alignItems: 'flex-start' } } : undefined}
    >
      <Body key={seq.current} ui={ui} wide={wide} touch={state.input !== 'pointer'} close={close} chosen={() => { restore.current = false; }} />
    </Dialog>
  );
}

const WIDE_PAPER = { width: WIDE_WIDTH, maxWidth: 'calc(100% - 32px)', maxHeight: 'min(560px, 76vh)', m: 0, mt: '12vh', backgroundImage: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden' };
const PHONE_PAPER = { backgroundImage: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden' };

// What an app's row does after the bar has closed: its door, or its settings.
function openApp(ui, action) {
  const state = ui.get();
  if (state.settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  if (action.opens === 'page' && ui.actions[APP_DOORS[action.id]]) ui.actions[APP_DOORS[action.id]]();
  else if (action.settingsId) ui.actions.openSettings(action.settingsId);
  noteAppOpened(action.id);
}
// A session or a task is on the Sessions page: the page that is open goes away first (the open app, Settings, T-Attention, the columns view).
function showSessions(ui) {
  const state = ui.get();
  if (state.settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  if (state.app && ui.actions[APP_CLOSERS[state.app.id]]) ui.actions[APP_CLOSERS[state.app.id]]();
  if (state.columns && state.columns.shown && ui.actions.showView) ui.actions.showView('sessions');
}
function perform(ui, action) {
  if (action.type === 'app') openApp(ui, action);
  else if (action.type === 'session' || action.type === 'task') { showSessions(ui); ui.actions.openRow(action.ref, action.row); }
  else if (action.type === 'setting') ui.actions.openSettings(action.section);
}

function Body({ ui, wide, touch, close, chosen }) {
  const live = useStoreKeys(ui, LIVE_KEYS);
  const [text, setText] = useState('');
  const [selected, setSelected] = useState(0);
  const [data, setData] = useState(null); // GET /api/apps; null until read, and when an older engine does not have it (every app is then on, as by default)
  const [busy, setBusy] = useState(false);
  const recentText = useShared(APPS_RECENT_KEY);
  const recent = useMemo(() => cleanRecent(recentText), [recentText]);
  const listRef = useRef(null);
  // The field has the focus once the bar is up, also over a page that moves the focus to its own title when its own transition ends (Settings): checked again after the slide.
  useEffect(() => {
    const focusField = () => {
      const input = document.getElementById('h5-command-input');
      const paper = document.getElementById('h5-command');
      if (input && document.activeElement !== input && !(paper && paper.contains(document.activeElement))) input.focus({ preventScroll: true });
    };
    const timers = [setTimeout(focusField, 60), setTimeout(focusField, 400)];
    return () => timers.forEach(clearTimeout);
  }, []);
  useEffect(() => {
    let alive = true;
    api('GET', '/api/apps').then(answer => { if (alive) setData(answer); }, () => {});
    return () => { alive = false; };
  }, []);
  const apps = useMemo(() => appRows(data), [data]);
  const tasks = live.taskList && Array.isArray(live.taskList.tasks) ? live.taskList.tasks : [];
  const sessions = useMemo(() => sessionEntries({ recent: live.recent, tasks }), [live.recent, live.taskList]); // eslint-disable-line react-hooks/exhaustive-deps
  const query = text.trim();
  const model = useMemo(() => (query
    ? { empty: false, ...searchCommands(query, { apps, sessions, tasks, recent, t }) }
    : { empty: true, ...emptyState({ apps, recent, t }) }), [query, apps, sessions, tasks, recent]);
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
        await api('PUT', `/api/apps/${encodeURIComponent(action.id)}`, { on: true });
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
  const onKeyDown = event => {
    if (event.nativeEvent && event.nativeEvent.isComposing) return;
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
        sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body1', fontSize: 18, '& input': { textOverflow: 'ellipsis' } }}
      />
      {text ? <IconButton id="h5-command-clear" {...named(t('Clear'))} onClick={() => { setText(''); setSelected(0); const input = document.getElementById('h5-command-input'); if (input) input.focus(); }} sx={{ color: 'text.secondary' }}><Icon name="close" size={22} /></IconButton> : null}
      {wide && !text ? <Box component="kbd" aria-hidden="true" sx={{ flex: '0 0 auto', px: 1, py: 0.25, borderRadius: 1, bgcolor: 'action.selected', typography: 'caption', color: 'text.secondary', fontFamily: 'inherit' }}>Esc</Box> : null}
    </Box>
  );
  return (
    <Box id="h5-command" className="h5-command" data-layout={wide ? 'wide' : 'phone'} data-empty={model.empty ? '' : undefined} onKeyDown={onKeyDown} sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
      {field}
      <Box ref={listRef} id="h5-command-list" role="listbox" aria-label={t('Search results')} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 'env(safe-area-inset-bottom)' }}>
        {model.empty ? <EmptyState model={model} active={active} onPick={run} /> : <Results model={model} active={active} onPick={run} touch={touch} />}
      </Box>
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
  [TOUCH]: { minHeight: 56 },
  '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
  '&[aria-selected="true"]': { bgcolor: theme.palette.action.selected, boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});

function Results({ model, active, onPick, touch }) {
  if (!model.rows.length) return <Typography id="h5-command-none" variant="body2" color="text.secondary" sx={{ py: 4, px: 2, textAlign: 'center' }}>{t('No results')}</Typography>;
  let index = 0;
  return model.groups.map(group => (
    <Box key={group.id} role="group" aria-label={t(group.title)} className="h5-command-group" data-group={group.id}>
      <Typography variant="overline" component="div" color="text.secondary" sx={{ px: 2, pt: 2, pb: 0.5, display: 'block' }}>{t(group.title)}</Typography>
      {group.rows.map(item => {
        const at = index;
        index += 1;
        return (
          <ButtonBase
            key={item.key} component="div" id={ROW_ID(at)} role="option" aria-selected={at === active} className="h5-command-row" data-kind={item.kind} data-id={item.id || undefined} data-off={item.off ? 'true' : undefined}
            onClick={() => onPick(item)} sx={ROW_SX} tabIndex={-1}
          >
            <Box component="span" aria-hidden="true" sx={{ ...ICON_BOX, color: item.off ? 'text.disabled' : 'text.primary' }}><Icon name={item.icon} size={24} /></Box>
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
              <Typography component="span" variant="body1" noWrap sx={{ maxWidth: '100%', color: item.off ? 'text.secondary' : 'text.primary' }}><Title pieces={item.pieces} /></Typography>
              <Typography component="span" variant="body2" color="text.secondary" noWrap className="h5-command-sub" sx={{ maxWidth: '100%' }}>
                {item.off ? `${t('Off')} · ${t('Enter turns it on')}` : item.subtitle}
              </Typography>
            </Box>
            {item.off ? <Pill className="h5-command-off" label={t('Off')} sx={{ flex: '0 0 auto' }} /> : null}
            {!touch && at === active ? <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', color: 'text.secondary' }}><Icon name="keyEnter" size={20} /></Box> : null}
          </ButtonBase>
        );
      })}
    </Box>
  ));
}

// One app of the empty state: a tile with its icon over its name.
function Tile({ item, at, active, onPick, group }) {
  return (
    <ButtonBase
      component="div" id={ROW_ID(at)} role="option" aria-selected={at === active} className="h5-command-tile" data-kind="app" data-id={item.id} data-group={group} onClick={() => onPick(item)} tabIndex={-1}
      sx={theme => ({
        flexDirection: 'column', gap: 0.75, minHeight: 88, px: 0.5, py: 1, borderRadius: 1, justifyContent: 'flex-start', alignItems: 'center', textAlign: 'center',
        '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } },
        '&[aria-selected="true"]': { bgcolor: theme.palette.action.selected, boxShadow: `inset 0 0 0 2px ${theme.palette.primary.main}` },
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
      })}
    >
      <Box component="span" aria-hidden="true" sx={{ ...ICON_BOX, width: 48, height: 48 }}><Icon name={item.icon} size={26} /></Box>
      <Typography component="span" variant="caption" sx={{ maxWidth: '100%', overflowWrap: 'anywhere', lineHeight: 1.25, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.title}</Typography>
    </ButtonBase>
  );
}

// The empty field: the apps opened last (when there are any), then every app that is on. The full All apps page, with pin and unpin, is a later step.
function EmptyState({ model, active, onPick }) {
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(84px, 1fr))', gap: 0.5, px: 1.5, pb: 1 };
  return (
    <>
      {model.recent.length ? (
        <Box role="group" aria-label={t('Recent apps')} className="h5-command-group" data-group="recent">
          <Typography variant="overline" component="div" color="text.secondary" sx={{ px: 2, pt: 2, pb: 0.5, display: 'block' }}>{t('Recent apps')}</Typography>
          <Box sx={grid}>{model.recent.map((item, at) => <Tile key={item.key} item={item} at={at} active={active} onPick={onPick} group="recent" />)}</Box>
        </Box>
      ) : null}
      <Box role="group" aria-label={t('All apps')} className="h5-command-group" data-group="all">
        <Typography variant="overline" component="div" color="text.secondary" sx={{ px: 2, pt: 2, pb: 0.5, display: 'block' }}>{t('All apps')}</Typography>
        <Box sx={grid}>{model.all.map((item, at) => <Tile key={item.key} item={item} at={model.recent.length + at} active={active} onPick={onPick} group="all" />)}</Box>
        {!model.all.length ? <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>{t('No apps')}</Typography> : null}
      </Box>
    </>
  );
}
