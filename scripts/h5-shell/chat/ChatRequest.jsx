// A request that waits for the person, pinned above the composer ("Requests" in docs/design/claude-chat-page.md): a permission, a question or a plan.
// It is the one thing that stands out: a 2px left border in the `notice` colour, one or two lines, text buttons with the affirmative one contained.
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Radio from '@mui/material/Radio';
import { t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { Markdown, ToolDetail } from './chat-rows.jsx';
import { toolDetail, toolLabel, toolSummary } from './chat-format.mjs';

const BUTTON = { minHeight: 28, py: 0, px: 1, typography: 'body2', fontWeight: 500, [TOUCH]: { minHeight: 44, px: 0.75 } };
const INPUT = { typography: 'chat', py: 0.25, px: 1, [TOUCH]: { minHeight: 44, py: 1 } };
const Actions = ({ children }) => <Box className="h5-chat-actions" sx={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 0.5, mt: 0.5 }}>{children}</Box>;
const Title = ({ text, count, action }) => (
  <Box sx={{ display: 'flex', alignItems: action ? 'center' : 'baseline', gap: 1, typography: 'chat', fontWeight: 700 }}>
    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{text}</Box>
    {count ? <Box component="span" className="h5-chat-request-count" sx={{ typography: 'caption', color: 'text.secondary', fontWeight: 400 }}>{count}</Box> : null}
    {action}
  </Box>
);
const MessageField = ({ value, onChange, label }) => (
  <OutlinedInput fullWidth size="small" multiline maxRows={3} value={value} onChange={event => onChange(event.target.value)} placeholder={label} inputProps={{ 'aria-label': label }} autoFocus sx={{ mt: 0.5, ...INPUT }} />
);

function Permission({ request, count, respond, cwd }) {
  const [detail, setDetail] = useState(false);
  const [message, setMessage] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const [more, setMore] = useState(() => new Set());
  const summary = toolSummary(request.tool_name, request.input || {}, cwd);
  const can = Array.isArray(request.suggestions) && request.suggestions.length > 0;
  const allow = remember => respond({ decision: 'allow', remember });
  return (
    <>
      <Title text={tfill('Allow {1}?', toolLabel(request.tool_name))} count={count}
        action={!toolDetail(request.tool_name, request.input || {}).length ? null : <Button size="small" className="h5-chat-detail-toggle" color="inherit" onClick={() => setDetail(!detail)} sx={{ ...BUTTON, color: 'text.secondary', fontWeight: 400 }}>{t(detail ? 'Hide details' : 'Details')}</Button>} />
      <Box translate="no" sx={{ typography: 'chatMono', color: 'text.secondary', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{summary.text}</Box>
      {request.reason || request.blocked_path ? <Box translate="no" sx={{ typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere' }}>{[request.reason, request.blocked_path].filter(Boolean).join(' · ')}</Box> : null}
      {detail ? <Box sx={{ mt: 0.5 }}><ToolDetail name={request.tool_name} input={request.input || {}} result={null} more={more} onMore={part => setMore(new Set([...more, part]))} /></Box> : null}
      {message !== null ? <MessageField value={message} onChange={setMessage} label={t('Message to Claude (optional)')} /> : null}
      <Actions>
        {message === null ? <Button size="small" className="h5-chat-deny-message" color="inherit" onClick={() => setMessage('')} sx={{ ...BUTTON, color: 'text.secondary' }}>{t('Add message')}</Button> : null}
        <Button size="small" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no', ...(message ? { message } : {}) })} sx={BUTTON}>{t('Deny')}</Button>
        {can ? <Button size="small" className="h5-chat-always" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} sx={BUTTON}>{t('Always allow')}</Button> : null}
        <Button size="small" className="h5-chat-allow" variant="contained" onClick={() => allow('no')} sx={BUTTON}>{t('Allow once')}</Button>
      </Actions>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <MenuItem className="h5-chat-always-session" onClick={() => { setAnchor(null); allow('session'); }} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('For this session')}</MenuItem>
        <MenuItem className="h5-chat-always-project" onClick={() => { setAnchor(null); allow('project'); }} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('For this project')}</MenuItem>
      </Menu>
    </>
  );
}

// One choice of a question: a radio button or a checkbox with its text on one line.
function Option({ multi, on, other = false, onChange, children }) {
  const Control = multi ? Checkbox : Radio;
  return (
    <Box component="label" className={other ? 'h5-chat-option h5-chat-option-other' : 'h5-chat-option'} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, cursor: 'pointer', minHeight: 24, maxWidth: '100%', [TOUCH]: { minHeight: 44, minWidth: 44 } }}>
      <Control size="small" checked={on} onChange={onChange} sx={{ p: 0.25, [TOUCH]: { px: 0.25, py: 1.5 } }} />
      <Box component="span" sx={{ typography: 'chat', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</Box>
    </Box>
  );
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
  const complete = questions.every(q => { const answer = answerOf(q); return Array.isArray(answer) ? answer.length : answer; });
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
  // One question needs no heading: the question, then its options. The answers scroll when the bar would be too tall; the buttons stay.
  const heading = questions.length > 1;
  return (
    <>
      {heading ? <Title text={t('Claude has questions')} count={count} /> : null}
      <Box className="h5-chat-questions" sx={{ flex: '1 1 auto', minHeight: 44, overflow: 'auto', overscrollBehavior: 'contain' }}>
        {questions.map(q => (
          <Box key={q.question} role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question} sx={{ mt: heading ? 0.5 : 0 }}>
            {heading ? <Box translate="no" sx={{ typography: 'chat' }}>{q.question}</Box> : <Title text={<span translate="no">{q.question}</span>} count={count} />}
            {/* The options flow side by side and wrap: short ones share a line. */}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1, [TOUCH]: { mt: -0.5 } }}>
              {(q.options || []).map(option => (
                <Option key={option.label} multi={q.multiSelect} on={(picked[q.question] || []).includes(option.label)} onChange={() => choose(q, option.label)}>
                  <span translate="no">{option.label}</span>
                  {option.description ? <Box component="span" translate="no" sx={{ typography: 'caption', color: 'text.secondary' }}>{` · ${option.description}`}</Box> : null}
                </Option>
              ))}
              <Option multi={q.multiSelect} other on={Boolean(typing[q.question])} onChange={() => chooseOther(q)}>{t('Other')}</Option>
            </Box>
            {typing[q.question] ? (
              <OutlinedInput className="h5-chat-other" fullWidth size="small" autoFocus value={other[q.question] || ''} placeholder={t('Other')} inputProps={{ 'aria-label': t('Other') }} sx={{ mt: 0.25, maxWidth: 480, ...INPUT }}
                onChange={event => setOther({ ...other, [q.question]: event.target.value })} />
            ) : null}
          </Box>
        ))}
      </Box>
      <Actions>
        <Button size="small" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no' })} sx={BUTTON}>{t('Do not answer')}</Button>
        <Button size="small" className="h5-chat-submit" variant="contained" disabled={!complete} onClick={() => respond({ decision: 'allow', remember: 'no', answers: Object.fromEntries(questions.map(q => [q.question, answerOf(q)])) })} sx={BUTTON}>{t('Submit')}</Button>
      </Actions>
    </>
  );
}

function Plan({ request, count, respond, viewHeight }) {
  const [message, setMessage] = useState(null);
  return (
    <>
      <Title text={t('Plan for review')} count={count}
        action={message === null ? <Button size="small" className="h5-chat-deny-message" color="inherit" onClick={() => setMessage('')} sx={{ ...BUTTON, color: 'text.secondary', fontWeight: 400 }}>{t('Add message')}</Button> : null} />
      <Box className="h5-chat-plan" sx={{ maxHeight: Math.max(96, Math.round(viewHeight / 2)), overflow: 'auto', overscrollBehavior: 'contain', mt: 0.5, pr: 0.5 }}>
        <Markdown text={String((request.input && request.input.plan) || '')} />
      </Box>
      {message !== null ? <MessageField value={message} onChange={setMessage} label={t('What should change? (optional)')} /> : null}
      <Actions>
        <Button size="small" className="h5-chat-deny" onClick={() => respond({ decision: 'deny', remember: 'no', ...(message ? { message } : {}) })} sx={BUTTON}>{t('Keep planning')}</Button>
        <Button size="small" className="h5-chat-approve-edits" onClick={() => respond({ decision: 'allow', remember: 'no', mode_after: 'acceptEdits' })} sx={BUTTON}>{t('Approve and accept edits')}</Button>
        <Button size="small" className="h5-chat-approve" variant="contained" onClick={() => respond({ decision: 'allow', remember: 'no', mode_after: 'default' })} sx={BUTTON}>{t('Approve')}</Button>
      </Actions>
    </>
  );
}

const KINDS = { permission: Permission, question: Question, plan: Plan };
export function ChatRequest({ pending, respond, cwd, viewHeight }) {
  const request = pending[0];
  if (!request) return null;
  const Kind = KINDS[request.kind] || Permission;
  const count = pending.length > 1 ? tfill('{1} of {2}', 1, pending.length) : '';
  return (
    <Box className="h5-chat-request" data-kind={request.kind} role="group" aria-label={t('Claude is waiting for you')}
      sx={{ flex: '0 1 auto', minHeight: 0, maxHeight: '70%', overflow: 'auto', overscrollBehavior: 'contain', ...(request.kind === 'question' ? { display: 'flex', flexDirection: 'column', overflow: 'hidden', maxHeight: 'min(70%, 45dvh)' } : {}), borderLeft: 2, borderColor: 'notice.main', borderTop: 1, borderTopColor: 'divider', bgcolor: 'background.paper', px: { xs: 1, sm: 1.5 }, py: 1 }}>
      <Kind key={request.id} request={request} count={count} cwd={cwd} viewHeight={viewHeight} respond={body => respond(request.id, body)} />
    </Box>
  );
}
