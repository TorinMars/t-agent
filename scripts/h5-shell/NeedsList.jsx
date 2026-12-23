import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { BrowserRequestCard } from './AttentionBrowserRequests.jsx';
import { requestKey } from './attention-browser-requests.mjs';
import { STATUS_LABELS, contextOf, engineOf, homeDetail, localInstanceOf, sessionOf, shortTime } from './attention-model.mjs';
import { NEEDS_LABELS, rowButtons } from './needs-model.mjs';
import { DeviceTag } from './TaskDrawer.jsx';
import { DENSE_BUTTON_SX } from './attention-dense-sizes.mjs';
import { TOUCH } from './theme.mjs';
import { itemText, itemWords } from './keep.mjs';

// The list of the Needs you sheet, one component for the phone's bottom sheet and the wide layout's side sheet ("The Needs you sheet" in
// docs/design/page-attention-needs.md): the browser requests that wait for an answer (the same cards as T-Attention), then a row for each task that needs the
// person, as T-Attention's Needs you section lists them: the title, a caption (the session or the source, the status, the time), the line of what is
// waited for (`homeDetail`) and the buttons of its kind (`rowButtons`: Handled for a question, Confirm and Send back for a review, Done for a due reminder,
// and Open session when the row's session is still there). The buttons are T-Attention's own (`actions.run`, attention-actions.jsx), so a tap does what it does
// on the page, with the same notices and Undo. A tap on the title opens the task in T-Attention (`onDetails`). Nothing needs the person: an empty state.
const REASON_COLOR = { waiting_user: 'warning.light', review: 'info.light' }; // the colours of the page's reason line (AttentionDialogs.jsx)
const DOT = { question: 'warning.main', review: 'info.main', reminder: 'error.main' };
const BUTTON_SX = { minWidth: 0, minHeight: 32, px: 1, py: 0.25, [TOUCH]: { minHeight: 44, minWidth: 44 } }; // the text button of the page's rows

// The session of a row, as T-Attention's rows find it (Attention.jsx `sessionFor`).
export function sessionFinder(state) {
  const attention = state.attention || {};
  const taskList = state.taskList || {};
  const hostOf = engine => {
    const owner = (Array.isArray(attention.engines) ? attention.engines : []).find(entry => entry.key === engine);
    return owner ? owner.host : engine === 'local' ? attention.host : null;
  };
  return entry => sessionOf(contextOf(entry), { sourceKey: engineOf(entry), groups: taskList.groups, tasks: taskList.tasks, localHost: hostOf(engineOf(entry)), localInstance: localInstanceOf(state.sources) });
}

function NeedsRow({ row, session, tag, busy, actions, onAction, onDetails, dense }) {
  const { item } = row;
  const detail = row.kind === 'reminder' ? { kind: 'reason', text: t('Due now') } : homeDetail(item, 'needs_you');
  const time = shortTime(item.updated_at);
  const lead = [keep(session && session.title ? session.title : item.source && item.source !== 'user' ? item.source : ''), t(STATUS_LABELS[item.status] || 'To do')].filter(Boolean).join(' · ');
  const caption = [lead, time].filter(Boolean).join(' · ');
  const detailText = detail ? (detail.kind === 'confirm' ? t(detail.text) : keep(detail.text)) : '';
  const buttons = (
    <>
      {rowButtons(row, { session: Boolean(session) }).map(name => (
        <Button
          key={name} className="h5-needs-action" data-action={name.toLowerCase().replace(/ /g, '-')} variant="text" size="small"
          color={name === 'Reject' ? 'inherit' : 'primary'} disabled={busy.has(row.key) && name !== 'Open session'} onClick={() => onAction(row, name)} sx={dense ? DENSE_BUTTON_SX : BUTTON_SX}
        >{t(NEEDS_LABELS[name] || name)}</Button>
      ))}
      {row.kind === 'reminder' && actions.later ? (
        <Button className="h5-needs-action" data-action="later" variant="text" size="small" onClick={event => actions.later(row, event)} sx={dense ? DENSE_BUTTON_SX : BUTTON_SX}>{t('Later')}</Button>
      ) : null}
    </>
  );
  // With a pointer two lines: the title with its caption, then what is waited for with the buttons at its right (under it when the row is too narrow).
  if (dense) {
    const tooltip = [itemWords(item, item.title, t), detailText, caption].filter(Boolean).join('\n');
    const cut = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
    return (
      <Box component="li" className="h5-needs-row" data-key={row.key} data-kind={row.kind} data-status={item.status} sx={{ listStyle: 'none', borderBottom: 1, borderColor: 'divider', py: 0.5, px: 2 }}>
        <ButtonBase className="h5-needs-open" title={tooltip} onClick={() => onDetails(row.key)} sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%', minHeight: 22, textAlign: 'left' }}>
          <Box component="span" aria-hidden="true" className="h5-needs-dot" sx={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', bgcolor: DOT[row.kind] }} />
          {tag ? <Box component="span" className="h5-needs-engine" sx={{ flex: '0 0 auto', display: 'inline-flex' }}><DeviceTag device={tag} /></Box> : null}
          <Typography className="h5-needs-title" translate="no" variant="body2" component="span" sx={{ ...cut, flex: '1 1 0', fontWeight: 500 }}>{itemText(item, item.title, t)}</Typography>
          <Typography className="h5-needs-caption" variant="caption" component="span" color="text.secondary" sx={{ flex: '0 1 auto', minWidth: 0, maxWidth: '45%', display: 'flex', whiteSpace: 'nowrap' }}>
            <Box component="span" sx={cut}>{lead}</Box>
            {time ? <Box component="span" sx={{ flex: '0 0 auto', whiteSpace: 'pre', fontVariantNumeric: 'tabular-nums' }}>{` · ${time}`}</Box> : null}
          </Typography>
        </ButtonBase>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, pl: 2 }}>
          {detail ? (
            <Typography
              className="h5-needs-detail" variant="caption" component="div" title={tooltip} onClick={() => onDetails(row.key)}
              sx={{ ...cut, flex: '1 1 120px', cursor: 'pointer', color: REASON_COLOR[item.status] || 'text.primary' }}
            >{detailText}</Typography>
          ) : null}
          <Box className="h5-needs-actions" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, ml: 'auto' }}>{buttons}</Box>
        </Box>
      </Box>
    );
  }
  return (
    <Box component="li" className="h5-needs-row" data-key={row.key} data-kind={row.kind} data-status={item.status} sx={{ listStyle: 'none', borderBottom: 1, borderColor: 'divider', pb: 0.5 }}>
      <ButtonBase className="h5-needs-open" onClick={() => onDetails(row.key)} sx={{ display: 'block', width: '100%', textAlign: 'left', px: 2, pt: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}>
          <Box component="span" aria-hidden="true" className="h5-needs-dot" sx={{ flex: '0 0 auto', mt: '9px', width: 8, height: 8, borderRadius: '50%', bgcolor: DOT[row.kind] }} />
          {tag ? <Box component="span" className="h5-needs-engine" sx={{ flex: '0 0 auto', display: 'inline-flex', mt: '3px' }}><DeviceTag device={tag} /></Box> : null}
          <Typography className="h5-needs-title" translate="no" variant="subtitle1" component="span" sx={{ flex: '1 1 auto', minWidth: 0, fontWeight: 500, lineHeight: 1.4, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{itemText(item, item.title, t)}</Typography>
        </Box>
        {detail ? (
          <Typography className="h5-needs-detail" variant="body2" component="div" sx={{ pl: 2, mt: 0.5, color: REASON_COLOR[item.status] || 'text.primary', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {detailText}
          </Typography>
        ) : null}
      </ButtonBase>
      {/* The meta line: the caption, and the buttons at its right end (under it when the row is too narrow). */}
      <Box className="h5-needs-metaline" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, pl: 4, pr: 1 }}>
        <Typography className="h5-needs-caption" variant="caption" component="div" color="text.secondary" onClick={() => onDetails(row.key)} sx={{ flex: '1 1 120px', minWidth: 0, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{caption}</Typography>
        <Box className="h5-needs-actions" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, ml: 'auto' }}>{buttons}</Box>
      </Box>
    </Box>
  );
}

// `rows`: `needsRows`; `requests`: the browser requests that wait; `tagOf(engineKey)`: the device tag of a row (null with one engine); `sessionFor`:
// `sessionFinder`; `actions`: `useRowActions` (plus `later(row, event)` for a due reminder); `onAction(row, name)`: the sheet's button (it opens the session
// itself and leaves the other names to `actions.run`); `onDetails(key)`: the title.
export function NeedsList({ rows, requests, tagOf, sessionFor, actions, onAction, onDetails, dense = false }) {
  if (!rows.length && !requests.length) {
    return (
      <Box id="h5-needs-empty" role="status" sx={{ px: 3, py: 6, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
        <Box aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.disabled', mb: 1 }}><Icon name="attentionDone" size={48} /></Box>
        <Typography variant="subtitle1" component="p">{t('Nothing needs you')}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 320 }}>{t('Questions and reviews from your sessions show up here.')}</Typography>
      </Box>
    );
  }
  return (
    <>
      {requests.length ? (
        <Stack className="h5-needs-requests" spacing={1} sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          {requests.map(request => <BrowserRequestCard key={requestKey(request)} request={request} busy={actions.answeringOf(request)} onAnswer={answer => actions.answerRequest(request, answer)} />)}
        </Stack>
      ) : null}
      {rows.length ? (
        <Box component="ul" id="h5-needs-list" aria-label={t('Needs you')} sx={{ m: 0, p: 0 }}>
          {rows.map(row => (
            <NeedsRow key={row.key} dense={dense} row={row} session={sessionFor(row.item)} tag={tagOf(engineOf(row.item))} busy={actions.busy} actions={actions} onAction={onAction} onDetails={onDetails} />
          ))}
        </Box>
      ) : null}
    </>
  );
}
