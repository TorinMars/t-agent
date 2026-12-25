import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Reveal, t } from './common.jsx';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { NoteRow, RowAnchor, SubHead, SwitchSettingRow } from './SettingRows.jsx';
import { dense } from './theme.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Let the main engine run commands here" ("Running commands on linked engines" in docs/design/engine-exec.md), a row of "Access between your devices" in Settings,
// Engines (`#h5-sec-engine-exec`), with "Recent runs" under it, a log in the same surface (three lines at first, the running ones too, then the rest in place):
// the switch of this device (on by default; off, and every command and file copy of the main engine is refused here) and the recent runs of this device: what ran
// here for the main engine, and what this device sent to others, with Stop for a running one. Read each time the group opens (`opened` goes up), the switch is
// saved when it is switched, and the list is read again every few seconds only while something is running. An older server answers 404: no row.
const POLL_MS = 3000;
const FIRST_RUNS = 3;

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
function metaParts(run) {
  const where = run.engine ? `${run.direction === 'out' ? t('To') : t('From')} ${run.engine}` : '';
  const size = run.kind === 'exec' ? '' : sizeText(run.bytes);
  return [timeText(run.started_at), where, run.by, outcomeOf(run), seconds(run.ms), size, run.cwd && run.kind === 'exec' ? run.cwd : ''].filter(Boolean);
}

// A run: its command (or copy) over the line that says when, who and how it ended, and Stop while it runs.
function RunRow({ run, onStop, busy }) {
  return (
    <NoteRow>
      <Box className="h5-engine-exec-run" role="listitem" data-run={run.id} data-status={run.status} sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Typography variant="body2" className="h5-engine-exec-what" translate="no" sx={{ overflowWrap: 'anywhere', fontFamily: run.kind === 'exec' ? 'monospace' : undefined }}>{whatOf(run)}</Typography>
          <Typography variant="caption" color="text.secondary" className="h5-engine-exec-meta" sx={{ overflowWrap: 'anywhere' }}>
            {/* Each part is a text of its own: the Chinese layer translates one at a time (joined, a date took the path with it). The time is the browser's own format already, and a path is the person's: neither is translated. */}
            {metaParts(run).map((part, index) => <span key={index}>{index ? ' · ' : ''}<span translate={!index || part === run.cwd ? 'no' : undefined}>{part}</span></span>)}
          </Typography>
        </Box>
        {run.status === 'running' ? <Button className="h5-engine-exec-stop" color="error" disabled={busy} onClick={() => onStop(run)} aria-label={`${t('Stop')}: ${whatOf(run)}`} sx={{ flexShrink: 0, ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t('Stop')}</Button> : null}
      </Box>
    </NoteRow>
  );
}

// The log under the switch: the first runs and every running one, then the rest in place.
function Runs({ runs, busy, onStop }) {
  const [open, setOpen] = useState(false);
  const rest = useRef(null);
  const shown = runs ? runs.filter((run, index) => index < FIRST_RUNS || run.status === 'running') : [];
  const more = runs ? runs.filter((run, index) => index >= FIRST_RUNS && run.status !== 'running') : [];
  const show = () => { setOpen(true); requestAnimationFrame(() => { if (rest.current) rest.current.focus({ preventScroll: true }); }); };
  return (
    <>
      <SubHead id="h5-engine-exec-runs-title">{t('Recent runs')}</SubHead>
      {runs && runs.length ? (
        <Box id="h5-engine-exec-runs" role="list" aria-labelledby="h5-engine-exec-runs-title">
          {shown.map(run => <RunRow key={run.id} run={run} busy={busy} onStop={onStop} />)}
          <Reveal in={open} id="h5-engine-exec-rest">
            <Box ref={rest} tabIndex={-1} sx={{ outline: 'none' }}>{more.map(run => <RunRow key={run.id} run={run} busy={busy} onStop={onStop} />)}</Box>
          </Reveal>
        </Box>
      ) : <NoteRow><Hint id="h5-engine-exec-empty">{runs ? t('No commands or copies yet.') : t('Loading…')}</Hint></NoteRow>}
      {more.length && !open ? (
        <NoteRow tight>
          <Box sx={{ display: 'flex', ml: -1 }}>
            <Button id="h5-engine-exec-all" aria-expanded="false" aria-controls="h5-engine-exec-rest" onClick={show} sx={dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 })}>{t('Show all {1} runs').replace('{1}', String(runs.length))}</Button>
          </Box>
        </NoteRow>
      ) : null}
    </>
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
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState('');
  const [stopped, say] = useFeedback(); // why Stop did not work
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
      setProblem('');
      say('');
      await readRuns();
    } catch (error) {
      if (error.status === 404) { setSetting({ loaded: true, supported: false, enabled: false }); setProblem(''); return; }
      setProblem(failure(error));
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
    setProblem('');
    try {
      const saved = await call('PUT', '/api/engine-exec/settings', { enabled });
      setSetting(current => ({ ...current, enabled: Boolean(saved && saved.enabled) }));
    } catch (error) {
      try { // show what is really in effect
        const data = await call('GET', '/api/engine-exec/settings');
        setSetting(current => ({ ...current, enabled: Boolean(data && data.enabled) }));
      } catch { /* the value before the change stays */ }
      throw error;
    }
  };
  const stop = async run => {
    setStopping(true);
    try { await call('POST', `/api/engine-exec/recent/${encodeURIComponent(run.id)}/stop`, {}); say(''); }
    catch (error) { say(failure(error), true); }
    finally { setStopping(false); await readRuns(); }
  };
  if (!setting.supported) return <span id="h5-engine-exec" hidden />;
  return (
    <RowAnchor sec="engine-exec">
      <Box id="h5-engine-exec">
        <SwitchSettingRow
          key={opened} inputId="h5-engine-exec-enabled" titleId="h5-sec-engine-exec-title" title={t('Let the main engine run commands here')} side={<ScopeLabel id="engine-exec" />}
          desc={t('Commands and file copies run as the user of the terminals here; every run is recorded on both.')}
          checked={setting.enabled} disabled={!setting.loaded} save={change} errorId="h5-engine-exec-feedback"
          extra={problem ? <Feedback id="h5-engine-exec-load" feedback={{ message: problem, error: true }} /> : null}
        />
        <Runs runs={runs} busy={stopping} onStop={stop} />
        {stopped.message ? <NoteRow><Feedback id="h5-engine-exec-stopped" feedback={stopped} /></NoteRow> : null}
      </Box>
    </RowAnchor>
  );
}
