import { useEffect, useRef, useState } from 'react';
import { DevicePluginsSection } from './DevicePlugins.jsx';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { DeviceName, Pill, Reveal, api, confirmAsk, deviceText, errorText, named, t, tfill, keep } from './common.jsx';
import { Actions, EngineDialog, Feedback, Field, Group, Hint, Section, SubHeading, SwitchRow, digitsOnly, failure, useFeedback } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { ServiceLinksSection, UnlinkDialog, linkEngineKey, readLinks } from './ServiceLinks.jsx';
import { RestartButton, restartInfo } from './Restart.jsx';
import { PeerFsSwitch } from './PeerFs.jsx';
import { EngineExecSwitch } from './EngineExec.jsx';
import { SignInOnButton, SignInSwitch } from './SignInHandover.jsx';
import { PublicAddress } from './PublicAddress.jsx';
import { RemoteAccessSection } from './RemoteAccess.jsx';
import { compareVersions } from './MacApp.jsx';
import { WorkdirSection } from './WorkdirSettings.jsx';
import { ClaudeChatLimitSection } from './ClaudeChatLimit.jsx';
import { ClaudeCodeSection } from './ClaudeCodeSettings.jsx';
import { EnvironmentSection } from './EnvironmentCompare.jsx';
import { MainEngineSection } from './MainEngine.jsx';
import { UpdateBackgroundSetting, UpdateSourceSetting } from './UpdateSourceSetting.jsx';
import { ADVANCED_SECTIONS } from './settings-target.mjs';
import { ScopeLabel, SettingsSyncStatus, SyncNote, refreshSettingsSync, useSyncAfterSave } from './ScopeLabel.jsx';
import { orderDevices } from './device-order.mjs';
import { InTab, LocalOnly, refreshDeviceTargets, useDeviceTarget, useDeviceTargets } from './DeviceTarget.jsx';
import { tierBlock, tierCaption, tierHome } from './device-target.mjs';
import { errorLabel } from './engine-errors.mjs';
import { checkFailureKind, checkFailureText, lastCheckedText, withinLimit } from './update-check-failure.mjs';

// Settings "Engines", "Connection details" and "Environment" (`DeviceGroups`, one set of data for the three; these were the groups "Info" and "Connection" before the Settings home with four sections, "The Settings home" in docs/design/apps-and-navigation.md: Engines holds the main engine, the card of the device of the tab, the device list, linking, file access, sign-in, the working directory and Claude Code; Connection details the public address and the folded Advanced part; Environment the table of the tools. Before the sheet was sorted into Shared and device groups the one group was "Devices", and before it
// "Engines", "Linked services", "Rules and skills sync" and "Remote service"). Info, top to bottom: the card of the device of the tab (its name, version, "Company computer", Restart,
// Rename and Check for updates), then its "Show in task list" switch, Working directory, Public address, Claude Code and the Mac app. Connection: the device list (this machine and every
// remote Engine this Client is connected to, linked ones included, by name), "Link a device" (ServiceLinks.jsx, the recommended way to add one), the peer file access switch
// (PeerFs.jsx), sign-in, the Environment table and the folded "Advanced" part with the one-way options: "Connect a remote engine" (the
// connect form below) and "Let other clients connect to this one" (RemoteAccess.jsx). The device list was ported from the old desktop page's engine tabs in 2.87.13.
// The /api/remote-servers endpoints, their validation and their error texts: connect with an address and a pairing code or token (POST /api/remote-servers), edit
// the name and address (PUT, the saved token is reused and never sent to the browser), remove (DELETE), check (POST /:id/check), and update a remote
// Engine (/:id/check-update, /:id/apply-update, then /:id/update-status until it is back). After every change the task list is
// read again (ui.actions.enginesChanged in h5.js). "Show in task list" is one switch per device, shown when there is more than one device; it only changes
// what the list shows (h5.js `setDeviceVisible`, `/api/task-list/hidden-devices`), so it is here for a linked service too, whose other editing is blocked.
// Every device has its own engine name, and "Rename" changes it: this machine through `/api/system/engine-name`, a remote row (linked ones too) through
// `PUT /api/remote-servers/:id/name`, which renames that engine itself, or only the row here when the engine is too old (`name_source: 'local'`). A server
// without these routes shows no Rename for this machine, and the remote rows keep the name field of "Edit connection" (no `can_rename`).
// "Restart T-Agent" is on the row of this machine (Restart.jsx), from the `restart` field of `/api/system/version`.
// With the tabs of the sheet (SettingsTabs.jsx) both groups belong to the device tabs: Info draws the switch of that device only (the data is the one list for all linked devices),
// Connection the device list without the switches. The "Settings sync" status line is in the Main engine group (SettingsGroups.jsx).
// "Company computer" ("Device tier" in docs/design/linked-device-settings.md) is a switch in the row of this machine and of each linked device, in
// every tab (it belongs to that machine, never to the settings sync): this machine through /api/device-tier, a linked one through
// /api/device-settings/<id>/device-tier, its value from the device list of DeviceTarget.jsx. A marked machine has a "Company computer" pill.
// "Environment" (EnvironmentCompare.jsx) compares the tools of every machine: one table, the same in every tab, under the device list.

// The error texts live in engine-errors.mjs (the Update dialog needs them without this file).
export { errorLabel };
const STATUS = { online: 'Online', offline: 'Offline', unauthorized: 'Authentication expired', local: 'This machine' };
const statusLabel = status => STATUS[status] || 'Unknown';
const statusColor = status => (status === 'online' || status === 'local' ? 'success' : status === 'offline' || status === 'unauthorized' ? 'error' : 'default');
const UPDATE_STATUS = {
  idle: 'Not checked yet', checking: 'Checking', current: 'Up to date', available: 'Update available',
  local_newer: 'Current version is newer', updating: 'Updating', blocked: 'Update blocked', failed: 'Update failed',
  restart_pending: 'Service restart needed',
};
const updateStatusLabel = status => UPDATE_STATUS[status] || status || 'Unknown';
const installTypeLabel = type => ({ archive: 'Package update', git: 'Git fast-forward update', docker: 'Docker image update' })[type] || 'Unknown';
const versionText = version => (version ? (String(version).startsWith('v') ? String(version) : `v${version}`) : t('Unknown version'));
// "Older version": another device of the list runs a newer version ("When engines run different versions" in docs/design/update-check-and-versions.md).
const bare = version => String(version || '').replace(/^v/, '');
const isOlder = (version, versions) => versions.some(other => compareVersions(bare(other), bare(version)) === 1);
const OlderPill = () => <Pill className="h5-engine-older" tone="warning" label={t('Older version')} sx={{ flexShrink: 0 }} />;
function updateVersion(status, remote = false) {
  if (!status) return 'Unknown';
  if (remote) return status.remote_version || 'Not fetched yet';
  return status.local_version || (status.local_manifest && status.local_manifest.app_version) || 'Unknown';
}
// "http://host:port" back into the two fields of the form.
function splitAddress(baseUrl) {
  try { const parsed = new URL(baseUrl); return { url: `${parsed.protocol}//${parsed.hostname}`, port: parsed.port }; }
  catch { return { url: baseUrl || '', port: '' }; }
}
const codeOf = error => (error && error.message) || '';

// The rule of the server for an engine name: 1 to 60 characters on one line, any language. Counted in characters, so a Chinese name has the same limit.
export const NAME_MAX = 60;
export function nameProblem(value) {
  const text = String(value || '');
  if (/[\r\n]/.test(text)) return 'A name must be on one line';
  const trimmed = text.trim();
  if (!trimmed) return 'Enter a name';
  if (Array.from(trimmed).length > NAME_MAX) return 'A name can have at most 60 characters';
  return '';
}
// What a failed rename says: a known code in words, an offline engine (502 without a code of its own), else the server's own text.
function renameError(error) {
  const code = codeOf(error);
  const label = errorLabel(code);
  if (label !== code) return t(label);
  if (error && error.status === 502) return t('The engine is offline. Try again when it is online.');
  return errorText(error) || t('Operation failed');
}

// Rename one device. `target`: { kind: 'local', current: { name, default_name, custom } } for this machine, or { kind: 'remote', server } for a row of the list.
// This machine and a remote engine that keeps its own name (`name_source: 'engine'`) can go back to their default name (an empty name is the server's reset);
// a row named only here (`name_source: 'local'`) has no default, so it has no reset. The field keeps what was typed when the save fails.
function RenameDialog({ target, onClose, onDone }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef(null);
  if (target) last.current = target; // the text stays while the dialog closes
  const shown = last.current;
  const local = Boolean(shown) && shown.kind === 'local';
  const current = !shown ? '' : local ? shown.current.name : shown.server.name;
  useEffect(() => { if (target) { setValue(current || ''); setError(''); setBusy(false); } }, [target]); // eslint-disable-line react-hooks/exhaustive-deps -- a new target fills the form
  const send = async name => {
    setBusy(true);
    setError('');
    try {
      const saved = local ? await api('PUT', '/api/system/engine-name', { name }) : await api('PUT', `/api/remote-servers/${shown.server.id}/name`, { name });
      setBusy(false);
      await onDone(shown, saved);
    } catch (failed) { setError(renameError(failed)); setBusy(false); }
  };
  const save = event => {
    event.preventDefault();
    if (busy) return;
    const problem = nameProblem(value);
    if (problem) { setError(t(problem)); return; }
    void send(value.trim());
  };
  const onlyHere = !local && Boolean(shown) && shown.server.name_source === 'local';
  // This machine says whether its name is the default one; a remote engine does not, so its reset is always offered.
  const resettable = Boolean(shown) && (local || shown.server.name_source === 'engine');
  const resetDisabled = busy || (local && !shown.current.custom);
  return (
    <Dialog id="h5-engine-rename" open={Boolean(target)} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-engine-rename-title">
      <Box component="form" autoComplete="off" noValidate onSubmit={save}>
        <DialogTitle id="h5-engine-rename-title">{t('Rename engine')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Typography variant="body2" color="text.secondary" component="div">
            {t('Current name')}
            <Box component="strong" id="h5-engine-rename-current" translate="no" sx={{ display: 'block', color: 'text.primary', overflowWrap: 'anywhere' }}>{current}</Box>
          </Typography>
          <Field
            id="h5-engine-rename-name" label="Name" value={value} autoFocus disabled={busy} error={Boolean(error)}
            onChange={event => { setValue(event.target.value); setError(''); }} htmlInput={{ autoCapitalize: 'sentences', enterKeyHint: 'done' }}
          />
          {local ? (
            <Typography id="h5-engine-rename-default" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {t('Default name:')} <span translate="no">{shown.current.default_name}</span>
            </Typography>
          ) : null}
          {onlyHere ? <Typography id="h5-engine-rename-only-here" variant="body2" color="warning.main">{t('This engine is too old to be renamed. The new name only changes on this device.')}</Typography> : null}
          {busy ? <Box id="h5-engine-rename-busy" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}><CircularProgress size={16} /><Typography variant="body2" component="span">{t('Saving…')}</Typography></Box> : null}
          {error ? <Typography id="h5-engine-rename-error" role="alert" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{error}</Typography> : null}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
          {resettable ? <Button id="h5-engine-rename-reset" disabled={resetDisabled} onClick={() => void send('')} sx={{ mr: 'auto' }}>{t('Reset to default')}</Button> : null}
          <Button id="h5-engine-rename-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-engine-rename-save" type="submit" variant="contained" disabled={busy}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function ConnectDialog({ state, open, onClose, onDone }) {
  const [form, setForm] = useState({ url: '', port: '', token: '' });
  const [result, setResult] = useState({ message: '', ok: false });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setForm({ url: '', port: '', token: '' }); setResult({ message: '', ok: false }); } }, [open]);
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const values = () => ({ url: form.url.trim(), port: form.port, token: form.token.trim() });
  const test = async () => {
    setBusy(true);
    try { await api('POST', '/api/remote-servers/test', values()); setResult({ message: 'Connected', ok: true }); }
    catch (error) { setResult({ message: errorLabel(codeOf(error)), ok: false }); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try { const created = await api('POST', '/api/remote-servers', values()); onDone(created); }
    catch (error) { setResult({ message: errorLabel(codeOf(error)), ok: false }); }
    finally { setBusy(false); }
  };
  return (
    <EngineDialog
      state={state} id="h5-engine-connect" title={t('Connect remote service')} open={open} onClose={onClose}
      actions={<>
        <Button id="h5-engine-connect-cancel" onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-engine-connect-test" disabled={busy} onClick={() => void test()}>{t('Test connection')}</Button>
        <Button id="h5-engine-connect-save" variant="contained" disabled={busy} onClick={() => void save()}>{t('Connect')}</Button>
      </>}
    >
      <Field id="h5-engine-url" label="URL" value={form.url} onChange={set('url')} placeholder={t('e.g. http://192.168.1.20')} sx={{ mt: 1 }} />
      <Field id="h5-engine-port" label="Port" value={form.port} onChange={event => setForm(current => ({ ...current, port: digitsOnly(event.target.value, 5) }))} placeholder={t('e.g. 14002')} htmlInput={{ inputMode: 'numeric' }} />
      <Field id="h5-engine-token" label="Pairing code or access token" type="password" autoComplete="new-password" value={form.token} onChange={set('token')} placeholder="TA-XXXX-XXXX-XXXX or tae_…" />
      <Hint>{t('A pairing code is single-use; the token obtained is stored encrypted on the Client server.')}</Hint>
      <Feedback id="h5-engine-connect-result" feedback={{ message: result.message ? t(result.message) : '', error: !result.ok }} />
    </EngineDialog>
  );
}

function EditDialog({ state, server, onClose, onDone }) {
  const [form, setForm] = useState({ name: '', url: '', port: '' });
  const [result, setResult] = useState({ message: '', ok: false });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!server) return;
    // The form shows the connection as it is saved; the token is not part of it (it is reused and never reaches the browser).
    const address = splitAddress(server.base_url);
    setForm({ name: server.name || '', url: address.url, port: address.port });
    setResult({ message: '', ok: false });
  }, [server]);
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  // A row that can be renamed changes its name with "Rename" only: this form then neither shows nor sends it.
  const named = Boolean(server) && !server.can_rename;
  const values = () => ({ ...(named ? { name: form.name.trim() } : {}), url: form.url.trim(), port: form.port });
  const test = async () => {
    setBusy(true);
    try { await api('POST', `/api/remote-servers/${server.id}/test`, values()); setResult({ message: 'Connected; the token is valid', ok: true }); }
    catch (error) { setResult({ message: errorLabel(codeOf(error)), ok: false }); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try { await api('PUT', `/api/remote-servers/${server.id}`, values()); onDone(server); }
    catch (error) { setResult({ message: errorLabel(codeOf(error)), ok: false }); }
    finally { setBusy(false); }
  };
  return (
    <EngineDialog
      state={state} id="h5-engine-edit" title={t('Edit remote connection')} open={Boolean(server)} onClose={onClose}
      actions={<>
        <Button id="h5-engine-edit-cancel" onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-engine-edit-test" disabled={busy} onClick={() => void test()}>{t('Test connection')}</Button>
        <Button id="h5-engine-edit-save" variant="contained" disabled={busy} onClick={() => void save()}>{t('Save')}</Button>
      </>}
    >
      {named ? <Field id="h5-engine-edit-name" label="Name" value={form.name} onChange={set('name')} htmlInput={{ maxLength: 80 }} sx={{ mt: 1 }} /> : null}
      <Field id="h5-engine-edit-url" label="URL" value={form.url} onChange={set('url')} placeholder={t('e.g. https://tasks.example.com')} sx={named ? undefined : { mt: 1 }} />
      <Field id="h5-engine-edit-port" label="Port" value={form.port} onChange={event => setForm(current => ({ ...current, port: digitsOnly(event.target.value, 5) }))} placeholder={t('May be left empty for HTTPS')} htmlInput={{ inputMode: 'numeric' }} />
      <Hint>{t('The token saved for this connection is reused, so you do not need to enter it again. The new address is saved only after it verifies successfully.')}</Hint>
      <Feedback id="h5-engine-edit-result" feedback={{ message: result.message ? t(result.message) : '', error: !result.ok }} />
    </EngineDialog>
  );
}

const Row = ({ label, children, id }) => (
  <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
    <Typography variant="body2" color="text.secondary" component="span">{t(label)}</Typography>
    <Typography variant="body2" component="span" id={id} sx={{ textAlign: 'right', overflowWrap: 'anywhere' }}>{children}</Typography>
  </Box>
);
const logText = status => (Array.isArray(status && status.log) ? status.log.map(line => line.text).join('\n') : '');
const WAIT_MS = 12 * 60_000; // how long the page waits for the remote Engine to come back after an update

// The update of a remote Engine: check, the result, a confirmation, then the progress while it installs and restarts.
function UpdateDialog({ state, server, onClose, onUpdated }) {
  const [view, setView] = useState({ phase: 'checking' }); // checking | result | error | updating | failed | done | timeout
  const [log, setLog] = useState('');
  const timer = useRef(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; clearTimeout(timer.current); }, []);
  const check = async () => {
    clearTimeout(timer.current);
    setView({ phase: 'checking' });
    setLog('');
    try {
      const status = await withinLimit(api('POST', `/api/remote-servers/${server.id}/check-update`, {}), 160_000);
      if (alive.current) setView({ phase: 'result', status });
    } catch (error) {
      if (!alive.current) return;
      // A check that failed says whether GitHub could be reached from that engine and keeps the last good result under it (update-check-failure.mjs).
      const kind = checkFailureKind(codeOf(error));
      if (kind) setView({ phase: 'error', kind, message: checkFailureText(kind, server.name, tfill), status: (error.data && error.data.status) || null });
      else setView({ phase: 'error', message: errorLabel(codeOf(error)) });
    }
  };
  useEffect(() => { if (server) void check(); else clearTimeout(timer.current); }, [server]);
  const wait = target => {
    const deadline = Date.now() + WAIT_MS;
    const poll = async () => {
      if (!alive.current) return;
      try {
        const status = await api('GET', `/api/remote-servers/${server.id}/update-status`);
        if (!alive.current) return;
        if (status.status === 'blocked' || status.status === 'failed') {
          setLog(logText(status));
          setView({ phase: 'failed', message: 'Remote engine update failed', error: `${t(errorLabel(status.error))}${status.error_details ? `: ${status.error_details}` : ''}` });
          return;
        }
        setLog(logText(status));
        if (updateVersion(status) === target && status.status !== 'updating') {
          setView({ phase: 'done', message: `${server.name} ${t('upgraded to')} ${target}` });
          onUpdated(server);
          return;
        }
        setView({ phase: 'updating', message: status.message || (status.stage === 'restarting' ? 'Engine restarting…' : 'Engine updating…') });
      } catch {
        if (alive.current) setView({ phase: 'updating', message: 'Engine is offline for now, waiting for it to restart…' });
      }
      if (Date.now() >= deadline) {
        setView({ phase: 'timeout', message: 'Timed out waiting for the engine to recover', error: 'Check the remote service process and logs; the update may still be running in the background.' });
        return;
      }
      timer.current = setTimeout(poll, 2000);
    };
    timer.current = setTimeout(poll, 1000);
  };
  const apply = async () => {
    const target = updateVersion(view.status, true);
    setView({ phase: 'updating', message: 'Starting the remote update…' });
    try { await api('POST', `/api/remote-servers/${server.id}/apply-update`, {}); }
    catch (error) { setView({ phase: 'failed', message: 'Update did not start', error: t(errorLabel(codeOf(error))) }); return; }
    wait(target);
  };
  const status = view.status;
  const locked = view.phase === 'updating';
  const releaseUrl = status && status.remote_manifest && status.remote_manifest.release_url;
  const canApply = Boolean(status) && status.status === 'available' && status.install_type !== 'docker';
  const title = !server ? '' : view.phase === 'updating' ? `${t('Updating')} ${keep(server.name)}` : `${keep(server.name)} · ${t('Engine update')}`;
  return (
    <EngineDialog
      state={state} id="h5-engine-update" title={title} open={Boolean(server)} onClose={onClose} locked={locked}
      actions={<>
        <Button id="h5-engine-update-close" disabled={locked} onClick={onClose}>{t('Close')}</Button>
        {['result', 'error', 'failed', 'timeout'].includes(view.phase) ? <Button id="h5-engine-update-check" onClick={() => void check()}>{t(view.phase === 'error' && view.kind ? 'Try again' : 'Check again')}</Button> : null}
        {view.phase === 'result' && canApply ? <Button id="h5-engine-update-apply" onClick={() => void apply()}>{t('Update now')}</Button> : null}
      </>}
    >
      {view.phase === 'checking' ? (
        <Box id="h5-engine-update-state" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}><CircularProgress size={20} /><span>{t('Asking the remote engine to check GitHub for updates…')}</span></Box>
      ) : null}
      {view.phase === 'error' ? <Typography id="h5-engine-update-state" role="alert" color="error">{t(view.message)}</Typography> : null}
      {view.phase === 'error' && view.kind && view.status && view.status.last_checked_at ? (
        <Typography id="h5-engine-update-last-good" variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {[updateVersion(view.status) !== 'Unknown' ? `${updateVersion(view.status)}${view.status.last_good_status === 'available' && view.status.remote_version ? ` → ${view.status.remote_version} · ${t('Update available')}` : ''}` : '', lastCheckedText(view.status.last_checked_at, tfill)].filter(Boolean).join(' · ')}
        </Typography>
      ) : null}
      {view.phase === 'result' && status ? (
        <Box id="h5-engine-update-result" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          {/* The warning stands above "Update now": one step, no second confirmation. */}
          {canApply ? <Typography id="h5-engine-update-warning" variant="body2" color="warning.main">{t('Remote terminals disconnect during the update. The engine restarts automatically after installing dependencies, and the Client waits for it to come back.')}</Typography> : null}
          <Row label="Current version" id="h5-engine-update-current">{updateVersion(status)}</Row>
          <Row label="Latest version" id="h5-engine-update-latest">{t(updateVersion(status, true))}</Row>
          <Row label="Status" id="h5-engine-update-status">{t(updateStatusLabel(status.status))}</Row>
          <Row label="Install type" id="h5-engine-update-install">{t(installTypeLabel(status.install_type))}</Row>
          <Row label="Target branch"><code>{status.update_ref || t('Not configured')}</code></Row>
          {releaseUrl && /^https?:\/\//.test(releaseUrl) ? <Row label="Release notes"><a id="h5-engine-update-notes" href={releaseUrl} target="_blank" rel="noopener noreferrer">GitHub Release ↗</a></Row> : null}
          {status.install_type === 'docker' && status.status === 'available' ? <Hint>{t('The host update script will pull a new image and recreate the Docker engine container.')}</Hint> : null}
          {status.error ? <Typography id="h5-engine-update-error" variant="body2" color="error">{`${t(errorLabel(status.error))}${status.error_details ? `: ${status.error_details}` : ''}`}</Typography> : null}
        </Box>
      ) : null}
      {['updating', 'failed', 'done', 'timeout'].includes(view.phase) ? (
        <Box id="h5-engine-update-state" role={view.phase === 'failed' || view.phase === 'timeout' ? 'alert' : 'status'} sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          {view.phase === 'updating' ? <CircularProgress size={20} /> : null}
          <span>{t(view.message)}</span>
        </Box>
      ) : null}
      {view.error ? <Typography id="h5-engine-update-error" variant="body2" color="error">{t(view.error)}</Typography> : null}
      {log ? <Paper id="h5-engine-update-log" component="pre" variant="outlined" aria-label={t('Update log')} sx={{ m: 0, p: 1, maxHeight: '30vh', overflow: 'auto', typography: 'caption', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{log}</Paper> : null}
    </EngineDialog>
  );
}

const CompanyPill = () => <Pill className="h5-engine-company-pill" tone="warning" label={t('Company computer')} sx={{ flexShrink: 0 }} />;

// "Show in task list" in the Info group of a device tab: the switch row of that device (`placed`: the devices to list, here the one of the tab; they come in the one
// order of devices, device-order.mjs). Which devices the task list shows is one choice for all linked devices, whichever tab it is changed in.
function ShownDevices({ placed, localName, showProps, children }) {
  const rows = placed.map(({ key, server }) => ({ key, source: server ? { key, label: server.name } : { key: 'local', name: localName ? localName.name : '' } }));
  return (
    <Section id="task-list-devices" title="Show in task list" aside={<ScopeLabel id="task-list-devices" scope="shared" />}>
      <Hint>{t('Which devices the task list shows. One choice for all linked devices.')}</Hint>
      <Box id="h5-shown-devices" sx={{ display: 'flex', flexDirection: 'column' }}>
        {rows.map(({ key, source }) => {
          const show = showProps(key);
          return (
            <SwitchRow
              key={key} className="h5-shown-device h5-engine-visible" data-device={key} inputClassName="h5-engine-visible-input" checked={!show.hidden} disabled={show.last}
              label={<Box component="span" sx={NAME}><DeviceName source={source} className="h5-engine-name" /></Box>} inputLabel={t(`Show ${keep(deviceText(source))} in task list`)}
              onChange={on => show.onChange(key, on)}
            />
          );
        })}
      </Box>
      {children}
    </Section>
  );
}

// The line of a device's name (a long name is cut, `DeviceName`): subtitle1 in medium weight, as the title of a list row.
const NAME = { flex: '0 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 0.75, typography: 'subtitle1', fontWeight: 500 };

// The "more" button of a device row and its menu: every action of the row but the "Show in task list" switch. `actions`: [{ key, className, label,
// onClick, disabled, danger }]; each menu item keeps the class the action's button had (`.h5-engine-rename`, `.h5-engine-check`, ...). The menu is
// `#h5-engine-menu-<engine>`; it closes before the action runs, so a dialog the action opens takes the focus.
function RowMenu({ engine, name, actions }) {
  const [anchor, setAnchor] = useState(null);
  if (!actions.length) return <Box component="span" aria-hidden="true" sx={{ width: 40, flexShrink: 0 }} />; // keeps the switches of all rows in one column
  const menuId = `h5-engine-menu-${engine}`;
  return (
    <>
      <IconButton
        className="h5-engine-more" aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} aria-expanded={anchor ? 'true' : 'false'} edge="end"
        onClick={event => setAnchor(event.currentTarget)} {...named(t(`More actions for ${keep(name)}`))}
      ><Icon name="taskMore" size={20} /></IconButton>
      <Menu id={menuId} className="h5-engine-menu" data-engine={engine} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {actions.map(action => (
          <MenuItem key={action.key} className={action.className} disabled={action.disabled} onClick={() => { setAnchor(null); action.onClick(); }} sx={action.danger ? { color: 'error.main' } : undefined}>{action.label}</MenuItem>
        ))}
      </Menu>
    </>
  );
}

// One row of the device list (MD2 two-line list item): the name with its status, the address and version under it, then the "more" button. `children`: drawn under
// the text.
function DeviceRow({ engine, title, meta, menu, children }) {
  return (
    <Box component="li" className="h5-engine-row" data-engine={engine} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, py: 1.5, minWidth: 0, listStyle: 'none' }}>
      <Box sx={{ flex: '1 1 12rem', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>{title}</Box>
        {meta}
        {children}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, ml: 'auto', flexShrink: 0, maxWidth: '100%' }}>{menu}</Box>
    </Box>
  );
}

// `link`: this Engine is a linked service (ServiceLinks.jsx). Its address and token belong to the link, so they cannot be edited, and removing it ends the link.
// `onRename`: null when this row cannot be renamed (an older server).
// `tier`: the props of its "Company computer" switch (only `checked` is used here: the pill), or null when it has none (a remote Engine that is not linked).
// `signIn`: { peer, pagePath, onDone } for "Sign in on <name> too" (SignInHandover.jsx), or null (not linked, or an older server).
function EngineRow({ server, link, busy, tier, older, signIn = null, onCheck, onUpdate, onEdit, onRename, onRemove, feedback }) {
  const actions = [
    ...(onRename ? [{ key: 'rename', className: 'h5-engine-rename', label: t('Rename'), onClick: onRename }] : []),
    { key: 'check', className: 'h5-engine-check', label: t('Test connection'), onClick: onCheck, disabled: busy },
    { key: 'update', className: 'h5-engine-update', label: t('Check for updates'), onClick: onUpdate },
    ...(link ? [] : [{ key: 'edit', className: 'h5-engine-edit', label: t('Edit connection'), onClick: onEdit }]),
    { key: 'remove', className: 'h5-engine-remove', label: t(!link ? 'Remove connection' : link.state === 'revoked' ? 'Remove' : 'Unlink'), onClick: onRemove, danger: true },
  ];
  return (
    <DeviceRow
      engine={server.id} menu={<RowMenu engine={server.id} name={server.name} actions={actions} />}
      title={<>
        <Box component="strong" sx={NAME}><DeviceName source={{ key: `remote:${server.id}`, label: server.name }} className="h5-engine-name" /></Box>
        {link ? <Typography className="h5-engine-linked" variant="caption" color="text.secondary" sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{t('Linked')}</Typography> : null}
        <Pill className="h5-engine-status" tone={statusColor(server.status)} label={t(statusLabel(server.status))} />
        {tier && tier.checked ? <CompanyPill /> : null}
        {older ? <OlderPill /> : null}
      </>}
      meta={<Typography className="h5-engine-meta" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {[link ? link.peer_url : server.base_url, versionText(server.remote_version), server.last_checked_at ? `${t('Last checked')} ${server.last_checked_at}` : ''].filter(Boolean).join(' · ')}
      </Typography>}
    >
      {server.last_error && server.status !== 'online' ? <Typography className="h5-engine-error" variant="body2" color="error">{t(errorLabel(server.last_error))}</Typography> : null}
      {signIn ? <SignInOnButton peer={signIn.peer} name={server.name} pagePath={signIn.pagePath} onDone={signIn.onDone} /> : null}
      <Feedback feedback={feedback} />
    </DeviceRow>
  );
}

// The folded "Advanced" card of the Connection group. Its content stays mounted while it is folded; `onToggle` reports a new state.
// The toggle is the card's 48px title row; the unfolded content holds parts inside the card (level 4).
function Advanced({ open, onToggle, children }) {
  return (
    <Section id="advanced" sx={{ py: 0.5, gap: 0 }}>
      <SubHeading>
        <ButtonBase
          id="h5-devices-advanced-toggle" aria-expanded={open ? 'true' : 'false'} aria-controls="h5-devices-advanced" onClick={() => onToggle(!open)}
          sx={{ width: '100%', minHeight: 48, justifyContent: 'space-between', gap: 1, font: 'inherit', textAlign: 'left' }}
        >
          <Box component="span" sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, minWidth: 0 }}><span>{t('Advanced')}</span><ScopeLabel /></Box>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', transition: 'transform 150ms', transform: open ? 'rotate(180deg)' : 'none' }}><Icon name="down" size={16} /></Box>
        </ButtonBase>
      </SubHeading>
      <Reveal in={open} id="h5-devices-advanced" unmountOnExit={false}>
        <Box className="h5-devices-advanced-body" sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1, pb: 1.5 }}>{children}</Box>
      </Reveal>
    </Section>
  );
}

// The two device groups of a device tab, from one set of data and dialogs: Info (this device or the linked device of the tab: its name, "Company computer", version,
// check for updates, Restart, "Show in task list", working directory, public address, Claude Code, the Mac app) and Connection (the device list, "Link a device", file
// access, sign-in hand-over, rules and skills sync, the environment table and the folded Advanced part). `infoRequest` and `request`: { section, seq } from
// `ui.actions.openSettings(id)` (settings-target.mjs); a part inside "Advanced" unfolds it too.
export function DeviceGroups({ state, ui, request = null, detailsRequest = null, envRequest = null }) {
  // The device list and "Link a device" show the same links: a change in one makes both read again.
  const [linksVersion, setLinksVersion] = useState(0);
  // A link that comes or goes also changes the tabs of the sheet (DeviceTarget.jsx) and the devices of the settings sync.
  const onLinksChanged = () => { setLinksVersion(version => version + 1); void refreshDeviceTargets(); void refreshSettingsSync(); };
  const tabDevice = useDeviceTarget().device; // the device of the tab: null for this device (or without tabs)
  const wantsAdvanced = target => Boolean(target) && ADVANCED_SECTIONS.has(target.section);
  const [advanced, setAdvanced] = useState(() => wantsAdvanced(detailsRequest));
  const [advancedOpened, setAdvancedOpened] = useState(0);
  const toggleAdvanced = next => { setAdvanced(next); if (next) setAdvancedOpened(count => count + 1); };
  useEffect(() => { if (wantsAdvanced(detailsRequest) && !advanced) toggleAdvanced(true); }, [detailsRequest]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new request unfolds it
  const [servers, setServers] = useState([]);
  const [links, setLinks] = useState([]);
  const [unlinking, setUnlinking] = useState(null);
  const [localVersion, setLocalVersion] = useState(null);
  const [localName, setLocalName] = useState(null); // { name, default_name, custom } of /api/system/engine-name, or null on an older server (no Rename)
  const [localRestart, setLocalRestart] = useState(null); // { supported, reason, bootId } from /api/system/version, or null on an older server (no Restart)
  const [renaming, setRenaming] = useState(null); // the target of RenameDialog
  const [checking, setChecking] = useState(null); // id of the Engine being checked
  const [rowFeedback, setRowFeedback] = useState({}); // id -> { message, error }
  const [connecting, setConnecting] = useState(false);
  const [editing, setEditing] = useState(null);
  const [updating, setUpdating] = useState(null);
  const [feedback, say] = useFeedback();
  const [shownSynced, trackShown] = useSyncAfterSave('task-list-devices');
  const [opened, setOpened] = useState(0); // goes up each time the Engines page opens: the parts below read their data again
  const [infoOpened, setInfoOpened] = useState(0); // the same for the parts of the device itself (its folder, Claude Code)
  const [detailsOpened, setDetailsOpened] = useState(0); // the same for Connection details
  const [envOpened, setEnvOpened] = useState(0); // the same for Environment
  const { devices: linkedDevices } = useDeviceTargets(); // the linked devices with their "Company computer" flag (GET /api/device-settings/devices)
  const [localTier, setLocalTier] = useState(null); // this machine's flag (GET /api/device-tier), or null on an older server (no switch)
  const [tierShown, setTierShown] = useState({}); // device key -> the value shown while a change is saved, and after it until the group opens again
  const [tierBusy, setTierBusy] = useState({}); // device key -> true while its change is saved
  const [signInPeers, setSignInPeers] = useState([]); // GET /api/sign-in-handover/peers: the linked devices "Sign in on <name> too" can reach
  const load = async ({ keep = false } = {}) => {
    try {
      const [list, version, linked, own, tier, signIn] = await Promise.all([
        api('GET', '/api/remote-servers'),
        api('GET', '/api/system/version').catch(() => null),
        readLinks().catch(() => null),
        api('GET', '/api/system/engine-name').catch(() => null),
        api('GET', '/api/device-tier').catch(() => null),
        api('GET', '/api/sign-in-handover/peers').catch(() => null),
      ]);
      setSignInPeers(signIn && Array.isArray(signIn.peers) ? signIn.peers : []);
      setLocalTier(tier && typeof tier.company_computer === 'boolean' ? tier.company_computer : null);
      setServers(Array.isArray(list) ? list : []);
      setLocalVersion(version && version.app_version ? version.app_version : null);
      const restart = restartInfo(version);
      setLocalRestart(restart ? { ...restart, bootId: version.boot_id || null } : null);
      setLocalName(own && typeof own.name === 'string' ? own : null);
      setLinks(linked || []);
      if (!keep) say('');
    } catch (error) { say(failure(error), true); }
  };
  const seenLinks = useRef(linksVersion);
  useEffect(() => {
    if (seenLinks.current === linksVersion) return;
    seenLinks.current = linksVersion;
    void load({ keep: true });
  }, [linksVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const linkOf = server => links.find(link => link.remote_server_id === server.id);
  // The engine selector of the task list follows every change; `key` is the Engine whose connection changed (its terminals are reconnected).
  const changed = async key => { await load(); if (ui.actions.enginesChanged) await ui.actions.enginesChanged(key); };
  const note = (id, message, error = false) => setRowFeedback(all => ({ ...all, [id]: { message: message ? t(message) : '', error } }));
  const check = async server => {
    setChecking(server.id);
    note(server.id, '');
    try {
      const fresh = await api('POST', `/api/remote-servers/${server.id}/check`, {});
      setServers(all => all.map(item => (item.id === server.id ? { ...item, ...fresh } : item)));
      note(server.id, 'Connected');
    } catch (error) {
      const fresh = error.data && error.data.server;
      if (fresh) setServers(all => all.map(item => (item.id === server.id ? { ...item, ...fresh } : item)));
      note(server.id, errorLabel(codeOf(error)), true);
    } finally { setChecking(null); }
  };
  // The switches: only with more than one device, and not on an older server. Dropped when the server refuses (a stale page after another device changed the list).
  const hidden = state.hiddenDevices || { supported: false, keys: [] };
  const devices = ['local', ...servers.map(server => `remote:${server.id}`)];
  const visibleDevices = devices.filter(key => !hidden.keys.includes(key));
  const switches = hidden.supported && devices.length > 1;
  const setVisible = async (device, visible) => {
    try { await ui.actions.setDeviceVisible(device, visible); void trackShown(); }
    catch (error) { say(`${t(errorLabel(codeOf(error)))}`, true); }
  };
  // "Company computer": the switch shows the new value at once and goes back when the save fails, with the reason on the row. A linked device's
  // value is read again from the device list after the change (the server drops its cached answer for that row).
  const without = key => all => { const next = { ...all }; delete next[key]; return next; };
  const setTier = async (key, server, value) => {
    setTierBusy(all => ({ ...all, [key]: true }));
    setTierShown(all => ({ ...all, [key]: value }));
    note(server ? server.id : 'local', '');
    try {
      const saved = await api('PUT', server ? `/api/device-settings/${server.id}/device-tier` : '/api/device-tier', { company_computer: value });
      const now = saved && typeof saved.company_computer === 'boolean' ? saved.company_computer : value;
      if (server) { setTierShown(all => ({ ...all, [key]: now })); void refreshDeviceTargets(); }
      else { setLocalTier(now); setTierShown(without(key)); }
    } catch (error) {
      setTierShown(without(key));
      note(server ? server.id : 'local', renameError(error), true);
    } finally { setTierBusy(without(key)); }
  };
  const localTierName = localName ? localName.name : '';
  const tierContext = { local: { name: localTierName, company: localTier }, devices: linkedDevices };
  const shownTier = (key, stored) => (Object.hasOwn(tierShown, key) ? tierShown[key] : stored === true);
  const localTierProps = () => {
    if (localTier === null) return null;
    const checked = shownTier('local', localTier);
    return { device: 'local', checked, disabled: Boolean(tierBusy.local), caption: t(tierCaption({ on: checked, home: tierHome('local', tierContext) })), onChange: on => void setTier('local', null, on) };
  };
  const tierProps = server => {
    const device = linkedDevices.find(item => item.id === server.id);
    if (!device) return null; // not a linked device (or the list is not read yet): nothing to change
    const key = `remote:${server.id}`;
    const block = tierBlock(device);
    const checked = shownTier(key, device.company_computer);
    const caption = tierCaption({ on: checked, block, name: server.name || device.name, home: tierHome(server.id, tierContext) });
    return { device: key, checked, disabled: Boolean(block) || Boolean(tierBusy[key]), caption: t(caption), onChange: on => void setTier(key, server, on) };
  };
  const localTierRow = localTierProps();
  const versions = [localVersion, ...servers.map(server => server.remote_version)].filter(Boolean);
  const showProps = device => (switches ? { device, hidden: hidden.keys.includes(device), last: visibleDevices.length === 1 && visibleDevices[0] === device, onChange: (key, visible) => void setVisible(key, visible) } : null);
  // After a rename: this list, the task list and every other place that names a device (the same refresh as any change here); the links list too.
  const renamed = async target => {
    setRenaming(null);
    if (target.kind === 'remote' && linkOf(target.server)) onLinksChanged();
    await changed(null);
    ui.notify(t('Saved'), 'success'); // a message of its own, not a line at the bottom of the list
  };
  const restartHere = Boolean(localRestart);
  // Remove with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): a plain connection goes at once and this engine keeps it for Undo; a
  // service link keeps its own dialog (it is undone on both engines), and an engine without the route gets the question as before.
  const remove = async server => {
    const link = linkOf(server);
    if (link) { setUnlinking(link); return; }
    try {
      await ui.undoableDelete.run({
        text: t('Connection removed'),
        remove: () => api('POST', `/api/remote-servers/${server.id}/undoable-delete`),
        gone: () => changed(`remote:${server.id}`),
        restore: async () => { await api('POST', `/api/remote-servers/${server.id}/undo-delete`); await changed(null); },
        fallback: { open: () => { void removeAsking(server); } },
      });
    } catch (error) { say(failure(error), true); }
  };
  const removeAsking = async server => {
    if (!await confirmAsk({ title: t('Remove this connection?'), body: [{ raw: server.name }, t('Remote data is not deleted.')], confirmLabel: t('Remove'), destructive: true })) return;
    try { await api('DELETE', `/api/remote-servers/${server.id}`); await changed(`remote:${server.id}`); ui.notify(t('Removed'), 'success'); }
    catch (error) { say(failure(error), true); }
  };
  // The remote access list is read when "Advanced" unfolds, and again each time the group opens while it is unfolded.
  const remoteOpened = advanced ? detailsOpened + advancedOpened : 0;
  const status = <><Feedback id="h5-engines-feedback" feedback={feedback} /><SyncNote id="h5-engines-sync" note={shownSynced} /></>;
  const localSource = (state.sources || []).find(source => source.key === 'local') || {};
  const sourceName = localSource.name || (localName ? localName.name : '');
  // The rows in the one order of devices, by name (device-order.mjs; "Devices in one order" in docs/design/entry-symmetry.md): this machine has no
  // place of its own, only its small label. The remote rows before and after it.
  const placed = orderDevices([
    { key: 'local', name: (localName && localName.name) || sourceName || 'This machine', instanceId: localSource.instanceId || null },
    ...servers.map(server => ({ key: `remote:${server.id}`, name: server.name, instanceId: server.instance_id || null, server })),
  ]);
  const localAt = placed.findIndex(entry => entry.key === 'local');
  // "Sign in on <name> too": a linked row whose engine the peers answer names (by instance id); the page path of this page (/ or /h5) is kept there.
  const signInProps = server => {
    const peer = linkOf(server) && server.instance_id ? signInPeers.find(item => item.instance_id === server.instance_id) : null;
    if (!peer) return null;
    return { peer, pagePath: location.pathname === '/h5' ? '/h5' : '/', onDone: (message, error) => setRowFeedback(all => ({ ...all, [server.id]: { message, error } })) };
  };
  const engineRow = server => (
    <EngineRow
      key={server.id} server={server} link={linkOf(server)} busy={checking === server.id} older={isOlder(server.remote_version, versions)} tier={tierProps(server)} signIn={signInProps(server)} feedback={rowFeedback[server.id] || { message: '', error: false }}
      onCheck={() => void check(server)} onUpdate={() => setUpdating(server)} onEdit={() => setEditing(server)} onRemove={() => void remove(server)}
      onRename={server.can_rename ? () => setRenaming({ kind: 'remote', server }) : null}
    />
  );
  // The Info group draws the device of the tab: this device, or the linked device whose tab is chosen (its row of the device list).
  const infoServer = tabDevice ? servers.find(server => server.id === tabDevice.id) || null : null;
  const infoKey = infoServer ? `remote:${infoServer.id}` : 'local';
  const infoTier = infoServer ? tierProps(infoServer) : localTierRow;
  const infoLink = infoServer ? linkOf(infoServer) : null;
  const infoFeedback = rowFeedback[infoServer ? infoServer.id : 'local'] || { message: '', error: false };
  const infoName = infoServer
    ? <DeviceName source={{ key: infoKey, label: infoServer.name }} className="h5-info-name" />
    : <DeviceName source={{ key: 'local', name: localName ? localName.name : '' }} className="h5-info-name" hintClassName="h5-info-hint" hint />;
  const infoMeta = infoServer
    ? [infoLink ? infoLink.peer_url : infoServer.base_url, versionText(infoServer.remote_version), infoServer.last_checked_at ? `${t('Last checked')} ${infoServer.last_checked_at}` : ''].filter(Boolean).join(' · ')
    : null;
  const canRename = infoServer ? Boolean(infoServer.can_rename) : Boolean(localName);
  const rename = () => setRenaming(infoServer ? { kind: 'remote', server: infoServer } : { kind: 'local', current: localName });
  const checkUpdate = () => (infoServer ? setUpdating(infoServer) : ui.actions.openUpdate && ui.actions.openUpdate());
  const info = tabDevice && !infoServer ? <span id="h5-sec-device-info" hidden /> : (
    <Section id="device-info" title={infoServer ? 'Device details' : 'This device'}>
      <Box className="h5-info-device" data-engine={infoKey} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
        <Box component="strong" sx={NAME}>{infoName}</Box>
        {infoServer ? <Pill className="h5-info-status" tone={statusColor(infoServer.status)} label={t(statusLabel(infoServer.status))} /> : <Pill tone="success" label={t('Local')} sx={{ flexShrink: 0 }} />}
        {infoTier && infoTier.checked ? <CompanyPill /> : null}
        {isOlder(infoServer ? infoServer.remote_version : localVersion, versions) ? <OlderPill /> : null}
      </Box>
      <Typography className="h5-info-meta" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{infoMeta === null ? <span id="h5-info-version">{versionText(localVersion)}</span> : infoMeta}</Typography>
      {infoServer && infoServer.last_error && infoServer.status !== 'online' ? <Typography className="h5-info-error" variant="body2" color="error">{t(errorLabel(infoServer.last_error))}</Typography> : null}
      {infoTier ? (
        <SwitchRow
          className="h5-engine-company" data-device={infoTier.device} inputId="h5-info-company" inputClassName="h5-engine-company-input" label={t('Company computer')}
          secondary={infoTier.caption} checked={infoTier.checked} disabled={infoTier.disabled} onChange={infoTier.onChange}
        />
      ) : null}
      <UpdateSourceSetting key={infoKey} path={infoServer ? `/api/device-settings/${infoServer.id}/system/update-source` : '/api/system/update-source'} opened={infoOpened} />
      <UpdateBackgroundSetting key={`background:${infoKey}`} path={infoServer ? `/api/device-settings/${infoServer.id}/system/update-background` : '/api/system/update-background'} opened={infoOpened} />
      <Actions>
        {/* Restart keeps its own button and confirmation dialog (Restart.jsx); it is for this machine only. */}
        {!infoServer && restartHere ? <RestartButton restart={localRestart} bootId={localRestart.bootId} /> : null}
        {canRename ? <Button id="h5-info-rename" onClick={rename}>{t('Rename')}</Button> : null}
        {infoServer || ui.actions.openUpdate ? <Button id="h5-info-update" onClick={checkUpdate}>{t('Check for updates')}</Button> : null}
      </Actions>
      <Feedback feedback={infoFeedback} />
    </Section>
  );
  return (
    <>
      <Group id="engines" title="Engines" request={request} onOpen={() => { void load(); setTierShown({}); setInfoOpened(count => count + 1); setOpened(count => count + 1); }}>
        {/* The shared parts: the engine that holds the shared settings, and the status of their copying (only while there is a Shared tab). */}
        <InTab part="main-engine"><MainEngineSection opened={opened} /></InTab>
        <InTab part="settings-sync"><SettingsSyncStatus opened={opened} /></InTab>
        {/* The device of the tab: its name and version, then the device list, linking and the other parts of the device. */}
        <InTab part="device-info">{info}</InTab>
        <InTab part="device-plugins"><DevicePluginsSection ui={ui} opened={opened} /></InTab>
        {switches ? <InTab part="task-list-devices"><ShownDevices placed={placed.filter(entry => entry.key === infoKey)} localName={localName} showProps={showProps}>{status}</ShownDevices></InTab> : status}
        {/* The device list: one card, one row per device (by name), each with its "more" menu. */}
        <InTab part="engine-name">
          <Section id="engine-name" title="All devices">
            <Hint>{t('The machines whose tasks and terminals this page shows, by name. To add one, link it below.')}</Hint>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '&:empty': { display: 'none' } }}>
              <ScopeLabel id="engine-name" subject="Device names" follow={false} />
            </Box>
            <Box component="ul" id="h5-engine-list" sx={{ display: 'flex', flexDirection: 'column', m: 0, p: 0, '& > li + li': { borderTop: 1, borderColor: 'divider' } }}>
              {placed.slice(0, localAt).map(entry => engineRow(entry.server))}
              <DeviceRow
                engine="local"
                menu={<RowMenu engine="local" name={localName ? localName.name : t('This machine')} actions={localName ? [{ key: 'rename', className: 'h5-engine-rename', label: t('Rename'), onClick: () => setRenaming({ kind: 'local', current: localName }) }] : []} />}
                title={<>
                  <Box component="strong" sx={NAME}><DeviceName source={{ key: 'local', name: localName ? localName.name : '' }} className="h5-engine-name" hintClassName="h5-engine-hint" hint /></Box>
                  <Pill tone="success" label={t('Local')} sx={{ flexShrink: 0 }} />
                  {localTierRow && localTierRow.checked ? <CompanyPill /> : null}
                  {isOlder(localVersion, versions) ? <OlderPill /> : null}
                </>}
                meta={<Typography className="h5-engine-meta" variant="body2" color="text.secondary"><span id="h5-engine-local-version">{versionText(localVersion)}</span></Typography>}
              >
                <Feedback feedback={rowFeedback.local || { message: '', error: false }} />
              </DeviceRow>
              {placed.slice(localAt + 1).map(entry => engineRow(entry.server))}
            </Box>
            {servers.length ? null : <Hint id="h5-engine-empty">{t('No other devices yet')}</Hint>}
            <Feedback id="h5-engines-list-feedback" feedback={feedback} />
          </Section>
        </InTab>
        <InTab part="link"><ServiceLinksSection state={state} ui={ui} version={linksVersion} opened={opened} onChanged={onLinksChanged} /></InTab>
        <InTab part="peer-fs"><PeerFsSwitch opened={opened} /></InTab>
        <InTab part="engine-exec"><EngineExecSwitch opened={opened} /></InTab>
        <InTab part="sign-in"><SignInSwitch opened={opened} /></InTab>
        <InTab part="workdir"><WorkdirSection opened={infoOpened} /></InTab>
        <InTab part="claude-code"><ClaudeCodeSection opened={infoOpened} /></InTab>
        <InTab part="claude-chat-limit"><ClaudeChatLimitSection opened={infoOpened} /></InTab>
      </Group>
      <Group id="connection-details" title="Connection details" request={detailsRequest} onOpen={() => { void load(); setDetailsOpened(count => count + 1); }}>
        <InTab part="public-address"><PublicAddress opened={detailsOpened} name={sourceName} /></InTab>
        <InTab part="advanced">
          <Advanced open={advanced} onToggle={toggleAdvanced}>
            <LocalOnly id="h5-devices-advanced-remote">
              <Hint id="h5-devices-advanced-hint">{t('One-way connections, for a device that should not see this one or runs an older version. Linking above is the recommended way.')}</Hint>
              <Section id="connect" title="Connect a remote engine" level={4}>
                <Hint>{t('Enter the other client’s address and a pairing code made there under “Let other clients connect to this one”. Only this side sees the other.')}</Hint>
                <Actions><Button id="h5-engine-connect-open" onClick={() => setConnecting(true)}>{t('Connect remote service')}</Button></Actions>
              </Section>
              <RemoteAccessSection opened={remoteOpened} />
            </LocalOnly>
          </Advanced>
        </InTab>
      </Group>
      <Group id="environment" title="Environment" request={envRequest} onOpen={() => setEnvOpened(count => count + 1)}>
        <InTab part="environment"><EnvironmentSection opened={envOpened} localName={sourceName} /></InTab>
      </Group>
      <ConnectDialog state={state} open={connecting} onClose={() => setConnecting(false)} onDone={created => { setConnecting(false); void changed(null); say(`${t('Connected')}: ${created && created.name ? created.name : ''}`); }} />
      <EditDialog state={state} server={editing} onClose={() => setEditing(null)} onDone={server => { setEditing(null); void changed(`remote:${server.id}`); say('Saved'); }} />
      <UnlinkDialog link={unlinking} onClose={() => setUnlinking(null)} onDone={async link => { setUnlinking(null); onLinksChanged(); if (ui.actions.enginesChanged) await ui.actions.enginesChanged(linkEngineKey(link)); say('Unlinked'); }} />
      <RenameDialog target={renaming} onClose={() => setRenaming(null)} onDone={renamed} />
      <UpdateDialog state={state} server={updating} onClose={() => { setUpdating(null); void load(); }} onUpdated={server => void changed(`remote:${server.id}`)} />
    </>
  );
}
