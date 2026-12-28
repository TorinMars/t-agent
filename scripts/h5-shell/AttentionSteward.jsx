// The steward of T-Attention ("The page" in docs/design/attention-steward.md): its tile at the top of the assignee column, and its pane on the desk (on a
// phone the sub-page of the layer): what it is and "Start the steward" while it is not set up, then the conversation with its session, drawn by the page's own
// chat view (chat/chat-mount.jsx) with a box of its own under it, and its settings. The requests are attention-steward-feed.mjs, the pure rules
// attention-steward-model.mjs. Speaking with it (hold the tile or the microphone, the voice conversation) is steward-voice.mjs.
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
import { Reveal, api, errorText, named, t, tfill, useShared } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { TileState } from './SessionIndicator.jsx';
import { SettingRow, SettingsPart, ChoiceRow, SwitchSettingRow, useRowSave } from './SettingRows.jsx';
import { SpeakBox } from './AttentionDeskThread.jsx';
import { modelMenu, modelName } from './chat/chat-format.mjs';
import { APPROVAL_LEVELS, APPROVAL_WORDS, BLOCKED_WORDS, BRIEF_TIME, FULL, PERMISSIONS, canAsk, chatBaseOf, isTime, personWords, stewardLook } from './attention-steward-model.mjs';
import { stewardOf } from './attention-steward-feed.mjs';
import { SOURCE_KEY, VOICE_KEY, stewardVoiceOf } from './steward-voice.mjs';
import { PROVIDER_NAMES, REASON_WORDS, chosenVoice, cloudVoice, voicesOf } from './cloud-voice.mjs';
import { writeShared } from './shared-store.mjs';
import { useHoldToSpeak } from './hold-to-speak.jsx';
import { LANG_ZH, canReadAtAll, nativeVoice } from './speech-out.mjs';

export const useSteward = ui => {
  const store = stewardOf(ui);
  return [useSyncExternalStore(store.subscribe, store.get, store.get), store];
};

export const useStewardVoice = ui => {
  const voice = stewardVoiceOf(ui);
  return [useSyncExternalStore(voice.subscribe, voice.get, voice.get), voice];
};

// What the page knows of the server's cloud voice: its status (asked when a part that needs it opens) and the message of a refusal.
function useCloudVoice(load = false) {
  const cloud = cloudVoice();
  const status = useSyncExternalStore(cloud.subscribe, cloud.status, cloud.status);
  const failure = useSyncExternalStore(cloud.subscribe, cloud.failure, cloud.failure);
  const source = useShared(SOURCE_KEY) === 'device' ? 'device' : 'cloud';
  useEffect(() => { if (load && source === 'cloud') void cloud.load(); }, [load, source, cloud]);
  return { cloud, status, failure, source };
}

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
  const look = stewardLook(steward, useFound(ui, steward && steward.session), state.asking);
  const tile = page.input !== 'pointer' ? sizes.touchTile : sizes.tile;
  const voice = stewardVoiceOf(ui);
  const hold = useHoldToSpeak({
    ui, open, id: 'h5-steward-voice', name: 'h5-steward',
    // Without a steward that can be woken nothing is recorded: its pane says what is missing.
    ready: () => {
      const current = store.get().steward;
      if (canAsk(current)) return true;
      onPick('chat');
      if (current && current.set_up && !current.enabled) ui.notify(t('The steward is not woken now. Turn it on in its settings.'), 'warning');
      return false;
    },
    onStart: () => voice.speaking(),
    onText: (target, text) => { onPick('chat'); void voice.send(text); },
    onClick: () => onPick('chat'),
  });
  const label = t(`Steward: ${look.word}. Click to open, hold to speak`);
  // Always there; an engine without the route says so in its pane.
  return (
    <>
      <ButtonBase
        id="h5-steward" className="h5-steward" data-look={look.look || undefined} data-state={state.supported ? look.word : 'unsupported'} aria-current={picked ? 'true' : undefined} {...named(label)}
        {...hold.props({ id: 'steward', name: t('Steward') })} draggable={false}
        // A right click opens the menu; a held finger is speaking (the settings are in the pane's More there).
        onContextMenu={event => { event.preventDefault(); if (event.nativeEvent.pointerType !== 'touch') setMenu({ left: event.clientX, top: event.clientY }); }}
        sx={{ flex: '0 0 auto', width: sizes.column, height: sizes.target, touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', ...(picked ? { bgcolor: 'action.selected' } : null), '&:focus-visible': { bgcolor: 'action.focus' }, '@media (hover: hover)': { '&:hover': { bgcolor: picked ? 'action.selected' : 'action.hover' } } }}
      >
        <Box component="span" className="h5-steward-tile" sx={{ position: 'relative', width: tile, height: tile, borderRadius: sizes.radius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.hover', opacity: look.dim || !state.supported ? 0.4 : 1 }}>
          <Icon name="robot" size={sizes.glyph} />
          <TileState look={look.look === 'off' ? null : look.look} />
        </Box>
      </ButtonBase>
      <Box aria-hidden="true" className="h5-steward-divider" sx={{ flex: '0 0 auto', width: tile, my: `${sizes.stewardGap / 2}px`, borderTop: 1, borderColor: 'divider' }} />
      <StewardMenu ui={ui} sources={page.sources} at={menu} onClose={() => setMenu(null)} onSettings={() => onPick('settings')} />
      {hold.overlay}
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

// "Voice conversation", in the pane's header (a computer) and in the bar of the phone's sub-page.
export function StewardTalk({ ui, sources }) {
  const theme = useTheme();
  const [state] = useSteward(ui);
  const [{ talk }, voice] = useStewardVoice(ui);
  const { steward } = state;
  useCloudVoice(true);
  if (!steward || !steward.set_up || steward.state === 'missing' || state.view === 'settings' || !chatBaseOf(steward.session, sources)) return null;
  const able = voice.canRead();
  const label = t('Voice conversation');
  return (
    <Box component="span" title={able ? undefined : t('This device cannot read aloud')} sx={{ flex: '0 0 auto', display: 'inline-flex' }}>
      <IconButton
        id="h5-steward-talk" {...named(label)} {...(able ? {} : { title: t('This device cannot read aloud') })} disabled={!able} aria-pressed={Boolean(talk)}
        onClick={() => { if (talk) voice.endTalk(); else voice.startTalk(); }} sx={talk ? { color: 'primary.light' } : undefined}
      >
        <Icon name="headphones" size={theme.stewardVoice.icon} />
      </IconButton>
    </Box>
  );
}

export function StewardWord({ ui }) {
  const [state] = useSteward(ui);
  const look = stewardLook(state.steward, useFound(ui, state.steward && state.steward.session), state.asking);
  return <Box component="span" className="h5-steward-state" sx={{ typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>{t(look.word)}</Box>;
}

// The person chose a permission mode; full permission is asked about once. -> false when nothing was changed. Throws the server's refusal.
async function chooseMode(ui, mode) {
  const store = stewardOf(ui);
  const { steward } = store.get();
  if (!steward || mode === steward.permission_mode) return false;
  if (mode === FULL && !await confirmFull(ui, true)) return false;
  await store.patch({ permission_mode: mode });
  return true;
}
const confirmFull = (ui, running) => ui.confirm({
  title: t('Give the steward full permission?'),
  body: [t('It then runs commands and changes files without asking. T-Agent still refuses it answering asks, confirming reports and deleting tasks.'), ...(running ? [t('Its session starts again for this. The conversation is kept.')] : [])],
  confirmLabel: t('Give full permission'), destructive: true,
});

// What the steward may approve. Every level but Off is asked about once. -> false when nothing was changed. Throws the server's refusal.
async function chooseApprovals(ui, level) {
  const store = stewardOf(ui);
  const { steward } = store.get();
  if (!steward || !steward.approvals || level === steward.approvals.level) return false;
  if (level !== 'off' && !await ui.confirm({
    title: t('Let the steward approve for you?'),
    body: [t('The steward then allows some permission requests of your other Claude chat sessions without asking you.'), t('An allowed command runs at once and cannot be taken back. Every decision is recorded on its task; the list \u201cWhat always asks me\u201d always asks you.')],
    confirmLabel: t('Let it approve'), destructive: true,
  })) return false;
  await store.patch({ approvals: { level } });
  return true;
}

// "What always asks me": the server's own list, opened in place.
function AlwaysAsk({ list }) {
  const [open, setOpen] = useState(false);
  return (
    <Box sx={{ mt: 0.5 }}>
      <Button id="h5-steward-always" size="small" aria-expanded={open} aria-controls="h5-steward-always-list" onClick={() => setOpen(value => !value)} sx={{ ml: -0.5, [TOUCH]: { minHeight: 44 } }}>{t('What always asks me')}</Button>
      <Reveal in={open} unmountOnExit>
        <Box id="h5-steward-always-list" sx={{ pb: 0.5, typography: 'body2', color: 'text.secondary' }}>
          <Box component="ul" sx={{ m: 0, pl: 2.25 }}>{list.map(line => <li key={line}>{t(line)}</li>)}</Box>
          <Box sx={{ mt: 0.75 }}>{t('Only Claude chat sessions on this engine. Terminal sessions and other engines ask you as before.')}</Box>
        </Box>
      </Reveal>
    </Box>
  );
}

function ApproveRow({ ui, steward }) {
  const approvals = steward.approvals;
  const level = (approvals && approvals.level) || 'off';
  return (
    <ChoiceRow
      id="h5-steward-approve" title={t('Approve for me')} value={level} options={APPROVAL_LEVELS} disabled={!approvals} save={next => chooseApprovals(ui, next)}
      // Its longest choice is longer than the others of the page and its name short: on a phone the name takes only its own width.
      sx={{ '@media (max-width: 599.95px)': { gridTemplateColumns: 'auto minmax(0, 1fr)' } }}
      desc={approvals ? t(APPROVAL_WORDS[level]) : t('This engine needs an update for the steward')}
      extra={approvals ? () => <AlwaysAsk list={approvals.always_ask || []} /> : null}
    />
  );
}

// The row "Permissions" of the set-up and the settings. An engine whose state says no mode has no choice.
function PermissionRow({ id, title = 'Permissions', value, blocked, old = false, save }) {
  return (
    <ChoiceRow
      id={id} title={t(title)} value={value} options={PERMISSIONS} save={save} disabled={old}
      desc={old ? t('This engine needs an update for the steward') : blocked ? `${t('Skip permissions')}: ${t(BLOCKED_WORDS[blocked])}` : null}
      disabledValues={blocked ? [FULL] : undefined}
    />
  );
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
  const [mode, setMode] = useState(steward.permission_mode || 'default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chooseAtStart = async next => {
    if (next === FULL && !await confirmFull(ui, false)) return false;
    setMode(next);
    return true;
  };
  const start = async () => {
    setBusy(true);
    setError('');
    try { await store.setup({ time, briefOn, tidy, mode: steward.permission_mode ? mode : null }); }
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
        <PermissionRow id="h5-steward-setup-mode" value={mode} blocked={steward.bypass_blocked} old={!steward.permission_mode} save={chooseAtStart} />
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
      <SettingsPart name="steward-permissions" title="Permissions">
        <PermissionRow id="h5-steward-mode" title="Its own session" value={steward.permission_mode || 'default'} blocked={steward.bypass_blocked} old={!steward.permission_mode} save={next => chooseMode(ui, next)} />
        <ApproveRow ui={ui} steward={steward} />
      </SettingsPart>
      <VoicePart ui={ui} steward={steward} save={on => store.patch({ voice: { read: on } })} />
      <Box>
        <Button id="h5-steward-back" size="small" onClick={() => store.show('chat')} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Back to the conversation')}</Button>
      </Box>
    </Box>
  );
}

// Speaking: whether spoken messages are answered aloud (the steward's state), by which voice and with which Chinese voice (the shared page state).
function VoicePart({ ui, steward, save }) {
  const { cloud, status, failure, source } = useCloudVoice(true);
  // Opened again after a key was saved: the status is asked anew.
  useEffect(() => { void cloud.load(true); }, [cloud]);
  const stored = useShared(VOICE_KEY) || '';
  const voices = source === 'cloud' ? voicesOf(status, 'zh-CN') : [];
  return (
    <SettingsPart name="steward-voice" title="Voice">
      <ReadRow steward={steward} canRead={cloud.usable(source)} save={save} />
      <ChoiceRow
        id="h5-steward-voice-source" title={t('Voice')} value={source} options={[['cloud', 'Cloud voice'], ['device', 'This device\u2019s voice']]}
        desc={source === 'cloud' ? sourceLine(status, failure) : null}
        save={value => writeShared(SOURCE_KEY, value === 'device' ? 'device' : null)}
      />
      {voices.length ? <VoiceRow ui={ui} status={status} voices={voices} stored={stored} /> : null}
    </SettingsPart>
  );
}

// The dim line of "Voice": who reads and what that means, or why the cloud voice cannot.
function sourceLine(status, failure) {
  if (!status) return t('Checking the cloud voice\u2026');
  if (failure) return `${t(failure)} \u00b7 ${t('This device\u2019s voice reads instead')}`;
  if (status.ready && PROVIDER_NAMES[status.provider]) return tfill('{1} reads. The answer\u2019s text is sent to it and billed to your own key.', t(PROVIDER_NAMES[status.provider]));
  const reason = t(REASON_WORDS[status.reason] || REASON_WORDS.failed);
  return `${reason} \u00b7 ${t('This device\u2019s voice reads instead')} \u00b7 ${t('With the cloud voice the answer\u2019s text is sent to that service and billed to your own key.')}`;
}

function VoiceRow({ ui, status, voices, stored }) {
  const [{ sample }, voice] = useStewardVoice(ui);
  useEffect(() => () => voice.stopReading(), [voice]);
  const fallback = status.languages['zh-CN'].default;
  const label = entry => [entry.name, t(entry.gender === 'male' ? 'Male' : 'Female'), ...(entry.kind === 'large-model' ? [t('Large model')] : [])].join(' \u00b7 ');
  return (
    <ChoiceRow
      id="h5-steward-voice-zh" keepWords title={t('Chinese voice')} value={chosenVoice(status, stored) || fallback} options={voices.map(entry => [entry.id, label(entry)])}
      save={id => writeShared(VOICE_KEY, id === fallback ? null : `${status.provider}:${id}`)}
      after={(
        <Button
          id="h5-steward-voice-listen" size="small" aria-pressed={sample}
          onClick={() => { if (sample) voice.stopReading(); else voice.listen(t('Hello, this is the voice that will read the steward\u2019s answers to you.')); }}
          sx={{ flex: '0 0 auto', minWidth: 0, [TOUCH]: { minHeight: 44, minWidth: 44 } }}
        >{t(sample ? 'Stop' : 'Try the voice')}</Button>
      )}
    />
  );
}

// Whether the answer to a spoken message is read aloud. The person's choice, stored with the steward's state; what this device cannot do is said here.
function ReadRow({ steward, canRead, save }) {
  const [, redraw] = useState(0);
  const native = nativeVoice();
  useEffect(() => {
    let dead = false;
    if (native.active()) void native.ready(LANG_ZH).then(() => { if (!dead) redraw(count => count + 1); });
    return () => { dead = true; };
  }, [native]);
  const able = canReadAtAll() || canRead;
  const old = !steward.voice;
  const desc = old ? t('This engine needs an update for the steward')
    : !able ? t('This device cannot read aloud')
      : !canRead && native.active() && native.statusOf(LANG_ZH).reason === 'old-app' ? t('Update the app to hear answers in Chinese') : null;
  return <SwitchSettingRow inputId="h5-steward-read" title={t('Read the answer aloud after I speak')} desc={desc} checked={old || steward.voice.read !== false} disabled={old || !able} save={save} />;
}

// What stands in the input box's place during a voice conversation: the state, the words heard, and End.
function TalkBar({ talk, loading, voice, touch }) {
  const theme = useTheme();
  const desk = theme.desk;
  // While the audio of the answer is fetched it is still thinking; "speaking" starts with the sound.
  const fetching = talk.phase === 'speaking' && loading;
  const word = talk.phase === 'listening' ? 'Now listening' : talk.phase === 'thinking' || fetching ? 'Now thinking' : 'Now speaking';
  const button = { flex: '0 0 auto', minHeight: touch ? 44 : 32, minWidth: touch ? 44 : 64 };
  return (
    <Box sx={{ pt: 1, pb: touch ? 1 : 0.5 }}>
      <Box
        id="h5-steward-talk-bar" data-phase={talk.phase} data-loading={fetching ? 'true' : undefined}
        sx={theme2 => ({ display: 'flex', alignItems: 'center', gap: 1, minHeight: touch ? desk.speakTouch : desk.speak, px: 1.5, py: 0.5, boxSizing: 'border-box', borderRadius: `${touch ? desk.speakRadiusTouch : desk.speakRadius}px`, bgcolor: theme2.chat.card, border: '1px solid', borderColor: theme2.chat.lineFocus })}
      >
        <Box component="span" sx={{ flex: '0 0 auto', display: 'inline-flex', color: talk.phase === 'listening' ? 'error.light' : 'text.secondary' }}>
          <Icon name={talk.phase === 'speaking' && !fetching ? 'headphones' : 'voice'} size={theme.stewardVoice.icon} />
        </Box>
        <Box role="status" sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Box className="h5-steward-talk-state" sx={{ fontSize: touch ? 14 : 13, fontWeight: 500, lineHeight: 1.5 }}>{t(word)}</Box>
          {talk.text ? (
            <Box className="h5-steward-talk-text" translate="no" sx={{ fontSize: 12, lineHeight: 1.5, color: 'text.secondary', overflow: 'hidden', overflowWrap: 'anywhere', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: theme.stewardVoice.lines }}>{talk.text}</Box>
          ) : null}
        </Box>
        {talk.phase === 'speaking' ? <Button id="h5-steward-talk-now" size="small" onClick={() => voice.speakNow()} sx={button}>{t('Speak now')}</Button> : null}
        <Button id="h5-steward-talk-end" size="small" variant="outlined" onClick={() => voice.endTalk()} sx={button}>{t('End conversation')}</Button>
      </Box>
    </Box>
  );
}

// The keys of a voice conversation and of a reading: Escape ends, Space or R stops the reading and listens at once.
function useVoiceKeys(voice) {
  useEffect(() => {
    let taken = null; // the key whose release is not for the focused button either
    const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    const down = event => {
      const { talk, reading } = voice.get();
      if ((!talk && !reading) || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target && event.target.closest ? event.target : null;
      if (target && target.closest('.MuiMenu-root')) return;
      if (event.key === 'Escape') { stop(event); if (talk) voice.endTalk(); else voice.stopReading(); return; }
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (!talk || talk.phase !== 'speaking' || (key !== ' ' && key !== 'r') || (target && target.closest('input,textarea,[contenteditable="true"]'))) return;
      stop(event);
      taken = event.key;
      voice.speakNow();
    };
    const up = event => { if (taken === event.key) { taken = null; stop(event); } };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); };
  }, [voice]);
}

// The conversation: the page's own chat view of the session, and a box under it that sends with the view's controller.
function Conversation({ ui, sources, session, at, touch, speakRef }) {
  const [state, store] = useSteward(ui);
  const stored = (state.steward && state.steward.permission_mode) || null;
  const seenMode = useRef(null);
  const host = useRef(null);
  const view = useRef(null);
  const own = useRef(null);
  const field = speakRef || own;
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef({});
  latest.current = { sources, session };
  const [{ talk, reading, loading }, voice] = useStewardVoice(ui);
  useVoiceKeys(voice);
  // A tap on the box's microphone dictates into the draft; holding it records and sends.
  const hold = useHoldToSpeak({
    ui, id: 'h5-steward-box-voice', name: 'h5-steward',
    onStart: () => voice.speaking(),
    onText: (target, text) => { void voice.send(text); },
    onClick: (target, event) => {
      const button = event.currentTarget;
      const control = button.voiceInput; // the page's voice input of that button: a press it did not take over is handled there
      if (!control || !event.detail || button.dataset.handed !== '1') return;
      voice.speaking();
      if (control.state === 'idle') void control.start(); else control.stop();
    },
  });
  useEffect(() => {
    let dead = false;
    let made = null;
    let detach = null;
    const open = () => openSession(ui, latest.current.sources, latest.current.session);
    // The view's own words about the session page go to the session itself from here.
    const inner = Object.create(ui);
    inner.actions = Object.create(ui.actions);
    inner.actions.chatSettings = change => {
      // The permission mode is the steward's own setting (asked about, stored and applied by the server); the rest is the session's.
      if (change.permission_mode && (store.get().steward || {}).permission_mode) void chooseMode(ui, change.permission_mode).catch(error => ui.notify(errorText(error), 'error'));
      else if (made) void made.settings(change);
    };
    inner.chatModes = () => {
      const steward = store.get().steward;
      if (!steward || !steward.permission_mode) return null;
      return { list: PERMISSIONS, blocked: steward.bypass_blocked ? { mode: FULL, reason: BLOCKED_WORDS[steward.bypass_blocked] } : null };
    };
    inner.chatUserWords = personWords;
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
          onStatus: next => {
            if (dead) return;
            setStatus(next);
            store.noteInfo(next.info);
            store.noteAsking(Boolean(next.request));
            // A mode changed inside the conversation: the stored choice followed it on the server.
            const mode = next.info && next.info.permission_mode;
            if (mode && seenMode.current && mode !== seenMode.current) void store.load();
            if (mode) seenMode.current = mode;
          },
          openFile: open,
          fileSource: () => Promise.resolve({ error: 'Open the session to see this file' }),
          openChange: open,
          openLink: (event, url) => ui.actions.openChatLink && ui.actions.openChatLink(event, url),
          edit: text => { store.drafts.set(at.base, text); setStatus(current => ({ ...current, edited: (current && current.edited ? current.edited : 0) + 1 })); },
          onGone: () => { if (!dead) void store.load(); },
          onSwitched: () => { if (!dead) void store.load(); },
        });
        view.current = made;
        detach = voice.attach(made.controller);
      }, () => { if (!dead) setFailed(true); });
    }, 0);
    return () => {
      dead = true;
      clearTimeout(timer);
      view.current = null;
      store.noteAsking(false);
      if (detach) detach();
      else voice.leave();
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
        {reading && !talk ? (
          <Box id="h5-steward-reading" sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: touch ? 44 : 32 }}>
            <Box component="span" role="status" sx={{ flex: '1 1 auto', fontSize: 12, color: 'text.secondary' }}>{t(loading ? 'Now thinking' : 'Reading aloud')}</Box>
            <Button id="h5-steward-read-stop" size="small" onClick={() => voice.stopReading()} sx={{ minHeight: touch ? 44 : 32 }}>{t('Stop')}</Button>
          </Box>
        ) : null}
        {talk ? <TalkBar talk={talk} loading={loading} voice={voice} touch={touch} /> : <SpeakBox
          micHold={hold.props({ id: 'steward-box', name: t('Steward') })}
          key={`${at.base}:${status && status.edited ? status.edited : 0}`} feed={store} draftKey={at.base} inputId="h5-steward-input" maxLength={200000} inputRef={field} touch={touch}
          placeholder={running ? t('Add to the queue') : t('Message the steward')} onSend={send}
          before={running ? (
            <IconButton id="h5-steward-interrupt" {...named(t('Stop'))} onClick={() => view.current && view.current.interrupt()} sx={{ flex: '0 0 auto', width: 32, height: 32 }}><Icon name="stopSquare" size={12} /></IconButton>
          ) : null}
        />}
      </Box>
      {hold.overlay}
    </Box>
  );
}

// The pane's body. `head`: draw the header line here (a computer); a phone has it in the bar of its sub-page. `speakRef`: the field the key R focuses.
export function StewardPane({ ui, page, head = true, speakRef = null, who = null }) {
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
            <StewardTalk ui={ui} sources={page.sources} />
            <StewardMore ui={ui} sources={page.sources} />
          </Box>
        </Box>
      ) : null}
      {setUp && !settings ? who : null}
      {state.error && setUp ? <Box role="alert" sx={{ px: 2, py: 0.5, typography: 'caption', color: 'warning.light', display: 'flex', alignItems: 'center', gap: 1 }}><span>{state.error}</span><Button size="small" onClick={() => void store.load()}>{t('Try again')}</Button></Box> : null}
      {body}
    </Box>
  );
}
