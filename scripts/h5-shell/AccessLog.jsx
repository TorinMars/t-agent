import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { DialogError, Pill, Reveal, api, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { Feedback, Field, Hint, failure, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { OwnPageNote, useDeviceTarget } from './DeviceTarget.jsx';
import { AddRow, LogRow, NoteRow, RowAnchor, RowNotes, SettingRow, SettingsPart, SubHead, SwitchSettingRow, ThingRow } from './SettingRows.jsx';
import { clockWords, timeOf } from './ago.mjs';
import { deviceLine } from './account-words.mjs';
import { dense } from './theme.mjs';

// "Devices and sign-ins" of Settings → Account and security (docs/design/page-files-and-settings.md): the devices that used this service (from the
// `X-TA-Device` id of each browser, public/js/client-auth.js), the recent sign-in events, and the switch "Alert me about new devices". The log is
// kept by this machine's own server (/api/access/*) and is not synced; the switch is a shared setting (settings sync group 'access-alerts').
// Both parts read their data each time the group opens (`opened`, a count from AccountSecurityGroup.jsx).

const IP_NOTES = {
  tunnel_no_forward: 'All visits come from the tunnel: the proxy does not pass the real address. Set X-Forwarded-For on the proxy (see the design note).',
  untrusted_forward: 'The proxy sends the visitor’s address, but this server does not use it: no tunnel or public address is set up here.',
};
const KINDS = {
  login_ok: 'Signed in', login_failed: 'Wrong code', new_device: 'New device', new_ip: 'New address', revoked: 'Signed out from Settings', blocked: 'Refused: signed out device',
  engine_exec: 'Command on a linked engine', engine_copy: 'File copy to or from a linked engine',
};
const smallButton = { whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) };
// The events shown before the list is opened.
const FIRST_EVENTS = 3;

// The "more" button of a device row and its menu (like the device rows of Settings → Connection). `actions`: [{ key, className, label, onClick, danger }].
function RowMenu({ device, actions }) {
  const [anchor, setAnchor] = useState(null);
  const menuId = `h5-access-menu-${device.id}`;
  return (
    <>
      <IconButton
        className="h5-access-more" aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} aria-expanded={anchor ? 'true' : 'false'} edge="end"
        onClick={event => setAnchor(event.currentTarget)} {...named(t(`More actions for ${keep(device.name)}`))} sx={{ flexShrink: 0 }}
      ><Icon name="taskMore" size={20} /></IconButton>
      <Menu id={menuId} className="h5-access-menu" data-device={device.id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {actions.map(action => (
          <MenuItem key={action.key} className={action.className} onClick={() => { setAnchor(null); action.onClick(); }} sx={action.danger ? { color: 'error.main' } : undefined}>{action.label}</MenuItem>
        ))}
      </Menu>
    </>
  );
}

function DeviceRow({ device, canSignOut, busy, onConfirm, onRename, onSignOut, onForget }) {
  const unconfirmed = device.confirmed === false;
  const signable = canSignOut && !device.current && !device.revoked_at;
  const actions = [{ key: 'rename', className: 'h5-access-rename', label: t('Rename'), onClick: () => onRename(device) }];
  // A device that is not confirmed offers Sign out on its row.
  if (signable && !unconfirmed) actions.push({ key: 'revoke', className: 'h5-access-revoke', label: t('Sign out this device'), onClick: () => onSignOut(device), danger: true });
  if (!device.current) actions.push({ key: 'forget', className: 'h5-access-forget', label: t('Forget'), onClick: () => onForget(device), danger: true });
  return (
    <ThingRow
      className={['h5-access-device', unconfirmed ? 'h5-access-unconfirmed' : ''].filter(Boolean).join(' ')} data-device={device.id} role="listitem"
      tone={unconfirmed ? 'warning' : null} icon={unconfirmed ? <Icon name="warning" size={18} /> : null}
      name={device.name} nameProps={{ className: 'h5-access-name' }} desc={deviceLine(device, { t })} descProps={{ className: 'h5-access-line' }}
      chips={(
        <>
          {device.current ? <Pill className="h5-access-current" label={t('This device')} tone="primary" sx={{ height: 20, fontSize: 12 }} /> : null}
          {device.revoked_at ? <Pill className="h5-access-revoked" label={t('Signed out')} tone="error" sx={{ height: 20, fontSize: 12 }} /> : null}
        </>
      )}
      stack actions={unconfirmed ? (
        <>
          <Button className="h5-access-confirm" disabled={busy} onClick={() => onConfirm(device)} sx={smallButton}>{t('It was me')}</Button>
          {signable ? <Button className="h5-access-signout" color="error" disabled={busy} onClick={() => onSignOut(device)} sx={smallButton}>{t('Sign out')}</Button> : null}
        </>
      ) : null}
      menu={<RowMenu device={device} actions={actions} />}
    />
  );
}

// Rename one device: an empty name goes back to the name the server derives from the browser.
function RenameDialog({ device, onClose, onDone }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef(null);
  if (device) last.current = device; // the text stays while the dialog closes
  const shown = last.current;
  useEffect(() => { if (device) { setValue(device.custom_name || device.name || ''); setError(''); setBusy(false); } }, [device]);
  const save = async event => {
    event.preventDefault();
    if (busy || !shown) return;
    const name = value.trim();
    if (name.length > 60 || /[\r\n]/.test(name)) { setError(t('A device name is one line of at most 60 characters.')); return; }
    setBusy(true);
    setError('');
    try {
      await api('POST', `/api/access/devices/${encodeURIComponent(shown.id)}/rename`, { name });
      setBusy(false);
      onDone();
    } catch (failed) { setError(failure(failed)); setBusy(false); }
  };
  return (
    <Dialog id="h5-access-rename" open={Boolean(device)} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="h5-access-rename-title">
      <Box component="form" autoComplete="off" noValidate onSubmit={event => void save(event)}>
        <DialogTitle id="h5-access-rename-title">{t('Rename device')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Field
            id="h5-access-rename-name" label="Name" value={value} autoFocus disabled={busy} error={Boolean(error)}
            onChange={event => { setValue(event.target.value); setError(''); }} htmlInput={{ maxLength: 60, autoCapitalize: 'sentences', enterKeyHint: 'done' }}
            sx={{ mt: 1 }}
          />
          <Typography variant="body2" color="text.secondary">{t('Leave it empty to use the name taken from the browser.')}</Typography>
          {error ? <DialogError id="h5-access-rename-error">{error}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-access-rename-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-access-rename-save" type="submit" variant="contained" disabled={busy}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// A destructive confirmation (sign out, forget): maxWidth xs, the action in the error colour after Cancel.
function ConfirmDialog({ id, open, title, text, action, busy, error, onClose, onConfirm }) {
  return (
    <Dialog id={id} open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
      <DialogTitle id={`${id}-title`} sx={{ overflowWrap: 'anywhere' }}>{title}</DialogTitle>
      <DialogContent>
        <DialogContentText id={`${id}-text`} variant="body2">{text}</DialogContentText>
        {error ? <DialogError id={`${id}-error`}>{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        <Button id={`${id}-cancel`} autoFocus disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
        <Button id={`${id}-confirm`} color="error" disabled={busy} onClick={onConfirm}>{action}</Button>
      </DialogActions>
    </Dialog>
  );
}

function EventRow({ event }) {
  const what = [t(KINDS[event.kind] || event.kind || ''), event.detail ? t(event.detail) : ''].filter(Boolean).join(' · ');
  return (
    <LogRow
      className="h5-access-event" data-event={event.id} data-kind={event.kind} role="listitem" time={clockWords(timeOf(event.at))}
      what={what} whatProps={{ className: 'h5-access-event-what' }}
      who={<><span translate="no">{event.device_name || t('Unknown device')}</span>{event.ip ? ` · ${event.ip}` : ''}</>} whoProps={{ className: 'h5-access-event-meta' }}
    />
  );
}

// The recent events inside the devices' surface: the three newest, then a row that opens the rest in place, with "Load more" at its end.
function Events({ events, busy, onMore }) {
  const [open, setOpen] = useState(false);
  const rest = useRef(null);
  const list = events ? events.list : [];
  const hidden = list.length > FIRST_EVENTS;
  const show = () => { setOpen(true); requestAnimationFrame(() => { if (rest.current) rest.current.focus({ preventScroll: true }); }); };
  return (
    <>
      <SubHead id="h5-access-events-title">{t('Recent events')}</SubHead>
      {!events ? <NoteRow><Hint>{t('Loading…')}</Hint></NoteRow> : list.length ? (
        <Box id="h5-access-events" role="list" aria-labelledby="h5-access-events-title">
          {list.slice(0, FIRST_EVENTS).map(event => <EventRow key={event.id} event={event} />)}
          <Reveal in={open} id="h5-access-events-rest">
            <Box ref={rest} tabIndex={-1} sx={{ outline: 'none' }}>
              {list.slice(FIRST_EVENTS).map(event => <EventRow key={event.id} event={event} />)}
              {events.more ? <AddLike><Button id="h5-access-events-more" disabled={busy} onClick={onMore} sx={smallButton}>{t('Load more')}</Button></AddLike> : null}
            </Box>
          </Reveal>
        </Box>
      ) : <NoteRow><Hint id="h5-access-events-empty">{t('No events yet.')}</Hint></NoteRow>}
      {!open && (hidden || (events && events.more && list.length)) ? (
        <AddLike>
          <Button id="h5-access-events-all" aria-expanded="false" aria-controls="h5-access-events-rest" onClick={show} sx={smallButton}>
            {events.more ? t('Show more events') : t('Show all {1} events').replace('{1}', String(list.length))}
          </Button>
        </AddLike>
      ) : null}
    </>
  );
}
// A row that holds one text button at its left.
const AddLike = ({ children }) => <NoteRow tight><Box sx={{ display: 'flex', ml: -1 }}>{children}</Box></NoteRow>;

// The refusals of the tcli relays of this machine since it started (`GET /api/access/tcli-failures`, "tcli authorization failures" in docs/design/tcli.md):
// a program that uses a terminal token whose terminal is gone (or a wrong one), or a scheduled task whose authorization was revoked. Never a token.
// A row of "Command line tokens"; nothing is drawn when there is nothing to say.
const FAILURE_HINT = 'A program is using an old terminal token: restart it in a terminal, or make it a scheduled task';
const FAILURE_CODES = {
  TCLI_AUTH_INVALID: 'The terminal token is not valid', TCLI_AUTH_REQUIRED: 'No terminal token was sent', TCLI_GRANT_INVALID: 'A scheduled task authorization that is not known',
  TCLI_GRANT_REVOKED: 'A scheduled task authorization that was revoked', TCLI_GRANT_SCOPE: 'A scheduled task used something it is not allowed to',
};
function failureLine(entry) {
  const who = entry.grant_id ? (entry.schedule_title ? `${t('Scheduled task')}: ${entry.schedule_title}` : t('A scheduled task')) : entry.task_title ? `${t('Task')}: ${entry.task_title}` : entry.task_id ? `${t('Task')} ${entry.task_id}` : '';
  return [clockWords(timeOf(entry.at)), t(FAILURE_CODES[entry.code] || entry.code), entry.scope ? `${t('Scope')}: ${entry.scope}` : '', `${t('Relay')}: ${entry.relay}`, who].filter(Boolean).join(' · ');
}
export function TcliFailures({ opened }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/access/tcli-failures').then(setData, () => setData({ count: 0, recent: [], failed: true }));
  }, [opened]);
  const listed = Boolean(data && data.recent && data.recent.length);
  if (!data || (!data.failed && !listed)) return null;
  return (
    <SettingRow
      className="h5-access-tcli" title={t('Refused tcli calls')} titleId="h5-access-tcli-title"
      desc={data.failed ? <span id="h5-access-tcli-error">{t('Could not read the failures')}</span>
        : <span id="h5-access-tcli-count">{t('{1} refusals since this machine started (the last {2} are listed)').replace('{1}', String(data.count)).replace('{2}', String(data.recent.length))}</span>}
      control={listed ? <Button id="h5-access-tcli-show" aria-expanded={open} aria-controls="h5-access-tcli-detail" onClick={() => setOpen(value => !value)} sx={smallButton}>{t(open ? 'Hide' : 'Show')}</Button> : null}
      extra={listed ? (
        <Reveal in={open} id="h5-access-tcli-detail">
          <Hint id="h5-access-tcli-hint" sx={{ mt: 0.5 }}>{t(FAILURE_HINT)}</Hint>
          <Box id="h5-access-tcli-failures" role="list" aria-labelledby="h5-access-tcli-title">
            {data.recent.map((entry, index) => (
              <Typography key={`${entry.at}-${index}`} role="listitem" variant="caption" component="p" color="text.secondary" className="h5-access-tcli-failure" sx={{ m: 0, mt: 0.5, overflowWrap: 'anywhere' }}>{failureLine(entry)}</Typography>
            ))}
          </Box>
        </Reveal>
      ) : null}
    />
  );
}

// "Devices and sign-ins" (`#h5-sec-access-devices`): the devices, then the recent events in the same surface. In a linked device's tab: the note that
// this part is set on that device's own page.
export function AccessDevicesSection({ opened }) {
  const { remote } = useDeviceTarget();
  const [data, setData] = useState(null);
  const [events, setEvents] = useState(null); // { list, more }
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [renaming, setRenaming] = useState(null);
  const [asking, setAsking] = useState(null); // { kind: 'revoke' | 'forget', device }
  const [askError, setAskError] = useState('');
  const load = async () => {
    try {
      const [devices, recent] = await Promise.all([api('GET', '/api/access/devices'), api('GET', '/api/access/events?limit=30')]);
      setData(devices);
      setEvents({ list: (recent && recent.events) || [], more: Boolean(recent && recent.more) });
    } catch (error) { say(failure(error), true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const more = async () => {
    const list = events ? events.list : [];
    if (!list.length) return;
    setBusy(true);
    try {
      const next = await api('GET', `/api/access/events?before=${encodeURIComponent(list[list.length - 1].id)}&limit=30`);
      setEvents({ list: [...list, ...((next && next.events) || [])], more: Boolean(next && next.more) });
    } catch (error) { say(failure(error), true); } finally { setBusy(false); }
  };
  const confirmDevice = async device => {
    setBusy(true);
    say('');
    try { await api('POST', `/api/access/devices/${encodeURIComponent(device.id)}/confirm`); await load(); } catch (error) { say(failure(error), true); } finally { setBusy(false); }
  };
  const ask = (kind, device) => { setAskError(''); setAsking({ kind, device }); };
  const answer = async () => {
    if (!asking) return;
    const { kind, device } = asking;
    setBusy(true);
    setAskError('');
    try {
      const path = `/api/access/devices/${encodeURIComponent(device.id)}`;
      if (kind === 'revoke') await api('POST', `${path}/revoke`); else await api('DELETE', path);
      setAsking(null);
      say(kind === 'revoke' ? 'Signed out.' : 'Forgotten.');
      await load();
    } catch (error) { setAskError(failure(error)); } finally { setBusy(false); }
  };
  const devices = (data && data.devices) || [];
  const canSignOut = Boolean(data && data.can_sign_out);
  const shownAsk = asking || { kind: 'revoke', device: { name: '' } };
  return (
    <SettingsPart
      sec="access-devices" title="Devices and sign-ins" aside={<ScopeLabel id="access-devices" />}
      hint={remote ? null : (
        <>
          <Hint id="h5-access-devices-hint">{t('Every browser, phone and Mac app that uses this service, with the address it came from. Kept on this machine only.')}</Hint>
          {data && !canSignOut ? <Hint id="h5-access-local-hint">{t('Local access only: there is no login, so devices are only logged and nothing can be signed out.')}</Hint> : null}
          {data && IP_NOTES[data.ip_note] ? <Hint id="h5-access-ip-note">{t(IP_NOTES[data.ip_note])}</Hint> : null}
        </>
      )}
    >
      {remote ? <NoteRow><OwnPageNote id="h5-access-devices-remote" /></NoteRow> : (
        <>
          {!data ? <NoteRow><Hint id="h5-access-devices-loading">{t('Loading…')}</Hint></NoteRow> : devices.length ? (
            <Box id="h5-access-devices" role="list" aria-labelledby="h5-sec-access-devices-title">
              {devices.map(device => (
                <DeviceRow
                  key={device.id} device={device} canSignOut={canSignOut} busy={busy} onConfirm={item => void confirmDevice(item)}
                  onRename={setRenaming} onSignOut={item => ask('revoke', item)} onForget={item => ask('forget', item)}
                />
              ))}
            </Box>
          ) : <NoteRow><Hint id="h5-access-devices-empty">{t('No devices yet.')}</Hint></NoteRow>}
          <RowNotes><Feedback id="h5-access-devices-feedback" feedback={feedback} /></RowNotes>
          <Events key={opened} events={events} busy={busy} onMore={() => void more()} />
          <RenameDialog device={renaming} onClose={() => setRenaming(null)} onDone={() => { setRenaming(null); void load(); }} />
          <ConfirmDialog
            id={shownAsk.kind === 'revoke' ? 'h5-access-revoke-dialog' : 'h5-access-forget-dialog'} open={Boolean(asking)} busy={busy} error={askError}
            title={shownAsk.kind === 'revoke' ? t(`Sign out ${keep(shownAsk.device.name)}?`) : t(`Forget ${keep(shownAsk.device.name)}?`)}
            text={shownAsk.kind === 'revoke' ? t(`${keep(shownAsk.device.name)} must log in again with a code. Its open terminals close.`) : t('Its events are deleted too. If it visits again it shows up as a new device.')}
            action={shownAsk.kind === 'revoke' ? t('Sign out') : t('Forget')}
            onClose={() => setAsking(null)} onConfirm={() => void answer()}
          />
        </>
      )}
    </SettingsPart>
  );
}

// The switch "Alert me about new devices" (`#h5-sec-access-alerts`): this machine's own setting (/api/access/settings), copied to the linked
// devices by the settings sync, so it is in the Shared tab.
export function AccessAlertsSection({ opened }) {
  const [enabled, setEnabled] = useState(null);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('access-alerts');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/access/settings').then(data => setEnabled(Boolean(data && data.access_alerts)), error => say(failure(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const save = async on => {
    say('');
    clearSync();
    const data = await api('PUT', '/api/access/settings', { access_alerts: on });
    setEnabled(Boolean(data && data.access_alerts));
    void track();
  };
  return (
    <RowAnchor sec="access-alerts">
      <SwitchSettingRow
        inputId="h5-access-alerts" title={t('Alert me about new devices')} titleId="h5-sec-access-alerts-title" checked={Boolean(enabled)} disabled={enabled === null} save={save}
        desc={t('A T-Attention task asks you when a new device signs in, a known device signs in from a far address, or a code is entered wrong 5 times in 10 minutes. At most one alert per device per hour.')}
        side={<ScopeLabel id="access-alerts" scope="shared" />}
      />
      <RowNotes>
        <Feedback id="h5-access-alerts-feedback" feedback={feedback} />
        <SyncNote id="h5-access-alerts-sync" note={synced} />
      </RowNotes>
    </RowAnchor>
  );
}
