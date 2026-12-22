import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import GlobalStyles from '@mui/material/GlobalStyles';
import Typography from '@mui/material/Typography';

// One dialog that fills its own window (the project's dialog pattern: h6 title, text buttons at the bottom right, the dismissive one first and
// focused). The extension's name and the host names come from outside and are never translated.
export function Confirm({ api }) {
  const [info, setInfo] = useState(null);
  useEffect(() => { api.info().then(setInfo); }, [api]);
  useEffect(() => { if (info) document.title = info.title; }, [info]);
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') api.answer(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api]);
  if (!info) return null;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh', color: 'text.primary' }}>
      <GlobalStyles styles={{ 'html, body': { margin: 0, overflow: 'hidden', background: '#1e1e1e' } }} />
      <DialogTitle component="h1">{info.title}</DialogTitle>
      <DialogContent sx={{ flex: 1 }}>
        {info.name && (
          <Box sx={{ pb: 1 }}>
            <Typography id="extensionName" variant="subtitle1" translate="no">{info.name}</Typography>
            <Typography variant="caption" color="text.secondary">{`Version ${info.version}`}</Typography>
          </Box>
        )}
        {info.sections.map(section => (
          <Box key={section.title} sx={{ py: 1 }}>
            <Typography variant="subtitle2" component="h2">{section.title}</Typography>
            <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
              {section.items.map(item => <Typography key={item} component="li" variant="body2" color="text.secondary" translate={section.verbatim ? 'no' : undefined} sx={{ overflowWrap: 'anywhere' }}>{item}</Typography>)}
            </Box>
          </Box>
        ))}
        {info.notes.map(note => <Typography key={note} className="note" variant="body2" sx={{ pt: 1, overflowWrap: 'anywhere' }}>{note}</Typography>)}
      </DialogContent>
      <DialogActions sx={{ p: 1 }}>
        <Button id="cancel" autoFocus onClick={() => api.answer(false)}>{info.cancel}</Button>
        {info.confirm && <Button id="confirm" onClick={() => api.answer(true)}>{info.confirm}</Button>}
      </DialogActions>
    </Box>
  );
}
