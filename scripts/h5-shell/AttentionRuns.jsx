import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { copyText } from './copy-text.mjs';
import {
  KIND_LABELS, PAGE_SIZE, durationText, failureOf, fetchLog, fetchRuns, logFileName, mergeRuns, moreAfterRefresh, oldestId, outcomeColor, outcomeText,
  refreshKey, runTime, showsLog, takeWantedLog,
} from './attention-runs.mjs';
import { REDUCED } from './motion.mjs';

// The Runs section of the T-Attention edit view ("Run records" in docs/design/page-attention.md): the execution records of a task with a schedule or a
// then-action, newest first, read from the item's own engine (`base`), 20 at a time ("Show more"). Each row: the outcome dot (a small spinner while it
// runs), the local time, the kind, the outcome, the duration and a one-line summary; a script run with a log has "Log", which reads the log when it
// first opens. The list is read again when the item's run fields change (a run started or ended, the stream brings that), when Run now of the panel
// started one (the `h5-attention-run-now` event) and with the refresh button. `offline`: the owner engine is offline (no request; its runs show when it
// is back); an engine that answers 501 or has no such route hides the whole section.

const MONO = 'ui-monospace, Menlo, monospace';
const RUN_EVENT = 'h5-attention-run-now';
const LOG_SX = {
  m: 0, p: 1, borderRadius: 1, bgcolor: 'action.hover', typography: 'caption', fontFamily: MONO, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  wordBreak: 'break-word', maxHeight: 240, overflowY: 'auto', overscrollBehavior: 'contain',
};
const SMALL_BUTTON = { minWidth: 0, px: 1 };

function OutcomeMark({ outcome }) {
  if (outcome === 'running') {
    return <CircularProgress className="h5-attention-run-spinner" size={12} thickness={6} aria-hidden="true" sx={{ flex: '0 0 auto', color: 'primary.light' }} />;
  }
  return <Box component="span" className="h5-attention-run-dot" aria-hidden="true" sx={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', bgcolor: outcomeColor(outcome) }} />;
}

// The log of one script run: read when it first opens (kept while the view is open), a monospace block at most 240px high, "Copy log" and "Download".
function RunLog({ run, base, itemId, title, ui }) {
  const [state, setState] = useState({ status: 'loading' });
  // A run in the background that is still open shows its log so far and reads it again every 3 seconds; once it has ended (`run.log_live` false) the stored log is read.
  const following = run.log_live;
  useEffect(() => {
    let live = true;
    let timer = null;
    const read = () => fetchLog(api, base, itemId, run.id)
      .then(data => { if (live) setState({ status: 'ready', ...data }); })
      .catch(error => {
        if (!live) return;
        // Nothing written yet: an empty log, not an error.
        if (following && failureOf(error, { log: true }) === 'gone') setState({ status: 'ready', log: '', truncated: false, bytes: 0, running: true });
        else setState({ status: failureOf(error, { log: true }), message: errorText(error) });
      })
      .finally(() => { if (live && following) timer = setTimeout(read, 3000); });
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [base, itemId, run.id, following]);
  const copy = async () => { ui.notify(t((await copyText(state.log)) ? 'Log copied' : 'Could not copy. Select the text and copy it by hand'), 'success'); };
  const download = () => {
    const url = URL.createObjectURL(new Blob([state.log], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = logFileName(title, run.id);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  if (state.status === 'loading') return <LinearProgress className="h5-attention-run-log-loading" aria-label={t('Loading…')} sx={{ my: 1 }} />;
  if (state.status !== 'ready') {
    const text = state.status === 'gone' ? 'The log of this run is no longer kept.' : state.status === 'offline' ? 'The device this task belongs to is offline. Runs show when it is back.' : 'Could not read the log';
    return <Box className="h5-attention-run-log-error" role="status" sx={{ typography: 'body2', color: 'text.secondary', py: 0.5 }}>{t(text)}</Box>;
  }
  const truncated = state.truncated || run.log_truncated;
  return (
    <Box className="h5-attention-run-log-body" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, pb: 1 }}>
      {state.running ? <Box className="h5-attention-run-following" role="status" sx={{ typography: 'caption', color: 'text.secondary' }}>{t('The script is still running. The log updates by itself.')}</Box> : null}
      {truncated ? <Box className="h5-attention-run-truncated" sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Output was cut: showing the start and the end.')}</Box> : null}
      <Box component="pre" className="h5-attention-run-log-text" translate="no" tabIndex={0} aria-label={t('Log')} sx={LOG_SX}>{state.log || ' '}</Box>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Button className="h5-attention-run-copy" size="small" startIcon={<Icon name="copy" size={18} />} onClick={() => void copy()} disabled={!state.log} sx={SMALL_BUTTON}>{t('Copy log')}</Button>
        <Button className="h5-attention-run-download" size="small" startIcon={<Icon name="download" size={18} />} onClick={download} disabled={!state.log} sx={SMALL_BUTTON}>{t('Download')}</Button>
      </Box>
    </Box>
  );
}

function RunRow({ run, base, itemId, title, ui, open, onToggle }) {
  const time = runTime(run.started_at);
  const duration = durationText(run.duration_ms);
  const outcome = outcomeText(run);
  const log = showsLog(run);
  const logId = `h5-attention-run-log-${String(run.id).replace(/[^\w-]/g, '_')}`;
  return (
    <Box
      component="li" className="h5-attention-run" data-id={run.id} data-kind={run.kind} data-outcome={run.outcome} data-trigger={run.trigger}
      sx={{ py: 1, borderBottom: 1, borderColor: 'divider', minWidth: 0 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, minWidth: 0 }}>
        <OutcomeMark outcome={run.outcome} />
        <Box component="span" className="h5-attention-run-time" title={run.started_at ? new Date(run.started_at).toLocaleString() : undefined} sx={{ typography: 'body2', fontVariantNumeric: 'tabular-nums' }}>{time}</Box>
        <Pill className="h5-attention-run-kind" label={t(KIND_LABELS[run.kind])} sx={{ height: 20, typography: 'caption', px: 1, flex: '0 0 auto' }} />
        <Box component="span" className="h5-attention-run-outcome" sx={{ typography: 'body2', fontWeight: 500, color: run.outcome === 'stopped' ? 'text.secondary' : run.outcome === 'running' ? 'primary.light' : outcomeColor(run.outcome) }}>{t(outcome)}</Box>
        {duration ? <Box component="span" className="h5-attention-run-duration" sx={{ typography: 'caption', color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{t(duration)}</Box> : null}
        {run.trigger === 'manual' ? <Box component="span" className="h5-attention-run-manual" sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Run now')}</Box> : null}
        {log ? (
          <Button
            className="h5-attention-run-log" size="small" color="primary" aria-expanded={open} aria-controls={logId} onClick={() => onToggle(run.id)} sx={{ ...SMALL_BUTTON, ml: 'auto' }}
            endIcon={<Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 120ms', [REDUCED]: { transition: 'none' } }}><Icon name="down" size={12} /></Box>}
          >{t('Log')}</Button>
        ) : null}
      </Box>
      {run.log_removed ? <Box className="h5-attention-run-log-removed" sx={{ mt: 0.25, pl: 2, typography: 'caption', color: 'text.secondary' }}>{t('Log removed')}</Box> : null}
      {run.summary ? (
        <Box className="h5-attention-run-summary" translate="no" title={run.summary} sx={{ mt: 0.25, pl: 2, typography: 'body2', color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{run.summary}</Box>
      ) : null}
      {log && open ? <Box id={logId} className="h5-attention-run-log-panel" sx={{ mt: 0.5, pl: 2 }}><RunLog run={run} base={base} itemId={itemId} title={title} ui={ui} /></Box> : null}
    </Box>
  );
}

export function AttentionRuns({ item, itemKey, base, offline, ui }) {
  const [list, setList] = useState({ status: offline ? 'offline' : 'loading', runs: [], hasMore: false });
  const [more, setMore] = useState(false); // "Show more" on its way
  const [refreshing, setRefreshing] = useState(false);
  const [openLogs, setOpenLogs] = useState(() => new Set());
  const [failedOnly, setFailedOnly] = useState(false); // "Failed only": the failed and the stopped runs
  const failedRef = useRef(false);
  failedRef.current = failedOnly;
  const listRef = useRef(list);
  listRef.current = list;
  const seq = useRef(0);
  const id = item.id;
  // The newest page, merged into what is shown (a record that ended since replaces its row; older pages stay).
  const noticeKey = `attention-runs:${itemKey}`; // the notice of a failed background read ("Notices that go away by themselves" in docs/design/toast.md)
  useEffect(() => () => { ui.dismissNotices(noticeKey); }, [noticeKey]); // the panel of the task closed: it no longer applies
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (offline) { ui.dismissNotices(noticeKey); setList({ status: 'offline', runs: [], hasMore: false }); return; }
    const mine = ++seq.current;
    if (!quiet) setRefreshing(true);
    try {
      const page = await fetchRuns(api, base, id, { failed: failedRef.current });
      if (mine !== seq.current) return;
      ui.dismissNotices(noticeKey); // read again: the earlier "Could not read the runs" of this task no longer applies
      setList(current => {
        const runs = current.status === 'ready' && current.failed === failedRef.current ? mergeRuns(current.runs, page.runs) : page.runs;
        return { status: 'ready', failed: failedRef.current, runs, hasMore: current.status === 'ready' && current.failed === failedRef.current ? moreAfterRefresh(current.runs.length, page, current.hasMore) : page.hasMore };
      });
    } catch (error) {
      if (mine !== seq.current) return;
      const failure = failureOf(error);
      setList(current => (failure === 'error' && current.status === 'ready' ? current : { status: failure, runs: [], hasMore: false, message: errorText(error) }));
      if (failure === 'error' && listRef.current.status === 'ready') ui.notify(`${t('Could not read the runs')}: ${errorText(error)}`, 'error', { key: noticeKey }); // a refresh of the list the person did not ask for: it goes with the next good read
    } finally {
      if (mine === seq.current) setRefreshing(false);
    }
  }, [base, id, offline]); // eslint-disable-line react-hooks/exhaustive-deps
  // Read at the start and whenever a run started or ended (the item's run fields, live from the stream).
  const key = refreshKey(item);
  useEffect(() => { void load({ quiet: true }); }, [load, key, failedOnly]);
  // "View log" of a row of the task list: once the list is read, the log of the newest run that has one opens.
  useEffect(() => {
    if (list.status !== 'ready') return;
    if (!takeWantedLog(itemKey)) return;
    const run = list.runs.find(showsLog);
    if (run) setOpenLogs(current => new Set(current).add(String(run.id)));
  }, [list.status, list.runs, itemKey]);
  // Run now of the panel (Attention.jsx) on this item: read again, and show its record at once when the answer had one.
  useEffect(() => {
    const onRun = event => {
      const detail = event.detail || {};
      if (detail.key !== itemKey) return;
      if (detail.run) setList(current => (current.status === 'ready' ? { ...current, runs: mergeRuns(current.runs, [detail.run]) } : current));
      void load({ quiet: true });
    };
    window.addEventListener(RUN_EVENT, onRun);
    return () => window.removeEventListener(RUN_EVENT, onRun);
  }, [itemKey, load]);
  const showMore = async () => {
    if (more) return;
    setMore(true);
    try {
      const page = await fetchRuns(api, base, id, { before: oldestId(listRef.current.runs), limit: PAGE_SIZE, failed: failedRef.current });
      setList(current => ({ ...current, runs: mergeRuns(current.runs, page.runs), hasMore: page.hasMore }));
    } catch (error) {
      ui.notify(`${t('Could not read the runs')}: ${errorText(error)}`, 'error');
    } finally { setMore(false); }
  };
  const toggle = runId => setOpenLogs(current => { const next = new Set(current); const k = String(runId); if (next.has(k)) next.delete(k); else next.add(k); return next; });
  if (list.status === 'unsupported') return null;
  return (
    <Box component="section" id="h5-attention-runs" data-state={list.status} aria-labelledby="h5-attention-runs-title" aria-busy={list.status === 'loading' || refreshing ? 'true' : undefined}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44 }}>
        <Typography id="h5-attention-runs-title" variant="subtitle2" component="h3" sx={{ flex: '1 1 auto' }}>{t('Runs')}</Typography>
        {offline ? null : (
          <Chip
            id="h5-attention-runs-failed" size="small" clickable label={t('Failed only')} variant={failedOnly ? 'filled' : 'outlined'} color={failedOnly ? 'primary' : 'default'}
            aria-pressed={failedOnly} onClick={() => setFailedOnly(value => !value)}
          />
        )}
        {offline ? null : (
          <IconButton id="h5-attention-runs-refresh" {...named(t('Refresh runs'))} disabled={refreshing} onClick={() => void load()} sx={{ color: 'text.secondary' }}>
            <Icon name="reload" size={20} />
          </IconButton>
        )}
      </Box>
      {list.status === 'loading' ? <LinearProgress id="h5-attention-runs-loading" aria-label={t('Loading…')} /> : null}
      {list.status === 'offline' ? (
        <Typography id="h5-attention-runs-offline" role="status" variant="body2" sx={{ color: 'text.secondary' }}>{t('The device this task belongs to is offline. Runs show when it is back.')}</Typography>
      ) : null}
      {list.status === 'error' ? (
        <Box id="h5-attention-runs-error" role="status" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, typography: 'body2', color: 'text.secondary' }}>
          <span>{`${t('Could not read the runs')}${list.message ? `: ${list.message}` : ''}`}</span>
          <Button id="h5-attention-runs-retry" size="small" onClick={() => void load()}>{t('Try again')}</Button>
        </Box>
      ) : null}
      {list.status === 'ready' && !list.runs.length ? (
        <Typography id="h5-attention-runs-empty" variant="body2" sx={{ color: 'text.secondary' }}>{t(failedOnly ? 'No failed runs.' : 'No runs yet. The first one appears when the task runs.')}</Typography>
      ) : null}
      {list.status === 'ready' && list.runs.length ? (
        <Box component="ol" id="h5-attention-runs-list" aria-labelledby="h5-attention-runs-title" sx={{ listStyle: 'none', m: 0, p: 0, borderTop: 1, borderColor: 'divider' }}>
          {list.runs.map(run => (
            <RunRow key={run.id} run={run} base={base} itemId={id} title={item.title} ui={ui} open={openLogs.has(String(run.id))} onToggle={toggle} />
          ))}
        </Box>
      ) : null}
      {list.status === 'ready' && list.hasMore ? (
        <Button id="h5-attention-runs-more" fullWidth disabled={more} onClick={() => void showMore()} sx={{ mt: 0.5 }}>{t(more ? 'Loading…' : 'Show more')}</Button>
      ) : null}
    </Box>
  );
}
