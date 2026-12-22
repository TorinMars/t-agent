import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import GlobalStyles from '@mui/material/GlobalStyles';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { ApprovalDialog } from './ApprovalDialog.jsx';
import { bannerText } from './gate-model.mjs';

// The view above a tab that a session has (main/overlay.js): the page stays visible, the person's clicks end here. It offers "Take over", and draws
// the questions. A click on the page only makes the offer stand out.
export function OverlayPage({ api }) {
  const [state, setState] = useState(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    const stop = api.gate.on(setState);
    api.gate.state().then(setState).catch(() => {});
    return stop;
  }, [api]);
  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(false), 600);
    return () => clearTimeout(timer);
  }, [flash]);
  const view = state?.view;
  if (!view?.controlled) return null;
  const act = (name, args = {}) => api.gate.action(name, { tabId: view.tabId, ...args });
  const asking = view.approval || view.crossing;
  return (
    <Box id="cover" onPointerDown={event => { if (event.currentTarget.contains(event.target)) setFlash(true); }} sx={{ position: 'fixed', inset: 0, cursor: 'default', userSelect: 'none' }}>
      <GlobalStyles styles={{ 'html, body': { margin: 0, overflow: 'hidden', background: 'transparent !important' } }} />
      {view.covered && !asking && (
        <Paper elevation={flash ? 12 : 6} id="coverPill" data-flash={flash ? 'on' : 'off'}
          sx={{ position: 'absolute', right: 16, bottom: 16, display: 'flex', alignItems: 'center', gap: 2, py: 1, pl: 2, pr: 1, maxWidth: 'calc(100% - 32px)', border: 1, borderColor: flash ? 'primary.main' : 'transparent', bgcolor: 'background.paper', color: 'text.primary' }}>
          <Typography variant="body2" noWrap>{bannerText(view)}</Typography>
          <Button variant="contained" id="coverTakeOver" sx={{ flex: 'none', minHeight: 40 }} onClick={() => act('takeOver')}>Take over</Button>
        </Paper>
      )}
      <ApprovalDialog approval={view.approval} crossing={view.approval ? null : view.crossing} session={view.session}
        answer={value => (view.approval ? act('answer', { id: view.approval.id, answer: value }) : act('crossing', { answer: value }))} />
    </Box>
  );
}
