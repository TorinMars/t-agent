import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { Feedback, Hint, Section, SubHeading, SwitchRow, failure, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Let the main engine run commands here" ("Running commands on linked engines" in docs/design/engine-exec.md), a part of the Connection group (`#h5-sec-engine-exec`):
// the switch of this device (on by default; off, and every command and file copy of the main engine is refused here) and the recent runs of this device: what ran
// here for the main engine, and what this device sent to others, with Stop for a running one. Read each time the group opens (`opened` goes up), the switch is
// saved at once, without Save, and the list is read again every few seconds only while something is running. An older server answers 404: nothing is drawn.
const POLL_MS = 3000;

// "Running", "Exit 0", "Signal TERM", "Stopped", "Time limit", ... for one run of GET /api/engine-exec/recent.
export function outcomeOf(run) {
  if (run.status === 'running') return t('Running');
  if (run.status === 'stopped') return t('Stopped');
  if (run.status === 'timeout') return t('Time limit reached');
  if (run.status === 'cancelled') return t('Caller went away');
  if (run.status === 'failed') return run.error ? `${t('Failed')} (${run.error})` : t('Failed');
  if (run.signal) return `${t('Ended by signal')} ${String(run.signal).replace(/^SIG/, '')}`;
  if (run.kind !== 'exec') return t('Done');
  return run.code === null || run.code === undefined ? t('Done') : `${t('Exit code')} ${run.code}`;
}
const seconds = ms => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : '');
const sizeText = bytes => {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
};
const timeText = iso => {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
};

// The title line of a run: the command, or the copy and its path.
export function whatOf(run) {
  if (run.kind === 'exec') return run.command || '';
  const sent = (run.kind === 'put') === (run.direction === 'in'); // a put that came in, or a get that went out, brings the file here
  return `${sent ? t('Copy to this device') : t('Copy from this device')}: ${run.path || ''}`;
}
// The second line: when, where, who, how it ended.
export function metaOf(run) {
  const where = run.engine ? `${run.direction === 'out' ? t('To') : t('From')} ${run.engine}` : '';
  const size = run.kind === 'exec' ? '' : sizeText(run.bytes);
  return [timeText(run.started_at), where, run.by, outcomeOf(run), seconds(run.ms), size, run.cwd && run.kind === 'exec' ? run.cwd : ''].filter(Boolean).join(' · ');
}

function RunRow({ run, onStop, busy }) {
  return (
    <ListItem className="h5-engine-exec-run" data-run={run.id} data-status={run.status} disableGutters divider sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.75 }}>
      <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
        <Typography variant="body2" className="h5-engine-exec-what" translate="no" sx={{ overflowWrap: 'anywhere', fontFamily: run.kind === 'exec' ? 'monospace' : undefined }}>{whatOf(run)}</Typography>
        <Typography variant="caption" color="text.secondary" className="h5-engine-exec-meta" sx={{ overflowWrap: 'anywhere' }}>{metaOf(run)}</Typography>
      </Box>
      {run.status === 'running' ? <Button className="h5-engine-exec-stop" size="small" color="error" disabled={busy} onClick={() => onStop(run)} aria-label={`${t('Stop')}: ${whatOf(run)}`}>{t('Stop')}</Button> : null}
    </ListItem>
  );
}

// The switch of the device chosen in "Settings for" (DeviceTarget.jsx): this one, or a linked one through the link.
export function EngineExecSwitch(props) {
  const device = useDeviceTarget();
  return <EngineExecPart key={device.key} {...props} call={device.api} />;
}
function EngineExecPart({ opened, call }) {
  const [setting, setSetting] = useState({ loaded: false, supported: true, enabled: false });
  const [runs, setRuns] = useState(null);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [feedback, say] = useFeedback();
  const timer = useRef(null);
  const readRuns = async () => {
    try {
      const data = await call('GET', '/api/engine-exec/recent');
      setRuns(Array.isArray(data && data.runs) ? data.runs : []);
    } catch { /* the list stays as it was; the switch above says if the server is too old */ }
  };
  const load = async () => {
    try {
      const data = await call('GET', '/api/engine-exec/settings');
      setSetting({ loaded: true, supported: true, enabled: Boolean(data && data.enabled) });
      say('');
      await readRuns();
    } catch (error) {
      if (error.status === 404) { setSetting({ loaded: true, supported: false, enabled: false }); say(''); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  // While something runs the list follows it; a quiet list is not polled.
  const running = Boolean(runs && runs.some(run => run.status === 'running'));
  useEffect(() => {
    if (!opened || !running) return undefined;
    timer.current = setInterval(() => { void readRuns(); }, POLL_MS);
    return () => clearInterval(timer.current);
  }, [opened, running]); // eslint-disable-line react-hooks/exhaustive-deps -- readRuns only reads
  const change = async enabled => {
    setBusy(true);
    setSetting(current => ({ ...current, enabled }));
    try {
      const saved = await call('PUT', '/api/engine-exec/settings', { enabled });
      setSetting(current => ({ ...current, enabled: Boolean(saved && saved.enabled) }));
      say('Saved');
    } catch (error) {
      say(failure(error), true);
      try { // show what is really in effect
        const data = await call('GET', '/api/engine-exec/settings');
        setSetting(current => ({ ...current, enabled: Boolean(data && data.enabled) }));
      } catch { setSetting(current => ({ ...current, enabled: !enabled })); }
    } finally { setBusy(false); }
  };
  const stop = async run => {
    setStopping(true);
    try { await call('POST', `/api/engine-exec/recent/${encodeURIComponent(run.id)}/stop`, {}); say(''); }
    catch (error) { say(failure(error), true); }
    finally { setStopping(false); await readRuns(); }
  };
  if (!setting.supported) return <span id="h5-engine-exec" hidden />;
  return (
    <Section id="engine-exec">
      <Box id="h5-engine-exec" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <SwitchRow
          inputId="h5-engine-exec-enabled" label={t('Let the main engine run commands here')} checked={setting.enabled} disabled={!setting.loaded || busy} onChange={on => void change(on)}
          secondary={t('The main engine can run commands and copy files on this device, as the user its terminals run as, for its agent sessions and tcli. Every run is recorded here and on the main engine. Turn this off to refuse them all.')}
          aside={<ScopeLabel id="engine-exec" />}
        />
        <Feedback id="h5-engine-exec-feedback" feedback={feedback} />
        <SubHeading id="h5-engine-exec-runs-title" level={4}>{t('Recent runs')}</SubHeading>
        {runs && runs.length ? (
          <List id="h5-engine-exec-runs" aria-labelledby="h5-engine-exec-runs-title" disablePadding>
            {runs.map(run => <RunRow key={run.id} run={run} busy={stopping} onStop={stop} />)}
          </List>
        ) : <Hint id="h5-engine-exec-empty">{runs ? t('No commands or copies yet.') : t('Loading…')}</Hint>}
      </Box>
    </Section>
  );
}
