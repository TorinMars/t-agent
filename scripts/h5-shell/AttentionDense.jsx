import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import { Pill, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { DeviceTag } from './TaskDrawer.jsx';
import { STATUS_LABELS, shortTime } from './attention-model.mjs';
import { DENSE } from './attention-dense-sizes.mjs';
import { Words, lunarText, when } from './AttentionDialogs.jsx';
import { itemText, itemWords } from './keep.mjs';
import { PRESS } from './theme.mjs';

// The rows of T-Attention with a pointer ("Dense rows with a pointer" in docs/design/page-attention.md): one line of 32px (the status, the title, the
// facts, the row buttons and the time), a second line only for a task with something to say or to answer. Touch input mode keeps the taller rows.
export const STATUS_TONE = { waiting_user: 'warning', review: 'info', working: 'success', done: 'success', failed: 'error' };

export function StateChip({ status }) {
  return (
    <Pill
      className="h5-attention-status" data-status={status} label={t(STATUS_LABELS[status] || 'To do')} tone={STATUS_TONE[status] || 'default'}
      sx={{ flex: '0 0 auto', height: 18, px: 0.75, borderRadius: '9px', fontSize: 11 }}
    />
  );
}

// The words of `Words` as plain text, for a tooltip.
const tokensText = tokens => tokens.map(token => (typeof token === 'string' ? t(token) : token.lunar ? lunarText(token.lunar, { prefix: 'lunar' }) : token.name != null ? keep(token.name) : token.raw)).join(' ');
export const scheduleText = line => line.parts.map(tokensText).join(' · ');
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// The parts of the second line, in order: what was not sent or waits to be sent, then what the task says. Each keeps its class of the tall row.
function secondParts({ item, detail, detailColor, result, line, waiting, pending, dropped }) {
  const parts = [];
  const add = (key, className, text, color, extra) => parts.push({ key, className, text, color, ...extra });
  if (dropped) add('dropped', 'h5-attention-dropped', dropped, 'warning.light');
  if (pending) add('pending', 'h5-attention-pending', pending, 'info.light');
  if (waiting) add('waiting', 'h5-attention-waiting', waiting, 'info.light', { role: 'status' });
  if (detail) add('detail', detail.kind === 'progress' ? 'h5-attention-progress' : 'h5-attention-reason', detail.kind === 'confirm' ? t(detail.text) : keep(detail.text), detailColor || (item.status === 'review' ? 'info.light' : 'warning.light'), { kind: detail.kind });
  if (line) add('schedule', 'h5-attention-schedule', scheduleText(line), 'text.secondary', { line });
  if (result) add('result', 'h5-attention-result', itemWords(item, result, t), 'text.secondary');
  return parts;
}

// The circle of a read-only row: it shows the state and is no control (the box of the circle's button, so the rows stay in line).
export function StillCheck({ done, size, sx }) {
  return (
    <Box component="span" className="h5-attention-check" data-readonly="true" aria-hidden="true" sx={{ flex: '0 0 auto', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 40, height: 40, color: done ? 'success.light' : 'text.disabled', ...sx }}>
      <Icon name={done ? 'attentionDone' : 'attentionOpen'} size={size} />
    </Box>
  );
}

// `head`: { hint, frequency, session, assignee, source, priority, dueNow, due, late, time } facts of the title line; `actions`: the text buttons of the row;
// `buttons`: the icon buttons at its end (link, mind map, details, fold); `check`: the circle's { label, done, onClick } (no onClick: read only).
export function DenseRow({ rowProps, check, tag, status, title, struck, head, second, actions, buttons, openProps }) {
  const { item } = second;
  const parts = secondParts(second);
  const two = parts.length > 0;
  const lineHeight = two ? DENSE.tight : DENSE.line; // of the title line, the icon buttons and the time beside it
  // Everything the row says, in full: the tooltip of its two lines.
  const tooltip = [itemWords(item, item.title, t), head.hint, ...parts.map(part => part.text), head.priority, head.due, keep(head.source), keep(head.sessionName)].filter(Boolean).join('\n');
  const updated = shortTime(item.updated_at);
  return (
    <Box {...rowProps}>
      {!check.onClick ? <StillCheck done={check.done} size={18} sx={{ width: DENSE.button, height: DENSE.button, mt: '1.5px', ml: 0.5 }} /> : (
        <IconButton className="h5-attention-check" {...named(t(check.label))} aria-pressed={check.done} onClick={check.onClick} sx={{ flex: '0 0 auto', width: DENSE.button, height: DENSE.button, p: 0, mt: '1.5px', ml: 0.5, color: check.done ? 'success.light' : 'text.secondary' }}>
          <Icon name={check.done ? 'attentionDone' : 'attentionOpen'} size={18} />
        </IconButton>
      )}
      <Box sx={{ flex: '1 1 auto', minWidth: 0, py: '1.5px' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
          <ListItemButton {...openProps} title={tooltip} sx={{ flex: '1 1 0', minWidth: 0, minHeight: lineHeight, py: 0, px: 0.5, gap: 0.75, '&:hover': { bgcolor: 'transparent' } }}>
            {status ? <StateChip status={status} /> : null}
            {tag ? <Box component="span" className="h5-attention-engine" sx={{ flex: '0 0 auto', display: 'inline-flex' }}><DeviceTag device={tag} /></Box> : null}
            <Box component="span" sx={{ flex: '1 1 0', minWidth: '30%', display: 'flex', alignItems: 'baseline', gap: 1 }}>
              <Box component="span" className="h5-attention-title" translate="no" sx={{ ...CUT, flex: '0 1 auto', typography: 'body2', color: struck ? 'text.secondary' : 'text.primary', textDecoration: title.done ? 'line-through' : 'none' }}>{itemText(item, item.title, t)}</Box>
              {head.hint ? <Box component="span" className="h5-attention-parent-hint" sx={{ ...CUT, flex: '0 2 auto', typography: 'caption', color: 'text.secondary' }}>{head.hint}</Box> : null}
            </Box>
            <Box component="span" className="h5-attention-meta" sx={{ flex: '0 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.75, overflow: 'hidden', typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>
              {head.dueNow ? <Pill className="h5-attention-due-now" label={t('Due now')} tone="warning" sx={{ height: 18, px: 0.75, fontSize: 11 }} /> : null}
              {head.frequency}
              {head.priority ? <Box component="span" className="h5-attention-priority" sx={{ color: head.priorityColor }}>{head.priority}</Box> : null}
              {head.due ? <Box component="span" className="h5-attention-due" data-late={head.late || undefined} sx={{ color: head.late ? 'error.light' : 'text.secondary' }}>{head.due}</Box> : null}
              {head.session}
              {head.assignee}
              {head.source ? <Pill className="h5-attention-source" label={head.source} translate="no" sx={{ height: 18, px: 0.75, fontSize: 11 }} /> : null}
            </Box>
          </ListItemButton>
          {two ? null : actions}
        </Box>
        {two ? (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, pl: 0.5 }}>
            {/* The row's button above opens the task for the keyboard; a click on the text does the same. */}
            <Box
              className="h5-attention-second" title={tooltip} onClick={openProps.onClick}
              sx={{ ...CUT, flex: '1 1 160px', typography: 'caption', lineHeight: '18px', cursor: 'pointer', '& > * + *::before': { content: '" · "', color: 'text.secondary' }, borderRadius: '4px', ...PRESS }}
            >
              {parts.map(part => (part.line ? (
                <Box component="span" key={part.key} className={part.className} data-kind={part.line.kind} data-icon={part.line.icon} sx={{ color: part.color }}>
                  <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', verticalAlign: '-2px', mr: 0.5, color: 'primary.light' }}><Icon name={part.line.icon} size={12} /></Box>
                  <Box component="span" className="h5-attention-schedule-text">{part.line.parts.map((tokens, index) => <span key={index}>{index ? ' · ' : ''}<Words tokens={tokens} /></span>)}</Box>
                </Box>
              ) : <Box component="span" key={part.key} className={part.className} data-kind={part.kind} role={part.role} sx={{ color: part.color }}>{part.text}</Box>))}
            </Box>
            {actions}
          </Box>
        ) : null}
      </Box>
      <Box className="h5-attention-trail" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', height: lineHeight, mt: '1.5px', '& .MuiIconButton-root': { minWidth: DENSE.button, height: lineHeight, p: 0, m: 0 } }}>
        {buttons}
      </Box>
      <Box component="span" className="h5-attention-updated" title={updated ? when(item.updated_at) : undefined} onClick={openProps.onClick} sx={{ flex: '0 0 auto', width: 76, pr: 1, mt: '1.5px', textAlign: 'right', typography: 'caption', lineHeight: `${lineHeight}px`, fontVariantNumeric: 'tabular-nums', color: 'text.secondary', whiteSpace: 'nowrap', cursor: 'pointer', borderRadius: '4px', ...PRESS }}>{updated}</Box>
    </Box>
  );
}
