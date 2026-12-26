// A request that waits for the person, a card attached to the top edge of the composer ("Requests" in docs/design/claude-chat-page.md): a
// permission, a question or a plan. Its dot is the `notice` accent; the affirmative button is the filled one.
import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Radio from '@mui/material/Radio';
import { keep, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { CHAT_TEXT, TOUCH } from '../theme.mjs';
import { column } from './ChatList.jsx';
import { Markdown, ToolDetail } from './chat-rows.jsx';
import { toolDetail, toolLabel, toolSummary } from './chat-format.mjs';

const BUTTON = { minHeight: 36, py: 0, px: 1.75, ...CHAT_TEXT, fontWeight: 500, [TOUCH]: { ...CHAT_TEXT[TOUCH], minHeight: 44, px: 1.5 } };
const OUTLINED = { borderColor: theme => theme.chat.line };
const INPUT = { ...CHAT_TEXT, py: 0.5, px: 1.25, [TOUCH]: { ...CHAT_TEXT[TOUCH], minHeight: 44, py: 1 } };
const Actions = ({ children, sx = null }) => <Box className="h5-chat-actions" sx={[{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 1, mt: 1.25 }, sx]}>{children}</Box>;
// The four answers of a permission stay in one row on a phone from 360px; under that they take two.
const FOUR = {
  '@media (max-width: 419.98px)': { gap: 0.5, '& > button.MuiButton-root.MuiButtonBase-root': { px: 0.75, minWidth: 0, [TOUCH]: { minWidth: 44 } } },
  '@media (min-width: 340px) and (max-width: 379.98px)': { '& > button.MuiButton-root.MuiButtonBase-root': { px: 0.5 } },
};
// The card's header: the dot with its halo, what Claude wants, then which request of how many.
const Title = ({ text, count, action }) => (
  <Box className="h5-chat-request-head" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: 44, ...CHAT_TEXT, fontWeight: 500 }}>
    <Box component="span" aria-hidden="true" sx={theme => ({ flex: '0 0 auto', width: 10, height: 10, borderRadius: '50%', bgcolor: theme.chat.accent, boxShadow: `0 0 0 3px ${theme.palette.notice.main}` })} />
    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{text}</Box>
    {count ? <Box component="span" className="h5-chat-request-count" sx={{ typography: 'caption', color: 'text.secondary', fontWeight: 400 }}>{count}</Box> : null}
    {action}
  </Box>
);
const MessageField = ({ value, onChange, label }) => (
  <OutlinedInput fullWidth size="small" multiline maxRows={3} value={value} onChange={event => onChange(event.target.value)} placeholder={label} inputProps={{ 'aria-label': label }} autoFocus sx={{ mt: 1, ...INPUT }} />
);
const CODE = theme => ({ bgcolor: theme.palette.background.default, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.inner}px`, px: 1.5, py: 1 });
// What Claude asks for, by the tool.
const ASKS = { Bash: 'Claude wants to run a command', Edit: 'Claude wants to edit a file', MultiEdit: 'Claude wants to edit a file', Write: 'Claude wants to write a file', NotebookEdit: 'Claude wants to edit a file', Read: 'Claude wants to read a file', WebFetch: 'Claude wants to fetch a page' };

function Permission({ request, count, respond, cwd }) {
  const [detail, setDetail] = useState(false);
  const [message, setMessage] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const [more, setMore] = useState(() => new Set());
  const summary = toolSummary(request.tool_name, request.input || {}, cwd);
  const can = Array.isArray(request.suggestions) && request.suggestions.length > 0;
  const hasDetail = Boolean(toolDetail(request.tool_name, request.input || {}).length || request.reason || request.blocked_path);
  const allow = remember => respond({ decision: 'allow', remember });
  return (
    <>
      <Title text={ASKS[request.tool_name] ? t(ASKS[request.tool_name]) : tfill('Allow {1}?', keep(toolLabel(request.tool_name)))} count={[keep(toolLabel(request.tool_name)), count].filter(Boolean).join(' \u00b7 ')} />
      <Box translate="no" className="h5-chat-request-command" sx={[CODE, { typography: 'chatMono', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }]}>{summary.text}</Box>
      {!hasDetail ? null : (
        <Button size="small" className="h5-chat-detail-toggle" color="inherit" aria-expanded={detail} onClick={() => setDetail(!detail)} endIcon={<Box component="span" sx={{ display: 'inline-flex', transform: detail ? 'none' : 'rotate(-90deg)' }}><Icon name="down" size={14} /></Box>}
          sx={{ ...BUTTON, px: 0, mt: 0.25, color: 'text.secondary', fontWeight: 400 }}>{t(detail ? 'Hide details' : 'Details')}</Button>
      )}
      {detail ? (
        <Box className="h5-chat-detail" sx={{ ml: 1, pl: 2, borderLeft: 1, borderColor: 'divider' }}>
          {request.reason || request.blocked_path ? <Box translate="no" sx={{ fontSize: 12, color: 'text.secondary', overflowWrap: 'anywhere' }}>{[request.reason, request.blocked_path].filter(Boolean).join(' \u00b7 ')}</Box> : null}
          <ToolDetail name={request.tool_name} input={request.input || {}} result={null} more={more} onMore={part => setMore(new Set([...more, part]))} />
        </Box>
      ) : null}
      {message !== null ? <MessageField value={message} onChange={setMessage} label={t('Message to Claude (optional)')} /> : null}
      <Actions sx={FOUR}>
        <Button size="small" color="error" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no', ...(message ? { message } : {}) })} sx={BUTTON}>{t('Deny')}</Button>
        {message === null ? <Button size="small" className="h5-chat-deny-message" color="inherit" onClick={() => setMessage('')} sx={{ ...BUTTON, color: 'text.secondary', fontWeight: 400, mr: 'auto' }}>{t('Add message')}</Button> : <Box sx={{ mr: 'auto' }} />}
        {can ? <Button size="small" variant="outlined" className="h5-chat-always" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} sx={[BUTTON, OUTLINED]}>{t('Always allow')}</Button> : null}
        <Button size="small" className="h5-chat-allow" variant="contained" onClick={() => allow('no')} sx={BUTTON}>{t('Allow once')}</Button>
      </Actions>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <MenuItem className="h5-chat-always-session" onClick={() => { setAnchor(null); allow('session'); }} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('For this session')}</MenuItem>
        <MenuItem className="h5-chat-always-project" onClick={() => { setAnchor(null); allow('project'); }} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('For this project')}</MenuItem>
      </Menu>
    </>
  );
}

// One choice of a question: a row with its radio button or checkbox, the label and what it means.
function Option({ multi, on, other = false, onChange, children }) {
  const Control = multi ? Checkbox : Radio;
  return (
    <Box component="label" className={other ? 'h5-chat-option h5-chat-option-other' : 'h5-chat-option'} data-on={on || undefined}
      sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1.25, cursor: 'pointer', minHeight: 44, px: 1.25, py: 0.5, mb: 0.75, border: 1, borderColor: on ? 'primary.main' : 'divider', bgcolor: on ? 'action.selected' : 'transparent', borderRadius: `${theme.chat.radius.inner}px`, 'html[data-input="pointer"] &': { minHeight: theme.dense.row, paddingTop: '2px', paddingBottom: '2px', marginBottom: '4px' } })}>
      <Control size="small" checked={on} onChange={onChange} sx={{ p: 0, flex: '0 0 auto' }} />
      <Box component="span" sx={{ ...CHAT_TEXT, lineHeight: '20px', minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Box>
    </Box>
  );
}

// `data-more` on a box that scrolls while there is more under what it shows.
const MORE_FADE = 'linear-gradient(to bottom, #000 calc(100% - 32px), transparent)';
function useMoreBelow() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => { node.toggleAttribute('data-more', node.scrollTop + node.clientHeight < node.scrollHeight - 1); };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (observer) { observer.observe(node); for (const child of node.children) observer.observe(child); }
    return () => { node.removeEventListener('scroll', update); if (observer) observer.disconnect(); };
  }, []);
  return ref;
}

function Question({ request, count, respond }) {
  const questions = Array.isArray(request.input && request.input.questions) ? request.input.questions : [];
  const [picked, setPicked] = useState({});
  const [other, setOther] = useState({});
  const [typing, setTyping] = useState({}); // the questions whose "Other" is chosen: its field is shown
  const answerOf = q => {
    const chosen = picked[q.question] || [];
    const text = (other[q.question] || '').trim();
    if (q.multiSelect) return [...chosen, ...(text ? [text] : [])];
    return text || chosen[0];
  };
  const missing = questions.findIndex(q => { const answer = answerOf(q); return !(Array.isArray(answer) ? answer.length : answer); });
  const complete = missing < 0;
  const choose = (q, label) => {
    const chosen = picked[q.question] || [];
    setPicked({ ...picked, [q.question]: q.multiSelect ? (chosen.includes(label) ? chosen.filter(x => x !== label) : [...chosen, label]) : [label] });
    if (!q.multiSelect) { setOther({ ...other, [q.question]: '' }); setTyping({ ...typing, [q.question]: false }); }
  };
  const chooseOther = q => {
    const on = !(q.multiSelect && typing[q.question]);
    setTyping({ ...typing, [q.question]: on });
    if (!on) setOther({ ...other, [q.question]: '' });
    else if (!q.multiSelect) setPicked({ ...picked, [q.question]: [] });
  };
  const list = useMoreBelow();
  // Several questions are numbered. The answers scroll when the card would be too tall, with a fade where there is more; the buttons stay.
  const heading = questions.length > 1;
  return (
    <>
      <Title text={t(heading ? 'Claude has questions' : 'Claude has a question')} count={count} />
      <Box ref={list} className="h5-chat-questions" sx={{ flex: '1 1 auto', minHeight: 44, overflow: 'auto', overscrollBehavior: 'contain', '&[data-more]': { WebkitMaskImage: MORE_FADE, maskImage: MORE_FADE } }}>
        {questions.map((q, index) => (
          <Box key={q.question} role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={keep(q.question)} sx={{ mt: heading ? 0.5 : 0 }}>
            <Box sx={{ typography: 'chat', mb: heading ? 0.75 : 1 }}>
              {heading ? <Box component="span" className="h5-chat-question-number" sx={{ typography: 'caption', color: 'text.secondary', mr: 1 }}>{tfill('{1} of {2}', index + 1, questions.length)}</Box> : null}
              <span translate="no">{q.question}</span>
            </Box>
            <Box>
              {(q.options || []).map(option => (
                <Option key={option.label} multi={q.multiSelect} on={(picked[q.question] || []).includes(option.label)} onChange={() => choose(q, option.label)}>
                  <span translate="no">{option.label}</span>
                  {option.description ? <Box component="span" translate="no" sx={{ display: 'block', typography: 'caption', color: 'text.secondary' }}>{option.description}</Box> : null}
                </Option>
              ))}
              <Option multi={q.multiSelect} other on={Boolean(typing[q.question])} onChange={() => chooseOther(q)}>{t('Other')}</Option>
            </Box>
            {typing[q.question] ? (
              <OutlinedInput className="h5-chat-other" fullWidth size="small" autoFocus value={other[q.question] || ''} placeholder={t('Other')} inputProps={{ 'aria-label': t('Other') }} sx={{ mb: 0.75, ...INPUT }}
                onChange={event => setOther({ ...other, [q.question]: event.target.value })} />
            ) : null}
          </Box>
        ))}
      </Box>
      <Actions>
        <Button size="small" color="error" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no' })} sx={{ ...BUTTON, mr: 'auto' }}>{t('Do not answer')}</Button>
        <Button size="small" className="h5-chat-submit" variant="contained" disabled={!complete} aria-describedby={complete ? undefined : 'h5-chat-missing'} onClick={() => respond({ decision: 'allow', remember: 'no', answers: Object.fromEntries(questions.map(q => [q.question, answerOf(q)])) })} sx={BUTTON}>{t('Submit')}</Button>
      </Actions>
      {/* Why Submit is off. The line keeps its room when the answers are complete, so the buttons do not move under the finger. */}
      <Box id="h5-chat-missing" className="h5-chat-missing" sx={{ flex: '0 0 auto', typography: 'caption', color: 'text.secondary', textAlign: 'right', mt: 0.5, mb: -0.5, visibility: complete ? 'hidden' : 'visible' }}>
        {heading ? tfill('Answer question {1}', Math.max(0, missing) + 1) : t('Choose an answer')}
      </Box>
    </>
  );
}

function Plan({ request, count, respond, viewHeight }) {
  const [message, setMessage] = useState(null);
  return (
    <>
      <Title text={t('Plan for review')} count={count}
        action={message === null ? <Button size="small" className="h5-chat-deny-message" color="inherit" onClick={() => setMessage('')} sx={{ ...BUTTON, color: 'text.secondary', fontWeight: 400 }}>{t('Add message')}</Button> : null} />
      <Box className="h5-chat-plan" sx={[CODE, { maxHeight: Math.max(96, Math.round(viewHeight / 2)), overflow: 'auto', overscrollBehavior: 'contain' }]}>
        <Markdown text={String((request.input && request.input.plan) || '')} />
      </Box>
      {message !== null ? <MessageField value={message} onChange={setMessage} label={t('What should change? (optional)')} /> : null}
      <Actions>
        <Button size="small" color="inherit" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no', ...(message ? { message } : {}) })} sx={{ ...BUTTON, mr: 'auto', color: 'text.secondary' }}>{t('Keep planning')}</Button>
        <Button size="small" variant="outlined" className="h5-chat-approve-edits" onClick={() => respond({ decision: 'allow', remember: 'no', mode_after: 'acceptEdits' })} sx={[BUTTON, OUTLINED]}>{t('Approve and accept edits')}</Button>
        <Button size="small" className="h5-chat-approve" variant="contained" onClick={() => respond({ decision: 'allow', remember: 'no', mode_after: 'default' })} sx={BUTTON}>{t('Approve')}</Button>
      </Actions>
    </>
  );
}

const KINDS = { permission: Permission, question: Question, plan: Plan };
// `row`: the chat has its input box (Terminal.jsx `BottomArea`), which the card stands on.
export function ChatRequest({ pending, respond, cwd, viewHeight, row = false }) {
  const request = pending[0];
  if (!request) return null;
  const Kind = KINDS[request.kind] || Permission;
  const count = pending.length > 1 ? tfill('{1} of {2}', 1, pending.length) : '';
  return (
    <Box sx={theme => ({ ...column(theme), px: row ? `${theme.chat.box.requestSide}px` : 0.75, [TOUCH]: { px: row ? `${theme.chat.box.requestSide}px` : 0.75 }, [theme.breakpoints.up('sm')]: { px: '28px' }, display: 'flex', flexDirection: 'column', flex: '0 1 auto', minHeight: 0, maxHeight: request.kind === 'question' ? 'min(75%, 45dvh)' : '75%', ...(request.kind === 'question' ? { 'html[data-input="pointer"] &': { maxHeight: 'min(75%, 60dvh)' } } : {}) })}>
      <Box className="h5-chat-request" data-kind={request.kind} role="group" aria-label={t('Claude is waiting for you')}
        sx={theme => ({ flex: '0 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', ...(request.kind === 'question' ? { display: 'flex', flexDirection: 'column', overflow: 'hidden' } : {}), bgcolor: theme.chat.card, border: 1, borderBottom: 0, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.request}px ${theme.chat.radius.request}px 0 0`, px: { xs: 1.5, sm: 2 }, pb: 1.5 })}>
        <Kind key={request.id} request={request} count={count} cwd={cwd} viewHeight={viewHeight} respond={body => respond(request.id, body)} />
      </Box>
    </Box>
  );
}
