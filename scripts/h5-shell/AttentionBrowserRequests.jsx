// The card of one browser request in T-Attention ("Browser requests" in docs/design/page-attention.md): a blue card at the top of "Needs you",
// with the shield mark, the question ("Allow Claude to click “Send invoice”?"), why it is asked and the countdown, the meta line and the buttons. It is
// not a T-Attention row: nothing is created for it, it has no row menu and no pill, and it leaves when the request leaves the snapshot.
// All texts go through the model (attention-browser-requests.mjs) and the `t` / `tf` dictionaries.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { timeText } from './notices-model.mjs';
import { bodyOf, buttonsOf, countdownOf, metaOf, titleOf } from './attention-browser-requests.mjs';

const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
const WHITE_80 = 'rgba(255, 255, 255, 0.8)';
const WHITE_92 = 'rgba(255, 255, 255, 0.92)';
const BUTTON = { minHeight: 44, px: 2, fontWeight: 500 };
const OUTLINED = { ...BUTTON, borderColor: 'rgba(255, 255, 255, 0.7)', color: 'inherit' };
const FILLED = { ...BUTTON, bgcolor: 'notice.button', color: 'notice.main', fontWeight: 600, '&:hover': { bgcolor: 'notice.buttonHover' } };

// One card. `onAnswer(answer)` sends the answer; `busy` disables every button while one answer is on its way. A request that ends (an action question)
// draws its countdown again once a second, with one interval per card.
export function BrowserRequestCard({ request, onAnswer, busy }) {
  const [now, setNow] = useState(() => Date.now());
  const ends = Boolean(request.expires_at);
  useEffect(() => {
    if (!ends) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ends, request.id]);
  const title = titleOf(request, { t, tf });
  const countdown = countdownOf(request, { tf, now });
  const when = timeText(request.created_at, now, { now: t('now'), ago: minutes => tf('{1} min ago', minutes) });
  const buttons = buttonsOf(request);
  const left = buttons.filter(button => button.side === 'left');
  const right = buttons.filter(button => button.side !== 'left');
  return (
    <Paper
      className="h5-browser-request" data-request-id={request.id} data-kind={request.kind} role="group" aria-label={title}
      sx={{ bgcolor: 'notice.main', color: 'notice.contrastText', borderRadius: 2, p: 1.75, display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start' }}>
        <Box aria-hidden="true" sx={{ flex: '0 0 auto', display: 'flex', pt: '1px' }}><Icon name="shield" size={22} /></Box>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography className="h5-browser-request-title" variant="subtitle1" component="div" sx={{ fontWeight: 500, lineHeight: 1.375 }}>{title}</Typography>
          <Typography className="h5-browser-request-body" variant="body2" component="div" sx={{ color: WHITE_92, mt: 0.25 }}>
            {bodyOf(request, { t, tf })}{countdown ? ` ${countdown}` : ''}
          </Typography>
        </Box>
      </Box>
      {request.detail ? (
        <Box className="h5-browser-request-detail" component="pre" tabIndex={0} sx={{ m: 0, ml: 4, p: 1, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', bgcolor: 'rgba(0, 0, 0, 0.2)', borderRadius: 1, typography: 'caption', fontFamily: 'monospace' }}>{request.detail}</Box>
      ) : null}
      <Typography className="h5-browser-request-meta" variant="caption" component="div" sx={{ color: WHITE_80, pl: 4, lineHeight: 1.4 }}>{metaOf(request, { tf, when })}</Typography>
      <Box sx={{ display: 'flex', gap: 1, mt: 0.5, flexWrap: 'wrap' }}>
        {left.map(button => <RequestButton key={button.answer} button={button} busy={busy} onAnswer={onAnswer} />)}
        <Box sx={{ flex: '1 1 auto' }} />
        {right.map(button => <RequestButton key={button.answer} button={button} busy={busy} onAnswer={onAnswer} />)}
      </Box>
    </Paper>
  );
}

function RequestButton({ button, busy, onAnswer }) {
  const filled = button.look === 'filled';
  return (
    <Button
      className="h5-browser-request-button" data-answer={button.answer} variant={filled ? 'contained' : 'outlined'} disabled={busy}
      onClick={() => onAnswer(button.answer)} sx={filled ? FILLED : OUTLINED}
    >{t(button.label)}</Button>
  );
}
