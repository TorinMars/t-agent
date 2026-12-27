// The steward of T-Attention ("The page" in docs/design/attention-steward.md): its tile at the top of the assignee column, and its pane on the desk (on a
// phone the sub-page of the layer): what it is and "Start the steward" while it is not set up, then the conversation with its session, drawn by the page's own
// chat view (chat/chat-mount.jsx) with a box of its own under it, and its settings. The requests are attention-steward-feed.mjs, the pure rules
// attention-steward-model.mjs.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { api, errorText, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { TileState } from './SessionIndicator.jsx';
import { SettingRow, SettingsPart, ChoiceRow, SwitchSettingRow, useRowSave } from './SettingRows.jsx';
import { SpeakBox } from './AttentionDeskThread.jsx';
import { modelMenu, modelName } from './chat/chat-format.mjs';
import { BRIEF_TIME, chatBaseOf, isTime, stewardLook } from './attention-steward-model.mjs';
import { stewardOf } from './attention-steward-feed.mjs';

export const useSteward = ui => {
  const store = stewardOf(ui);
  return [useSyncExternalStore(store.subscribe, store.get, store.get), store];
};

// What the page knows of its session now (map-session-links.mjs), drawn again when it changes.
function useFound(ui, session) {
  const [, redraw] = useState(0);
  const links = ui.mapSessions;
  useEffect(() => (links ? links.subscribe(() => redraw(count => count + 1)) : undefined), [links]);
  return links && session ? links.resolve(session) : null;
}

// Opens its session on the page, T-Attention closed.
function openSession(ui, sources, session) {
  const at = chatBaseOf(session, sources);
  if (!at || !ui.actions.openRow) return false;
  ui.actions.closeAttention();
  ui.actions.openRow(`${at.sourceKey}|${session.task}`, { kind: 'terminal', id: session.terminal });
  return true;
}

function StewardMenu({ ui, sources, anchor, at, onClose, onSettings }) {
  const [state] = useSteward(ui);
  const session = state.steward && state.steward.session;
  return (
    <Menu
      id="h5-steward-menu" anchorEl={anchor} open={Boolean(anchor || at)} onClose={onClose}
      {...(at ? { anchorReference: 'anchorPosition', anchorPosition: at } : {})}
    >
      <MenuItem data-action="open" disabled={!chatBaseOf(session, sources)} onClick={() => { onClose(); openSession(ui, sources, session); }}>{t('Open session')}</MenuItem>
      <MenuItem data-action="settings" disabled={!(state.steward && state.steward.set_up)} onClick={() => { onClose(); onSettings(); }}>{t('Settings')}</MenuItem>
    </Menu>
  );
}

// The first tile of the column. `page`: the page's state; `picked`: its pane is shown; `onPick(view)` shows it ('chat' or 'settings').
export function StewardTile({ ui, page, open, picked, onPick }) {
  const theme = useTheme();
  const sizes = theme.assignees;
  const [state, store] = useSteward(ui);
  const rev = (page.attention && page.attention.stewardRev) || 0;
  useEffect(() => { if (open) void store.load(); }, [open, rev, store]);
  const [menu, setMenu] = useState(null); // { left, top }
  const steward = state.steward;
  const look = stewardLook(steward, useFound(ui, steward && steward.session));
  const tile = page.input !== 'pointer' ? sizes.touchTile : sizes.tile;
  // Always there; an engine without the route says so in its pane.
  return (
    <>
      <ButtonBase
        id="h5-steward" className="h5-steward" data-look={look.look || undefined} data-state={state.supported ? look.word : 'unsupported'} aria-current={picked ? 'true' : undefined} {...named(t('Steward'))}
        onClick={() => onPick('chat')} onContextMenu={event => { event.preventDefault(); setMenu({ left: event.clientX, top: event.clientY }); }}
        sx={{ flex: '0 0 auto', width: sizes.column, height: sizes.target, ...(picked ? { bgcolor: 'action.selected' } : null), '&:focus-visible': { bgcolor: 'action.focus' }, '@media (hover: hover)': { '&:hover': { bgcolor: picked ? 'action.selected' : 'action.hover' } } }}
      >
        <Box component="span" className="h5-steward-tile" sx={{ position: 'relative', width: tile, height: tile, borderRadius: sizes.radius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.hover', opacity: look.dim || !state.supported ? 0.4 : 1 }}>
          <Icon name="robot" size={sizes.glyph} />
          <TileState look={look.look === 'off' ? null : look.look} />
        </Box>
      </ButtonBase>
      <Box aria-hidden="true" className="h5-steward-divider" sx={{ flex: '0 0 auto', width: tile, my: `${sizes.stewardGap / 2}px`, borderTop: 1, borderColor: 'divider' }} />
      <StewardMenu ui={ui} sources={page.sources} at={menu} onClose={() => setMenu(null)} onSettings={() => onPick('settings')} />
    </>
  );
}

// ---- The pane ----
export function StewardMore({ ui, sources }) {
  const [anchor, setAnchor] = useState(null);
  const [, store] = useSteward(ui);
  return (
    <>
      <IconButton id="h5-steward-more" {...named(t('More'))} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)} sx={{ flex: '0 0 auto' }}><Icon name="taskMore" size={20} /></IconButton>
      <StewardMenu ui={ui} sources={sources} anchor={anchor} onClose={() => setAnchor(null)} onSettings={() => store.show('settings')} />
    </>
  );
}

export function StewardWord({ ui }) {
  const [state] = useSteward(ui);
  const look = stewardLook(state.steward, useFound(ui, state.steward && state.steward.session));
  return <Box component="span" className="h5-steward-state" sx={{ typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>{t(look.word)}</Box>;
}

function TimeField({ id, value, onCommit, disabled }) {
  const [typed, setTyped] = useState(null);
  const shown = typed === null ? value : typed;
  const commit = () => {
    if (typed === null) return;
    if (isTime(typed) && typed !== value) onCommit(typed);
    setTyped(null);
  };
  return (
    <TextField
      id={id} type="time" size="small" value={shown} disabled={disabled} onChange={event => setTyped(event.target.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} slotProps={{ htmlInput: { 'aria-label': t('Daily brief at') } }}
      sx={{ width: 140 }}
    />
  );
}

// Its session is gone: that, and the button that makes a new one with the choices as they are.
function Gone({ ui, steward }) {
  const store = stewardOf(ui);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async () => {
    setBusy(true);
    setError('');
    try { await store.setup({ time: (steward.brief || {}).time || BRIEF_TIME, briefOn: (steward.brief || {}).enabled !== false, tidy: steward.tidy !== false }); }
    catch (failed) { setError(errorText(failed)); }
    finally { setBusy(false); }
  };
  return (
    <Box id="h5-steward-gone" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1.5, fontSize: 13 }}>
      <Box role="status" sx={{ color: 'warning.light' }}>{t('The steward\u2019s session is gone.')}</Box>
      {error ? <Box id="h5-steward-error" role="alert" sx={{ color: 'error.light' }}>{error}</Box> : null}
      <Button id="h5-steward-again" variant="contained" size="small" disabled={busy} onClick={() => void start()} sx={{ minHeight: 32, [TOUCH]: { minHeight: 44 } }}>{t('Start it again')}</Button>
    </Box>
  );
}

// Not set up: what it does, the two choices and the button.
function SetUp({ ui, steward }) {
  const store = stewardOf(ui);
  const brief = steward.brief || {};
  const [time, setTime] = useState(brief.time || BRIEF_TIME);
  const [briefOn, setBriefOn] = useState(brief.enabled !== false);
  const [tidy, setTidy] = useState(steward.tidy !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async () => {
    setBusy(true);
    setError('');
    try { await store.setup({ time, briefOn, tidy }); }
    catch (failed) { setError(errorText(failed)); }
    finally { setBusy(false); }
  };
  return (
    <Box id="h5-steward-setup" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, fontSize: 13, lineHeight: 1.5 }}>
      <Box component="ul" sx={{ m: 0, pl: 2.25 }}>
        <li>{t('Chat: say in plain words what you need. It files tasks, hands them out, sets reminders and answers from the tasks’ records.')}</li>
        <li>{t('Manage: give a line to “Auto” and it decides whose it is and whether it continues an open task.')}</li>
        <li>{t('Report: a daily brief, and asks and reports put into the fixed format.')}</li>
      </Box>
      <Box sx={{ color: 'text.secondary' }}>{t('It is a Claude session and uses your Claude plan each time it runs.')}</Box>
      <SettingsPart name="steward-setup" title="Choices">
        <SettingRow
          className="h5-steward-brief" title={t('Daily brief at')}
          control={(
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <TimeField id="h5-steward-setup-time" value={time} disabled={!briefOn || busy} onCommit={setTime} />
              <Switch id="h5-steward-setup-brief" checked={briefOn} disabled={busy} onChange={event => setBriefOn(event.target.checked)} slotProps={{ input: { 'aria-label': t('Daily brief') } }} />
            </Box>
          )}
        />
        <SwitchSettingRow inputId="h5-steward-setup-tidy" title={t('Rewrite asks and reports into the fixed format')} checked={tidy} disabled={busy} save={setTidy} />
      </SettingsPart>
      {error ? <Box id="h5-steward-error" role="alert" sx={{ color: 'error.light' }}>{error}</Box> : null}
      <Box>
        <Button id="h5-steward-start" variant="contained" size="small" disabled={busy} onClick={() => void start()} sx={{ minHeight: 32, [TOUCH]: { minHeight: 44 } }}>{t('Start the steward')}</Button>
      </Box>
    </Box>
  );
}

// The settings, each saved when it is chosen.
function Settings({ ui, steward, at }) {
  const [state, store] = useSteward(ui);
  const brief = steward.brief || {};
  const time = brief.time || BRIEF_TIME;
  const timeRow = useRowSave();
  // The models a chat session offers, as its own chat says them; read once when the conversation has not said them yet.
  useEffect(() => {
    if (!state.info && at) void api('GET', at.base).then(snapshot => store.noteInfo(snapshot && snapshot.info), () => {});
  }, [state.info, at && at.base]); // eslint-disable-line react-hooks/exhaustive-deps
  const { main, more } = modelMenu(state.info);
  const models = [...main, ...more].filter(entry => entry.id !== 'default').map(entry => [entry.id, modelName(entry)]);
  if (steward.model && !models.some(([id]) => id === steward.model)) models.push([steward.model, steward.model]);
  return (
    <Box id="h5-steward-settings" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <SettingsPart name="steward" title="Settings">
        <SwitchSettingRow inputId="h5-steward-brief-on" title={t('Daily brief')} checked={brief.enabled !== false} save={on => store.patch({ brief: { enabled: on, time } })} />
        <SettingRow
          ref={timeRow.ref} title={t('Daily brief at')} error={timeRow.error} errorId="h5-steward-time-error" disabled={brief.enabled === false}
          control={<TimeField id="h5-steward-time" value={time} disabled={brief.enabled === false || timeRow.busy} onCommit={next => void timeRow.run(() => store.patch({ brief: { enabled: brief.enabled !== false, time: next } }))} />}
        />
        <SwitchSettingRow inputId="h5-steward-tidy" title={t('Rewrite asks and reports into the fixed format')} checked={steward.tidy !== false} save={on => store.patch({ tidy: on })} />
        <ChoiceRow id="h5-steward-model" title={t('Model')} value={steward.model || ''} options={[['', 'Default'], ...models]} save={value => store.patch({ model: value || null })} />
        <SwitchSettingRow inputId="h5-steward-stop" title={t('Stop waking it')} desc={t('No wake-ups and no daily brief. The chat still works.')} checked={steward.enabled === false} save={on => store.patch({ enabled: !on })} />
      </SettingsPart>
      <Box>
        <Button id="h5-steward-back" size="small" onClick={() => store.show('chat')} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Back to the conversation')}</Button>
      </Box>
    </Box>
  );
}

// The conversation: the page's own chat view of the session, and a box under it that sends with the view's controller.
function Conversation({ ui, sources, session, at, touch, speakRef }) {
  const [, store] = useSteward(ui);
  const host = useRef(null);
  const view = useRef(null);
  const own = useRef(null);
  const field = speakRef || own;
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef({});
  latest.current = { sources, session };
  useEffect(() => {
    let dead = false;
    let made = null;
    const open = () => openSession(ui, latest.current.sources, latest.current.session);
    // The view's own words about the session page go to the session itself from here.
    const inner = Object.create(ui);
    inner.actions = Object.create(ui.actions);
    inner.actions.chatSettings = change => { if (made) void made.settings(change); };
    inner.actions.chatContinue = () => field.current && field.current.focus();
    inner.actions.openDesign = open;
    // A turn of the event loop later: the view draws into a root of its own, which React does not allow from inside this one's commit.
    const timer = setTimeout(() => {
      void ui.loadChat().then(module => {
        if (dead || !host.current) return;
        made = module.createChatView(host.current, {
          ui: inner,
          base: at.base,
          embedded: true,
          notify: message => ui.notify(message, 'error'),
          onStatus: next => { if (dead) return; setStatus(next); store.noteInfo(next.info); },
          openFile: open,
          fileSource: () => Promise.resolve({ error: 'Open the session to see this file' }),
          openChange: open,
          openLink: (event, url) => ui.actions.openChatLink && ui.actions.openChatLink(event, url),
          edit: text => { store.drafts.set(at.base, text); setStatus(current => ({ ...current, edited: (current && current.edited ? current.edited : 0) + 1 })); },
          onGone: () => { if (!dead) void store.load(); },
          onSwitched: () => { if (!dead) void store.load(); },
        });
        view.current = made;
      }, () => { if (!dead) setFailed(true); });
    }, 0);
    return () => {
      dead = true;
      clearTimeout(timer);
      view.current = null;
      if (made) setTimeout(() => made.destroy(), 0);
    };
  }, [at.base]); // eslint-disable-line react-hooks/exhaustive-deps
  const theme = useTheme();
  const running = Boolean(status && status.running);
  const send = async text => {
    if (!view.current) return false;
    try { await view.current.send({ text }); return true; }
    catch (error) { ui.notify(t(error.message), 'error'); return false; }
  };
  return (
    <Box className="h5-steward-conversation" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {failed ? <Box role="alert" sx={{ p: 2, color: 'error.light', fontSize: 13 }}>{t('This part of the page could not be loaded. Check the connection and reload the page.')}</Box> : null}
      <Box ref={host} id="h5-steward-chat" sx={{ flex: '1 1 0', minHeight: 0 }} />
      <Box sx={{ flex: '0 0 auto', width: '100%', maxWidth: theme.chat.column, mx: 'auto', px: { xs: 1.5, sm: 2 }, boxSizing: 'border-box' }}>
        <SpeakBox
          key={`${at.base}:${status && status.edited ? status.edited : 0}`} feed={store} draftKey={at.base} inputId="h5-steward-input" maxLength={200000} inputRef={field} touch={touch}
          placeholder={running ? t('Add to the queue') : t('Message the steward')} onSend={send}
          before={running ? (
            <IconButton id="h5-steward-interrupt" {...named(t('Stop'))} onClick={() => view.current && view.current.interrupt()} sx={{ flex: '0 0 auto', width: 32, height: 32 }}><Icon name="stopSquare" size={12} /></IconButton>
          ) : null}
        />
      </Box>
    </Box>
  );
}

// The pane's body. `head`: draw the header line here (a computer); a phone has it in the bar of its sub-page. `speakRef`: the field the key R focuses.
export function StewardPane({ ui, page, head = true, speakRef = null }) {
  const theme = useTheme();
  const [state, store] = useSteward(ui);
  const { steward } = state;
  const session = steward && steward.session;
  const at = chatBaseOf(session, page.sources);
  const touch = page.input !== 'pointer';
  const gone = Boolean(steward && steward.set_up && steward.state === 'missing');
  const setUp = Boolean(steward && steward.set_up && !gone);
  const settings = setUp && state.view === 'settings';
  const scroll = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: head ? `${theme.desk.gutter}px` : 1.5, py: 1.5 };
  let body = null;
  if (!state.supported) body = <Box sx={{ ...scroll, color: 'error.light', fontSize: 13 }}>{t('This engine needs an update for the steward')}</Box>;
  else if (state.error && !setUp) {
    body = (
      <Box id="h5-steward-offline" sx={{ ...scroll, fontSize: 13, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
        <Box role="alert">{state.error}</Box>
        <Button id="h5-steward-retry" size="small" variant="contained" onClick={() => void store.load()} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Try again')}</Button>
      </Box>
    );
  } else if (!steward) body = <LinearProgress aria-label={t('Loading…')} sx={{ flex: '0 0 auto' }} />;
  else if (!setUp) body = <Box sx={scroll}><Box sx={{ maxWidth: theme.desk.reading }}>{gone ? <Gone ui={ui} steward={steward} /> : <SetUp ui={ui} steward={steward} />}</Box></Box>;
  else if (settings) body = <Box sx={scroll}><Box sx={{ maxWidth: theme.desk.reading }}><Settings ui={ui} steward={steward} at={at} /></Box></Box>;
  else if (!at) body = <Box id="h5-steward-unreachable" sx={{ ...scroll, fontSize: 13, color: 'text.secondary' }}>{t('This page cannot reach the engine the steward runs on.')}</Box>;
  else body = <Conversation key={at.base} ui={ui} sources={page.sources} session={session} at={at} touch={touch} speakRef={speakRef} />;
  return (
    <Box id="h5-steward-pane" data-view={settings ? 'settings' : setUp ? 'chat' : 'setup'} sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {head ? (
        <Box component="header" id="h5-steward-head" sx={{ flex: '0 0 auto', borderBottom: 1, borderColor: 'divider' }}>
          {/* Over the conversation it stands in the chat's centred column, else at the desk's gutter as a task's header does. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: theme.desk.capture, boxSizing: 'border-box', ...(setUp && !settings ? { maxWidth: theme.chat.column, mx: 'auto', px: 2 } : { px: `${theme.desk.gutter}px` }) }}>
            <Typography component="h3" sx={{ m: 0, fontSize: theme.desk.title, fontWeight: 500 }}>{t('Steward')}</Typography>
            <Box sx={{ flex: '1 1 auto', minWidth: 0 }}><StewardWord ui={ui} /></Box>
            <StewardMore ui={ui} sources={page.sources} />
          </Box>
        </Box>
      ) : null}
      {state.error && setUp ? <Box role="alert" sx={{ px: 2, py: 0.5, typography: 'caption', color: 'warning.light', display: 'flex', alignItems: 'center', gap: 1 }}><span>{state.error}</span><Button size="small" onClick={() => void store.load()}>{t('Try again')}</Button></Box> : null}
      {body}
    </Box>
  );
}
