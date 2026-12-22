import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { PageShell, Empty } from './PageShell.jsx';
import { actionsOf, filterDownloads, hostOfUrl, isFinished, percentOf, statusOf } from './internal-model.mjs';

// The words under a download's name. One whole string per case, so the Chinese dictionary can translate each as a sentence.
export function statusText(entry) {
  const status = statusOf(entry);
  switch (status.kind) {
    case 'completed': return status.size;
    case 'cancelled': return 'Cancelled';
    case 'interrupted': return 'Interrupted';
    case 'restarted': return 'Interrupted when the browser quit. It cannot be resumed.';
    case 'missing': return 'File moved or deleted';
    case 'paused': return status.total ? `Paused, ${status.received} of ${status.total}` : `Paused, ${status.received}`;
    default: return status.total ? `${status.received} of ${status.total} (${status.percent}%)` : status.received;
  }
}

const BUTTONS = {
  pause: { icon: 'pause', label: 'Pause' },
  resume: { icon: 'play', label: 'Resume' },
  cancel: { icon: 'closeCircle', label: 'Cancel' },
  open: { icon: 'link', label: 'Open' },
  show: { icon: 'folderOpen', label: 'Show in Finder' },
  retry: { icon: 'reload', label: 'Retry' },
  remove: { icon: 'close', label: 'Remove from list' },
};

function Row({ entry, run }) {
  const percent = percentOf(entry);
  const running = !isFinished(entry);
  return (
    <ListItem className="download" data-id={entry.id} data-state={entry.state} divider sx={{ gap: 2, alignItems: 'center', py: 1.5 }}>
      <Box sx={{ display: 'flex', color: 'text.secondary', flex: 'none' }}><Icon name="download" size={24} /></Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography className="name" variant="subtitle1" noWrap sx={{ textDecoration: entry.state === 'cancelled' || entry.missing ? 'line-through' : 'none', color: entry.missing ? 'text.disabled' : 'text.primary' }}>{entry.filename}</Typography>
        <Typography className="status" variant="body2" noWrap sx={{ color: entry.state === 'interrupted' ? 'error.main' : 'text.secondary' }}>{statusText(entry)}</Typography>
        <Typography className="source" variant="caption" noWrap component="div" color="text.secondary" title={entry.url}>{hostOfUrl(entry.url)}</Typography>
        {running && <LinearProgress variant={percent === null ? 'indeterminate' : 'determinate'} value={percent || 0} sx={{ mt: 1, height: 4, borderRadius: 2 }} />}
      </Box>
      <Box sx={{ display: 'flex', gap: 0.5, flex: 'none' }}>
        {actionsOf(entry).map(name => (
          <IconButton key={name} className={`act-${name}`} aria-label={BUTTONS[name].label} title={BUTTONS[name].label} onClick={() => run(name, entry)} sx={{ width: 40, height: 40 }}><Icon name={BUTTONS[name].icon} size={20} /></IconButton>
        ))}
      </Box>
    </ListItem>
  );
}

// tagent-browser://downloads: the list of downloads, newest first, with progress, pause / resume / cancel, Show in Finder, Retry and Remove.
export function Downloads({ api }) {
  const [entries, setEntries] = useState(null);
  const [filter, setFilter] = useState('');
  const load = useCallback(() => api.downloads.list().then(setEntries).catch(() => setEntries([])), [api]);
  useEffect(() => { load(); return api.data.on('downloads', load); }, [api, load]);

  const run = (name, entry) => {
    const call = { pause: api.downloads.pause, resume: api.downloads.resume, cancel: api.downloads.cancel, open: api.downloads.open, show: api.downloads.show, retry: api.downloads.retry, remove: api.downloads.remove }[name];
    return call(entry.id).then(load);
  };
  const shown = filterDownloads(entries || [], filter);
  const anyFinished = (entries || []).some(isFinished);
  return (
    <PageShell
      title="Downloads"
      icon="download"
      search={{ value: filter, placeholder: 'Search downloads', onChange: setFilter }}
      actions={<Button id="clearFinished" color="inherit" disabled={!anyFinished} onClick={() => api.downloads.clearFinished().then(load)}>Clear finished</Button>}
    >
      {entries === null ? null : shown.length === 0
        ? <Empty>{filter ? 'No matching downloads' : 'No downloads yet'}</Empty>
        : <Paper variant="outlined"><List disablePadding>{shown.map(entry => <Row key={entry.id} entry={entry} run={run} />)}</List></Paper>}
    </PageShell>
  );
}
