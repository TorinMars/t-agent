import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { PageShell, Empty, Letter } from './PageShell.jsx';

const SOURCES = { webstore: 'Chrome Web Store', crx: 'From a file', folder: 'From a folder' };

// One extension: where it came from, its version, what the last update check found, and its buttons.
function Row({ entry, run, api, onRemove, support }) {
  return (
    <ListItem className="extension" data-key={entry.key} divider sx={{ gap: 2, flexWrap: 'wrap', alignItems: 'center' }}>
      <Letter text={entry.name.slice(0, 1).toUpperCase()} />
      <ListItemText
        sx={{ minWidth: 200 }}
        primary={<span translate="no">{entry.name}</span>}
        secondaryTypographyProps={{ component: 'div' }}
        secondary={(
          <>
            <Box>
              <span className="version">{`Version ${entry.version}`}</span>
              {' \u00b7 '}
              <span className="source">{SOURCES[entry.source] || entry.source}</span>
              {!entry.enabled && <>{' \u00b7 '}<span>Disabled</span></>}
            </Box>
            {entry.pendingVersion && <Typography className="pending" variant="body2" color="warning.main">{`Version ${entry.pendingVersion} asks for more access and waits for your approval`}</Typography>}
            {entry.unavailable && <Typography className="unavailable" variant="body2" color="warning.main">No longer offered by the Chrome Web Store</Typography>}
            {entry.error && <Typography variant="body2" color="error.main">{`It did not load: ${entry.error}`}</Typography>}
          </>
        )}
      />
      <Box sx={{ display: 'flex', gap: 1, ml: 'auto' }}>
        {entry.pendingVersion && <Button className="review" disabled={!support} onClick={() => run(api.reviewUpdate(entry.key))}>Review update</Button>}
        <Button className="toggle" disabled={!support} onClick={() => run(api.setEnabled(entry.key, !entry.enabled))}>{entry.enabled ? 'Disable' : 'Enable'}</Button>
        <Button className="remove" color="inherit" disabled={!support} onClick={() => onRemove(entry)}>Remove</Button>
      </Box>
    </ListItem>
  );
}

// tagent-browser://extensions: the switch, the installed extensions and the ways to add one. The main process checks every request.
export function Extensions({ api }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(null);
  const load = useCallback(() => api.extensions.state().then(setState).catch(() => setError('The extensions cannot be read')), [api]);
  useEffect(() => { load(); return api.extensions.onChanged(load); }, [api, load]);
  const run = promise => promise.then(result => { setError((result && result.error) || ''); return load(); }).catch(failure => setError(String(failure && failure.message)));

  const support = Boolean(state && state.supportEnabled);
  const fromStore = state ? state.extensions.some(entry => entry.source === 'webstore') : false;
  return (
    <PageShell title="Extensions" icon="commands" actions={<Button id="getExtensions" onClick={() => run(api.extensions.openStore())}>Get extensions</Button>}>
      {state && (
        <>
          <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', gap: 2, px: 2, py: 1.5, mb: 2 }}>
            <Box sx={{ flex: 1 }}>
              <Typography variant="subtitle1">Extension support</Typography>
              <Typography id="supportMeta" variant="body2" color="text.secondary">
                {state.restartNeeded ? 'Restart the browser to apply this' : support ? 'On' : 'Off. Extensions do not run.'}
              </Typography>
            </Box>
            <Switch id="support" checked={state.settingEnabled} onChange={event => run(api.extensions.setSupport(event.target.checked))} inputProps={{ 'aria-label': 'Extension support' }} />
          </Paper>
          {state.extensions.length
            ? <Paper variant="outlined"><List disablePadding>{state.extensions.map(entry => <Row key={entry.key} entry={entry} run={run} api={api.extensions} onRemove={setRemoving} support={support} />)}</List></Paper>
            : <Empty>No extensions are installed</Empty>}
          {(error || state.updateError) && <Typography role="alert" color="error.main" sx={{ pt: 2 }}>{error || state.updateError}</Typography>}
          {support && (
            <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, pt: 2 }}>
              <Button id="loadUnpacked" onClick={() => run(api.extensions.loadUnpacked())}>Load unpacked</Button>
              <Button id="installFile" onClick={() => run(api.extensions.installFile())}>Install from file</Button>
              <Box sx={{ flex: 1 }} />
              {fromStore && (
                <>
                  <Typography id="lastCheck" variant="caption" color="text.secondary">
                    {state.checking ? 'Checking for updates' : state.lastUpdateCheck ? `Last checked ${new Date(state.lastUpdateCheck).toLocaleString()}` : 'Not checked for updates yet'}
                  </Typography>
                  <Button id="updateNow" disabled={state.checking} onClick={() => run(api.extensions.checkUpdates())}>Update now</Button>
                </>
              )}
            </Box>
          )}
        </>
      )}
      {!state && error && <Typography role="alert" color="error.main">{error}</Typography>}
      <Dialog open={Boolean(removing)} onClose={() => setRemoving(null)} fullWidth maxWidth="xs">
        <DialogTitle>Remove this extension?</DialogTitle>
        <DialogContent><Typography translate="no">{removing && removing.name}</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setRemoving(null)}>Cancel</Button>
          <Button id="confirmRemove" color="error" onClick={() => { const { key } = removing; setRemoving(null); run(api.extensions.remove(key)); }}>Remove</Button>
        </DialogActions>
      </Dialog>
    </PageShell>
  );
}
