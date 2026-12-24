import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import GlobalStyles from '@mui/material/GlobalStyles';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';

// The update dialog, in its own window (the project's dialog pattern: h6 title, text buttons at the bottom right, the dismissive one first).
// Three views: the question, the progress (no way to close it but Cancel) and the failure. main/update-controller.js decides which.
const stepText = model => (model.step === 'copying' ? `Copying (${model.percent}%)` : model.step === 'restarting' ? 'Restarting' : 'Checking the new version');

export function Update({ api }) {
  const [model, setModel] = useState(null);
  useEffect(() => { api.info().then(next => setModel(current => current || next)); api.on(setModel); }, [api]);
  const view = model && model.view;
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape' && view !== 'progress') api.action('later'); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api, view]);
  if (!model) return null;
  return (
    <Box id="update" data-view={view} sx={{ display: 'flex', flexDirection: 'column', height: '100vh', color: 'text.primary' }}>
      <GlobalStyles styles={{ 'html, body': { margin: 0, overflow: 'hidden', background: '#1e1e1e' } }} />
      <DialogTitle component="h1">Update T-Agent Browser</DialogTitle>
      <DialogContent sx={{ flex: 1, minHeight: 0 }}>
        {view === 'ask' && (
          <>
            <Typography id="updateText" variant="body2" color="text.secondary">{`Version ${model.version} is ready. The browser restarts and your tabs come back.`}</Typography>
            {model.downloads > 0 && (
              <Typography id="updateDownloads" variant="body2" color="warning.main" sx={{ pt: 1 }}>{model.downloads === 1 ? '1 download will stop' : `${model.downloads} downloads will stop`}</Typography>
            )}
          </>
        )}
        {view === 'progress' && (
          <Box sx={{ pt: 1 }}>
            <Typography id="updateStep" role="status" variant="body2" color="text.secondary" sx={{ pb: 1 }}>{stepText(model)}</Typography>
            <LinearProgress id="updateBar" variant="determinate" value={model.percent || 0} aria-label="Update progress" />
          </Box>
        )}
        {view === 'failed' && (
          <>
            <Typography id="updateText" variant="body2">The update could not be installed</Typography>
            <Typography id="updateReason" variant="body2" color="error.main" sx={{ pt: 1, overflowWrap: 'anywhere' }}>{model.reason}</Typography>
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ p: 1, minHeight: 52, boxSizing: 'border-box' }}>
        {view === 'ask' && (
          <>
            <Button id="later" autoFocus onClick={() => api.action('later')}>Later</Button>
            <Button id="restart" onClick={() => api.action('restart')}>Restart and update</Button>
          </>
        )}
        {view === 'progress' && model.cancellable && <Button id="cancel" disabled={Boolean(model.cancelling)} onClick={() => api.action('cancel')}>Cancel</Button>}
        {view === 'failed' && <Button id="close" autoFocus onClick={() => api.action('later')}>Close</Button>}
      </DialogActions>
    </Box>
  );
}
