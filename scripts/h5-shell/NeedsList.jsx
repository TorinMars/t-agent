import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { BrowserRequestCard } from './AttentionBrowserRequests.jsx';
import { requestKey } from './attention-browser-requests.mjs';
import { contextOf, engineOf, localInstanceOf, readOnlyOf, sessionOf } from './attention-model.mjs';
import { canLater, pageAsk, retryOf } from './attention-ask-model.mjs';
import { AskCard } from './AskCard.jsx';
import { retryActions } from './attention-schedule.mjs';
import { SessionChip } from './AttentionSessionChip.jsx';
import { itemWords } from './keep.mjs';

// The list of the Needs you sheet, one component for the phone's bottom sheet and the wide layout's side sheet ("The Needs you sheet" in
// docs/design/page-attention-needs.md): the browser requests that wait for an answer (the same cards as T-Attention), then each task that needs the
// person as an ask (AskCard.jsx, "The page" in docs/design/attention-updates.md). A button does what it does in T-Attention (`onAction`); a tap on
// the ask opens the task in T-Attention (`onDetails`). Nothing needs the person: an empty state.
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

function NeedsRow({ row, session, tag, busy, sources, onAction, onDetails }) {
  const { item } = row;
  const ask = pageAsk(item, { session, later: canLater(item, sources) });
  if (!ask) return null;
  const source = !session && item.source && !['user', 'access-log', 'restart'].includes(item.source) ? item.source : null;
  return (
    <Box component="li" className="h5-needs-row" data-key={row.key} data-kind={row.kind} data-status={item.status} sx={{ listStyle: 'none', borderBottom: 1, borderColor: 'divider', px: 1.5, py: 0.75 }}>
      <AskCard
        item={item} ask={ask} tag={tag} busy={busy.has(row.key)} retry={readOnlyOf(item) ? null : retryOf(retryActions(item))} onAction={(id, event) => onAction(row, id, event)}
        openProps={{ className: 'h5-needs-open', title: [itemWords(item, item.title, t), ask.text, ask.detail].filter(Boolean).join('\n'), onClick: () => onDetails(row.key) }}
        chip={session ? <SessionChip session={session} dense /> : source ? <Box component="span" className="h5-needs-source" translate="no">{source}</Box> : null}
        actionClass="h5-needs-action" actionsClass="h5-needs-actions"
        classes={{ engine: 'h5-needs-engine', title: 'h5-needs-title', time: 'h5-needs-caption', text: 'h5-needs-detail', result: 'h5-needs-result' }}
      />
    </Box>
  );
}

// `rows`: `needsRows`; `requests`: the browser requests that wait; `tagOf(engineKey)`: the device tag of a row (null with one engine); `sessionFor`:
// `sessionFinder`; `actions`: `useRowActions`; `sources`: `state.sources`; `onAction(row, id, event)`: a button of an ask (its action id);
// `onDetails(key)`: the ask's text.
export function NeedsList({ rows, requests, tagOf, sessionFor, actions, sources, onAction, onDetails }) {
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
            <NeedsRow key={row.key} row={row} session={sessionFor(row.item)} tag={tagOf(engineOf(row.item))} busy={actions.busy} sources={sources} onAction={onAction} onDetails={onDetails} />
          ))}
        </Box>
      ) : null}
    </>
  );
}
