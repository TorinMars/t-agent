// The Desk view of T-Attention ("The desk on the page" in docs/design/attention-desk.md; the owner's approved prototypes pr-c5p75quc3u, a computer, and
// pr-hg12jcon0h, a phone): the capture box, the tasks in five sections and the open task (AttentionDeskPane.jsx). A computer shows the list and the
// task side by side; a phone has four tabs, cards for Your turn and the task as a sub-page of the layer. The rules are attention-desk-model.mjs and the
// numbers `theme.desk`. Attention.jsx gives it what it knows of the panel (`base`): the items, the sessions, the row actions.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import { deviceText, errorText, keep, named, t, tfill, useShared } from './common.jsx';
import { writeShared } from './shared-store.mjs';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { useListMotion } from './list-motion.mjs';
import { LayerSub } from './TopLayer.jsx';
import { DeviceTag } from './TaskDrawer.jsx';
import { Held } from './held-dialog.jsx';
import { PickTimeDialog } from './AttentionLater.jsx';
import { itemText } from './keep.mjs';
import { Words } from './AttentionDialogs.jsx';
import { AttentionGuide } from './AttentionGuide.jsx';
import { BrowserRequestCard } from './AttentionBrowserRequests.jsx';
import { requestKey } from './attention-browser-requests.mjs';
import { ActionButton } from './AskCard.jsx';
import { canLater, cardButtons, pageAsk, retryOf } from './attention-ask-model.mjs';
import { SCHEDULE_CAPABILITY, contextOf, engineHas, engineOf, keyOf, localStamp, whenChoices, whenText } from './attention-model.mjs';
import { isUnsent } from './attention-assignees-model.mjs';
import { assigneesOf } from './AttentionAssignees.jsx';
import {
  CAPTURE_AUTO, CAPTURE_LIMIT, CAPTURE_MINE, SECTIONS, canSend, cardText, captureTargets, deskSections, kindOf, leadOption, nextTurn, personName, pickedTarget,
  progressWords, rowHolding, storedAsk, storedReport, visibleKeys,
} from './attention-desk-model.mjs';
import { deskOf } from './attention-desk-feed.mjs';
import { STEWARD, canAsk, isBrief } from './attention-steward-model.mjs';
import { stewardOf } from './attention-steward-feed.mjs';
import { WhoIsWorking } from './AttentionWho.jsx';
import { StewardMore, StewardPane, StewardTalk, StewardWord, useSteward } from './AttentionSteward.jsx';
import { DeskTask, KindLabel, More, elsewhere, waitedText, PersonTile } from './AttentionDeskPane.jsx';

export const TO_KEY = 'h5-attention-desk-to';
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const clamp = lines => ({ display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' });
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };
const sessionTitle = session => session.title || t('Session');

// The desk's state for one render: the sections, the assignees and what the pane and the rows ask of the panel. `selected` is the key of the open task
// (`setSelected`), kept by the panel. On a computer the first row of Your turn is selected, and the next one when the selected task leaves Your turn.
export function useDesk(base, { open, active, order, selected, setSelected, requests }) {
  const { ui, state, items } = base;
  const store = assigneesOf(ui);
  const assigneeState = useSyncExternalStore(store.subscribe, store.get, store.get);
  const assignees = assigneeState.list || [];
  const sections = useMemo(() => deskSections(items, { engines: order }), [items, order]);
  const touch = state.input !== 'pointer';
  const feed = deskOf(ui);
  const keys = useRef([]); // the rows J and K walk, as DeskView last drew them
  const before = useRef({ turn: [], selected: null });
  const found = selected == null ? null : rowHolding(sections, selected);
  const [stewardState] = useSteward(ui);
  const stewardSession = (stewardState.steward && stewardState.steward.session) || null;
  const steward = selected === STEWARD; // the steward's pane is shown in place of a task
  useEffect(() => {
    if (!active || !open || steward) { if (steward) before.current = { turn: sections.turn, selected }; return; }
    const last = before.current;
    const wasTurn = last.turn.some(row => row.key === selected);
    const isTurn = sections.turn.some(row => row.key === selected);
    before.current = { turn: sections.turn, selected };
    if (base.side) {
      if (selected != null && wasTurn && !isTurn && last.selected === selected) setSelected(nextTurn(last.turn, selected));
      else if (!found) setSelected(sections.turn[0] ? sections.turn[0].key : null);
    } else if (selected != null && !found) setSelected(null);
  }, [active, open, base.side, sections, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctx = {
    ...base, touch, feed, assignees,
    say: (row, body, options) => feed.say(row.lead, body, options),
    canRemind: item => canSend(item) && engineHas(state.sources, engineOf(item), SCHEDULE_CAPABILITY) === true,
    remind: async (item, at) => {
      try { await ui.actions.attentionUpdate(keyOf(item), { schedule: { kind: 'once', at: localStamp(at), ...(zone() ? { tz: zone() } : {}) } }); }
      catch (error) { ui.notify(`${t('Could not update the task')}: ${errorText(error)}`, 'error'); }
    },
  };
  // A task opened from the steward's "Who is working": on a phone, back returns to the steward.
  const fromWho = useRef(null);
  const select = key => {
    const back = key === null && fromWho.current !== null && fromWho.current === selected;
    fromWho.current = null;
    setSelected(back ? STEWARD : key);
  };
  const openFromSteward = key => {
    const holder = rowHolding(sections, key);
    if (!holder) return;
    fromWho.current = base.side ? null : holder.key;
    setSelected(holder.key);
  };
  const who = <WhoIsWorking ui={ui} page={state} items={items} steward={stewardSession} phone={!base.side} onOpen={openFromSteward} />;
  return { ctx, sections, row: found, requests, selected, setSelected: select, store, keys, who };
}

// ---- Rows ----
function Row({ desk, row, onOpen, onDone }) {
  const { ctx } = desk;
  const { item, lead, section } = row;
  const session = ctx.sessionFor(lead);
  const person = section === 'turn' || section === 'progress' ? personName(lead, ctx.assignees, session, sessionTitle) : '';
  const engine = ctx.tagOf(engineOf(item));
  const picked = ctx.side && desk.selected === row.key;
  const stamp = (storedAsk(lead) || {}).at || (lead.status === 'review' ? (storedReport(lead) || {}).at : null) || lead.updated_at;
  let leading = null;
  let words = null;
  let trailing = null;
  if (section === 'turn') leading = <KindLabel kind={kindOf(lead)} />;
  else if (section === 'progress') {
    leading = <PersonTile session={session} />;
    // The custom status and the notes are the person's and the agent's own words: the page's Chinese leaves them alone, as the List does.
    const parts = progressWords(lead, { unsent: isUnsent(lead) });
    words = parts.length ? parts.map((part, index) => <span key={index} translate={part.translate ? undefined : 'no'}>{index ? ' \u00b7 ' : ''}{part.translate ? t(part.text) : part.text}</span>) : null;
  } else if (section === 'mine') {
    leading = (
      <IconButton
        className="h5-desk-check" {...named(t('Mark as done'))} disabled={ctx.busy.has(keyOf(item))} onClick={() => onDone(item)}
        sx={theme => ({ p: 0, width: theme.desk.check + 6, height: theme.desk.check + 6, color: 'text.secondary', [TOUCH]: { width: 44, height: 44, mx: -1 } })}
      ><Icon name="attentionOpen" size={18} /></IconButton>
    );
    if (item.due_date) trailing = <Box component="span" className="h5-desk-due" sx={{ flex: '0 0 auto', px: 1, height: 20, lineHeight: '20px', borderRadius: '10px', bgcolor: 'action.selected', fontSize: 11 }}>{whenText(`${item.due_date}T00:00`, new Date(), t).replace(/ 00:00$/, '')}</Box>;
  } else if (section === 'scheduled') {
    leading = <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name="clockCircle" size={16} /></Box>;
    const line = ctx.lineOf(lead);
    words = line ? <Words tokens={line.parts} /> : null;
  } else leading = <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.disabled' }}><Icon name="attentionDone" size={16} /></Box>;
  const brief = section === 'scheduled' && isBrief(lead);
  const title = brief && item.title === 'Daily brief' ? t('Daily brief') : itemText(item, item.title, t);
  return (
    <Box
      className="h5-desk-row" data-id={item.id} data-key={row.key} data-section={section} data-selected={picked ? 'true' : undefined}
      sx={theme => ({
        display: 'flex', alignItems: 'center', gap: 1, px: 1.5, height: theme.desk.row, boxSizing: 'border-box', position: 'relative', [TOUCH]: { height: theme.desk.rowTouch },
        ...(picked ? { bgcolor: alpha(theme.palette.primary.main, 0.08), boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` } : { '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } }),
      })}
    >
      {section === 'mine' ? leading : null}
      <ButtonBase
        className="h5-desk-open" aria-current={picked ? 'true' : undefined} onClick={() => { if (brief) { stewardOf(ctx.ui).show('settings'); onOpen(STEWARD); } else onOpen(row.key); }}
        sx={{ flex: '1 1 auto', minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'flex-start', textAlign: 'left', fontSize: 13 }}
      >
        {section === 'mine' ? null : <Box component="span" sx={{ flex: '0 0 auto', display: 'inline-flex' }}>{leading}</Box>}
        {/* A computer has one line; a phone puts the dim words under the title, where a line that narrow would cut them to nothing. */}
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: ctx.side ? 'row' : 'column', alignItems: ctx.side ? 'baseline' : 'stretch', columnGap: 1, lineHeight: 1.35 }}>
          <Box component="span" className="h5-desk-row-title" translate="no" title={item.title} sx={{ ...CUT, flex: ctx.side ? (words ? '0 1 auto' : '1 1 auto') : '0 0 auto', color: section === 'done' ? 'text.secondary' : 'text.primary' }}>{title}</Box>
          {words ? <Box component="span" className="h5-desk-row-words" sx={{ ...CUT, flex: ctx.side ? '1 1 0' : '0 0 auto', fontSize: 12, color: 'text.secondary' }}>{words}</Box> : null}
        </Box>
        {engine ? <Box component="span" sx={{ flex: '0 0 auto', display: 'inline-flex' }}><DeviceTag device={engine} /></Box> : null}
        {person ? <Box component="span" className="h5-desk-row-who" translate="no" sx={{ ...CUT, flex: '0 0 auto', maxWidth: 80, fontSize: 11, color: 'text.secondary' }}>{person}</Box> : null}
        {section === 'turn' || section === 'progress' ? <Box component="span" className="h5-desk-row-time" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{waitedText(stamp)}</Box> : null}
        {trailing}
      </ButtonBase>
    </Box>
  );
}

const headSx = theme => ({ display: 'flex', alignItems: 'center', gap: 0.75, height: theme.desk.head, px: 1.5, fontSize: 12, fontWeight: 500, color: 'text.secondary', [TOUCH]: { height: theme.desk.rowTouch } });
function Head({ section, count }) {
  return <Box component="h3" className="h5-desk-section-head" sx={theme => ({ m: 0, ...headSx(theme) })}>{t(section.label)}<span className="h5-desk-count">{count}</span></Box>;
}

// Done today: folded, with "Earlier: N" as its last row.
function Done({ desk, onOpen, onDone, fold, setFold }) {
  const { done, earlier } = desk.sections;
  if (!done.length && !earlier.length) return null;
  const toggle = key => setFold(value => ({ ...value, [key]: !value[key] }));
  const chevron = open => <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>;
  return (
    <Box component="section" className="h5-desk-section" data-section="done">
      <ButtonBase className="h5-desk-done-toggle" aria-expanded={fold.done} onClick={() => toggle('done')} sx={theme => ({ width: '100%', justifyContent: 'flex-start', ...headSx(theme) })}>
        {chevron(fold.done)}{t('Done today')}<span className="h5-desk-count">{done.length}</span>
      </ButtonBase>
      {fold.done ? (
        <>
          {done.map(row => <Row key={row.key} desk={desk} row={row} onOpen={onOpen} onDone={onDone} />)}
          {earlier.length ? (
            <ButtonBase className="h5-desk-earlier-toggle" aria-expanded={fold.earlier} onClick={() => toggle('earlier')} sx={theme => ({ width: '100%', justifyContent: 'flex-start', ...headSx(theme) })}>
              {chevron(fold.earlier)}{tfill('Earlier: {1}', earlier.length)}
            </ButtonBase>
          ) : null}
          {fold.earlier ? earlier.map(row => <Row key={row.key} desk={desk} row={row} onOpen={onOpen} onDone={onDone} />) : null}
        </>
      ) : null}
    </Box>
  );
}

const Requests = ({ desk }) => (
  <>
    {desk.requests.map(request => (
      <Box key={requestKey(request)} className="h5-desk-request" sx={{ px: 1.5, py: 0.5 }}>
        <BrowserRequestCard request={request} busy={desk.ctx.answeringOf(request)} onAnswer={answer => desk.ctx.answerRequest(request, answer)} />
      </Box>
    ))}
  </>
);
const MOTION = { rows: '.h5-desk-row, .h5-desk-card', key: node => node.getAttribute('data-key') };
const useDeskMotion = () => { const ref = useRef(null); useListMotion(ref, MOTION); return ref; };

// ---- The capture box ----
function Choice({ id, label, value, disabled, title, children }) {
  const [anchor, setAnchor] = useState(null);
  return (
    <>
      <Button
        id={id} size="small" variant="outlined" color="inherit" disabled={disabled} title={title} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)}
        endIcon={<Icon name="chevronDown" size={12} />}
        sx={theme => ({ flex: '0 0 auto', minWidth: 0, height: theme.desk.control, px: 1.25, borderColor: 'divider', fontSize: 12, fontWeight: 400, whiteSpace: 'nowrap', [TOUCH]: { height: theme.desk.rowTouch } })}
      >
        <Box component="span" sx={{ color: 'text.secondary', mr: 0.75 }}>{label}</Box><Box component="span" sx={{ ...CUT, maxWidth: 120 }}>{value}</Box>
      </Button>
      <Menu id={`${id}-menu`} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} onClick={() => setAnchor(null)}>{children}</Menu>
    </>
  );
}

// The field, "To", "When" and the button. `draft`: the words typed in a phone's sheet stay while it is closed.
export function Capture({ desk, sheet = false, draft = null, onAdded = null, engines }) {
  const { ctx, store } = desk;
  const { ui, state } = ctx;
  const theme = useTheme();
  const [ownText, setOwnText] = useState('');
  const text = draft ? draft.text : ownText;
  const setText = draft ? draft.setText : setOwnText;
  const [when, setWhen] = useState(null); // { at, label } or null (now)
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const field = useRef(null);
  const [stewardState] = useSteward(ui);
  const auto = canAsk(stewardState.steward);
  const to = pickedTarget(useShared(TO_KEY), ctx.assignees, { auto });
  const toSteward = to === CAPTURE_AUTO;
  const assignee = to === CAPTURE_MINE || toSteward ? null : ctx.assignees.find(entry => entry.id === to);
  const on = useShared('h5-attention-add-on');
  const engine = engines.find(entry => entry.key === on) || engines[0];
  const engineKey = engine ? engine.key : 'local';
  const timed = engineHas(state.sources, engineKey, SCHEDULE_CAPABILITY) === true;
  const choices = useMemo(() => whenChoices(new Date()), [when, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async event => {
    event.preventDefault();
    const words = text.trim();
    if (!words || sending.current) return;
    sending.current = true;
    setBusy(true);
    let added = false;
    try {
      if (toSteward) added = await stewardOf(ui).auto(words, 'text');
      else if (assignee) added = await store.send(assignee, { text: words, to: 'new', via: 'text' });
      else {
        const schedule = timed && when ? { kind: 'once', at: localStamp(when.at), ...(zone() ? { tz: zone() } : {}) } : null;
        const item = await ui.actions.attentionCreate({ title: words, ...(schedule ? { schedule } : {}) }, engineKey);
        added = true;
        if (item && item.id != null) ui.notify(t(`Added: ${words}`), 'info', { action: { label: 'Edit', run: () => ui.actions.openAttention({ item: keyOf(item), edit: true }) } });
      }
    } catch (error) { ui.notify(`${t('Could not add the task')}: ${errorText(error)}`, 'error'); } // the typed text stays
    finally {
      sending.current = false;
      setBusy(false);
      if (added) { setText(''); setWhen(null); }
      if (added && onAdded) onAdded();
      else if (field.current) field.current.focus();
    }
  };
  const toChoice = (
    <Choice id="h5-desk-to" label={t('Assign to')} value={assignee ? <span translate="no">{assignee.name}</span> : t(toSteward ? 'Auto' : 'Mine')}>
      {captureTargets(ctx.assignees, { auto }).map(entry => (
        <MenuItem key={entry.value} className="h5-desk-to-choice" data-value={entry.value} selected={entry.value === to} onClick={() => writeShared(TO_KEY, entry.value)}>
          {entry.name === null ? t(entry.value === CAPTURE_AUTO ? 'Auto' : 'Mine') : <span translate="no">{entry.name}</span>}
        </MenuItem>
      ))}
    </Choice>
  );
  const whenChoice = (
    <Choice
      id="h5-desk-when" label={t('When')} value={assignee || toSteward || !when ? t('Right now') : when.label} disabled={Boolean(assignee) || toSteward || !timed}
      title={assignee || toSteward ? t('A handed-out task starts now') : !timed ? t('This engine has no schedules') : undefined}
    >
      <MenuItem className="h5-desk-when-choice" data-choice="now" selected={!when} onClick={() => setWhen(null)}>{t('Right now')}</MenuItem>
      {choices.map(choice => <MenuItem key={choice.id} className="h5-desk-when-choice" data-choice={choice.id} onClick={() => setWhen({ at: choice.at, label: t(choice.label) })}>{t(choice.label)}</MenuItem>)}
      <MenuItem className="h5-desk-when-choice" data-choice="pick" onClick={() => setPicking(true)}>{t('Pick\u2026')}</MenuItem>
    </Choice>
  );
  const engineChoice = !assignee && !toSteward && engines.length > 1 ? (
    <Choice id="h5-desk-on" label={t('on')} value={<span translate="no">{deviceText(engine)}</span>}>
      {engines.map(entry => <MenuItem key={entry.key} className="h5-desk-on-choice" data-value={entry.key} selected={entry.key === engineKey} onClick={() => writeShared('h5-attention-add-on', entry.key)}><span translate="no">{deviceText(entry)}</span></MenuItem>)}
    </Choice>
  ) : null;
  const send = (
    <Button
      id="h5-desk-capture-send" type="submit" variant="contained" size="small" disabled={busy || !text.trim()}
      sx={{ flex: '0 0 auto', height: theme.desk.field, [TOUCH]: { height: theme.desk.rowTouch }, ...(sheet ? { alignSelf: 'flex-end', minWidth: 88 } : null) }}
    >{t(assignee || toSteward ? 'Hand out' : 'Note it')}</Button>
  );
  const input = (
    <InputBase
      id="h5-desk-capture-input" value={text} inputRef={field} autoFocus={sheet} multiline={sheet} minRows={sheet ? 3 : undefined} fullWidth
      placeholder={t('Write a task, or hand it out\u2026')} onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape' && !sheet) { event.stopPropagation(); event.target.blur(); }
        if (sheet && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) void submit(event);
      }}
      inputProps={{ 'aria-label': t('Write a task, or hand it out\u2026'), maxLength: CAPTURE_LIMIT, enterKeyHint: 'done' }}
      endAdornment={!sheet && !ctx.touch ? <Box component="kbd" aria-hidden="true" sx={{ px: 0.75, border: 1, borderColor: 'divider', borderRadius: 0.5, fontSize: 11, color: 'text.disabled', fontFamily: 'inherit' }}>N</Box> : null}
      sx={{
        flex: '1 1 auto', minWidth: 0, px: 1.5, fontSize: 13, borderRadius: 1, border: '1px solid transparent', bgcolor: theme.chat.card, '&.Mui-focused': { borderColor: 'primary.main' },
        ...(sheet ? { py: 1, flex: '0 0 auto', alignItems: 'flex-start' } : { height: theme.desk.field }),
      }}
    />
  );
  const picker = (
    <Held value={picking}>
      {(shown, held) => <PickTimeDialog title="When" confirm="Set" initial={(when && when.at) || new Date(Date.now() + 3600000)} onCancel={() => setPicking(false)} onPick={date => { setPicking(false); setWhen({ at: date, label: whenText(date, new Date(), t) }); }} held={held} id="h5-desk-when-pick" />}
    </Held>
  );
  if (sheet) {
    return (
      <Box component="form" id="h5-desk-capture" data-sheet="true" onSubmit={event => void submit(event)} sx={{ display: 'flex', flexDirection: 'column', gap: 1, px: 2, pt: 0.5, pb: 2 }}>
        <Typography id="h5-desk-capture-title" variant="h6" component="h2">{t('Add a task')}</Typography>
        {input}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>{toChoice}{whenChoice}{engineChoice}</Box>
        {send}
        {picker}
      </Box>
    );
  }
  return (
    <Box component="form" id="h5-desk-capture" onSubmit={event => void submit(event)} sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, height: theme.desk.capture, px: 2, borderBottom: 1, borderColor: 'divider', [TOUCH]: { height: 60 } }}>
      {input}{toChoice}{whenChoice}{engineChoice}{send}
      {picker}
    </Box>
  );
}

// ---- A computer ----
function Empty({ desk }) {
  const count = desk.sections.progress.length;
  return (
    <Box id="h5-desk-empty" sx={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, textAlign: 'center', p: 3 }}>
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.disabled' }}><Icon name="attentionDone" size={48} /></Box>
      <Box sx={{ fontSize: 16, fontWeight: 500 }}>{t('Nothing waits for you')}</Box>
      <Box sx={{ typography: 'caption', color: 'text.secondary' }}>{desk.ctx.touch ? tfill('{1} in progress', count) : tfill('{1} in progress \u00b7 press N to write a task or hand one out', count)}</Box>
    </Box>
  );
}

export function DeskView({ desk, open, engines, notices, speakRef }) {
  const { ctx, sections } = desk;
  const theme = useTheme();
  const [fold, setFold] = useState({ done: false, earlier: false });
  const listRef = useDeskMotion();
  const select = key => desk.setSelected(key);
  const onDone = item => ctx.act(item, 'Mark as done');
  // J and K walk the rows that are shown (the keys are Attention.jsx's, which asks here).
  desk.keys.current = visibleKeys(sections, fold);
  return (
    <Box className="h5-desk" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Capture desk={desk} engines={engines} />
      <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
        <Box sx={{ flex: '0 1 auto', width: theme.desk.list, minWidth: 260, maxWidth: '45%', display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: 1, borderColor: 'divider' }}>
          <Box id="h5-attention-body" ref={listRef} sx={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1 }}>
            <AttentionGuide ui={ctx.ui} place="panel" active={open} />
            {notices}
            {SECTIONS.filter(section => section.key !== 'done').map(section => {
              const rows = sections[section.key];
              const count = rows.length + (section.key === 'turn' ? desk.requests.length : 0);
              if (!count) return null;
              return (
                <Box component="section" key={section.key} className="h5-desk-section" data-section={section.key}>
                  <Head section={section} count={count} />
                  {section.key === 'turn' ? <Requests desk={desk} /> : null}
                  {rows.map(row => <Row key={row.key} desk={desk} row={row} onOpen={select} onDone={onDone} />)}
                </Box>
              );
            })}
            <Done desk={desk} onOpen={select} onDone={onDone} fold={fold} setFold={setFold} />
          </Box>
          {ctx.touch ? null : <Box className="h5-desk-keys" sx={{ flex: '0 0 auto', height: 28, lineHeight: '28px', px: 1.5, borderTop: 1, borderColor: 'divider', fontSize: 12, color: 'text.disabled', ...CUT }}>{t('J K up and down \u00b7 R speak \u00b7 E main button \u00b7 S later \u00b7 N new task')}</Box>}
        </Box>
        <Box id="h5-desk-pane" sx={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {desk.selected === STEWARD ? <StewardPane ui={ctx.ui} page={ctx.state} speakRef={speakRef} who={desk.who} />
            : desk.row ? <DeskTask key={desk.row.key} ctx={ctx} row={desk.row} speakRef={speakRef} /> : <Empty desk={desk} />}
        </Box>
      </Box>
    </Box>
  );
}

// ---- A phone ----
const TABS = SECTIONS.filter(section => section.key !== 'done');
export function DeskTabs({ desk, tab, setTab }) {
  const { sections } = desk;
  return (
    <Tabs
      className="h5-desk-tabs" value={tab} onChange={(event, value) => setTab(value)} variant="scrollable" scrollButtons={false} aria-label={t('Desk')}
      sx={{ flex: '0 0 auto', minHeight: 44, borderBottom: 1, borderColor: 'divider', '& .MuiTabs-flexContainer': { minWidth: '100%' } }}
    >
      {TABS.map(section => {
        const count = sections[section.key].length + (section.key === 'turn' ? desk.requests.length : 0);
        return (
          <Tab
            key={section.key} value={section.key} data-tab={section.key}
            label={<span>{t(section.label)} <Box component="span" className="h5-desk-tab-count" sx={{ color: section.key === 'turn' && count ? 'warning.main' : 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{count}</Box></span>}
            sx={{ flex: '1 0 auto', minWidth: 0, minHeight: 44, px: 1, textTransform: 'none', fontSize: 13 }}
          />
        );
      })}
    </Tabs>
  );
}

// A card of Your turn: the kind and the person, the title, the question or the conclusion, and the block's own button when it needs no words.
function Card({ desk, row, onOpen }) {
  const { ctx } = desk;
  const { item, lead } = row;
  const session = ctx.sessionFor(lead);
  const person = personName(lead, ctx.assignees, session, sessionTitle);
  const engine = ctx.tagOf(engineOf(item));
  const ask = storedAsk(lead);
  const report = lead.status === 'review' ? storedReport(lead) : null;
  const said = cardText(lead);
  const busy = ctx.busy.has(keyOf(lead));
  const reason = elsewhere(ctx, lead);
  const later = ctx.laterOf(lead);
  const found = ask || report || lead.status === 'review' || lead.status === 'failed' || lead.schedule_state === 'due' ? null : pageAsk(lead, { session, later: Boolean(later) || canLater(lead, ctx.state.sources) });
  const command = found && found.detail_kind === 'command' ? found.detail : null;
  const main = { minHeight: 44, minWidth: 44 };
  const stamp = (ask && ask.at) || (report && report.at) || lead.updated_at;
  const button = (action, label, run, props = {}) => <Button className="h5-desk-card-main" data-action={action} variant="contained" size="small" disabled={busy} onClick={run} sx={main} {...props}>{label}</Button>;
  let primary = null;
  let second = null;
  if (ask) {
    if (ask.options.length && !reason) {
      const index = leadOption(ask.options);
      primary = button('option', ask.options[index].label, () => void ctx.say(row, { option: index, via: 'text' }, { name: person || t('the assignee'), shown: ask.options[index].label }), { translate: 'no' });
    }
    second = ask.options.length > 1 ? 'All options' : 'Open';
  } else if (lead.status === 'review') {
    if (report && report.needs.some(step => !step.done)) primary = button('check', t('Check'), () => onOpen(row.key));
    else primary = button('confirm', t(report && report.needs.length ? 'All pass' : 'Got it'), () => ctx.act(lead, 'Confirm'));
  } else if (lead.status === 'failed' || lead.schedule_state === 'due') {
    const retry = retryOf(ctx.retryNames(lead));
    if (retry) primary = button('retry', t(retry), () => ctx.rows.runNow(lead));
    else primary = button('mark-as-done', t('Mark as done'), () => ctx.act(lead, 'Mark as done'));
  } else if (found) {
    const contained = cardButtons(found, retryOf(ctx.retryNames(lead))).find(entry => entry.variant === 'contained');
    if (contained) primary = <ActionButton button={contained} item={lead} busy={busy} actionClass="h5-desk-card-main" onAction={(id, event) => ctx.ask(lead, id, { session, later, event })} />;
    second = 'Open';
  }
  return (
    <Box
      className="h5-desk-card" data-id={item.id} data-key={row.key}
      sx={theme => ({ borderRadius: `${theme.desk.blockRadius}px`, bgcolor: 'background.paper', backgroundImage: `linear-gradient(${alpha(theme.palette.common.white, 0.05)}, ${alpha(theme.palette.common.white, 0.05)})`, p: 1.5 })}
    >
      <ButtonBase className="h5-desk-open" onClick={() => onOpen(row.key)} sx={{ display: 'block', width: '100%', textAlign: 'left', borderRadius: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 20, typography: 'caption', color: 'text.secondary' }}>
          <KindLabel kind={kindOf(lead)} />
          {person ? <Box component="span" translate="no" sx={CUT}>{person}</Box> : null}
          {engine ? <DeviceTag device={engine} /> : null}
          <Box component="span" sx={{ ml: 'auto', flex: '0 0 auto' }}>{waitedText(stamp)}</Box>
        </Box>
        <Box className="h5-desk-card-title" translate="no" sx={{ ...clamp(2), mt: 0.5, fontSize: 15, fontWeight: 600, lineHeight: 1.4 }}>{itemText(item, item.title, t)}</Box>
        {said.text ? <Box className="h5-desk-card-text" translate="no" sx={{ ...clamp(3), fontSize: 14, lineHeight: 1.45 }}>{said.translate ? t(said.text) : itemText(lead, said.text, t)}</Box> : null}
        {command ? <Box translate="no" sx={theme => ({ ...clamp(2), mt: 0.75, px: 1, py: 0.5, borderRadius: 1, bgcolor: theme.ask.code, fontFamily: theme.ask.mono, fontSize: 12, wordBreak: 'break-all' })}>{command}</Box> : null}
      </ButtonBase>
      {primary || second ? (
        <Box className="h5-desk-card-actions" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1 }}>
          {primary}
          {second ? <Button className="h5-desk-card-open" size="small" onClick={() => onOpen(row.key)} sx={main}>{t(second)}</Button> : null}
        </Box>
      ) : null}
    </Box>
  );
}

export function DeskPhone({ desk, open, tab, notices }) {
  const { sections } = desk;
  const [fold, setFold] = useState({ done: false, earlier: false });
  const listRef = useDeskMotion();
  const select = key => desk.setSelected(key);
  const done = item => desk.ctx.act(item, 'Mark as done');
  const rows = sections[tab];
  return (
    <Box id="h5-attention-body" ref={listRef} className="h5-desk" data-tab={tab} sx={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', pb: 11 }}>
      <AttentionGuide ui={desk.ctx.ui} place="panel" active={open} />
      {notices}
      {tab === 'turn' ? (
        <>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, p: 1 }}>
            {desk.requests.length ? <Box sx={{ mx: -1.5 }}><Requests desk={desk} /></Box> : null}
            {rows.map(row => <Card key={row.key} desk={desk} row={row} onOpen={select} />)}
          </Box>
          {!rows.length && !desk.requests.length ? <Empty desk={desk} /> : null}
          <Done desk={desk} onOpen={select} onDone={done} fold={fold} setFold={setFold} />
        </>
      ) : (
        rows.length ? rows.map(row => <Row key={row.key} desk={desk} row={row} onOpen={select} onDone={done} />)
          : <Box sx={{ p: 3, textAlign: 'center', color: 'text.secondary', fontSize: 13 }}>{t('Nothing here')}</Box>
      )}
    </Box>
  );
}

// The task, or the steward, as a sub-page of the layer: a back arrow, the title and the More menu, then the pane.
export function DeskSubPage({ desk }) {
  const { ctx, row } = desk;
  const steward = desk.selected === STEWARD;
  const last = useRef(null); // what stays drawn while the page leaves
  if (steward) last.current = STEWARD;
  else if (row) last.current = row;
  const shown = steward ? STEWARD : row || last.current;
  return (
    <LayerSub id="h5-desk-page" surface="attention:task" open={steward || Boolean(row)} labelledBy="h5-desk-page-title" onExited={() => { last.current = null; }}>
      {shown ? (
        <>
          <Box component="header" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 56, px: 0.5, borderBottom: 1, borderColor: 'divider' }}>
            <IconButton id="h5-desk-back" {...named(t('Back'))} onClick={() => desk.setSelected(null)}><Icon name="back" size={22} /></IconButton>
            <Typography id="h5-desk-page-title" variant="h6" component="h2" translate="no" noWrap sx={{ flex: '1 1 auto', minWidth: 0, fontSize: 17 }}>{shown === STEWARD ? t('Steward') : itemText(shown.item, shown.item.title, t)}</Typography>
            {shown === STEWARD ? <><StewardWord ui={ctx.ui} /><StewardTalk ui={ctx.ui} sources={ctx.state.sources} /><StewardMore ui={ctx.ui} sources={ctx.state.sources} /></> : <More ctx={ctx} row={shown} />}
          </Box>
          {shown === STEWARD ? <StewardPane ui={ctx.ui} page={ctx.state} head={false} who={desk.who} /> : <DeskTask key={shown.key} ctx={ctx} row={shown} title={false} more={false} />}
        </>
      ) : null}
    </LayerSub>
  );
}
