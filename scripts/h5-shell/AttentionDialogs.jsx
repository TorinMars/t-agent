import { Fragment, useEffect, useRef, useState } from 'react';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import OutlinedInput from '@mui/material/OutlinedInput';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { DialogError, Reveal, api, deviceText, errorText, named, t, keep, confirmAsk } from './common.jsx';
import { baseOf } from './attention-feed.mjs';
import { DeviceTag } from './TaskDrawer.jsx';
import { Field } from './Form.jsx';
import TextField from './TextField.jsx';
import { Icon } from './Icons.jsx';
import { copyText } from './copy-text.mjs';
import {
  PRIORITIES, PRIORITY_LABELS, REMIND_STATUSES, STATUSES, STATUS_LABELS, childrenOf, contextFilePath, contextOf, engineOf, jumpBack, keyOf, readOnlyOf,
  onThisMachine, linkParts, safeLink, stepMove, timeline, WEEKDAYS, applyChange, isPaused, localInstanceOf, momentOf, momentTokens, tagItem, thenOf,
} from './attention-model.mjs';
import { undoOn } from './undoable-delete.mjs';
import {
  DURATIONS, FREQUENCIES, MIDNIGHT_ERROR, OCCASIONS, durationApplies, durationChoice, durationFromEnd, durationOn, formEnd, hasSchedule,
  scheduleFromForm, sessionTasks, actionEngine, yearlyOn, subdailyOn, subdailyDefault, SUBDAILY_FREQS, PROMPT_WAIT_MAX, ackBody, formFrequency,
  itemFrequency, needsAck, pauseOn, promptWaitOn, scheduleActions,
} from './attention-schedule.mjs';
import { TOP_LEVEL, changedOutside, deleteChildrenOn, editChanges, editForm, isDirty, parentOptions, reloadMerge, subtaskCount, timePassed } from './attention-edit.mjs';
import { MONTHS, lunarParts } from './calendar-model.mjs';
import { AttentionRuns } from './AttentionRuns.jsx';
import { AttentionGrant } from './AttentionGrant.jsx';
import { hasRuns, runsOn } from './attention-runs.mjs';
import { TOUCH, PRESS } from './theme.mjs';
import { itemText } from './keep.mjs';
import mapTaskLink from '../../lib/map-task-link.js';
import { screenDialog, useLeave } from './screen-dialog.mjs';

// The edit view of T-Attention ("Edit view" in docs/design/page-attention.md) and what it is made of: the context card, the history as a
// timeline, the "When" and "Then" fields of a schedule (also used by New event of the Calendar, AttentionCalendar.jsx) and "Discard changes?". The
// list itself is Attention.jsx, which opens `EditDialog`; the logic of the view is attention-edit.mjs. The texts of a task that both draw (the links in
// a read-only text, a schedule's words, a lunar date, the times) are here too, so the list imports them and nothing imports the list back.
// Its Delete follows "Deleting and undo" (docs/design/deleting-and-undo.md): a task without sub-tasks and without a script goes at once with Undo.

const MONO = 'ui-monospace, Menlo, monospace';
export const REASON_COLOR = { waiting_user: 'warning.light', review: 'info.light', failed: 'error.light' };
// A read-only text with its http(s) addresses as links (`linkParts`): a new tab, no referrer, never translated, broken anywhere. Never used inside
// an input.
const LINK_SX = { color: 'primary.light', overflowWrap: 'anywhere', wordBreak: 'break-word', textUnderlineOffset: 3, ...PRESS };
function Linked({ text }) {
  return (
    <span translate="no">
      {linkParts(text).map((part, index) => (part.url
        ? <Box component="a" key={index} className="h5-attention-text-link" href={part.url} target="_blank" rel="noopener noreferrer" translate="no" sx={LINK_SX}>{part.text}</Box>
        : part.text))}
    </span>
  );
}
// A lunar date ({ month, day, leap }) as text: in Chinese the month and day words of the dictionaries ("lunar month 10" and "lunar day 7" of
// i18n-zh-extra.js), else the numbers ("Lunar 10/7", "Lunar leap 6/1"). `prefix`: the word in front ('Lunar', 'lunar' or none); `short`: only the
// day word in Chinese, the month's on its first day (a calendar cell).
export function lunarText(value, { prefix = 'Lunar', short = false } = {}) {
  const parts = lunarParts(value);
  if (!parts) return '';
  const month = t(parts.month);
  if (month !== parts.month) {
    const words = short ? (parts.first ? month : t(parts.day)) : `${month}${t(parts.day)}`;
    return prefix ? `${t(prefix)}${words}` : words;
  }
  return prefix ? `${prefix} ${parts.numbers}` : parts.numbers;
}
// Tokens of a schedule line or a moment (`scheduleLine`, `momentTokens` of attention-model.mjs) as text: an English word is translated, a time or date
// is shown as it is, a lunar date in words (`lunarText`), and a session name is never translated.
export function Words({ tokens }) {
  return tokens.map((token, index) => (
    <Fragment key={index}>
      {index ? ' ' : ''}
      {typeof token === 'string' ? t(token) : token.lunar ? lunarText(token.lunar, { prefix: 'lunar' }) : token.name != null ? <span className="h5-attention-schedule-session" translate="no">{token.name}</span> : token.raw}
    </Fragment>
  ));
}
export const when = value => { const at = Date.parse(value || ''); return Number.isFinite(at) ? new Date(at).toLocaleString() : ''; };
// A call on one task of its own engine that is not an update: pause, resume or stop waiting (`POST <engine>/:id/<route>`). The answer's item replaces the row
// (the stream brings it too); a refusal is shown by the caller.
export async function scheduleCall(ui, entry, route, body = {}) {
  const engine = engineOf(entry);
  const data = await api('POST', `${baseOf(engine)}/${encodeURIComponent(entry.id)}/${route}`, body);
  const raw = data && data.item ? data.item : data && data.id != null ? data : null;
  if (raw) ui.actions.attentionShow(applyChange((ui.get().attention && ui.get().attention.items) || [], { kind: 'updated', item: tagItem(raw, engine) }));
  return raw;
}
export const SCHEDULE_ROUTES = { Pause: 'pause', Resume: 'resume', 'Stop waiting': 'stop-waiting' };
export const SCHEDULE_DONE = { Pause: 'Paused', Resume: 'Resumed', 'Stop waiting': 'Stopped waiting' };
export const SCHEDULE_FAILED = { Pause: 'Could not pause the task', Resume: 'Could not resume the task', 'Stop waiting': 'Could not stop waiting' };

// HH:mm in this device's time, 24 hours (the engine's own messages write the time the same way).
export const hhmm = value => { const at = Date.parse(value || ''); if (!Number.isFinite(at)) return ''; const date = new Date(at); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };
const clock = value => { const at = Date.parse(value || ''); return Number.isFinite(at) ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''; };
const dayLabel = day => { const at = Date.parse(`${day}T12:00:00`); return Number.isFinite(at) ? new Date(at).toLocaleDateString([], { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : day; };
const CODE = { m: 0, p: 1, borderRadius: 1, bgcolor: 'action.hover', typography: 'caption', fontFamily: MONO, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 160, overflowY: 'auto' };
const HEAD = { typography: 'caption', fontWeight: 500, color: 'text.secondary', mb: 0.25 };
const BODY = { typography: 'body2', overflowWrap: 'anywhere' };
const SMALL = { typography: 'caption', color: 'text.secondary' };

// THE place that opens a file named by a task's context (a file of this machine: the card checks context.host first). With the preview of any
// path (h5.js `ui.actions.openAnyPath`: GET /api/fs/content of the local Engine) every absolute path opens; without it a file opens in the file
// sheet when it lies inside the working directory of a task of this machine (h5.js `openLocalPath`), else only its path is shown. Returns the
// action, or null when the file cannot be opened here.
// A file of another engine's task (`engine`, 'remote:7') opens on that engine when it reads any path (h5.js `canOpenAnyPath`), else only its path shows.
export function contextFileAction(ui, absolute, engine = 'local') {
  if (!absolute) return null;
  if (engine !== 'local') return ui.actions.canOpenAnyPath && ui.actions.canOpenAnyPath(engine) ? () => ui.actions.openAnyPath(absolute, engine) : null;
  if (typeof ui.actions.openAnyPath === 'function') return () => ui.actions.openAnyPath(absolute);
  if (ui.actions.canOpenLocalPath && ui.actions.canOpenLocalPath(absolute)) return () => ui.actions.openLocalPath(absolute);
  return null;
}

// The context card at the top of the edit view: what the task is, how far it got, what it needs, the AI summary, where it runs, and the way back.
function ContextCard({ item, state, ui, onLeave }) {
  const readOnly = readOnlyOf(item);
  const context = contextOf(item);
  const [asking, setAsking] = useState(false);
  const pending = context.pending && context.pending.text ? context.pending : null;
  const files = Array.isArray(context.files) ? context.files.slice(0, 50) : [];
  const summary = context.summary && context.summary.text ? context.summary : null;
  // The host of the item's own engine (the `host` of its list); its way back is a task of that engine in the one task list.
  const engine = engineOf(item);
  const owner = ((state.attention && state.attention.engines) || []).find(entry => entry.key === engine);
  const localHost = owner ? owner.host : engine === 'local' ? state.attention && state.attention.host : null;
  const here = onThisMachine(context, localHost);
  // `groups`: this machine's tasks of the one list, by group; `tasks`: every row of the one list (another engine's task is found there)
  const jump = jumpBack(context, { sourceKey: engine, groups: state.taskList && state.taskList.groups, tasks: state.taskList && state.taskList.tasks, localHost, localInstance: localInstanceOf(state.sources) });
  const reply = String(context.last_reply || '').trim();
  const turns = Number(context.turns) || 0;
  const place = [context.cwd, context.branch].filter(Boolean);
  if (!context.goal && !reply && !pending && !files.length && !summary && !place.length && !jump) return null;
  const refresh = async () => {
    setAsking(true);
    try { await ui.actions.attentionSummarize(keyOf(item)); ui.notify(t('A new summary was asked for')); }
    catch (error) { ui.notify(`${t('Could not ask for a summary')}: ${errorText(error)}`, 'error'); }
    finally { setAsking(false); }
  };
  const go = async () => {
    if (jump.kind === 'terminal') { onLeave(); ui.actions.openRow(jump.taskId, { kind: 'terminal', id: jump.terminalId }); return; }
    ui.notify(t((await copyText(jump.command)) ? 'Resume command copied' : 'Could not copy. Select the text and copy it by hand'), 'success');
  };
  return (
    <Box id="h5-attention-context" sx={{ display: 'flex', flexDirection: 'column', gap: 2, p: 2, borderRadius: 1, border: 1, borderColor: 'divider' }}>
      {pending ? (
        <Box id="h5-attention-context-pending" sx={{ color: REASON_COLOR.waiting_user }}>
          <Box sx={{ ...HEAD, color: 'warning.light' }}>{t('Needs you')}</Box>
          <Box sx={{ ...BODY, whiteSpace: 'pre-wrap', color: 'text.primary' }}><Linked text={pending.text} /></Box>
          {pending.command ? <Box component="pre" id="h5-attention-context-command" translate="no" sx={{ ...CODE, mt: 0.75 }}>{pending.command}</Box> : null}
        </Box>
      ) : null}
      {summary ? (
        <Box id="h5-attention-context-summary">
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box sx={{ ...HEAD, flex: '1 1 auto', mb: 0 }}>{t('AI summary')}</Box>
            {readOnly ? null : <Button id="h5-attention-summary-refresh" size="small" disabled={asking} onClick={() => void refresh()}>{t('Refresh')}</Button>}
          </Box>
          <Box sx={{ ...BODY, whiteSpace: 'pre-line' }}><Linked text={summary.text} /></Box>
          <Box sx={SMALL}>{when(summary.at)}{summary.model ? ' \u00b7 ' : ''}<span translate="no">{summary.model || ''}</span></Box>
        </Box>
      ) : null}
      {context.goal ? (
        <Box id="h5-attention-context-goal">
          <Box sx={HEAD}>{t('Goal')}</Box>
          <Box sx={{ ...BODY, whiteSpace: 'pre-wrap', display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}><Linked text={context.goal} /></Box>
        </Box>
      ) : null}
      {reply || files.length || turns ? (
        <Box id="h5-attention-context-progress">
          <Box sx={HEAD}>{t('Progress')}</Box>
          {reply ? <Box sx={{ ...BODY, whiteSpace: 'pre-wrap', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}><Linked text={reply} /></Box> : null}
          <Box sx={{ ...SMALL, mt: 0.25 }}>
            {[when(context.turn_started_at || item.updated_at), turns ? `${t('Turns')}: ${turns}` : ''].filter(Boolean).join(' \u00b7 ')}
          </Box>
          {files.length && !here ? (
            <Box id="h5-attention-context-elsewhere" sx={{ ...SMALL, mt: 0.75, overflowWrap: 'anywhere' }}>{t(`These files are on ${context.host}; only their paths are shown here`)}</Box>
          ) : null}
          {files.length ? (
            <Box component="ul" id="h5-attention-context-files" aria-label={t('Changed files')} sx={{ listStyle: 'none', m: 0, mt: 0.75, p: 0 }}>
              {files.map(file => {
                const absolute = contextFilePath(context, file);
                const open = here ? contextFileAction(ui, absolute, engine) : null;
                const counts = (
                  <Box component="span" sx={{ flex: '0 0 auto', typography: 'caption', fontFamily: MONO }}>
                    <Box component="span" sx={{ color: 'success.light' }}>{`+${Number(file.added) || 0}`}</Box>{' '}
                    <Box component="span" sx={{ color: 'error.light' }}>{`\u2212${Number(file.deleted) || 0}`}</Box>
                  </Box>
                );
                const name = <Box component="span" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'caption', fontFamily: MONO, color: open ? 'primary.light' : 'text.secondary', textDecoration: open ? 'underline' : 'none', textUnderlineOffset: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }}><bdi>{file.path}</bdi></Box>;
                return (
                  <Box component="li" key={file.path} className="h5-attention-file" data-path={file.path} data-open={open ? 'true' : undefined}>
                    {open ? (
                      <ButtonBase onClick={() => { onLeave(); open(); }} title={keep(absolute)} sx={{ width: '100%', display: 'flex', gap: 1, alignItems: 'center', minHeight: 36, px: 0.5, borderRadius: 1, color: 'primary.light', 'html[data-input="touch"] &': { minHeight: 44 } }}>{name}{counts}</ButtonBase>
                    ) : (
                      <Box title={keep(absolute || file.path)} sx={{ display: 'flex', gap: 1, alignItems: 'center', minHeight: 32, px: 0.5 }}>{name}{counts}</Box>
                    )}
                  </Box>
                );
              })}
            </Box>
          ) : null}
        </Box>
      ) : null}
      {place.length ? (
        <Box id="h5-attention-context-place" translate="no" sx={{ ...SMALL, fontFamily: MONO, overflowWrap: 'anywhere' }}>
          {context.cwd || ''}{context.branch ? `${context.cwd ? ' \u00b7 ' : ''}${context.branch}` : ''}{context.host ? ` \u00b7 ${context.host}` : ''}
        </Box>
      ) : null}
      {jump ? (
        <Button id="h5-attention-jump" variant="outlined" onClick={() => void go()} sx={{ alignSelf: 'flex-start' }} title={jump.kind === 'copy' ? keep(jump.command) : undefined}>
          {t(jump.kind === 'terminal' ? 'Open terminal' : 'Copy resume command')}
        </Button>
      ) : null}
    </Box>
  );
}

// The history as a timeline: readable sentences with their times, grouped by day, the newest last.
function Timeline({ events, titleOf }) {
  if (events === null) return <LinearProgress aria-label={t('Loading…')} />;
  const days = timeline(events, titleOf);
  if (!days.length) return <Typography variant="body2" color="text.secondary">{t('No history yet')}</Typography>;
  return (
    <Box id="h5-attention-history">
      {days.map(day => (
        <Box key={day.day || 'none'} className="h5-attention-day" data-day={day.day}>
          <Box sx={{ ...HEAD, pt: 1 }}>{day.day ? dayLabel(day.day) : ''}</Box>
          <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {day.items.map(entry => (
              <Box component="li" key={entry.id} className="h5-attention-event" data-kind={entry.kind} sx={{ display: 'flex', gap: 1, py: 0.5, borderBottom: 1, borderColor: 'divider', typography: 'body2' }}>
                <Box component="span" sx={{ flex: '0 0 auto', color: 'text.secondary', fontVariantNumeric: 'tabular-nums', minWidth: 44 }}>{clock(entry.at)}</Box>
                <Box component="span" className="h5-attention-sentence" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                  {entry.joined ? t(`${entry.key} ${entry.text}`) : entry.text ? <>{`${t(entry.key)}: `}{entry.reason ? t(entry.text) : <Linked text={entry.text} />}</> : t(entry.key)}
                  {entry.actor && ['status', 'created', 'updated', 'deleted'].includes(entry.kind) ? <Box component="span" translate="no" sx={{ color: 'text.secondary' }}>{` \u00b7 ${entry.actor}`}</Box> : null}
                </Box>
              </Box>
            ))}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

// ── "When" and "Then" of the edit view ("Scheduled and recurring tasks" in docs/design/page-attention.md) ──

// The sessions a prompt can go to are those of the item's own engine. The task list knows the sessions of an open task; the others are read here when
// "Send a prompt to a session" is shown (`GET <tasks>/:id/terminals` of that engine) and kept for the page's life, so the row lines can name them too.
const sessionReads = new Map(); // engine key -> Map('<task id>' -> [{ id, title, agent }])
export const readsOf = engine => sessionReads.get(engine) || new Map();
const tasksBaseOf = engine => (engine === 'local' ? '/api/tasks' : /^remote:\d+$/.test(engine) ? `/api/remote-servers/${engine.slice(7)}/tasks` : null);
const MAX_SESSION_READS = 40;
function useSessionTasks(state, engine, active) {
  const [, setTick] = useState(0);
  const tasks = sessionTasks((state.taskList || {}).tasks, engine, readsOf(engine));
  const missing = tasks.filter(task => !task.sessions).slice(0, MAX_SESSION_READS).map(task => task.taskId);
  const base = tasksBaseOf(engine);
  useEffect(() => {
    if (!active || !base || !missing.length) return undefined;
    let live = true;
    const reads = readsOf(engine);
    sessionReads.set(engine, reads);
    void Promise.all(missing.map(id => api('GET', `${base}/${encodeURIComponent(id)}/terminals`)
      .then(rows => { reads.set(String(id), (Array.isArray(rows) ? rows : []).map(row => ({ id: String(row.terminal_id), title: row.title || '', agent: row.agent || null }))); })
      .catch(() => { reads.set(String(id), []); }))).then(() => { if (live) setTick(tick => tick + 1); });
    return () => { live = false; };
  }, [active, base, engine, missing.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return tasks;
}

const OVERLINE = { typography: 'overline', fontWeight: 500, lineHeight: 1.5, color: 'text.secondary', mt: 0.5 };
const PAIR = { display: 'flex', gap: 1.5, '& > *': { flex: '1 1 0', minWidth: 0 } };
const AGENT_LABEL = { claude: 'Claude', notebook: 'Notebook' };
// A day chip of "Every week": a round 40px toggle (44px on touch) with the day's letter; its accessible name is the day.
const DAY_SX = { width: 40, height: 40, minWidth: 40, p: 0, borderRadius: '50% !important', border: 1, borderColor: 'divider', typography: 'body2', fontWeight: 500, [TOUCH]: { width: 44, height: 44 } };
// The letter on a day chip: M T W T F S S in English; in Chinese the last character of the translated day name (the "one" of Monday's name, ...).
// Kept out of the dictionaries, where a bare "M" or "T" would change every such text of the page.
const dayLetter = day => { const name = t(day.long); return name !== day.long && name ? name.slice(-1) : day.letter; };
const SCRIPT_EXAMPLE = './scripts/backup.sh && git push'; // a placeholder that is code, never translated
const THEN_CHOICES = [
  ['remind', 'Remind me', 'The task comes back to To do and you are told as for Needs you'],
  ['prompt', 'Send a prompt to a session', 'At that time the prompt is typed into the session you pick, when it is idle'],
  ['script', 'Run a script', 'In the background, in the folder of the task you pick; the exit code and the log are kept'],
];
const WHEN_CHOICES = [['none', 'No date'], ['once', 'Once'], ['repeat', 'Repeats']];
const ENDS_CHOICES = [['never', 'Never'], ['on', 'On a date'], ['after', 'After N times']];

// "Next time: Mon 11-24 09:00 · Every Monday at 09:00": the owner engine's preview of the schedule in the form (`POST <engine>/schedule/preview`, 300 ms
// after the last change), or what the form still lacks. An engine that cannot preview (an older one, a read copy) shows nothing.
function useSchedulePreview(engine, form) {
  // The times only: an engine without `attention:duration` would refuse the length, and the preview does not depend on it.
  const made = form.when === undefined || form.when === 'none' ? null : scheduleFromForm({ ...form, then: 'remind', duration: '', allDay: false, endError: '' });
  const body = made && !made.error ? JSON.stringify(made.schedule) : '';
  const [answer, setAnswer] = useState(null);
  useEffect(() => {
    setAnswer(null);
    if (!body) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      api('POST', `${baseOf(engine)}/schedule/preview`, { schedule: JSON.parse(body) })
        .then(data => { if (live) setAnswer(data && typeof data === 'object' ? data : null); })
        .catch(error => { if (live) setAnswer(error.status === 400 && error.data ? { error: error.data.message || error.message } : null); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [engine, body]);
  if (made && made.error) return { error: made.error };
  return answer;
}

// The date of a yearly rule: Solar | Lunar, Month and Day (native selects: a lunar month and day by their Chinese words, else by number), "Leap month"
// (lunar only: a checkbox, since the form is saved with a button) and the year it began ("Birth year" for a birthday). `values`: { calendar, month,
// day, leap, year } as strings and a boolean; `put(key, value)` changes one. `occasion` names the year field; `ids` is the prefix of the field ids.
const lunarMonthName = (n, leap) => { const key = `lunar ${leap ? 'leap ' : ''}month ${n}`; const word = t(key); return word !== key ? word : String(n); };
const lunarDayName = n => { const key = `lunar day ${n}`; const word = t(key); return word !== key ? word : String(n); };
export function YearlyFields({ ids, values, put, occasion }) {
  const lunar = values.calendar === 'lunar';
  const days = lunar ? 30 : 31;
  return (
    <>
      <Box id={`${ids}-calendar-title`} sx={OVERLINE}>{t('Calendar')}</Box>
      <ToggleButtonGroup id={`${ids}-calendar`} exclusive fullWidth size="small" value={values.calendar} aria-labelledby={`${ids}-calendar-title`} onChange={(event, value) => { if (value) put('calendar', value); }}>
        <ToggleButton value="solar" data-value="solar">{t('Solar')}</ToggleButton>
        <ToggleButton value="lunar" data-value="lunar">{t('Lunar')}</ToggleButton>
      </ToggleButtonGroup>
      <Box sx={{ ...PAIR, '& > *': { flex: '1 1 0', minWidth: 0 } }}>
        <TextField id={`${ids}-month`} select label={t('Month')} size="small" value={values.month} onChange={event => put('month', event.target.value)} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
          {MONTHS.map(month => <option key={month.n} value={String(month.n)}>{lunar ? lunarMonthName(month.n, values.leap) : t(month.long)}</option>)}
        </TextField>
        <TextField id={`${ids}-day`} select label={t('Day')} size="small" value={values.day} onChange={event => put('day', event.target.value)} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
          {Array.from({ length: days }, (unused, index) => index + 1).map(day => <option key={day} value={String(day)}>{lunar ? lunarDayName(day) : String(day)}</option>)}
        </TextField>
        <TextField
          id={`${ids}-year`} label={t(occasion === 'birthday' ? 'Birth year' : 'Year it began')} size="small" type="number" value={values.year} onChange={event => put('year', event.target.value)}
          placeholder={t('Optional')} slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: 1900, max: 2100, inputMode: 'numeric' } }}
        />
      </Box>
      {lunar ? (
        <FormControlLabel
          id={`${ids}-leap-row`} sx={{ mx: 0, alignItems: 'flex-start', '& .MuiCheckbox-root': { mt: -0.75, ml: -1 } }}
          control={<Checkbox size="small" checked={Boolean(values.leap)} onChange={event => put('leap', event.target.checked)} slotProps={{ input: { id: `${ids}-leap` } }} />}
          label={<Box><Box sx={{ typography: 'body1' }}>{t('Leap month')}</Box><Box sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Only when the date is in a leap month')}</Box></Box>}
        />
      ) : null}
    </>
  );
}

// Duration, Ends at and All day ("Duration and all day" in docs/design/page-attention-calendar.md): the Duration select (Not set, 15 min ... 3 hours,
// Custom… with a minutes field) and the "Ends at" time follow each other; an end that is not after the start (it would be after midnight) is refused
// with a line under them, and so is a start and duration that pass midnight. "All day" is a checkbox (the form is saved with a button): it hides the
// time, the duration and the end (the reminder keeps its time, 09:00 for a new one).
// The Duration select keeps its label shrunk: "Not set" is the empty value, and without it the label is drawn over the text.
export function DurationFields({ form, setForm }) {
  const put = patch => setForm(current => ({ ...current, ...patch }));
  const choice = durationChoice(form);
  const derived = formEnd(form);
  const end = form.endInput != null ? form.endInput : derived || '';
  const error = form.allDay ? '' : form.endError || (derived === null ? MIDNIGHT_ERROR : '');
  return (
    <Box id="h5-attention-duration-row" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      {form.allDay ? null : (
        <Box sx={PAIR}>
          <TextField
            id="h5-attention-duration" select label={t('Duration')} size="small" value={choice} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
            onChange={event => { const value = event.target.value; put(value === 'custom' ? { durationCustom: true, duration: form.duration || '60', endInput: null, endError: '' } : { durationCustom: false, duration: value, endInput: null, endError: '' }); }}
          >
            {DURATIONS.map(entry => <option key={entry.value} value={entry.value}>{t(entry.label)}</option>)}
          </TextField>
          <TextField
            id="h5-attention-ends-at" label={t('Ends at')} size="small" type="time" value={end} slotProps={{ inputLabel: { shrink: true } }}
            onChange={event => {
              const value = event.target.value;
              if (!value) { put({ duration: '', durationCustom: false, endInput: null, endError: '' }); return; }
              const made = durationFromEnd(form, value);
              put(made.error ? { endInput: value, endError: made.error } : { duration: made.duration, durationCustom: !DURATIONS.some(entry => entry.value === made.duration), endInput: null, endError: '' });
            }}
          />
        </Box>
      )}
      {!form.allDay && choice === 'custom' ? (
        <TextField
          id="h5-attention-duration-minutes" label={t('Minutes')} size="small" type="number" value={form.duration} sx={{ maxWidth: 200 }}
          onChange={event => put({ duration: event.target.value, endInput: null, endError: '' })} slotProps={{ htmlInput: { min: 1, max: 1439, inputMode: 'numeric' } }}
        />
      ) : null}
      {error ? <Box id="h5-attention-duration-error" role="alert" sx={{ typography: 'body2', color: 'error.light' }}>{t(error)}</Box> : null}
      <FormControlLabel
        id="h5-attention-all-day-row" sx={{ mx: 0, '& .MuiCheckbox-root': { ml: -1 } }}
        control={<Checkbox size="small" sx={{ [TOUCH]: { p: '12px' } }} checked={Boolean(form.allDay)} onChange={event => put({ allDay: event.target.checked, endInput: null, endError: '' })} slotProps={{ input: { id: 'h5-attention-all-day' } }} />}
        label={t('All day')}
      />
    </Box>
  );
}

// `fixed`: the New event dialog (AttentionCalendar.jsx) chose Once or Repeats with its own chips, so the When toggle is left out. `yearly`: the item's
// engine takes yearly rules (`yearlyOn`); "Every year" is offered then, or when the item already has one. `duration`: the engine takes a duration and
// all day (`durationOn`); the Duration row is shown then (or when the item already has one), for Once and for a repeat that is no birthday. `subdaily`: the
// engine takes "Every N minutes" and "Every N hours" (`subdailyOn`), offered then or when the item already has such a rule.
export function ScheduleFields({ form, setForm, item, state, fixed = false, yearly = false, duration = false, subdaily = false }) {
  const engine = engineOf(item);
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  // A new start moves the end with it (the duration stays); a refused end typed before is dropped.
  const setStart = key => event => setForm(current => ({ ...current, [key]: event.target.value, endInput: null, endError: '' }));
  const timing = (duration || Boolean(form.duration) || Boolean(form.allDay)) && durationApplies(form);
  const allDay = timing && form.allDay;
  const put = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const preview = useSchedulePreview(engine, form);
  // The sessions and tasks of the engine the saved action names (another engine's, with the tasks on the main engine), else of the item's engine.
  const taskEngine = actionEngine(form.actionInstance, (state.taskList || {}).tasks, engine);
  const tasks = useSessionTasks(state, taskEngine, form.when !== 'none' && form.then === 'prompt');
  const deviceRow = taskEngine !== engine ? ((state.taskList || {}).tasks || []).find(row => row && row.source === taskEngine && row.device) : null;
  const onDevice = taskEngine !== engine ? (deviceRow ? deviceRow.device.name || deviceRow.device.label || '' : t('another device')) : '';
  const listed = tasks.some(task => (task.sessions || []).some(session => `${task.taskId}|${session.id}` === form.session));
  const next = preview && Array.isArray(preview.next) && preview.next.length ? momentOf(preview.next[0]) : null;
  const frequency = formFrequency(form);
  return (
    <Box id="h5-attention-schedule" component="section" aria-label={t('When')} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {fixed ? null : (
        <>
          <Box id="h5-attention-when-title" sx={OVERLINE}>{t('When')}</Box>
          <ToggleButtonGroup
            id="h5-attention-when" exclusive fullWidth size="small" value={form.when} aria-labelledby="h5-attention-when-title"
            onChange={(event, value) => { if (value) put('when', value); }}
          >
            {WHEN_CHOICES.map(([value, label]) => <ToggleButton key={value} value={value} data-value={value}>{t(label)}</ToggleButton>)}
          </ToggleButtonGroup>
        </>
      )}
      {form.when === 'once' ? (
        <Box sx={PAIR}>
          <TextField id="h5-attention-once-date" label={t('Date')} size="small" type="date" value={form.onceDate} onChange={set('onceDate')} slotProps={{ inputLabel: { shrink: true } }} />
          {allDay ? null : <TextField id="h5-attention-once-time" label={t('Time')} size="small" type="time" value={form.onceTime} onChange={setStart('onceTime')} slotProps={{ inputLabel: { shrink: true } }} />}
        </Box>
      ) : null}
      {form.when === 'once' && timing ? <DurationFields form={form} setForm={setForm} /> : null}
      {form.when === 'repeat' ? (
        <>
          <Box sx={PAIR}>
            <TextField
              id="h5-attention-repeat-freq" select label={t('Repeats')} size="small" value={form.freq} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
              onChange={event => { const freq = event.target.value; setForm(current => ({ ...current, freq, ...(SUBDAILY_FREQS.has(freq) && current.freq !== freq ? { subInterval: subdailyDefault(freq) } : {}) })); }}
            >
              {FREQUENCIES.filter(entry => (entry.value !== 'yearly' || yearly || form.freq === 'yearly') && (!SUBDAILY_FREQS.has(entry.value) || subdaily || form.freq === entry.value)).map(entry => <option key={entry.value} value={entry.value}>{t(entry.label)}</option>)}
            </TextField>
            {allDay || SUBDAILY_FREQS.has(form.freq) ? null : <TextField id="h5-attention-repeat-time" label={t('At')} size="small" type="time" value={form.time} onChange={setStart('time')} slotProps={{ inputLabel: { shrink: true } }} />}
          </Box>
          {timing ? <DurationFields form={form} setForm={setForm} /> : null}
          {form.freq === 'weekly' ? (
            <ToggleButtonGroup
              id="h5-attention-repeat-days" value={form.days} aria-label={t('Days of the week')} onChange={(event, value) => put('days', value.map(Number).sort((a, b) => a - b))}
              sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, '& .MuiToggleButtonGroup-grouped': { m: 0, border: 1, borderColor: 'divider' } }}
            >
              {WEEKDAYS.map(day => (
                <ToggleButton
                  key={day.n} value={day.n} data-day={day.n} {...named(t(day.long))}
                  sx={theme => ({ ...DAY_SX, '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'primary.main', color: 'primary.contrastText', borderColor: `${theme.palette.primary.main} !important` } })}
                ><span translate="no">{dayLetter(day)}</span></ToggleButton>
              ))}
            </ToggleButtonGroup>
          ) : null}
          {form.freq === 'monthly' ? (
            <TextField id="h5-attention-repeat-day" label={t('Day of the month')} size="small" type="number" value={form.day} onChange={set('day')} helperText={t('A month without that day uses its last day')} slotProps={{ htmlInput: { min: 1, max: 31, inputMode: 'numeric' } }} />
          ) : null}
          {form.freq === 'yearly' ? (
            <>
              <TextField id="h5-attention-repeat-occasion" select label={t('What it is')} size="small" value={form.occasion} onChange={set('occasion')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
                {OCCASIONS.map(entry => <option key={entry.value} value={entry.value}>{t(entry.label)}</option>)}
              </TextField>
              <YearlyFields
                ids="h5-attention-repeat-yearly" occasion={form.occasion}
                values={{ calendar: form.calendar, month: form.month, day: form.yearDay, leap: form.leap, year: form.year }}
                put={(key, value) => put(key === 'day' ? 'yearDay' : key, value)}
              />
            </>
          ) : null}
          {SUBDAILY_FREQS.has(form.freq) ? (
            <TextField
              id="h5-attention-repeat-sub-interval" label={t(form.freq === 'minutes' ? 'Every how many minutes' : 'Every how many hours')} size="small" type="number" value={form.subInterval} onChange={set('subInterval')}
              helperText={t(form.freq === 'minutes' ? 'At least 5 minutes. The first time is when you save.' : 'The first time is when you save.')}
              slotProps={{ htmlInput: { min: form.freq === 'minutes' ? 5 : 1, max: form.freq === 'minutes' ? 1440 : 168, inputMode: 'numeric' } }}
            />
          ) : null}
          {form.freq === 'every' ? (
            <TextField id="h5-attention-repeat-interval" label={t('Every how many days')} size="small" type="number" value={form.interval} onChange={set('interval')} slotProps={{ htmlInput: { min: 1, max: 365, inputMode: 'numeric' } }} />
          ) : null}
          <Box sx={PAIR}>
            <TextField id="h5-attention-repeat-ends" select label={t('Ends')} size="small" value={form.endsKind} onChange={set('endsKind')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
              {ENDS_CHOICES.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            </TextField>
            {SUBDAILY_FREQS.has(form.freq) ? null : <TextField id="h5-attention-repeat-starts" label={t('Starts')} size="small" type="date" value={form.starts} onChange={set('starts')} slotProps={{ inputLabel: { shrink: true } }} />}
          </Box>
          {form.endsKind === 'on' ? <TextField id="h5-attention-repeat-ends-date" label={t('End date')} size="small" type="date" value={form.endsDate} onChange={set('endsDate')} slotProps={{ inputLabel: { shrink: true } }} /> : null}
          {form.endsKind === 'after' ? <TextField id="h5-attention-repeat-ends-count" label={t('Times')} size="small" type="number" value={form.endsCount} onChange={set('endsCount')} slotProps={{ htmlInput: { min: 1, max: 9999, inputMode: 'numeric' } }} /> : null}
        </>
      ) : null}
      {form.when !== 'none' && preview ? (
        <Box id="h5-attention-schedule-next" role="status" data-error={preview.error ? 'true' : undefined} sx={{ typography: 'body2', color: preview.error ? 'error.light' : 'primary.light', overflowWrap: 'anywhere' }}>
          {preview.error ? t(preview.error) : next ? (
            <>{`${t('Next time')}: `}<Words tokens={momentTokens(next)} />{form.when === 'repeat' && preview.text ? <>{' · '}{t(preview.text)}</> : null}</>
          ) : t('Nothing left to run')}
        </Box>
      ) : null}
      {/* A prompt that runs more than 24 times a day: said at once under the rule, with the same sentence as the engine's (`formFrequency`). */}
      {frequency ? (
        <Box id="h5-attention-schedule-frequent" role="status" sx={{ typography: 'body2', color: 'warning.light', display: 'flex', alignItems: 'flex-start', gap: 1 }}>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="warning" size={16} /></Box>
          <span>{t(frequency.message)}</span>
        </Box>
      ) : null}
      {timePassed(form) ? (
        <Box id="h5-attention-schedule-past" role="status" sx={{ typography: 'body2', color: 'warning.light', display: 'flex', alignItems: 'flex-start', gap: 1 }}>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="warning" size={16} /></Box>
          <span>{t('This time has passed. It will remind you at once.')}</span>
        </Box>
      ) : null}
      {form.when !== 'none' ? (
        <>
          <Box id="h5-attention-then-title" sx={OVERLINE}>{t('Then')}</Box>
          <RadioGroup id="h5-attention-then" aria-labelledby="h5-attention-then-title" value={form.then} onChange={set('then')} sx={{ gap: 1 }}>
            {THEN_CHOICES.map(([value, label, hint]) => (
              <FormControlLabel
                key={value} value={value} control={<Radio size="small" inputProps={{ 'data-value': value }} />} sx={{ alignItems: 'flex-start', mx: 0, '& .MuiRadio-root': { mt: -0.75, ml: -1 } }}
                label={<Box><Box sx={{ typography: 'body1' }}>{t(label)}</Box><Box sx={{ typography: 'caption', color: 'text.secondary' }}>{t(hint)}</Box></Box>}
              />
            ))}
          </RadioGroup>
          {form.then === 'prompt' ? (
            <>
              <TextField
                id="h5-attention-then-session" select label={t('Session')} size="small" value={form.session} onChange={set('session')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
                helperText={tasks.length ? null : t('No sessions of this device are in the task list')}
              >
                <option value="">{t('Choose a session')}</option>
                {form.session && !listed ? <option value={form.session}>{t('The saved session')}</option> : null}
                {tasks.map(task => (
                  <optgroup key={task.taskId} label={keep(task.title)}>
                    {task.sessions === null ? <option disabled value={`loading:${task.taskId}`}>{t('Loading…')}</option> : null}
                    {(task.sessions || []).map(session => (
                      <option key={session.id} value={`${task.taskId}|${session.id}`} translate={session.title ? 'no' : undefined}>{session.title || AGENT_LABEL[session.agent] || t('Session')}</option>
                    ))}
                  </optgroup>
                ))}
              </TextField>
              <Field id="h5-attention-then-prompt" label="Prompt" value={form.prompt} onChange={set('prompt')} multiline minRows={3} maxRows={10} htmlInput={{ maxLength: 4000 }} />
              {/* How long a busy session is waited for (an engine without `attention:prompt-delivery` has no wait and no field). */}
              {promptWaitOn(state.sources, taskEngine) !== false ? (
                <TextField
                  id="h5-attention-then-wait" label={t('Wait for a busy session (minutes)')} size="small" type="number" value={form.waitMin} onChange={set('waitMin')}
                  helperText={t('The prompt waits this long for the session to be idle. 0 sends it only when the session is idle.')}
                  slotProps={{ htmlInput: { min: 0, max: PROMPT_WAIT_MAX, inputMode: 'numeric' } }} sx={{ maxWidth: 260 }}
                />
              ) : null}
            </>
          ) : null}
          {/* Run a script: in a new terminal of a task of the item's own engine (its folder, the person's shell); the person sets it here (an
              agent may set it with the CLI; a refusal of the server shows in the error line). */}
          {form.then === 'script' ? (
            <>
              <TextField
                id="h5-attention-then-task" select label={t('In task')} size="small" value={form.scriptTask} onChange={set('scriptTask')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
                helperText={onDevice ? t('Runs on {1}').replace('{1}', onDevice) : tasks.length ? null : t('No tasks of this device are in the task list')}
              >
                <option value="">{t('Choose a task')}</option>
                {form.scriptTask && !tasks.some(task => String(task.taskId) === form.scriptTask) ? <option value={form.scriptTask}>{t('The saved task')}</option> : null}
                {tasks.map(task => <option key={task.taskId} value={String(task.taskId)} translate="no">{task.title}</option>)}
              </TextField>
              <Field
                id="h5-attention-then-script" label="Script" value={form.script} onChange={set('script')} multiline minRows={2} maxRows={10} placeholder={SCRIPT_EXAMPLE}
                htmlInput={{ maxLength: 4000, translate: 'no', autoCorrect: 'off' }} sx={{ '& textarea': { typography: 'body2', fontFamily: MONO } }}
              />
              <TextField
                id="h5-attention-then-timeout" label={t('Stop after (minutes)')} size="small" type="number" value={form.timeoutMin} onChange={set('timeoutMin')}
                slotProps={{ htmlInput: { min: 1, max: 720, inputMode: 'numeric' } }} sx={{ maxWidth: 200 }}
              />
            </>
          ) : null}
        </>
      ) : null}
    </Box>
  );
}

// The fields of a read-only task: everything inside is disabled, the layout is as without it.
const Locked = ({ on, children }) => (on ? <Box component="fieldset" disabled className="h5-attention-locked" sx={{ display: 'contents' }}>{children}</Box> : children);

// The edit view of one task ("Edit view" in docs/design/page-attention.md). The form starts from the item; Save sends only the changed fields (PATCH).
// The order: Title; Status, Priority and Due date; When / Then; Notes; "More" (folded: link, custom status, result, parent); Sub-tasks, Runs, History.
// While the form has edits a press outside does nothing, and Escape, Close, Cancel and Back ask "Discard changes?". When the task changes on its engine
// meanwhile, a notice line offers Reload (the fields the person did not touch take the new values). The history is read when it opens.
// `owner`: the engine entry of the item's engine; a read copy of an offline engine says since when it is as shown, and that its history is kept there.
export function EditDialog({ item, items, fields, movable, tag, owner, state, wide, ui, onClose, onLeave, onOpen, onMove, held, unsavedRef }) {
  const key = keyOf(item);
  const readOnly = readOnlyOf(item); // read the task only: no Save, no Delete, nothing else that changes it
  // "When" and "Then" for an engine whose items carry a schedule (an older engine's edit view has neither).
  const timed = hasSchedule(items.filter(entry => engineOf(entry) === engineOf(item)));
  const shape = { timed, fields: Boolean(fields) };
  const [opened, setOpened] = useState(item); // the item as the form started from it: Save compares the form with this, not with the live item
  const [form, setForm] = useState(() => editForm(item, shape));
  const [events, setEvents] = useState(null); // null: loading
  const [elsewhere, setElsewhere] = useState(false); // the answer is the copy here: the history is on the item's own engine
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [childMode, setChildMode] = useState('lift'); // what the delete does with the sub-tasks
  const [moreOpen, setMoreOpen] = useState(false); // for as long as this dialog is open only
  const [adding, setAdding] = useState(false);
  const [subTitle, setSubTitle] = useState('');
  const addButton = useRef(null); // the focus goes back to it when the field closes
  const closedField = useRef(false);
  useEffect(() => { if (!adding && closedField.current) { closedField.current = false; if (addButton.current) addButton.current.focus(); } }, [adding]);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    ui.actions.attentionDetail(key).then(data => { if (live) { setEvents(Array.isArray(data && data.events) ? data.events : []); setElsewhere(Boolean(data && data.copy)); } }).catch(() => { if (live) setEvents([]); });
    return () => { live = false; };
  }, [key, item.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const dirty = isDirty(opened, form, timed);
  // Whether closing the view now would lose something (Attention.jsx leaves it open then).
  if (unsavedRef) unsavedRef.current = dirty || busy || confirming || Boolean(subTitle.trim());
  const changed = changedOutside(opened, item, shape);
  const reload = () => { const merged = reloadMerge(opened, item, form, shape); setForm(merged.form); setOpened(merged.opened); };
  // `next` is what follows "Discard" (close, open a sub-task, go to the map).
  const discardThen = next => { void askDiscard('Your edits to this task are not saved.').then(sure => { if (sure) next(); }); };
  // Close asks first when there are edits ("Discard changes?"); a press on the backdrop does nothing then.
  // On a phone it goes back up before the owner removes it (screen-dialog.mjs).
  const sheet = useLeave(!wide);
  const close = () => sheet.leave(onClose);
  const requestClose = (event, reason) => {
    if (!dirty) { close(); return; }
    if (reason === 'backdropClick') return;
    discardThen(close);
  };
  const save = async event => {
    if (event) event.preventDefault();
    if (busy || readOnly) return;
    const made = timed ? scheduleFromForm(form) : null;
    if (made && made.error) { setError(t(made.error)); return; }
    const changes = editChanges(opened, form, timed);
    let body = Object.keys(changes).length ? changes : null;
    if (!body) { close(); return; }
    if (body.title !== undefined && !body.title) { setError(t('The title cannot be empty')); return; }
    // A prompt that runs more than 24 times a day asks once before it is saved ("Save anyway" is the acknowledgement); a saved acknowledgement of the same frequency counts.
    const often = timed && (body.schedule !== undefined || body.then_action !== undefined) ? formFrequency(form) : null;
    const acknowledged = Boolean(thenOf(opened).frequency_ack_at) && (itemFrequency(opened) || {}).runs_per_day === (often || {}).runs_per_day;
    if (often && !form.ack && !acknowledged) {
      setBusy(true);
      const sure = await ui.confirm({ title: t('This prompt runs often'), body: [t(often.message)], confirmLabel: t('Save anyway') });
      setBusy(false);
      if (!sure) return;
      body = editChanges(opened, { ...form, ack: new Date().toISOString() }, timed);
    }
    setBusy(true);
    setError('');
    try { await ui.actions.attentionUpdate(key, body); ui.notify(t('Saved'), 'success'); close(); }
    catch (failure) { setError(`${t('Could not save')}: ${errorText(failure)}`); } // the server's message (a link that is not http(s), ...)
    finally { setBusy(false); }
  };
  const acknowledge = async () => {
    setBusy(true);
    try { await ui.actions.attentionUpdate(key, ackBody(item)); ui.notify(t('Saved'), 'success'); }
    catch (failure) { setError(`${t('Could not save')}: ${errorText(failure)}`); }
    finally { setBusy(false); }
  };
  // Pause, Resume and Stop waiting (the same calls as the row buttons); the edit view's form is not touched.
  const scheduleStep = async name => {
    setBusy(true);
    setError('');
    try { await scheduleCall(ui, item, SCHEDULE_ROUTES[name]); ui.notify(t(SCHEDULE_DONE[name]), 'success'); }
    catch (failure) { setError(`${t(SCHEDULE_FAILED[name])}: ${errorText(failure)}`); }
    finally { setBusy(false); }
  };
  const stateActions = timed && !item.copy ? scheduleActions(item, { canPause: pauseOn(state.sources, engineOf(item)) !== false }) : [];
  const subCount = fields ? subtaskCount(items, item) : 0;
  // The choice for the sub-tasks needs an engine that takes ?children=; an older one keeps today's flow (confirm, then its 409 message).
  const choosing = subCount > 0 && deleteChildrenOn(state.sources, engineOf(item)) === true && !(owner && owner.offline);
  const remove = async () => {
    setBusy(true);
    try { await ui.actions.attentionDelete(key, choosing ? { children: childMode } : undefined); setConfirming(false); ui.notify(t('Task deleted'), 'success'); close(); }
    catch (failure) {
      // A task with sub-tasks is refused (409 HAS_CHILDREN) by an engine that cannot move or delete them with it.
      const children = failure.status === 409 && failure.data && failure.data.error === 'HAS_CHILDREN';
      setError(children ? t('Delete or move its sub-tasks first') : `${t('Could not delete')}: ${errorText(failure)}`);
      setConfirming(false);
    }
    finally { setBusy(false); }
  };
  // Delete with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): a task without sub-tasks and without a script goes at once, and the
  // capsule "Task deleted" offers Undo. The question stays for the rest (the sub-tasks' choice, a script's permissions, a copy whose owner is away,
  // an engine without the route), and it comes too when the engine refuses.
  const askFirst = subCount > 0 || Boolean(item.copy) || (thenOf(item) || {}).kind === 'script' || undoOn(state.sources, engineOf(item), 'attention-task') === false;
  const removeNow = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await ui.undoableDelete.run({
        text: t('Task deleted'),
        remove: () => ui.actions.attentionDeleteUndoable(key),
        restore: () => ui.actions.attentionUndoDelete(key),
        fallback: { open: () => setConfirming(true) },
      });
      if (result.removed) close();
    } catch (failure) { setError(`${t('Could not delete')}: ${errorText(failure)}`); }
    finally { setBusy(false); }
  };
  const addSubtask = async () => {
    const title = subTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    try { await ui.actions.attentionCreate({ title, parent_id: item.id }, engineOf(item)); setSubTitle(''); setError(''); } // the field stays open for the next one (Escape closes it)
    catch (failure) { setError(`${t('Could not save')}: ${errorText(failure)}`); }
    finally { setBusy(false); }
  };
  const link = safeLink(item.link_url);
  // The way back to the topic this task is linked to (`meta.mindmap`, docs/design/mind-map-task-links.md). It leaves the panel, so edits are asked about first.
  const mapTarget = mapTaskLink.cleanMapRef(item.meta && item.meta.mindmap);
  const viewInMap = () => {
    const go = () => { onLeave(); void ui.actions.openMindmap(mapTarget); };
    if (dirty) discardThen(go); else go();
  };
  const children = fields ? childrenOf(items, key) : [];
  const options = fields ? parentOptions(items, item) : []; // the tasks of its own engine only
  const titleOf = id => { const found = items.find(entry => entry.id === id && engineOf(entry) === engineOf(item)); return found ? found.title : ''; };
  const parentOption = form.parent_id === '' || form.parent_id === undefined ? null
    : options.find(option => String(option.id) === String(form.parent_id)) || { id: form.parent_id, title: titleOf(Number(form.parent_id)) || String(form.parent_id), path: '', finished: false };
  // Scheduled and recurring tasks are listed by time, so a move changes nothing on screen: no Move buttons.
  const steps = movable && !item.schedule ? [['up', 'Move up'], ['down', 'Move down'], ['top', 'Move to top']].map(([step, label]) => ({ step, label, move: stepMove(items, key, step) })) : [];
  return (
    // The same edit view on both layouts, in the one dialog pattern: a centred "sm" dialog on a wide screen, full screen on a phone. A form: Enter in a
    // one-line field saves, Escape closes (asks first with edits); the title row has the close button, the actions row Delete (error colour, at the
    // start), Cancel and Save.
    <Dialog
      open={sheet.open && held.open} onClose={requestClose} {...screenDialog(!wide)} fullWidth maxWidth="sm" aria-labelledby="h5-attention-edit-title" id="h5-attention-edit"
      slotProps={{ transition: { onExited: () => { held.slotProps.transition.onExited(); sheet.onExited(); } }, paper: { component: 'form', noValidate: true, onSubmit: event => void save(event), sx: wide ? null : { pt: 'env(safe-area-inset-top)', pb: 'env(safe-area-inset-bottom)' } } }}
    >
      <DialogTitle component="div" sx={{ display: 'flex', alignItems: 'center', gap: 1, pr: 1, py: 1 }}>
        <Typography id="h5-attention-edit-title" variant="h6" component="h2" sx={{ flex: '0 1 auto' }}>{t('Edit task')}</Typography>
        {tag ? <Box id="h5-attention-edit-engine" sx={{ display: 'inline-flex', minWidth: 0 }}><DeviceTag device={tag} /></Box> : null}
        <Box sx={{ flex: '1 1 auto' }} />
        <IconButton id="h5-attention-edit-close" {...named(t('Close'))} onClick={() => requestClose()}><Icon name="close" size={22} /></IconButton>
      </DialogTitle>
      {changed ? (
        <Box id="h5-attention-edit-reload" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 3, pr: 1, py: 0.5, bgcolor: 'notice.main', color: 'notice.contrastText', typography: 'body2' }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('This task changed while you were editing')}</Box>
          <Button id="h5-attention-edit-reload-button" size="small" color="inherit" onClick={reload} sx={{ flex: '0 0 auto' }}>{t('Reload')}</Button>
        </Box>
      ) : null}
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 3 }}>
        <ContextCard item={item} state={state} ui={ui} onLeave={onLeave} />
        {/* A frequent prompt nobody has acknowledged yet: a notice that stays until "I understand" (the person's own acknowledgement; an agent's token cannot make it). */}
        {timed && !readOnly && needsAck(item) ? (
          <Box id="h5-attention-edit-frequent" role="alert" sx={{ p: 2, borderRadius: 1, border: 1, borderColor: 'warning.main', color: 'warning.light', display: 'flex', flexDirection: 'column', gap: 1, ...BODY }}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
              <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="warning" size={18} /></Box>
              <span>{t(itemFrequency(item).message)}</span>
            </Box>
            <Box><Button id="h5-attention-edit-frequent-ack" size="small" color="inherit" variant="outlined" disabled={busy} onClick={() => void acknowledge()}>{t('I understand')}</Button></Box>
          </Box>
        ) : null}
        {REMIND_STATUSES.includes(item.status) && item.attention_reason && !(contextOf(item).pending && contextOf(item).pending.text) ? (
          <Box id="h5-attention-edit-reason" sx={{ p: 2, borderRadius: 1, border: 1, borderColor: REASON_COLOR[item.status], color: REASON_COLOR[item.status], ...BODY, whiteSpace: 'pre-wrap' }}><Linked text={item.attention_reason} /></Box>
        ) : null}
        <Locked on={readOnly}>
        <Field id="h5-attention-edit-name" label="Title" value={form.title} onChange={set('title')} htmlInput={{ maxLength: 300 }} />
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', '& > *': { flex: '1 1 140px' } }}>
            <TextField id="h5-attention-edit-status" select label={t('Status')} size="small" value={form.status} onChange={set('status')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
              {STATUSES.map(status => <option key={status} value={status}>{t(STATUS_LABELS[status])}</option>)}
            </TextField>
            <TextField id="h5-attention-edit-priority" select label={t('Priority')} size="small" value={form.priority} onChange={set('priority')} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
              {PRIORITIES.map(priority => <option key={priority} value={priority}>{t(PRIORITY_LABELS[priority])}</option>)}
            </TextField>
            <TextField id="h5-attention-edit-due" label={t('Due date')} size="small" type="date" value={form.due_date} onChange={set('due_date')} slotProps={{ inputLabel: { shrink: true } }} />
          </Box>
          {timed ? <Typography id="h5-attention-edit-due-help" variant="caption" color="text.secondary">{t('Due date is a day without a reminder. To be reminded at a time, use When › Once.')}</Typography> : null}
        </Box>
        {timed ? <ScheduleFields form={form} setForm={setForm} item={item} state={state} yearly={yearlyOn(state.sources, engineOf(item)) === true} duration={durationOn(state.sources, engineOf(item)) === true} subdaily={subdailyOn(state.sources, engineOf(item)) === true} /> : null}
        {stateActions.length ? (
          <Box id="h5-attention-edit-schedule-state" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            {isPaused(item) ? <Box sx={SMALL}>{t('Paused')}</Box> : null}
            {item.wait_until ? <Box className="h5-attention-waiting" role="status" sx={{ typography: 'body2', color: 'info.light' }}>{t('Waiting for the session to be idle (up to {1})').replace('{1}', hhmm(item.wait_until))}</Box> : null}
            {stateActions.map(name => <Button key={name} className="h5-attention-edit-schedule-action" data-action={name.toLowerCase().replace(/ /g, '-')} size="small" variant="outlined" color="inherit" disabled={busy} onClick={() => void scheduleStep(name)}>{t(name)}</Button>)}
          </Box>
        ) : null}
        {/* A script's own permissions for tcli (and "Uses the permissions of its session" for a prompt); the state is read from the engine that runs the script. */}
        {timed && !readOnly ? <AttentionGrant form={form} setForm={setForm} item={opened} saved={thenOf(opened).kind} base={baseOf(engineOf(item))} offline={Boolean(owner && owner.offline)} ui={ui} /> : null}
        <Field id="h5-attention-edit-notes" label="Notes" value={form.notes} onChange={set('notes')} multiline minRows={3} maxRows={12} htmlInput={{ maxLength: 20000 }} />
        </Locked>
        {mapTarget ? (
          <Button id="h5-attention-edit-map" variant="outlined" onClick={viewInMap} startIcon={<Icon name="mindmap" size={18} />} sx={{ justifyContent: 'flex-start', textAlign: 'left', gap: 0.5, flex: '0 0 auto' }}>
            <Box component="span" sx={{ flex: '0 0 auto' }}>{t('View in mind map')}</Box>
            {mapTarget.title ? <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'text.secondary' }}>{mapTarget.title}</Box> : null}
          </Button>
        ) : null}
        {/* More: link, custom status, result and parent, folded; open or closed for as long as this dialog is open. */}
        <Box component="section" aria-label={t('More')}>
          <ButtonBase
            id="h5-attention-edit-more-toggle" aria-expanded={moreOpen} aria-controls="h5-attention-edit-more" onClick={() => setMoreOpen(open => !open)}
            sx={{ width: '100%', justifyContent: 'space-between', gap: 1, textAlign: 'left', py: 0.5, borderRadius: 1, minHeight: 44 }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2" component="div">{t('More')}</Typography>
              <Typography variant="caption" color="text.secondary" component="div">{t(fields ? 'Link, custom status, result, parent' : 'Link and link label')}</Typography>
            </Box>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'text.secondary', transform: moreOpen ? 'rotate(180deg)' : 'none' }}><Icon name="down" size={16} /></Box>
          </ButtonBase>
          <Reveal in={moreOpen} unmountOnExit>
            <Box id="h5-attention-edit-more" sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1.5 }}>
              <Locked on={readOnly}>
              {/* The link: an http(s) address or a page path of this app; the server checks it (a refusal shows its message in the error line). */}
              <Field
                id="h5-attention-edit-link-url" label="Link" type="url" value={form.link_url} onChange={set('link_url')} placeholder={t('https://… or /path')}
                htmlInput={{ maxLength: 2000, inputMode: 'url', autoCorrect: 'off', translate: 'no' }}
              />
              <Field id="h5-attention-edit-link-label" label="Link label" value={form.link_label} onChange={set('link_label')} placeholder={t('Shown instead of the address')} htmlInput={{ maxLength: 200 }} />
              {/* The saved link (what the row's link button opens); a changed address is opened from here after Save. */}
              {link ? (
                <Button
                  id="h5-attention-edit-link" variant="outlined" component="a" href={link.url} startIcon={<Icon name="link" size={18} />}
                  {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  sx={{ justifyContent: 'flex-start', overflowWrap: 'anywhere', textAlign: 'left' }}
                ><span translate="no">{item.link_label || item.link_url}</span></Button>
              ) : null}
              {fields ? (
                <>
                  <Field id="h5-attention-edit-custom" label="Custom status" value={form.custom_status} onChange={set('custom_status')} htmlInput={{ maxLength: 100 }} />
                  <Field id="h5-attention-edit-result" label="Result" value={form.result} onChange={set('result')} multiline maxRows={4} htmlInput={{ maxLength: 500 }} />
                  {/* Parent: a search field. Open tasks first with their path, then the finished ones dimmed; clearing it is "None" (top level). */}
                  <Autocomplete
                    id="h5-attention-edit-parent" size="small" options={options} value={parentOption} openOnFocus
                    getOptionLabel={option => option.title || ''} isOptionEqualToValue={(option, value) => String(option.id) === String(value.id)}
                    groupBy={option => (option.finished ? 'Finished' : '')}
                    onChange={(event, option) => setForm(current => ({ ...current, parent_id: option ? String(option.id) : '' }))}
                    noOptionsText={t('No matching task')} clearText={t('Clear')} openText={t('Open')} closeText={t('Close')}
                    renderInput={params => (
                      <TextField {...params} label={t('Parent')} placeholder={t('None (top level)')} slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps.inputLabel, shrink: true } }} />
                    )}
                    renderGroup={group => (
                      <li key={group.key}>
                        {group.group ? <Box className="h5-attention-parent-group" sx={{ ...OVERLINE, px: 2, py: 0.5, mt: 0 }}>{t(group.group)}</Box> : null}
                        <Box component="ul" sx={{ p: 0 }}>{group.children}</Box>
                      </li>
                    )}
                    renderOption={(props, option) => {
                      const { key: optionKey, ...rest } = props;
                      return (
                        <Box component="li" key={optionKey} {...rest} data-id={option.id} data-finished={option.finished ? 'true' : undefined} sx={{ opacity: option.finished ? 0.6 : 1 }}>
                          <Box sx={{ minWidth: 0 }}>
                            <Box translate="no" sx={{ typography: 'body1', overflowWrap: 'anywhere' }}>{option.title}</Box>
                            <Box sx={SMALL}>{`${option.finished ? `${t(STATUS_LABELS[option.status] || 'Done')} · ` : ''}${option.path === TOP_LEVEL ? t(TOP_LEVEL) : keep(option.path)}`}</Box>
                          </Box>
                        </Box>
                      );
                    }}
                  />
                </>
              ) : null}
              </Locked>
            </Box>
          </Reveal>
        </Box>
        {steps.length ? (
          <Box id="h5-attention-edit-move" role="group" aria-label={t('Order')} sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {steps.map(({ step, label, move }) => (
              <Button key={step} id={`h5-attention-move-${step}`} size="small" variant="outlined" color="inherit" disabled={!move} onClick={() => onMove(key, move)}>{t(label)}</Button>
            ))}
          </Box>
        ) : null}
        {fields ? (
          <Box component="section" id="h5-attention-edit-children" aria-labelledby="h5-attention-children-title">
            <Typography id="h5-attention-children-title" variant="subtitle2" component="h3" sx={{ mb: 0.25 }}>{children.length ? `${t('Sub-tasks')} (${children.length})` : t('Sub-tasks')}</Typography>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {children.map(child => (
                <Box component="li" key={keyOf(child)}>
                  <ButtonBase className="h5-attention-child" data-id={child.id} onClick={() => (dirty ? discardThen(() => onOpen(keyOf(child))) : onOpen(keyOf(child)))} sx={{ width: '100%', justifyContent: 'flex-start', gap: 1, minHeight: 36, px: 0.5, borderRadius: 1, typography: 'body2', color: 'primary.light', textAlign: 'left', 'html[data-input="touch"] &': { minHeight: 44 } }}>
                    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} translate="no">{itemText(child, child.title, t)}</Box>
                    <Box component="span" sx={{ flex: '0 0 auto', ...SMALL }}>{t(STATUS_LABELS[child.status] || 'To do')}</Box>
                  </ButtonBase>
                </Box>
              ))}
            </Box>
            {readOnly ? null : adding ? (
              <Box sx={{ mt: 0.5 }}>
                <OutlinedInput
                  id="h5-attention-subtask-input" size="small" fullWidth autoFocus value={subTitle} placeholder={t('Sub-task title')}
                  inputProps={{ 'aria-label': t('Sub-task title'), maxLength: 300 }} onChange={event => setSubTitle(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void addSubtask(); }
                    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closedField.current = true; setAdding(false); setSubTitle(''); }
                  }}
                />
              </Box>
            ) : (
              <Button id="h5-attention-subtask-add" ref={addButton} size="small" startIcon={<Icon name="add" size={18} />} onClick={() => setAdding(true)} sx={{ mt: 0.5 }}>{t('Add sub-task')}</Button>
            )}
          </Box>
        ) : null}
        {/* Runs ("Run records" in docs/design/page-attention.md): the saved task's execution records, on an engine that keeps them (`attention:runs`). */}
        {timed && !readOnly && hasRuns(item) && runsOn(state.sources, engineOf(item)) !== false ? (
          <AttentionRuns item={item} itemKey={key} base={baseOf(engineOf(item))} offline={Boolean(owner && owner.offline)} ui={ui} />
        ) : null}
        <Typography variant="caption" color="text.secondary" component="div" id="h5-attention-edit-meta" sx={{ overflowWrap: 'anywhere' }}>
          {`${t('Source')}: `}<span translate="no">{item.source || 'user'}</span>{tag ? <>{' · '}<span translate="no">{deviceText(tag)}</span></> : null}{item.created_at ? ` · ${t('Created')} ${when(item.created_at)}` : ''}{item.updated_at ? ` · ${t('Updated')} ${when(item.updated_at)}` : ''}
          {owner && owner.offline && owner.asOf ? <span className="h5-attention-edit-as-of">{` · ${t(`As of ${when(owner.asOf)}`)}`}</span> : null}
        </Typography>
        <Box component="section" aria-labelledby="h5-attention-history-title">
          <Typography id="h5-attention-history-title" variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>{t('History')}</Typography>
          {elsewhere && owner ? <Typography id="h5-attention-history-elsewhere" variant="body2" color="text.secondary">{t(`The history is kept on ${deviceText(owner)}`)}</Typography> : <Timeline events={events} titleOf={titleOf} />}
        </Box>
        {error ? <DialogError id="h5-attention-edit-error" sx={{ mt: 0 }}>{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        {readOnly ? null : <Button id="h5-attention-edit-delete" color="error" disabled={busy} onClick={() => { if (askFirst) setConfirming(true); else void removeNow(); }} sx={{ mr: 'auto' }}>{t('Delete')}</Button>}
        <Button id="h5-attention-edit-cancel" onClick={() => requestClose()}>{t(readOnly ? 'Close' : 'Cancel')}</Button>
        {readOnly ? null : <Button id="h5-attention-edit-save" type="submit" variant="contained" disabled={busy}>{t('Save')}</Button>}
      </DialogActions>
      <Dialog open={confirming} onClose={() => setConfirming(false)} fullWidth maxWidth="xs" aria-labelledby="h5-attention-delete-title" aria-describedby="h5-attention-delete-text" id="h5-attention-delete">
        <DialogTitle id="h5-attention-delete-title">{t('Delete this task?')}</DialogTitle>
        <DialogContent>
          <DialogContentText variant="body2" translate="no" sx={{ color: 'text.primary', mb: 1 }}>{itemText(item, item.title, t)}</DialogContentText>
          {choosing ? (
            <>
              <DialogContentText id="h5-attention-delete-text" variant="body2">{t(subCount === 1 ? 'It has 1 sub-task.' : `It has ${subCount} sub-tasks.`)}</DialogContentText>
              <RadioGroup id="h5-attention-delete-children" aria-label={t('Sub-tasks')} value={childMode} onChange={event => setChildMode(event.target.value)} sx={{ mt: 1 }}>
                <FormControlLabel value="lift" control={<Radio size="small" inputProps={{ 'data-value': 'lift' }} />} label={t('Move the sub-tasks up a level')} />
                <FormControlLabel value="delete" control={<Radio size="small" inputProps={{ 'data-value': 'delete' }} />} label={t(subCount === 1 ? 'Delete the sub-task too' : `Delete the ${subCount} sub-tasks too`)} />
              </RadioGroup>
            </>
          ) : <DialogContentText id="h5-attention-delete-text" variant="body2">{t('The task and its history are deleted for good.')}</DialogContentText>}
        </DialogContent>
        <DialogActions>
          <Button id="h5-attention-delete-cancel" autoFocus onClick={() => setConfirming(false)}>{t('Cancel')}</Button>
          <Button id="h5-attention-delete-confirm" color="error" disabled={busy} onClick={() => void remove()}>{t('Delete')}</Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}

// "Discard changes?" through the one confirm dialog: Keep editing (focused), then Discard (error colour). Escape and Back keep editing. Also used by New event.
export const askDiscard = text => confirmAsk({
  title: t('Discard changes?'), body: [t(text)], confirmLabel: t('Discard'), cancelLabel: t('Keep editing'), destructive: true,
  ids: { dialog: 'h5-attention-discard', title: 'h5-attention-discard-title', text: 'h5-attention-discard-text', cancel: 'h5-attention-discard-keep', accept: 'h5-attention-discard-confirm' },
});
