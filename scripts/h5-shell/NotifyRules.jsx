import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import TextField from './TextField.jsx';
import { api, errorText, keep, t } from './common.jsx';
import { Feedback, Field, Hint, failure, useFeedback, useUnsavedGuard } from './Form.jsx';
import { BASE as ATTENTION_BASE } from './attention-feed.mjs';
import { AttentionGuide } from './AttentionGuide.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { CoreLock, LocalOnly, SharedLock } from './DeviceTarget.jsx';
import { ChoiceRow, FormActions, FormColumn, FormRows, LinkRow, NoteRow, RowAnchor, RowNotes, RowState, SavedMark, SettingRow, SettingsPart, SwitchSettingRow, selectSx, useRowSave } from './SettingRows.jsx';
import { pageTitle } from './plugin-catalog.mjs';
import { notifierSummary, pluginRow } from './plugins-model.mjs';
import { MODE_LABELS, SHORT_NAMES, STATUS_LABELS, STATUS_ORDER, bodyOf, columnsOf, eventSummary, formOf, modesFor, notifierState, withMode, withValue } from './notify-rules-model.mjs';
import { TOUCH, dense } from './theme.mjs';

// T-Attention's page in Settings ("T-Attention's page" in docs/design/settings-rows.md): "Notifiers" (a row that opens each notifier's page), "When to tell
// me" (the mode of each event for each notifier that is set up, one table on a computer, a row that opens its choices on a phone), "Staying calm" and "More".
// Server side: services/attention-notify.js; a choice is saved when it is made, with PUT /api/attention-notify/config and the whole set of rules.
const BASE = '/api/attention-notify';
// The second line of an event on a computer.
const EVENT_HINTS = { waiting_user: 'A question, a permission, a sign-in' };
const OUTCOME_LABELS = {
  sent: 'Sent', fallback_sent: 'Sent as a message (the call failed)', call_failed: 'Call failed', call_timeout: 'Rang, no answer', call_answered: 'Answered',
  call_declined: 'Declined', call_sent: 'Call sent to the phone', call_scheduled: 'Call planned', message_scheduled: 'Message planned', cancelled: 'Not sent: it changed before the wait ended', duplicate: 'Skipped: sent less than 10 minutes ago', quiet_hours: 'Skipped: quiet hours',
  held: 'Kept until the phone connects', rate_limited: 'Skipped: hourly limit reached', skipped: 'Skipped: not set up', error: 'Error', foreground: 'Skipped: the session was open on screen',
  relayed: 'Sent through the sender device', relay_failed: 'Not sent: the sender device could not send it', relay_offline: 'Not sent: the sender device is offline',
};
// A direct message of an agent session (tcli notify; item_id null in the recent list) is deduped for a minute, not 10.
const DIRECT_OUTCOME_LABELS = { duplicate: 'Skipped: the same message was sent less than a minute ago' };
// One line of the recent list for the outcome of an entry. A delivery relayed to the sender device also says what the sender did with it when that is more than
// a plain send ("Call sent to the phone", "Sent as a message (the call failed)"), and a call that did not happen says why (what the notifier answered).
const outcomeLabel = entry => {
  const base = (entry.item_id === null && DIRECT_OUTCOME_LABELS[entry.outcome]) || OUTCOME_LABELS[entry.outcome] || entry.outcome;
  const sent = entry.outcome === 'relayed' && entry.detail && entry.detail !== 'sent' ? OUTCOME_LABELS[entry.detail] : '';
  if (sent) return `${t(base)} (${t(sent)})`;
  return entry.outcome === 'call_failed' && entry.detail ? `${t(base)} (${t(String(entry.detail).slice(0, 120))})` : t(base);
};
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const NARROW = '(max-width: 599.95px)';

const titleOf = notifier => { const title = pageTitle(notifier.name, { t }); return title.translate ? title.text : (notifier.label || notifier.name); };
const shortName = notifier => (SHORT_NAMES[notifier.name] ? t(SHORT_NAMES[notifier.name]) : titleOf(notifier));

// GET /api/attention-notify/config, read each time the page is opened. `save(patch)` puts the whole rules with one change; changes made quickly after
// each other go one at a time, each on top of the answer before it. A refusal is thrown (the row shows it) and nothing changes.
function useRules(opened, reload) {
  const [data, setData] = useState(null);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('notify-rules');
  const latest = useRef(null);
  const queue = useRef(Promise.resolve());
  const take = next => { latest.current = next; setData(next); };
  useEffect(() => {
    if (!opened) return;
    api('GET', `${BASE}/config`).then(next => { take(next); say(''); }, error => say(failure(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page is opened
  const save = patch => {
    const run = queue.current.then(async () => {
      const current = latest.current;
      take(await api('PUT', `${BASE}/config`, bodyOf(current, patch(formOf(current)), timeZone())));
      void track();
      if (reload) void reload();
    });
    queue.current = run.catch(() => {});
    return run;
  };
  return { data, form: data ? formOf(data) : null, feedback, synced, save };
}

// The rows of the notifiers: what each is set up with (never a secret: the server drops a summary that holds one) and its state.
function Notifiers({ ctx, onOpen }) {
  const list = (ctx.overview && ctx.overview.notifiers) || [];
  return (
    <SettingsPart sec="notifier-plugins" title="Notifiers" aside={<ScopeLabel id="notifier-plugins" scope="shared" />}>
      <Box id="h5-plugins-notifiers">
        {list.map(notifier => {
          const state = notifierState(notifier, { loggingIn: notifier.name === 'telegram' && ctx.loggingIn });
          const line = pluginRow('notifier', notifier, { t });
          const title = pageTitle(notifier.name, { t });
          return (
            <LinkRow
              key={notifier.name} className="h5-plugin h5-plugin-notifier" data-name={notifier.name} onClick={() => onOpen(notifier.name)}
              title={<span translate={title.translate ? undefined : 'no'}>{title.text}</span>}
              side={notifier.name === 'telegram' ? <ScopeLabel id="telegram" scope="telegram" /> : null}
              desc={line.error ? t(line.error) : notifierSummary(line.line, { t, keep }) || null}
              descProps={line.error ? { className: 'h5-plugin-error', color: 'error' } : { className: 'h5-plugin-summary', translate: 'no' }}
              state={<RowState tone={state.tone} className="h5-notifier-state">{t(state.label)}</RowState>}
            />
          );
        })}
        {!list.length ? <NoteRow><Hint>{ctx.loaded ? t('No notifier plugins found') : t('Loading…')}</Hint></NoteRow> : null}
      </Box>
    </SettingsPart>
  );
}

// One choice of one event for one notifier, named by both.
function ModeSelect({ data, notifier, status, value, disabled, onChoose }) {
  const id = `h5-notify-mode-${notifier.name}-${status}`;
  const name = `${t(STATUS_LABELS[status])}: ${shortName(notifier)}`;
  return (
    <Select
      size="small" value={value} disabled={disabled} onChange={event => onChoose(event.target.value)}
      SelectDisplayProps={{ id, 'aria-label': name, 'aria-labelledby': undefined }}
      sx={[selectSx, theme => ({ width: theme.settings.table.select, [`@media ${NARROW}`]: { width: 'auto' } })]}
    >
      {modesFor(data, notifier).map(mode => <MenuItem key={mode} value={mode} data-value={mode}>{t(MODE_LABELS[mode] || mode)}</MenuItem>)}
    </Select>
  );
}

// The saving of one event's choices: the value shown while it is on its way, and one saved mark and failure for the row.
function useEventSave(save, status) {
  const row = useRowSave();
  const [pending, setPending] = useState({});
  const choose = (notifier, next) => {
    setPending(current => ({ ...current, [notifier.name]: next }));
    void row.run(() => save(withMode(notifier.name, status, next))).then(() => setPending(current => { const rest = { ...current }; delete rest[notifier.name]; return rest; }));
  };
  const value = (form, notifier) => (pending[notifier.name] === undefined ? form.modes[notifier.name][status] : pending[notifier.name]);
  return { row, choose, value };
}

const cellSx = theme => ({
  padding: `${theme.settings.touch.padY}px ${theme.settings.padRight}px`, ...dense({ paddingTop: `${theme.settings.pointer.padY}px`, paddingBottom: `${theme.settings.pointer.padY}px`, height: theme.settings.pointer.row }),
  borderBottom: 0, borderTop: `1px solid ${theme.palette.divider}`, '&:first-of-type': { paddingLeft: `${theme.settings.padLeft}px` },
});

function EventLine({ data, form, columns, status, save }) {
  const { row, choose, value } = useEventSave(save, status);
  return (
    <>
      <TableRow ref={row.ref} className="h5-row h5-rule-row" data-status={status}>
        <TableCell component="th" scope="row" sx={cellSx}>
          <Typography variant="body1" component="span" sx={{ display: 'block' }}>{t(STATUS_LABELS[status])}</Typography>
          {EVENT_HINTS[status] ? <Typography variant="body2" component="span" color="text.secondary" className="h5-setting-hint" sx={{ display: 'block', ...dense({ typography: 'caption' }) }}>{t(EVENT_HINTS[status])}</Typography> : null}
        </TableCell>
        {columns.map(notifier => (
          <TableCell key={notifier.name} sx={cellSx}><ModeSelect data={data} notifier={notifier} status={status} value={value(form, notifier)} disabled={row.busy} onChoose={next => choose(notifier, next)} /></TableCell>
        ))}
        <TableCell sx={[cellSx, theme => ({ width: theme.settings.table.saved })]}><SavedMark id={`h5-notify-saved-${status}`} shown={row.saved} /></TableCell>
      </TableRow>
      {row.error ? (
        <TableRow>
          <TableCell colSpan={columns.length + 2} sx={[cellSx, { borderTop: 0 }]}><Typography id={`h5-notify-error-${status}`} role="alert" variant="body2" color="error" sx={dense({ typography: 'caption' })}>{row.error}</Typography></TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

// A phone: the event is a row that names what each notifier does and opens its choices in place; no sideways scroll.
function EventRow({ data, form, columns, status, save }) {
  const { row, choose, value } = useEventSave(save, status);
  return (
    <Box ref={row.ref} data-status={status} className="h5-rule-event">
      <SettingRow
        rowKey={status} title={t(STATUS_LABELS[status])} titleId={`h5-rule-${status}-title`} desc={eventSummary(form, columns, status, { t, nameOf: shortName })} descId={`h5-rule-${status}-sum`}
        moreId={`h5-rule-${status}-block`} state={row.saved ? <SavedMark id={`h5-notify-saved-${status}`} shown /> : null}
        more={(
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            {columns.map(notifier => (
              <Box key={notifier.name} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minHeight: 44 }}>
                <Typography variant="body2">{shortName(notifier)}</Typography>
                <ModeSelect data={data} notifier={notifier} status={status} value={value(form, notifier)} disabled={row.busy} onChoose={next => choose(notifier, next)} />
              </Box>
            ))}
            {row.error ? <Typography id={`h5-notify-error-${status}`} role="alert" variant="body2" color="error">{row.error}</Typography> : null}
          </Box>
        )}
      />
    </Box>
  );
}

function WhenPart({ rules, ctx, onOpen, synced }) {
  const { data, form, save } = rules;
  const phone = useMediaQuery(NARROW);
  const { columns, missing } = columnsOf(data, ctx.overview && ctx.overview.notifiers);
  const call = columns.some(notifier => notifier.name === 'android' && modesFor(data, notifier).includes('call'));
  return (
    <SettingsPart
      sec="notify-rules" title="When to tell me" aside={<ScopeLabel id="notify-rules" scope="shared" />}
      hint={data ? (
        <>
          {missing.length ? (
            <Box id="h5-notify-missing" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.5 }}>
              <Typography variant="caption" color="text.secondary">{t('Not set up, so it has no column:')}</Typography>
              {missing.map(notifier => (
                <Button key={notifier.name} className="h5-notify-missing-link" data-name={notifier.name} onClick={() => onOpen(notifier.name)} sx={{ minWidth: 0, ...dense({ minHeight: 24, paddingTop: 0, paddingBottom: 0 }) }}>{titleOf(notifier)}</Button>
              ))}
            </Box>
          ) : null}
          {call ? <Hint id="h5-notify-android-call">{t('Call for the Android app rings like a phone call on the phone and shows over the lock screen. Use it for what you must not miss. The app must be updated and connected; otherwise a message is sent.')}</Hint> : null}
          <Hint id="h5-notify-foreground">{t('No message while the session is open on a screen you used in the last 5 minutes.')}</Hint>
          <SyncNote id="h5-notify-sync" note={synced} />
        </>
      ) : null}
    >
      {!data ? <NoteRow><Hint>{t('Loading…')}</Hint></NoteRow> : null}
      {data && !columns.length ? <NoteRow><Hint id="h5-notify-no-columns">{t('No notifier is set up yet. Set one up above to choose when it tells you.')}</Hint></NoteRow> : null}
      {data && columns.length && phone ? (
        <FormRows keys={[]}>
          {STATUS_ORDER.map(status => <EventRow key={status} data={data} form={form} columns={columns} status={status} save={save} />)}
        </FormRows>
      ) : null}
      {data && columns.length && !phone ? (
        <Box className="h5-row h5-rule-table" sx={{ overflowX: 'auto' }}>
          <Table id="h5-notify-table" size="small" aria-labelledby="h5-sec-notify-rules-title">
            <TableHead>
              <TableRow>
                {[t('A task becomes'), ...columns.map(shortName), ''].map((head, index) => (
                  // eslint-disable-next-line react/no-array-index-key -- the columns do not move
                  <TableCell key={index} component={head ? 'th' : 'td'} sx={[cellSx, { borderTop: 0, typography: 'caption', color: 'text.secondary' }]}>{head}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {STATUS_ORDER.map(status => <EventLine key={status} data={data} form={form} columns={columns} status={status} save={save} />)}
            </TableBody>
          </Table>
        </Box>
      ) : null}
    </SettingsPart>
  );
}

// A whole number typed into a row: saved when it is left or on Enter; an empty field and an unchanged one save nothing, a refusal goes back with the reason.
function NumberRow({ id, title, desc, value, min, max, onSave }) {
  const row = useRowSave();
  const [typed, setTyped] = useState(null);
  const shown = typed === null ? value : typed;
  const commit = () => {
    if (typed === null) return;
    if (typed.trim() === '' || typed === value) { setTyped(null); return; }
    void row.run(() => onSave(typed)).then(() => setTyped(null));
  };
  return (
    <SettingRow
      ref={row.ref} title={t(title)} titleId={`${id}-title`} desc={desc} descId={`${id}-desc`} error={row.error} errorId={`${id}-error`}
      sx={{ '& .h5-row-control': { [`@media ${NARROW}`]: { margin: 0 } } }}
      control={(
        <>
          <SavedMark id={`${id}-saved`} shown={row.saved} />
          <TextField
            id={id} type="number" size="small" value={shown} disabled={row.busy} onChange={event => setTyped(event.target.value)} onBlur={commit}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }}
            slotProps={{ htmlInput: { min, max, inputMode: 'numeric', 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-desc` } }}
            sx={theme => ({
              width: theme.settings.table.number, '& .MuiInputBase-root': { height: theme.settings.touch.control, minHeight: theme.settings.touch.control, ...dense({ height: theme.settings.pointer.control, minHeight: theme.settings.pointer.control }) },
              '& input': { textAlign: 'right', padding: '0 8px', height: '100%', boxSizing: 'border-box', fontSize: theme.typography.body2.fontSize },
            })}
          />
        </>
      )}
    />
  );
}

// The hours of the quiet time, under its switch: each saved when its field is left.
function QuietTimes({ form, save }) {
  const row = useRowSave();
  const [typed, setTyped] = useState({});
  const commit = key => () => {
    const next = typed[key];
    if (next === undefined) return;
    const clear = () => setTyped(current => { const rest = { ...current }; delete rest[key]; return rest; });
    if (!next || next === form[key]) { clear(); return; }
    void row.run(() => save(withValue(key, next))).then(clear);
  };
  const field = (key, id, label) => (
    <Field
      id={id} label={label} type="time" value={typed[key] === undefined ? form[key] : typed[key]} disabled={row.busy} onBlur={commit(key)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(key)(); } }} onChange={event => setTyped(current => ({ ...current, [key]: event.target.value }))}
    />
  );
  return (
    <NoteRow>
      <Box ref={row.ref} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {field('start', 'h5-notify-quiet-start', 'From')}
        {field('end', 'h5-notify-quiet-end', 'To')}
        <SavedMark id="h5-notify-quiet-times-saved" shown={row.saved} />
      </Box>
      {row.error ? <Typography id="h5-notify-quiet-times-error" role="alert" variant="body2" color="error">{row.error}</Typography> : null}
    </NoteRow>
  );
}

function UpdatesRow({ value, save }) {
  const row = useRowSave();
  const [pending, setPending] = useState(null);
  const shown = pending === null ? value : pending;
  const choose = next => {
    if (!next || next === shown) return;
    setPending(next);
    void row.run(() => save(withValue('updates', next))).then(() => setPending(null));
  };
  return (
    <SettingRow
      ref={row.ref} title={t('Updates from agents')} titleId="h5-notify-updates-title" descId="h5-notify-updates-hint" error={row.error} errorId="h5-notify-updates-error"
      desc={t('A message sent with tcli notify. Quiet: no bubble and no sound, it waits in Updates. --urgent reaches you at once.')}
      // The two buttons are drawn 44px high on a phone: they take their room, instead of lying over the row's padding as a switch does.
      sx={{ '@media (max-width: 599.95px)': { '& > .h5-row-control': { marginTop: 0, marginBottom: 0 } } }}
      control={(
        <>
          <SavedMark id="h5-notify-updates-saved" shown={row.saved} />
          <ToggleButtonGroup id="h5-notify-updates" size="small" exclusive value={shown} disabled={row.busy} onChange={(event, next) => choose(next)} aria-labelledby="h5-notify-updates-title">
            {[['quiet', 'Quiet'], ['bubble', 'Bubble']].map(([option, label]) => <ToggleButton key={option} value={option} data-value={option} sx={dense({ paddingTop: '2px', paddingBottom: '2px' })}>{t(label)}</ToggleButton>)}
          </ToggleButtonGroup>
        </>
      )}
    />
  );
}

function CalmPart({ rules }) {
  const { form, save } = rules;
  if (!form) return null;
  return (
    <SettingsPart
      sec="attention-calm" title="Staying calm" aside={<ScopeLabel id="notify-rules" scope="shared" />}
      hint={<Hint>{t('The same item and status is sent at most once in 10 minutes. A call that is not possible is sent as a message. Telegram may limit accounts that send too much automatically, so keep the limits low.')}</Hint>}
    >
      {form.updates === null ? null : <UpdatesRow value={form.updates} save={save} />}
      {form.agentMessages === null ? null : (
        <SwitchSettingRow
          inputId="h5-notify-agent-messages" title={t('Let agent sessions send messages (tcli notify)')} desc={t('A short message on every notifier that supports it; quiet hours and the hourly limit apply.')}
          checked={form.agentMessages} save={on => save(withValue('agentMessages', on))}
        />
      )}
      {form.messageDelay === null ? null : (
        <NumberRow id="h5-notify-message-delay" title="Wait before a message (minutes)" desc={t('Nothing is sent if you looked at the session during the wait. 0 sends at once, also for "Needs you".')} value={form.messageDelay} min={0} max={120} onSave={next => save(withValue('messageDelay', next))} />
      )}
      <NumberRow id="h5-notify-delay" title="Wait before a call (minutes)" desc={t('A call rings only if the task is still in that status. 0 calls at once.')} value={form.delay} min={0} max={1440} onSave={next => save(withValue('delay', next))} />
      <SwitchSettingRow
        inputId="h5-notify-quiet" title={t('Quiet hours')} desc={form.quiet ? `${form.start} ${t('to')} ${form.end} · ${t('nothing is sent')}` : t('Nothing is sent during these hours.')}
        checked={form.quiet} save={on => save(withValue('quiet', on))}
      />
      {form.quiet ? <QuietTimes form={form} save={save} /> : null}
      <NumberRow id="h5-notify-limit-messages" title="Messages per hour" desc={t('More than this in an hour are not sent.')} value={form.messages} min={1} max={200} onSave={next => save(withValue('messages', next))} />
      <NumberRow id="h5-notify-limit-calls" title="Calls per hour" desc={t('More than this in an hour are not made.')} value={form.calls} min={0} max={60} onSave={next => save(withValue('calls', next))} />
    </SettingsPart>
  );
}

// The page address for links: typed, then saved with Save.
function AddressRow({ form, save }) {
  const [value, setValue] = useState(form.publicUrl);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const guard = useUnsavedGuard(value, { title: 'Page address for links', group: 't-attention' });
  useEffect(() => { setValue(form.publicUrl); guard.loaded(form.publicUrl); }, [form.publicUrl]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new saved value
  const send = async () => {
    setBusy(true);
    try { await save(withValue('publicUrl', value)); guard.loaded(value); say('Saved'); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  return (
    <SettingRow
      rowKey="address" title={t('Page address for links')} titleId="h5-notify-public-url-title" desc={form.publicUrl || t('Not set')} unsaved={guard.unsaved()} moreId="h5-notify-public-url-block"
      more={(
        <FormColumn>
          <Field id="h5-notify-public-url" label="Page address for links (optional)" value={value} onChange={event => setValue(event.target.value)} placeholder={location.origin} />
          <FormActions><Button id="h5-notify-public-url-save" disabled={busy || !guard.unsaved()} onClick={() => void send()}>{t('Save')}</Button></FormActions>
          <Feedback id="h5-notify-public-url-feedback" feedback={feedback} />
        </FormColumn>
      )}
    />
  );
}

// The AI summary (off by default): GET / PUT /api/attention/settings/summary { enabled, provider, model, providers }. The providers are the translation
// providers and their saved keys (Settings → Translation → Translation): the server sends `providers` as a list [{ id, label, hasApiKey, model }] (never a key);
// a map { id: { label, hasApiKey } } and GET /api/translate/config (when `providers` is missing) are read too. A refused save shows the server's
// message (409 SUMMARY_PROVIDER_NOT_CONFIGURED: no key saved for that provider).
const providerMap = list => {
  if (Array.isArray(list)) return Object.fromEntries(list.filter(entry => entry && typeof entry.id === 'string').map(entry => [entry.id, entry]));
  return list && typeof list === 'object' ? list : null;
};
function SummaryRow({ opened }) {
  const [form, setForm] = useState({ enabled: false, provider: '', model: '' });
  const [stored, setStored] = useState(null);
  const [providers, setProviders] = useState({});
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('attention-summary');
  const guard = useUnsavedGuard(form, { title: 'AI summary', group: 't-attention' });
  const loaded = stored !== null;
  const load = async () => {
    try {
      const data = (await api('GET', `${ATTENTION_BASE}/settings/summary`)) || {};
      let list = providerMap(data.providers);
      if (!list) { try { list = providerMap(((await api('GET', '/api/translate/config')) || {}).providers) || {}; } catch { list = {}; } }
      setProviders(list);
      const next = { enabled: Boolean(data.enabled), provider: data.provider || Object.keys(list)[0] || '', model: data.model || '' };
      setForm(next); setStored(next); guard.loaded(next);
      say('');
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useEffect(() => { if (opened && !guard.unsaved()) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page is opened
  const save = async () => {
    setBusy(true);
    try { await api('PUT', `${ATTENTION_BASE}/settings/summary`, { enabled: form.enabled, provider: form.provider, model: form.model.trim() }); guard.loaded(form); await load(); say('Saved'); void track(); }
    catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  const nameOf = id => (providers[id] && providers[id].label) || id;
  const set = key => event => { const value = key === 'enabled' ? event.target.checked : event.target.value; setForm(current => ({ ...current, [key]: value })); };
  return (
    <RowAnchor sec="attention-summary">
      <SettingRow
        rowKey="attention-summary" title={t('AI summary of a long request')} titleId="h5-sec-attention-summary-title" side={<ScopeLabel id="attention-summary" scope="shared" />}
        desc={t('A 3-line summary when a task needs you or is ready for review.')} moreId="h5-attention-summary-block" unsaved={guard.unsaved()}
        state={stored ? <RowState tone={stored.enabled ? 'success' : 'default'}>{stored.enabled ? nameOf(stored.provider) : t('Off')}</RowState> : null}
        more={(
          <SharedLock part="attention-summary">
            <FormColumn>
              <FormControlLabel
                control={<Checkbox checked={form.enabled} disabled={!loaded} onChange={set('enabled')} slotProps={{ input: { id: 'h5-attention-summary-enabled' } }} />}
                label={t('Write a 3-line summary when a task needs you or is ready for review')}
              />
              <TextField id="h5-attention-summary-provider" select label={t('Provider')} size="small" fullWidth value={form.provider} disabled={!loaded} onChange={set('provider')} slotProps={{ select: { native: true } }}>
                {Object.keys(providers).map(id => <option key={id} value={id}>{`${nameOf(id)}${providers[id] && providers[id].hasApiKey === false ? ` (${t('no key saved')})` : ''}`}</option>)}
              </TextField>
              <Field id="h5-attention-summary-model" label="Model (optional)" value={form.model} disabled={!loaded} onChange={set('model')} placeholder={t('The provider’s default model')} />
              <Hint id="h5-attention-summary-privacy">{t('When on, the task’s goal, latest prompt and reply, pending question, changed file names and recent session messages are sent to the chosen provider, with the translation key from Translation. Nothing is sent while off.')}</Hint>
              <FormActions><Button id="h5-attention-summary-save" disabled={busy || !loaded} onClick={() => void save()}>{t('Save')}</Button></FormActions>
              <Feedback id="h5-attention-summary-feedback" feedback={feedback} />
              <SyncNote id="h5-attention-summary-sync" note={synced} />
            </FormColumn>
          </SharedLock>
        )}
      />
      {!loaded && feedback.message ? <RowNotes><Feedback id="h5-attention-summary-load" feedback={feedback} /></RowNotes> : null}
    </RowAnchor>
  );
}

// The setup guide: a row with "Show setup guide", and the guide under it once it is shown (AttentionGuide.jsx draws one or the other). Its steps act on this
// machine, but whether it is shown or closed is one choice for every linked device (settings sync group attention-guide): the label says so.
function GuideRow({ ui, opened }) {
  return (
    <RowAnchor sec="attention-guide">
      <Box
        className="h5-row h5-guide-row"
        sx={theme => ({
          display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', columnGap: `${theme.settings.gap}px`, borderTop: `1px solid ${theme.palette.divider}`,
          padding: `${theme.settings.touch.padY}px ${theme.settings.padRight}px ${theme.settings.touch.padY}px ${theme.settings.padLeft}px`, minHeight: theme.settings.touch.twoLines,
          ...dense({ paddingTop: `${theme.settings.pointer.padY}px`, paddingBottom: `${theme.settings.pointer.padY}px`, minHeight: theme.settings.pointer.twoLines }),
          '& > #h5-guide-show': { gridColumn: 2, gridRow: '1 / span 2' }, '& > .h5-guide, & > .h5-own-page-note, & > p': { gridColumn: '1 / -1' },
          '&:not(:has(#h5-guide-show, .h5-guide, .h5-own-page-note))': { display: 'none' },
        })}
      >
        <Box sx={{ gridColumn: 1, gridRow: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
          <Typography component="span" id="h5-sec-attention-guide-title" variant="body1">{t('Setup guide')}</Typography>
          <ScopeLabel id="attention-guide" subject="Setup guide shown or hidden" />
        </Box>
        <Typography component="span" variant="body2" color="text.secondary" className="h5-setting-hint" sx={{ gridColumn: 1, gridRow: 2, ...dense({ typography: 'caption' }) }}>{t('The steps to connect the notifiers.')}</Typography>
        <LocalOnly id="h5-guide-settings-remote"><AttentionGuide ui={ui} place="settings" active={opened} /></LocalOnly>
      </Box>
    </RowAnchor>
  );
}

// What was sent lately, opened in place.
function RecentRow({ entries }) {
  return (
    <SettingRow
      rowKey="recent" title={t('Recent notifications')} titleId="h5-notify-recent-title" moreId="h5-notify-recent-block" state={<Typography variant="caption" color="text.secondary">{entries.length}</Typography>}
      more={(
        <Box id="h5-notify-recent" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {entries.map((entry, index) => (
            <Typography key={index} variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {`${new Date(entry.at).toLocaleString()} · ${entry.item_id === null ? t('Agent message') : `#${entry.item_id} ${t(STATUS_LABELS[entry.status] || entry.status)}`} · ${outcomeLabel(entry)}${entry.via ? ` · ${t(`Through ${keep(entry.via)}`)}` : ''}${entry.origin ? ` · ${t(`From ${keep(entry.origin)}`)}` : ''}`}
            </Typography>
          ))}
        </Box>
      )}
    />
  );
}

// "Open at start": what the page shows first ("Which session opens at start" in docs/design/shared-page-state.md). Kept in the shared page state, so
// every device and engine sees one choice.
const START_KEY = 'h5-open-at-start';
const startChoice = () => (window.TAPageState && window.TAPageState.get(START_KEY) === 'session' ? 'session' : 'attention');
function StartPart() {
  const [value, setValue] = useState(startChoice);
  useEffect(() => (window.TAPageState ? window.TAPageState.subscribe(() => setValue(startChoice())) : undefined), []);
  const save = next => {
    if (!window.TAPageState) return false;
    window.TAPageState.set(START_KEY, next);
    setValue(startChoice());
    return true;
  };
  return (
    <SettingsPart name="attention-start" title="Start">
      <RowAnchor sec="attention-start">
        <ChoiceRow
          id="h5-open-at-start" title={t('Open at start')} side={<ScopeLabel id="attention-start" scope="shared" />} value={value}
          options={[['attention', 'T-Attention'], ['session', 'The last session']]} save={save}
        />
      </RowAnchor>
    </SettingsPart>
  );
}

// The five parts of the page. `ctx`: PluginMarketGroup.jsx; `onOpen(name)` pushes a notifier's page.
export function TaskPage({ ctx, onOpen }) {
  const { ui, opened } = ctx;
  const rules = useRules(opened, ctx.reload);
  const recent = (rules.data && rules.data.recent) || [];
  return (
    <>
      <StartPart />
      <Notifiers ctx={ctx} onOpen={onOpen} />
      <CoreLock part="notify-rules" note>
        <WhenPart rules={rules} ctx={ctx} onOpen={onOpen} synced={rules.synced} />
        <Feedback id="h5-notifier-rules-feedback" feedback={rules.feedback} />
        <CalmPart rules={rules} />
      </CoreLock>
      <SettingsPart name="attention-more" title="More">
        <FormRows keys={[]}>
          <SummaryRow opened={opened} />
          {rules.form ? <CoreLock part="notify-rules"><AddressRow form={rules.form} save={rules.save} /></CoreLock> : null}
          <GuideRow ui={ui} opened={opened} />
          {recent.length ? <RecentRow entries={recent.slice(0, 10)} /> : null}
        </FormRows>
      </SettingsPart>
    </>
  );
}
