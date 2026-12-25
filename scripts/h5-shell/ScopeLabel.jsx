import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { dense } from './theme.mjs';
import { alpha } from '@mui/material/styles';
import { api, t } from './common.jsx';
import { failure, onAnyGroupOpen } from './Form.jsx';
import { RowAnchor, SettingRow } from './SettingRows.jsx';
import { detailLine, keyEntry, labelsShown, normalizeSync, outcomeText, peerStatus, saveOutcome, scopeOf, scopeText, scopeTitle, syncSummary, syncedWords } from './settings-sync.mjs';
import { deviceScopeText, deviceScopeTitle } from './device-target.mjs';
import { labelRedundant } from './settings-tabs.mjs';
import { noteLinked, useDeviceTarget, useSettingsTab } from './DeviceTarget.jsx';
import { refreshMainEngine } from './main-engine-store.mjs';

// The scope labels of the settings sheet ("Settings sync" in docs/design/settings-sync.md): next to the heading of each part, what a change there affects. "Shared across
// devices" (copied to every linked device), "This device only", or Telegram's one sender. The data is GET /api/settings-sync (settings-sync.mjs), kept
// in one small store for the whole sheet: read when the sheet opens (it decides whether the tabs at the top have a Shared tab, DeviceTarget.jsx), each
// time a group opens, after "Sync now" and while a shared save is copied. An older server (404), a single machine (no linked device) and the sync
// turned off show no label at all (and no Shared tab), so nothing says a change is copied. Inside a tab the pill is left out where it says what the tab
// says already (settings-tabs.mjs labelRedundant); its details line stays.
const SYNC_URL = '/api/settings-sync';
let snapshot = { loaded: false, sync: normalizeSync(null) };
const listeners = new Set();
const emit = next => { snapshot = next; for (const listener of listeners) listener(); noteLinked(labelsShown(next.sync)); };
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
let reading = null;

// Reads the route again; two calls at the same time share one request. Any failure other than 404 keeps what was known.
export function refreshSettingsSync() {
  if (reading) return reading;
  reading = (async () => {
    try { emit({ loaded: true, sync: normalizeSync(await api('GET', SYNC_URL)) }); }
    catch (error) { emit({ loaded: true, sync: error.status === 404 ? normalizeSync(null) : snapshot.sync }); }
    finally { reading = null; }
    return snapshot.sync;
  })();
  return reading;
}
export const useSettingsSync = () => useSyncExternalStore(subscribe, () => snapshot);
onAnyGroupOpen(() => { void refreshSettingsSync(); void refreshMainEngine(); }); // the lock of the shared parts follows the main engine too (main-engine-store.mjs)

const PILL = {
  display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box', minHeight: 22, maxWidth: '100%', px: 1, py: 0.25, borderRadius: 11, border: 1,
  typography: 'caption', fontWeight: 500, lineHeight: 1.3, whiteSpace: 'normal', overflowWrap: 'anywhere', verticalAlign: 'middle',
};
const LOOK = {
  shared: { color: 'primary.main', borderColor: theme => alpha(theme.palette.primary.main, 0.4), bgcolor: theme => alpha(theme.palette.primary.main, 0.1) },
  telegram: { color: 'text.primary', borderColor: theme => alpha(theme.palette.info.main, 0.5), bgcolor: theme => alpha(theme.palette.info.main, 0.1) },
  device: { color: 'text.secondary', borderColor: 'divider', bgcolor: 'transparent' },
};

// One label. `id` is the setting's id on the route (its `scopes` decide); `scope` is the scope the page knows when the route does not name the part
// (the parts that are always this device's own, such as the agent skills). `subject` names one control of a part ("Window language: ...").
// In a linked device's tab (DeviceTarget.jsx), a per-device label names it ("K01 only"); `follow={false}` keeps "This device only" for a part that
// stays with this browser or this page whichever device is shown (the voice input switch, the reminders, device names). A label whose scope is the
// tab's draws only its details line (or nothing).
export function ScopeLabel({ id = null, scope: fallback = 'device', subject = '', follow = true, sx }) {
  const { sync } = useSettingsSync();
  const target = useDeviceTarget();
  const { scope: tab } = useSettingsTab();
  if (!labelsShown(sync)) return null;
  const scope = scopeOf(sync, id, fallback);
  const other = scope === 'device' && follow && target.remote ? target.name : '';
  const details = scope === 'shared' ? detailLine(sync, id, { t }) : '';
  if (labelRedundant({ scope, tabScope: tab, follow, remote: target.remote })) {
    if (!details) return null;
    return (
      <Box component="span" className="h5-scope" data-scope={scope} data-setting={id || ''} data-pill="none" sx={{ display: 'inline-flex', alignItems: 'center', minWidth: 0, maxWidth: '100%', ...sx }}>
        <Typography component="span" variant="caption" color="text.secondary" className="h5-scope-detail" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>{details}</Typography>
      </Box>
    );
  }
  const text = `${subject ? `${t(subject)}: ` : ''}${t(other ? deviceScopeText(other) : scopeText(scope, sync.telegram))}`;
  const title = [t(other ? deviceScopeTitle(other) : scopeTitle(scope)), details].filter(Boolean).join('\n');
  return (
    <Box component="span" className="h5-scope" data-scope={scope} data-setting={id || ''} data-device={other ? String(target.device.id) : 'local'} sx={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 0.75, rowGap: 0.25, minWidth: 0, maxWidth: '100%', ...sx }}>
      <Box component="span" className="h5-scope-label" title={title} sx={{ ...PILL, ...LOOK[scope] }}>{text}</Box>
      {details ? <Typography component="span" variant="caption" color="text.secondary" className="h5-scope-detail" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>{details}</Typography> : null}
    </Box>
  );
}

// A heading with its label after it, wrapping under it when the line is too short (a phone). Without labels the heading is drawn alone, as before.
export function ScopedHeading({ children, label, sx }) {
  const { sync } = useSettingsSync();
  if (!label || !labelsShown(sync)) return children;
  return <Box className="h5-scoped-heading" sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, minWidth: 0, '& > .h5-scope': { flex: '1 1 10rem' }, ...sx }}>{children}{label}</Box>;
}

// After a save of a shared setting: `track()` starts watching the route (a few reads, about 10 seconds at most) and the line under the Saved feedback
// says "Copied to linked devices" once no linked device waits for it, or which device it waits for. Nothing is said without linked devices.
const LOOKS_MS = [800, 1500, 2500, 2500, 2700]; // ~10 s in all
export function useSyncAfterSave(id) {
  const [note, setNote] = useState(null);
  const run = useRef(0);
  useEffect(() => () => { run.current += 1; }, []);
  const track = async () => {
    const mine = ++run.current;
    const known = snapshot.sync;
    if (!labelsShown(known) || scopeOf(known, id) !== 'shared') { setNote(null); return; }
    const before = (keyEntry(known, id) || {}).updated_at || null;
    setNote({ state: 'copying' });
    for (let attempt = 0; attempt < LOOKS_MS.length; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, LOOKS_MS[attempt]));
      if (mine !== run.current) return;
      const sync = await refreshSettingsSync();
      if (mine !== run.current) return;
      const outcome = saveOutcome(sync, id, { before, attempt, last: attempt === LOOKS_MS.length - 1 });
      if (outcome) { setNote(outcome); return; }
    }
  };
  const clear = () => { run.current += 1; setNote(null); };
  return [note, track, clear];
}
export function SyncNote({ id, note }) {
  if (!note) return <p id={id} hidden />;
  return <Typography id={id} className="h5-sync-note" data-state={note.state} role="status" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', ...dense({ typography: 'caption' }) }}>{t(outcomeText(note))}</Typography>;
}

// "Settings sync", the second row of "Shared settings" in the Shared tab: how the copying of the shared settings stands ("Up to date" and when it last ran, or
// how many devices are behind, with a line each) and "Sync now" (POST /api/settings-sync/now). No row on an older server and with no linked device, like the
// labels.
export function SettingsSyncStatus({ opened }) {
  const { sync } = useSettingsSync();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState(false);
  useEffect(() => { if (opened) { setProblem(''); setDone(false); } }, [opened]); // the route is read when the group opens (Form.jsx)
  if (!labelsShown(sync)) return <span id="h5-settings-sync" hidden />;
  const now = async () => {
    setBusy(true);
    setProblem('');
    setDone(false);
    try { await api('POST', `${SYNC_URL}/now`, {}); await refreshSettingsSync(); setDone(true); }
    catch (error) { setProblem(failure(error)); await refreshSettingsSync(); }
    finally { setBusy(false); }
  };
  const { behind, last } = syncSummary(sync);
  const summary = behind.length
    ? (behind.length === 1 ? t('1 device is behind') : t('{1} devices are behind').replace('{1}', String(behind.length)))
    : [t('Up to date'), syncedWords(last, { t })].filter(Boolean).join(' · ');
  return (
    <RowAnchor sec="settings-sync">
      <Box id="h5-settings-sync">
        <SettingRow
          title={t('Settings sync')} titleId="h5-sec-settings-sync-title" desc={<span id="h5-settings-sync-state">{summary}</span>}
          error={problem} errorId="h5-settings-sync-error"
          extra={behind.length ? (
            <Box component="ul" id="h5-settings-sync-peers" sx={{ listStyle: 'none', m: 0, mt: 0.5, p: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
              {behind.map(peer => (
                <Typography component="li" key={peer.name} variant="caption" className="h5-settings-sync-peer" data-peer={peer.name} data-online={peer.online ? 'true' : 'false'} color={peer.last_error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
                  <Box component="strong" translate="no" sx={{ color: 'text.primary', fontWeight: 500 }}>{peer.name}</Box>
                  {` · ${peerStatus(peer, { t, failure })}`}
                </Typography>
              ))}
            </Box>
          ) : null}
          control={(
            <>
              <Typography component="span" id="h5-settings-sync-feedback" role="status" variant="caption" color="success.main" sx={{ whiteSpace: 'nowrap', '&:empty': { display: 'none' } }}>{done ? t('Synced') : ''}</Typography>
              <Button id="h5-settings-sync-now" disabled={busy} onClick={() => void now()} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t('Sync now')}</Button>
            </>
          )}
        />
      </Box>
    </RowAnchor>
  );
}
