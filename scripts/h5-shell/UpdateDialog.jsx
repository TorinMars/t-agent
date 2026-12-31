// The Update dialog (UpdateButton in Update.jsx opens it; a chunk of its own, screen-update.jsx, loaded by lazy-screens.jsx when it first opens or when
// the pointer, a finger or the focus reaches an Update button). It uses the /api/system update endpoints: opening it checks for a new version (nothing
// is installed by the check); "Update now" starts the update and follows it while the service restarts. A forced update is offered only after an update
// was blocked by local uncommitted changes (WORKTREE_DIRTY). The button keeps the poll, the red dot and the silent reload: `status` is its
// last read (`setStatus` writes it back), `manual.current` is true while this dialog follows an update (the silent reload stands aside), and
// `reloadAfterRestart.current` is set by "Update all" for this machine (the silent reload runs only then).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { Icon } from './Icons.jsx';
import { api, t, tfill, keep } from './common.jsx';
import { SwitchRow } from './Form.jsx';
import { LinkedList, useLinkedUpdates } from './LinkedUpdates.jsx';
import { ReleaseNotes } from './ReleaseNotes.jsx';
import { RESTART_GRACE_MS, SLOW_RESTART_MS } from './restart-wait.mjs';
import { checkFailureKind, checkFailureText, lastCheckedText, withinLimit } from './update-check-failure.mjs';
import { HIT_44, TOUCH, PRESS } from './theme.mjs';
import { KEEPS_RUNNING, RESTART_COST } from './update-ready-model.mjs';
import { mainAhead, mainErrorText, mainRowOf, sourceNote } from './update-source-text.mjs';

// The texts of the updater (the same as the old desktop page's, so the Chinese dictionary keeps its translations).
const STATUS = {
  idle: 'Not checked yet', checking: 'Checking', current: 'Up to date', available: 'Update available',
  local_newer: 'Local version is newer', blocked: 'Update blocked', updating: 'Updating', failed: 'Check failed',
  restart_pending: 'Service restart needed',
};
const statusLabel = status => STATUS[status] || status || 'Unknown';
export const RESTART_HELP = [
  ['PM2', 'pm2 restart t-agent'],
  ['macOS login service', 'launchctl kickstart -k gui/$(id -u)/com.tagent.client'],
  ['Linux systemd', 'sudo systemctl restart t-agent'],
];
export function errorLabel(code) {
  return ({
    VERSION_REQUEST_TIMEOUT: 'GitHub request timed out', VERSION_RESPONSE_TOO_LARGE: 'Version file exceeds the size limit',
    INVALID_APP_VERSION: 'Remote version is not valid SemVer', INVALID_MANIFEST: 'Remote version file is malformed',
    UNTRUSTED_VERSION_URL: 'Version link is not trusted', VERSION_URL_NOT_CONFIGURED: 'No GitHub version link configured',
    WORKTREE_DIRTY: 'Local uncommitted changes', BRANCH_DIVERGED: 'Local branch has diverged',
    TRACKED_RUNTIME_FILES: 'Config or data files are tracked by Git; forced update stopped to protect data',
    VERSION_SOURCE_MISMATCH: 'GitHub version does not match the Git branch', UPDATE_ADMIN_REQUIRED: 'Only the update administrator can run updates',
    INVALID_UPDATE_REPOSITORY: 'Update repository is misconfigured', INVALID_UPDATE_REF: 'Update branch is misconfigured',
    INVALID_UPDATE_ARCHIVE: 'Downloaded update package has an invalid structure', UNSAFE_UPDATE_ARCHIVE: 'Update package contains unsafe files',
    ARCHIVE_CURL_FAILED: 'Update package download failed', ARCHIVE_TAR_FAILED: 'Update package extraction failed',
    NPM_INSTALLING_FAILED: 'Dependency install failed. Check the Node/npm environment',
    NPM_BUILDING_FAILED: 'Frontend build failed',
    NODE_PTY_LOAD_FAILED: 'Terminal native module install failed',
  })[code] || code || '';
}
const installLabel = type => ({ archive: 'Package update', git: 'Git fast-forward update' })[type] || 'Unknown';
function formatTime(value) {
  if (!value) return t('Not checked yet');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
// A failed check says whether GitHub could be reached, with the name of this machine, and never the output of a command (update-check-failure.mjs).
function errorText(status, name) {
  const main = mainErrorText(status.error, status.source_engine, tfill);
  if (main) return main;
  const kind = checkFailureKind(status.error);
  if (kind) return checkFailureText(kind, name, tfill);
  return `${t(errorLabel(status.error)) || t(status.message || 'Update failed')}${status.error_details ? `: ${status.error_details}` : ''}`;
}
const lines = status => (Array.isArray(status.log) ? status.log.map(line => line.text).join('\n') : '');
// What the service is waiting for after "Update all" (the codes of update_when_idle).
// `restart`: the service waits to restart for code already on disk (update_when_idle.action 'restart'), not to install an update.
function waitingLabel({ code, count }, restart) {
  const lead = restart ? 'Waiting to restart' : 'Waiting';
  if (code === 'terminal_running') {
    const number = Math.max(1, Number(count) || 1);
    return number === 1 ? `${lead}: 1 terminal running` : `${lead}: ${number} terminals running`;
  }
  const what = ({ terminal_program: 'an open program such as vim or ssh', recent_input: 'recent typing' })[code];
  if (what) return `${lead}: ${what}`;
  return restart ? 'Waiting for the service to be idle to restart' : 'Waiting for the service to be idle';
}
const clockTime = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};
// The one status line of an engine that was asked to update when idle; null when there is nothing to say. The first reason the server lists is the one shown: the next one appears when it clears.
function idleStateLine(auto) {
  const restart = auto.action === 'restart';
  if (auto.state === 'applying') return t(restart ? 'Restarting the service…' : 'Updating…');
  if (auto.state === 'gave_up') return `${t(restart ? 'Restart stopped for this code' : 'Update stopped for this version')}${auto.last_error ? `: ${t(errorLabel(auto.last_error))}` : ''}`;
  if (auto.state !== 'waiting' && auto.state !== 'idle') return null;
  const waiting = Array.isArray(auto.waiting_for) ? auto.waiting_for[0] : null;
  if (auto.state === 'waiting' && waiting) return t(waitingLabel(waiting, restart));
  const time = auto.quiet_until && (auto.state === 'waiting' || new Date(auto.quiet_until).getTime() > Date.now()) ? clockTime(auto.quiet_until) : null;
  if (!time) return null;
  return t(restart ? `Will restart at about ${time}` : `Will update at about ${time}`);
}
const MONO = { typography: 'caption', fontFamily: 'ui-monospace, Menlo, monospace', wordBreak: 'break-all' };
const Detail = ({ label, id, children }) => (
  <>
    <dt>{t(label)}</dt>
    <dd style={{ margin: 0, overflowWrap: 'anywhere' }} id={id}>{children}</dd>
  </>
);

export function UpdateDialog({ ui, open, onClose, setStatus, reloadAfterRestart, manual, applyNow }) {
  const [view, setView] = useState({ phase: 'checking' }); // checking | current | available | restart | updating | error
  const [force, setForce] = useState(false);
  const [log, setLog] = useState('');
  const [slow, setSlow] = useState(false); // the restart takes long: offer to reload by hand
  const timer = useRef(null);
  const alive = useRef(true);
  const logNode = useRef(null);
  const sources = (ui && ui.get && ui.get().sources) || [];
  const hereName = (sources.find(source => source.key === 'local') || {}).name || t('This machine'); // named in the text of a failed check
  const linked = useLinkedUpdates(open, idleStateLine); // the connected services, "Also update" and "Update all" (LinkedUpdates.jsx)
  const [allStarted, setAllStarted] = useState(false); // "Update all" was pressed in this opening
  const [nowStarted, setNowStarted] = useState(false); // and "Restart all now"
  useEffect(() => () => { alive.current = false; clearInterval(timer.current); }, []);
  useEffect(() => { const node = logNode.current; if (node) node.scrollTop = node.scrollHeight; }, [log]);

  const monitor = (bootId = null) => {
    manual.current = true;
    clearInterval(timer.current);
    let restartingAt = null;
    let down = false;
    timer.current = setInterval(async () => {
      let next;
      try { next = await api('GET', '/api/system/update-status'); } catch { down = true; return; }
      if (!alive.current) return;
      const restarted = down || (restartingAt && Date.now() - restartingAt > RESTART_GRACE_MS) || (bootId && next.boot_id && next.boot_id !== bootId);
      setLog(lines(next));
      if (next.status === 'blocked' || next.status === 'failed') {
        manual.current = false;
        clearInterval(timer.current);
        setStatus(next);
        setView(previous => ({ ...previous, phase: 'error', message: errorText(next, hereName), dirty: next.error === 'WORKTREE_DIRTY' }));
      } else if (next.stage === 'completed' || (next.status !== 'updating' && restarted)) {
        clearInterval(timer.current);
        setView(previous => ({ ...previous, phase: 'updating', message: 'Update complete, reloading…' }));
        setTimeout(() => { if (window.TANoteOwnReload) window.TANoteOwnReload(); location.reload(); }, 1500);
      } else {
        if (next.stage === 'restarting' && !restartingAt) { restartingAt = Date.now(); setTimeout(() => { if (alive.current) setSlow(true); }, SLOW_RESTART_MS); }
        setView(previous => ({ ...previous, phase: 'updating', message: next.stage === 'restarting' ? 'Restarting the PC service, this page reloads when it is back…' : (next.message || 'Updating…') }));
      }
    }, 1000);
  };

  const check = async () => {
    setView({ phase: 'checking' });
    setLog('');
    setSlow(false);
    let next;
    try {
      next = await withinLimit(api('POST', '/api/system/check-update', {}), 90_000); // this machine's own limit is shorter: a check that never answers ends here
    } catch (error) {
      if (!alive.current) return;
      // A failed check answers 502 with { error, status }: show the state it left, with the error.
      const left = error.data && error.data.status;
      if (left) setStatus(left);
      // The status of a failed check keeps the last good result (versions, last_checked_at, last_good_status), so its lines stay on the page.
      const kind = checkFailureKind(error.message);
      setView({ phase: 'error', kind, message: kind ? checkFailureText(kind, hereName, tfill) : mainErrorText(error.message, left && left.source_engine, tfill) || t(errorLabel(error.message)) || error.message || 'Update failed', status: left || null });
      return;
    }
    if (!alive.current) return;
    setStatus(next);
    setForce(false);
    if (next.status === 'updating') { setView({ phase: 'updating', status: next, message: next.message || 'Updating…' }); monitor(); }
    else if (next.status === 'restart_pending') setView({ phase: 'restart', status: next });
    else if (next.error || next.status === 'failed' || next.status === 'blocked') setView({ phase: 'error', status: next, kind: checkFailureKind(next.error), message: errorText(next, hereName), dirty: next.error === 'WORKTREE_DIRTY' });
    else if (next.status === 'available') {
      setView({ phase: 'available', status: next });
      // A new version is announced once (notice_version, kept by the server); seeing it here counts as announced.
      if (next.remote_version && next.remote_version !== next.notice_version) api('POST', '/api/system/update-notified', { version: next.remote_version }).catch(() => {});
    } else setView({ phase: 'current', status: next });
  };

  // "Update now": this machine. With other services ticked it is "Restart all now": this machine's server updates them first and itself last.
  const start = async () => {
    const forced = force && view.forceOffered && view.status && view.status.install_type !== 'archive';
    const here = view.phase === 'available' && Boolean(view.status && view.status.is_update_admin);
    if (here && !forced && linked.selected) {
      setAllStarted(true);
      setNowStarted(true);
      if (reloadAfterRestart) reloadAfterRestart.current = true; // this machine restarts after the others: the page reloads once it may
      await linked.start({ here: { target: view.status.remote_version } });
      return;
    }
    if (here) await applyHere(forced);
  };

  // Applies the update of this machine and follows it through the restart ("Update now", and "Restart now" of the "is ready" notice).
  const applyHere = async forced => {
    setView(previous => ({ ...previous, phase: 'updating', message: 'Updating…' }));
    manual.current = true;
    try {
      let bootId = null;
      try { bootId = (await api('GET', '/api/system/version')).boot_id || null; } catch { /* the monitor falls back to the restart grace period */ }
      await api('POST', '/api/system/apply-update', forced ? { confirm: true, force: true } : { confirm: true });
      monitor(bootId);
    } catch (error) {
      manual.current = false;
      setView(previous => ({ ...previous, phase: 'error', message: t(errorLabel(error.message)) || error.message || 'Update not run' }));
    }
  };

  // "Update all": every engine with an update, this machine included, updates by itself under its own idle rule; the rows follow each one.
  const updateAll = async () => {
    setAllStarted(true);
    if (view.phase === 'available' && view.status && view.status.is_update_admin && reloadAfterRestart) reloadAfterRestart.current = true; // this machine restarts by itself later: the page reloads once it may
    const here = view.phase === 'available' && view.status && view.status.is_update_admin ? { target: view.status.remote_version } : null;
    await linked.startAll({ here });
  };

  // Each opening checks again; in a layout effect, so the first frame of the dialog already says "Checking" and never shows the last opening's answer.
  // "Restart now" of the notice: the version is downloaded and verified already, so it applies at once, without asking for the latest version first.
  useLayoutEffect(() => {
    if (!open) return;
    setAllStarted(false);
    setNowStarted(false);
    if (applyNow && applyNow.current) {
      applyNow.current = false;
      setLog('');
      setSlow(false);
      setView({ phase: 'updating', message: 'Updating…' });
      void applyHere(false);
      return;
    }
    void check();
    void linked.load();
  }, [open]);
  // While the new version is downloaded in the background, the dialog follows it until it is ready (or the download stops).
  const downloading = open && view.phase === 'available' && Boolean(view.status && view.status.preparing);
  useEffect(() => {
    if (!downloading) return undefined;
    const poll = setInterval(async () => {
      let next;
      try { next = await api('GET', '/api/system/update-status'); } catch { return; }
      if (!alive.current || next.status === 'updating') return;
      setStatus(next);
      setView(previous => (previous.phase === 'available' ? { ...previous, status: next } : previous));
    }, 2000);
    return () => clearInterval(poll);
  }, [downloading]);
  const setBackground = async enabled => {
    try {
      const background = await api('PUT', '/api/system/update-background', { enabled });
      const next = await api('GET', '/api/system/update-status');
      if (!alive.current) return;
      setStatus(next);
      setView(previous => (previous.status ? { ...previous, status: { ...next, background_updates: background } } : previous));
    } catch (error) { ui.notify(`${t('Could not save')}: ${t(error.message)}`, 'error'); }
  };

  const busy = view.phase === 'checking' || view.phase === 'updating';
  // While the update runs the modal cannot be closed by accident (the service is about to restart).
  const close = () => { if (view.phase !== 'updating') { onClose(); clearInterval(timer.current); manual.current = false; } };
  const shown = view.status || null;
  const notes = shown && shown.remote_manifest && shown.remote_manifest.release_url;
  const published = shown && shown.remote_manifest && shown.remote_manifest.published_at;
  const admin = Boolean(shown && shown.is_update_admin);
  const archive = shown && shown.install_type === 'archive';
  const forcing = Boolean(force && view.forceOffered && !archive);
  const noRestart = shown && shown.restart_required === false;
  const updateHere = view.phase === 'available' && admin;
  const prepared = shown && shown.prepared && shown.prepared.version === shown.remote_version ? shown.prepared : null;
  // What the newer versions bring: of the version that is available, or of the code on disk that waits for a restart. Asked again once it is downloaded.
  const target = view.phase === 'available' ? shown && shown.remote_version : view.phase === 'restart' ? shown && shown.local_version : null;
  const [brings, setBrings] = useState({ target: null, rows: [] });
  useEffect(() => {
    if (!open || !target) return undefined;
    let current = true;
    api('GET', `/api/system/update-notes?version=${encodeURIComponent(target)}`)
      .then(answer => { if (current) setBrings({ target, rows: Array.isArray(answer.notes) ? answer.notes : [] }); }, () => {});
    return () => { current = false; };
  }, [open, target, prepared && prepared.commit]);
  const newNotes = target && brings.target === target ? <ReleaseNotes id="h5-update-whats-new" rows={brings.rows} maxHeight={theme => theme.notices.notesHeight} headingSx={{ mt: 1 }} listProps={{ sx: { flex: '0 0 auto' } }} /> : null;
  // With a version downloaded ahead, or on its way, the status row says that instead of only that there is one.
  const readyText = shown && shown.status === 'available' && (prepared ? (noRestart ? 'Downloaded, ready to install' : 'Downloaded, ready to restart') : shown.preparing ? 'Downloading in the background' : null);
  const together = !forcing && linked.selected > 0; // the ticked engines restart with this machine
  const nowLabel = forcing ? 'Force update now' : prepared ? (noRestart ? 'Install now' : together ? 'Restart all now' : 'Restart now') : together ? 'Update all now' : 'Update now';
  // "Update now" updates this machine at once, with the ticked services; the others are updated by "Update all" (each when it is idle).
  const offerNow = updateHere && !nowStarted;
  const listed = Boolean(linked.rows && linked.rows.length);
  const offerAll = listed && !busy && !allStarted && (linked.updatable > 0 || updateHere);
  // The one primary action, focused when the update appears: it updates everything that needs it. With another engine to update that is "Update all" (this
  // machine and the others, each when its terminals are idle); otherwise "Update now". The other button stays as the choice to go on at once. One press decides.
  const allIsPrimary = offerAll && linked.updatable > 0;
  const primaryId = allIsPrimary ? 'h5-update-all' : offerNow && !busy ? 'h5-update-now' : null;
  const lastFocused = useRef(null);
  // The primary action takes the focus when it appears (the other engines are read after this machine's check, so it may change once), but never from a
  // button the person moved to: only from nothing, the dialog itself or the previous primary.
  useEffect(() => {
    if (!open || !primaryId) { lastFocused.current = null; return; }
    if (lastFocused.current === primaryId) return;
    const node = document.getElementById(primaryId);
    const active = document.activeElement;
    const free = !active || active === document.body || active.getAttribute('role') === 'dialog' || active.id === lastFocused.current;
    if (node && free) { node.focus({ preventScroll: true }); lastFocused.current = primaryId; }
  }, [open, primaryId]);
  // A linked engine that has all the main engine gives, while the main engine has not installed the newest version yet.
  const waiting = view.phase === 'current' ? mainAhead(shown, linked.rows) : null;
  // The main engine finished its update while the dialog is open: this engine can have the version now, so it is checked once more.
  const mainRow = mainRowOf(shown, linked.rows);
  const mainDone = Boolean(mainRow && mainRow.phase === 'done');
  // Until the main engine's row is read, nobody knows whether this engine is up to date or waits for it: "Checking…", not an answer that may change.
  const pending = view.phase === 'current' && Boolean(shown && shown.source === 'main' && shown.source_engine_id) && (!linked.rows || Boolean(mainRow && mainRow.phase === 'checking'));
  useEffect(() => { if (open && mainDone && view.phase === 'current') void check(); }, [mainDone]);
  const here = { name: hereName, error: view.phase === 'error' ? view.kind || 'other' : null, status: shown, updating: view.phase === 'updating', describe: idleStateLine, waiting, pending };

  return (
    <Dialog id="h5-update-dialog" open={open} onClose={close} fullWidth maxWidth="sm" aria-labelledby="h5-update-title" aria-describedby="h5-update-body">
      <DialogTitle id="h5-update-title" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', pr: 1 }}>
        {t('Update')}
        <IconButton id="h5-update-close" aria-label={t('Close')} edge="end" disabled={view.phase === 'updating'} onClick={close}><Icon name="close" size={22} /></IconButton>
      </DialogTitle>
      {/* Links in the dialog use the theme's light blue: the browser's default link blue (and its visited purple) cannot be read on the dark paper. */}
      <DialogContent id="h5-update-body" dividers sx={{ '& a, & a:visited': { color: 'primary.light', textUnderlineOffset: '3px', ...PRESS }, '& a:hover': { color: 'primary.main' } }}>
        {view.phase === 'checking' ? (
          <Box id="h5-update-state" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}><CircularProgress size={20} /><span>{t('Checking for the latest version…')}</span></Box>
        ) : null}
        {shown ? (
          <Box component="dl" id="h5-update-versions" sx={{ m: 0, mb: 2, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 2, rowGap: 0.5, typography: 'body2', '& dt': { color: 'text.secondary' } }}>
            <Detail label="Current version" id="h5-update-current">{shown.local_version || '?'}</Detail>
            <Detail label="Latest version" id="h5-update-latest">{waiting ? tfill('{1} (after {2})', waiting.version, keep(waiting.name)) : shown.remote_version || '?'}</Detail>
            <Detail label="Status" id="h5-update-status">{pending ? t('Checking…') : waiting ? tfill('Waiting for {1}', keep(waiting.name)) : `${t(readyText || statusLabel(shown.status))}${shown.status === 'failed' && shown.last_good_status === 'available' ? ` · ${t(statusLabel('available'))}` : ''}`}</Detail>
            <Detail label="Install type" id="h5-update-install">{t(installLabel(shown.install_type))}</Detail>
            <Detail label="Last checked" id="h5-update-checked">{formatTime(shown.last_checked_at)}</Detail>
            {shown.last_check_failed_at ? <Detail label="Last try failed" id="h5-update-failed-at">{formatTime(shown.last_check_failed_at)}</Detail> : null}
            {Number.isFinite(Number(shown.check_interval_seconds)) && shown.check_interval_seconds ? <Detail label="Check interval" id="h5-update-interval">{`${Number(shown.check_interval_seconds) / 60} ${t('min')}`}</Detail> : null}
            {shown.source ? <Detail label="Updates come from" id="h5-update-from">{shown.source === 'main' ? tfill('{1} (main engine)', keep(shown.source_engine)) : 'GitHub'}</Detail> : null}
            {shown.source !== 'main' ? <Detail label="GitHub version source" id="h5-update-source"><Box component="code" sx={MONO}>{shown.version_url || t('Not configured')}</Box></Detail> : null}
            {published ? <Detail label="Published" id="h5-update-published">{formatTime(published)}</Detail> : null}
          </Box>
        ) : null}
        {shown && ((!waiting && !pending) || shown.source_note === 'GITHUB_UNREADABLE') && sourceNote(shown, tfill) ? <Typography id="h5-update-source-note" variant="body2" color="text.secondary" sx={{ mb: 1 }}>{sourceNote(shown, tfill)}</Typography> : null}
        {notes && /^https?:\/\//.test(notes) ? <Typography variant="body2" sx={{ mb: 1, '& > a': { [TOUCH]: HIT_44 } }}><a id="h5-update-notes" href={notes} target="_blank" rel="noopener noreferrer">{t('View GitHub release notes ↗')}</a></Typography> : null}
        {view.phase === 'current' ? <Typography id="h5-update-state" role="status">{pending ? t('Checking…') : waiting ? tfill('{1} is available. This engine can update after {2} has updated.', waiting.version, keep(waiting.name)) : t('Already up to date')}</Typography> : null}
        {view.phase === 'restart' ? (
          <Box id="h5-update-restart" role="status" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            <Typography id="h5-update-state" sx={{ fontWeight: 500 }}>{t(shown.message || 'Code updated; restart the service to apply it')}</Typography>
            <Typography variant="body2">{t('Restart for your install type:')}</Typography>
            {RESTART_HELP.map(([kind, command]) => (
              <Typography key={kind} variant="body2" component="div" className="h5-update-restart-command">{t(kind)}: <Box component="code" sx={{ ...MONO, userSelect: 'all' }}>{command}</Box></Typography>
            ))}
            <Typography variant="body2" color="text.secondary">{t('Restarting interrupts programs running in terminals.')}</Typography>
            {newNotes ? <Box>{newNotes}</Box> : null}
          </Box>
        ) : null}
        {view.phase === 'available' ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography id="h5-update-state" role="status">{!admin ? t('Only the update administrator can run updates') : prepared ? tfill(noRestart ? 'v{1} is downloaded and ready. Install it to use it.' : 'v{1} is downloaded and ready. Restart to use it.', prepared.version) : t('A new version is available.')}</Typography>
            {admin && !prepared && shown.preparing ? <Typography id="h5-update-downloading" role="status" variant="body2" color="text.secondary">{tfill('Downloading v{1} in the background…', shown.remote_version)}</Typography> : null}
            {admin && !prepared && !shown.preparing && shown.prepare_error ? <Typography id="h5-update-download-failed" variant="body2" color="text.secondary">{tfill('Not downloaded in the background: {1}', t(errorLabel(shown.prepare_error)))}</Typography> : null}
            {admin ? (
              <>
                {prepared && !forcing ? (
                  <Typography id="h5-update-warning" variant="body2" color={noRestart ? 'text.secondary' : 'warning.main'}>
                    {t(noRestart ? KEEPS_RUNNING : RESTART_COST)}
                    {!noRestart && prepared.deps !== 'none' ? <Box component="span" sx={{ display: 'block' }}>{t('The restart also installs dependencies and takes a minute or two.')}</Box> : null}
                  </Typography>
                ) : <Typography id="h5-update-warning" variant="body2" color="warning.main">
                  {t(noRestart ? 'Only frontend assets are updated; the service will not restart and existing shells stay connected. Refresh the page manually afterwards.'
                    : archive ? 'The update downloads the official install package, then installs dependencies and restarts the service. Existing shell connections will be interrupted.'
                      : 'The update checks the Git workspace and fast-forwards the code, then installs dependencies and restarts the service. Existing shell connections will be interrupted.')}
                </Typography>}
                {newNotes ? <Box>{newNotes}</Box> : null}
                <Typography variant="body2" color="text.secondary">{t('The SQLite database is backed up before updating; accounts, tokens, tasks and working directories are not overwritten.')}</Typography>
                {/* The force option is offered only after an update was blocked by local changes ("Choose force update…"): shown
                    every time, it read like a warning that the install has uncommitted changes. */}
                {archive || !view.forceOffered ? null : (
                  <FormControlLabel
                    sx={{ alignItems: 'flex-start', '& .MuiCheckbox-root': { pt: 0.25 } }}
                    control={<Checkbox checked={force} onChange={event => setForce(event.target.checked)} slotProps={{ input: { id: 'h5-update-force' } }} />}
                    label={<Typography variant="body2">{t('Force update: back up local uncommitted code and untracked files to a Git stash, then use the remote code; ignored config and task data are kept. The backup is not restored automatically, and committed divergence still blocks the update.')}</Typography>}
                  />
                )}
              </>
            ) : newNotes ? <Box>{newNotes}</Box> : null}
          </Box>
        ) : null}
        {view.phase === 'updating' ? <Typography id="h5-update-state" role="status">{t(view.message || 'Updating…')}</Typography> : null}
        {view.phase === 'updating' && slow ? (
          <Typography id="h5-update-slow" variant="body2" sx={{ mt: 1 }}>
            {t('The page refreshes automatically once the service is back; if it takes too long, refresh manually: ')}
            <Button size="small" onClick={() => location.reload()}>{t('Refresh now')}</Button>
          </Typography>
        ) : null}
        {view.phase === 'error' ? <Typography id="h5-update-state" role="alert" color="error">{t(view.message)}</Typography> : null}
        {view.phase === 'error' && view.kind && shown && shown.last_checked_at ? <Typography id="h5-update-last-good" variant="body2" color="text.secondary">{lastCheckedText(shown.last_checked_at, tfill)}</Typography> : null}
        {admin && shown && shown.background_updates && shown.background_updates.supported && view.phase !== 'updating' ? (
          <Box>
            <SwitchRow
              inputId="h5-update-background" label={t('Update in the background')} checked={shown.background_updates.enabled}
              onChange={enabled => void setBackground(enabled)} sx={{ mt: 1 }}
            />
            <Typography id="h5-update-background-hint" variant="caption" color="text.secondary" component="p">{t('A version that needs no restart installs by itself. Others download and wait for your restart.')}</Typography>
          </Box>
        ) : null}
        <LinkedList linked={linked} locked={view.phase === 'updating'} here={here} choose={updateHere} ui={ui} />
        {offerAll ? <Typography id="h5-update-all-hint" variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t(updateHere && linked.selected ? (noRestart ? 'Install now installs it here and on the ticked engines. Update all waits until every online engine has it and is idle, then restarts them together.' : 'Restart all now restarts the ticked engines first and this machine last. Update all waits until every online engine has it and is idle, then restarts them together.') : 'Update all waits until every online engine has it and is idle, then restarts them together.')}{waiting ? <Box component="span" sx={{ display: 'block' }}>{tfill('{1} first, then update this engine.', keep(waiting.name))}</Box> : null}</Typography> : null}
        {log ? <Paper id="h5-update-log" component="pre" variant="outlined" ref={logNode} aria-label={t('Update log')} aria-live="off" sx={{ ...MONO, m: 0, mt: 2, p: 1, maxHeight: '30vh', overflow: 'auto', whiteSpace: 'pre-wrap' }}>{log}</Paper> : null}
      </DialogContent>
      {/* The one dialog pattern: text buttons at the bottom right, the dismissive Close first, the primary action last and focused ("Update all" when another engine has an update, else "Update now"; a forced update in the warning colour). */}
      <DialogActions sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        <Button id="h5-update-dismiss" disabled={view.phase === 'updating'} onClick={close}>{t('Close')}</Button>
        {view.phase === 'error' && view.dirty && admin ? <Button id="h5-update-force-retry" onClick={() => { setForce(true); setView(previous => ({ ...previous, phase: 'available', forceOffered: true })); }}>{t('Choose force update…')}</Button> : null}
        {view.phase === 'error' || view.phase === 'restart' ? <Button id="h5-update-retry" onClick={() => void check()}>{t(view.phase === 'error' && view.kind ? 'Try again' : 'Check again')}</Button> : null}
        {offerNow ? <Button id="h5-update-now" color={forcing ? 'warning' : 'primary'} disabled={busy} data-primary={primaryId === 'h5-update-now' ? 'true' : undefined} onClick={() => void start()}>{t(nowLabel)}</Button> : null}
        {offerAll ? <Button id="h5-update-all" disabled={busy} data-primary={primaryId === 'h5-update-all' ? 'true' : undefined} onClick={() => void updateAll()}>{t('Update all')}</Button> : null}
      </DialogActions>
    </Dialog>
  );
}
