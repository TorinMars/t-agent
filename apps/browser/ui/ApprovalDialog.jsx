import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { approvalModel, crossingModel, countdown } from './gate-model.mjs';

function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const PLAIN = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'monospace', fontSize: 12, bgcolor: 'action.hover', borderRadius: 1, p: 1, m: 0, maxHeight: 160, overflow: 'auto' };

// The question over the page: a risky action (the gate's `approval`) or a site crossing. MD2's one dialog pattern: h6 title, text buttons at the
// bottom right, the dismissive one first. `answer(value)` sends the choice.
export function ApprovalDialog({ approval, crossing, session, answer }) {
  const [sent, setSent] = useState(false);
  const id = approval?.id || crossing?.id;
  useEffect(() => setSent(false), [id]);
  const now = useNow(Boolean(approval));
  if (!approval && !crossing) return null;
  const model = approval ? approvalModel(approval, session) : crossingModel(crossing, session);
  return (
    <Dialog open id="gateDialog" data-kind={approval ? 'action' : 'site'} maxWidth="xs" fullWidth transitionDuration={0} disableEscapeKeyDown>
      <DialogTitle>{model.title}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {approval ? (
          <>
            <Typography variant="body2" color="text.secondary">{model.who}</Typography>
            <Typography variant="body1" id="gateWhat">{model.what}</Typography>
            {model.where && <Typography variant="body2" color="text.secondary">{model.where}</Typography>}
            {model.warning && <Alert severity="warning" variant="outlined">{model.warning}</Alert>}
            {model.lines.length > 0 && <Box component="pre" translate="no" sx={PLAIN}>{model.lines.join('\n')}</Box>}
            {model.note && <Typography variant="caption" color="text.secondary">{model.note}</Typography>}
            <Typography variant="caption" color="text.secondary" id="gateTime">{`Answer within ${countdown(approval.expires_at, Math.max(now, approval.expires_at - 300000))}`}</Typography>
          </>
        ) : <Typography variant="body1" id="gateWhat">{model.text}</Typography>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
        {model.answers.map(item => (
          <Button key={item.answer} data-answer={item.answer} disabled={sent} color={item.answer === 'deny' || item.answer === 'take_back' ? 'inherit' : 'primary'}
            onClick={() => { setSent(true); answer(item.answer); }}>{item.label}</Button>
        ))}
      </DialogActions>
    </Dialog>
  );
}
