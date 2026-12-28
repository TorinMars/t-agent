// A browser question of the session shown, as the chat's request card ("In the session" in docs/design/page-attention.md): what the session wants to
// do, on which element and site, the time left and Deny / Always allow on this site / Allow once. In a chat it stands on the input box like Claude's own
// requests (chat/ChatRequest.jsx); in a terminal (`floating`) it is a card of its own over the output. A question closed elsewhere or left to expire
// leaves one line that says so. The words and rules are attention-browser-requests.mjs.
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { api, keep, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { CHAT_TEXT, TOUCH } from './theme.mjs';
import { useStore } from './use-store.mjs';
import { BROWSER_NAMES, RULE_NOTE, askTitle, asksOfSession, bodyOf, elementWord, endOf, leftText, requestKey, sendAnswer } from './attention-browser-requests.mjs';

const BUTTON = { minHeight: 36, py: 0, px: 1.75, ...CHAT_TEXT, fontWeight: 500, [TOUCH]: { ...CHAT_TEXT[TOUCH], minHeight: 44, px: 1.5 } };
const END_MS = 3000;
const LOW_MS = 60000;

// The column the card stands in: the chat's reading column, or the floating spot of the terminal.
const columnSx = (row, floating) => theme => (floating ? { width: '100%', flex: '0 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' } : {
  width: '100%', maxWidth: theme.chat.column, mx: 'auto', flex: '0 1 auto', minHeight: 0, maxHeight: '75%', display: 'flex', flexDirection: 'column',
  px: row ? `${theme.chat.box.requestSide}px` : 0.75, [TOUCH]: { px: `${theme.chat.gutterTouch}px` }, [theme.breakpoints.up('sm')]: { px: '28px' },
});
// `whole`: a border all round (a floating card, or one with another card under it); else it stands on the box.
const cardSx = whole => theme => ({
  flex: '0 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', bgcolor: theme.chat.card, border: 1, borderColor: theme.chat.line, px: { xs: 1.5, sm: 2 }, pb: 1.5,
  ...(whole ? { borderRadius: `${theme.chat.radius.request}px`, mb: 0.75 } : { borderBottom: 0, borderRadius: `${theme.chat.radius.request}px ${theme.chat.radius.request}px 0 0` }),
});

function Card({ request, count, busy, answer }) {
  const [now, setNow] = useState(() => Date.now());
  const ends = Boolean(request.expires_at);
  useEffect(() => {
    if (!ends) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ends, request.id]);
  const title = askTitle(request, { tf: tfill });
  const site = request.kind === 'site';
  const answers = Array.isArray(request.answers) ? request.answers : [];
  const element = elementWord(request);
  const name = String((request.action && request.action.name) || '');
  const where = [keep(String(request.site || '')), BROWSER_NAMES[request.browser] || '', keep(String(request.browser_computer || request.engine_name || ''))].filter(Boolean);
  const body = bodyOf(request, { t, tf: tfill });
  const button = (value, label, props = {}) => (
    <Button key={value} size="small" className="h5-ask-button" data-answer={value} disabled={busy} onClick={() => answer(value)} {...props} sx={[BUTTON, props.sx || null]}>{t(label)}</Button>
  );
  return (
    <>
      <Box className="h5-ask-head" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: 44, ...CHAT_TEXT, fontWeight: 500 }}>
        <Box component="span" aria-hidden="true" sx={theme => ({ flex: '0 0 auto', width: 10, height: 10, borderRadius: '50%', bgcolor: theme.chat.accent, boxShadow: `0 0 0 3px ${theme.palette.notice.main}` })} />
        <Box component="span" className="h5-ask-title" sx={{ flex: '1 1 auto', minWidth: 0, py: 0.5 }}>{title}</Box>
        {count > 1 ? <Box component="span" className="h5-ask-count" sx={{ typography: 'caption', color: 'text.secondary', fontWeight: 400 }}>{tfill('{1} of {2}', 1, count)}</Box> : null}
        {ends ? <Box component="span" className="h5-ask-left" data-low={request.expires_at - now < LOW_MS || undefined} sx={{ flex: '0 0 auto', typography: 'caption', fontWeight: 400, fontVariantNumeric: 'tabular-nums', color: request.expires_at - now < LOW_MS ? 'warning.main' : 'text.secondary' }}>{tfill('{1} left to answer', leftText(request.expires_at, now))}</Box> : null}
      </Box>
      {request.intent ? <Box className="h5-ask-intent" translate="no" sx={{ ...CHAT_TEXT, color: 'text.secondary', mb: 0.75, overflowWrap: 'anywhere' }}>{request.intent}</Box> : null}
      <Box className="h5-ask-what" sx={theme => ({ bgcolor: theme.palette.background.default, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.inner}px`, px: 1.5, py: 0.75, ...CHAT_TEXT, overflowWrap: 'anywhere' })}>
        {name && !site ? (
          <Box className="h5-ask-element" sx={{ display: 'flex', gap: 1, alignItems: 'baseline' }}>
            {element ? <Box component="span" sx={{ flex: '0 0 auto', color: 'text.disabled' }}>{t(element)}</Box> : null}
            <Box component="span" translate="no" sx={theme => ({ minWidth: 0, fontWeight: 500, color: theme.chat.codeInline })}>{name}</Box>
          </Box>
        ) : null}
        <Box className="h5-ask-site" translate="no" sx={{ color: 'text.disabled' }}>
          <Box component="span" sx={{ color: 'text.primary' }}>{site ? keep(String(request.to_site || '')) : where[0]}</Box>
          {(site ? where : where.slice(1)).length ? ` \u00b7 ${(site ? where : where.slice(1)).join(' \u00b7 ')}` : ''}
        </Box>
      </Box>
      {body ? <Box className="h5-ask-why" sx={{ typography: 'caption', display: 'block', color: 'text.disabled', mt: 0.5 }}>{body}</Box> : null}
      {answers.includes('allow_always') ? <Box className="h5-ask-rule" sx={{ typography: 'caption', display: 'block', color: 'text.disabled' }}>{t(RULE_NOTE)}</Box> : null}
      {/* The buttons stay in view when the card has to scroll (a low window). */}
      <Box className="h5-ask-actions" sx={theme => ({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 1, mt: 0.5, pt: 0.5, position: 'sticky', bottom: 0, bgcolor: theme.chat.card })}>
        {site ? button('take_back', 'Take back', { color: 'error', sx: { mr: 'auto' } }) : button('deny', 'Deny', { color: 'error', sx: { mr: 'auto' } })}
        {answers.includes('allow_always') ? button('allow_always', 'Always allow on this site', { variant: 'outlined', title: t(RULE_NOTE), sx: { borderColor: theme => theme.chat.line } }) : null}
        {button('allow_once', 'Allow once', { variant: 'contained' })}
      </Box>
    </>
  );
}

// `row`: the chat has its input box. `stacked`: Claude's own request card follows under this one. `onShown(bool)`: something is drawn.
export function BrowserAsk({ ui, row = false, floating = false, stacked = false, onShown = null }) {
  const requests = useStore(ui, state => state.browserRequests);
  const answers = useStore(ui, state => state.browserAnswers);
  const target = useStore(ui, state => state.shownTarget);
  const mine = asksOfSession(requests || [], target);
  const [busy, setBusy] = useState(null);
  const [ended, setEnded] = useState(null); // { id, text, sticky } of the card that was closed by someone else
  const seen = useRef(new Set()); // the questions this card showed
  // A question that left the list and has its end: the line in its place. Read while drawing, so the card and the line change in one frame.
  for (const id of seen.current) {
    if (mine.some(request => request.id === id)) continue;
    const entry = (answers || []).find(item => item.id === id);
    if (!entry) continue;
    seen.current.delete(id);
    const end = endOf(entry, { t });
    if (end) setEnded({ id, ...end });
  }
  const request = mine[0];
  if (request) seen.current.add(request.id);
  useEffect(() => {
    if (!ended || ended.sticky) return undefined;
    const timer = setTimeout(() => setEnded(null), END_MS);
    return () => clearTimeout(timer);
  }, [ended]);
  const shown = Boolean(request || ended);
  useEffect(() => { onShown?.(shown); return () => onShown?.(false); }, [shown, onShown]);
  if (!shown) return null;
  const answer = async value => {
    if (busy) return;
    setBusy(request.id);
    try { await sendAnswer(ui, request, value, { api, t }); } finally { setBusy(null); }
  };
  return (
    <Box className="h5-ask" sx={columnSx(row, floating)}>
      {ended ? (
        <Box className="h5-ask-ended" role="status" data-request-id={ended.id} sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, px: 1.5, mb: 0.75, bgcolor: theme.chat.card, border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.request}px`, fontSize: 12, color: 'text.secondary' })}>
          {ended.sticky ? null : <Icon name="check" size={16} />}
          <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, py: 0.5 }}>{ended.text}</Box>
          {ended.sticky ? <Button size="small" className="h5-ask-got-it" onClick={() => setEnded(null)} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44 } }}>{t('Got it')}</Button> : null}
        </Box>
      ) : null}
      {request ? (
        <Box className="h5-ask-card" key={requestKey(request)} data-request-id={request.id} data-kind={request.kind} role="group" aria-label={askTitle(request, { tf: tfill })} sx={[cardSx(floating || stacked), floating ? theme => ({ boxShadow: theme.shadows[8] }) : null]}>
          <Card request={request} count={mine.length} busy={busy === request.id} answer={value => { void answer(value); }} />
        </Box>
      ) : null}
    </Box>
  );
}
