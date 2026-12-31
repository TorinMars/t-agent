import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemButton from '@mui/material/ListItemButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import NativeSelect from '@mui/material/NativeSelect';
import OutlinedInput from '@mui/material/OutlinedInput';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { Pill, api, deviceParts, deviceText, errorText, named, t, tfill, useShared, keep } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { VIEW_KEY } from './attention-feed.mjs';
import { emptyUpdates } from './attention-updates-model.mjs';
import { AttentionUpdates } from './AttentionUpdates.jsx';
import { needsTotal, requestKey } from './attention-browser-requests.mjs';
import { BrowserRequestCard } from './AttentionBrowserRequests.jsx';
import { readShared, writeShared } from './shared-store.mjs';
import { DeviceTag } from './TaskDrawer.jsx';
import { shortName } from './task-order.mjs';
import { Icon } from './Icons.jsx';
import { PANEL_CONTENT_WIDTH, TopLayer } from './TopLayer.jsx';
import { NavMenuButton } from './NavMenuButton.jsx';
import { AttentionGuide } from './AttentionGuide.jsx';
import { DRAG_SX, useListDrag } from './list-drag.jsx';
import { useListMotion } from './list-motion.mjs';
import mapTaskLink from '../../lib/map-task-link.js';
import {
  MAX_INDENT, PRIORITY_LABELS, STATUS_LABELS, buildTree, collapseId, contextOf, engineOf, groupItems, groupOf, hasTree, homeDetail, homeGroups,
  isShownSession, jumpBack, keyOf, moveLocal, overdue, parseKey, readCollapsed, readOnlyOf, safeLink, sessionOf, shortTime, statusOfGroup, statusesOfGroup,
  SCHEDULE_CAPABILITY, SNOOZE_CAPABILITY, engineHas, isDueReminder, localInstanceOf, localStamp, needsCount,
  timedSections, whenChoices, whenText,
} from './attention-model.mjs';
import { ASK_RUN, RejectDialog, useRowActions } from './attention-actions.jsx';
import { PickTimeDialog } from './AttentionLater.jsx';
import {
  retryActions, scriptTerminal, targetName, rowLine, itemFrequency, pauseOn, scheduleActions,
} from './attention-schedule.mjs';
import { DENSE, DENSE_BUTTON_SX } from './attention-dense-sizes.mjs';
import { DenseRow, STATUS_TONE, StillCheck } from './AttentionDense.jsx';
import { AttentionCalendar } from './AttentionCalendar.jsx';
import { AttentionFab } from './AttentionFab.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { AttentionSearch } from './AttentionSearch.jsx';
import { Capture, DeskPhone, DeskSubPage, DeskTabs, DeskView, useDesk } from './AttentionDesk.jsx';
import { rowHolding, stepKey } from './attention-desk-model.mjs';
import { wantLog } from './attention-runs.mjs';
import { DENSE_SIZES, TOUCH } from './theme.mjs';
import { REDUCED } from './motion.mjs';
import { SessionChip, sessionName } from './AttentionSessionChip.jsx';
import { AskCard } from './AskCard.jsx';
import { pageAsk, retryOf } from './attention-ask-model.mjs';
import { REASON_COLOR, SCHEDULE_DONE, SCHEDULE_FAILED, SCHEDULE_ROUTES, EditDialog, Words, hhmm, readsOf, scheduleCall, when } from './AttentionDialogs.jsx';
import { itemText, itemWords } from './keep.mjs';
import { AssigneeColumn, AssigneeFact, NotSent, assigneeKeys } from './AttentionAssignees.jsx';
import { STEWARD } from './attention-steward-model.mjs';
import { stewardVoiceOf } from './steward-voice.mjs';
import { stewardOf } from './attention-steward-feed.mjs';
import { isUnsent, assigneeIdOf } from './attention-assignees-model.mjs';

// T-Attention: the tasks agents and services report (through listener plugins, the `t-attention` CLI) and the user's own, in one list
// ("Attention" in row 2). One design on both layouts ("One design on both layouts" in docs/design/page-attention.md): the same header, the same Home
// view sections and rows, the same empty state and the same edit view; only the container differs (wide: a floating side sheet on the right with a close button;
// phone: a full-screen page with a back arrow, and the edit view full screen). The list and the live
// updates are in attention-feed.mjs (`state.attention`); this file only draws them and calls `ui.actions.attention*`. A tap on the circle marks a
// task done (from any status; on a done task it opens it again); a tap on the row opens the edit view (a dialog: title, notes, status, priority,
// due date, link and its label, history, delete). A task with a link has a link button at the right of its row (a real <a>: a web address opens in
// a new tab, a page path of this app in this one; it never opens the edit view); web addresses inside the read-only texts of the edit view (the
// reason, the context card, the history) are links too (`Linked`, `linkParts` of attention-model.mjs).
// Both layouts: the "Home view" of the t-attention skill (`homeGroups`, the grouping of `t-attention list --tree`, lib/attention-home.js): the sections Needs
// you (waiting_user, then review), Working and To do, each heading with a coloured dot (red, green, yellow) and its count (an empty section says "None"), whole trees
// (a tree is in the section of its most urgent open task, a sub-task always under its parent), each row with its own status pill, the section's
// detail line (Needs you: what you need to do; Working: custom status · notes; To do: nothing) and the time of its last change (MM-DD HH:MM). Then
// "Done: N" (grey dot): finished tasks are only counted; a tap unfolds them (the closed group of `groupItems`), so they can be opened again.
// A server with sub-tasks (`hasTree`): parents collapse, Review rows have Confirm / Reject and Needs you rows Handled, and a held row is dragged to
// reorder it among its siblings of the same status group (the server's order is per status) or dropped on another section's title to change its
// status (Needs you gives waiting_user, Done gives done; `POST /api/attention/:id/move`, useListDrag of list-drag.jsx). Every such change is drawn at
// once and put back when it fails.
// Several engines (`state.attention.engines`, attention-feed.mjs): one list, each group in engine blocks (by name), every row with the engine
// tag of the task list (`DeviceTag`) in front of its title; a row is named by its `key` (ids repeat between engines), every request goes to its engine,
// and a row is dragged only among the rows of its own engine. With one engine the panel looks as it always did (no tags, no "on <engine>").

const PRIORITY_COLOR = { high: 'error.light', medium: 'warning.light', low: 'text.secondary' };

const INDENT_PX = 16; // one level of sub-tasks
const FOCUS_WAIT_MS = 10000; // how long a task asked for from outside (`focus`) may take to be listed before nothing waits for it
const CIRCLE_X = 26; // the middle of the circle from the left edge of a row (its 44px button after 4px)
const ROW_SX = { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' };
const ACTION_SX = { minWidth: 0, px: 1, py: 0.25, minHeight: 32 };
// The dot of a section heading (theme colours) and the tone of a status pill.
const SECTION_DOT = { needs_you: 'error.main', working: 'success.main', todo: 'warning.main', scheduled: 'primary.main', recurring: 'info.main', closed: 'text.disabled' };
// The sections of tasks that wait for their time (Scheduled, Recurring): ordered by that time, so their rows are not dragged and their titles take no drop.
const TIMED = new Set(['scheduled', 'recurring']);
const PILL_SX = { height: 20, typography: 'caption', px: 1, flex: '0 0 auto' };
const DETAIL_COLOR = { reason: null, confirm: 'info.light', progress: 'text.secondary' };
function Dot({ section }) {
  return <Box component="span" className="h5-attention-dot" data-section={section} aria-hidden="true" sx={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', bgcolor: SECTION_DOT[section] || 'text.disabled' }} />;
}


// The link button of a row (a task with a safe link_url): a real <a>, so a middle click, a long press and "open in a new tab" work. A web address opens
// in a new tab; a page path of this app (`/…`) in this one. A tap on it never opens the edit view, and it never starts a drag (`ignore` of attentionDrag).
function RowLink({ item }) {
  const link = safeLink(item.link_url);
  if (!link) return null;
  const label = String(item.link_label || '').trim() || t('Open link');
  return (
    <IconButton
      className="h5-attention-row-link" component="a" href={link.url} {...named(label)} {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      onClick={event => event.stopPropagation()} sx={{ flex: '0 0 auto', mt: 0.25, color: 'primary.light', WebkitTouchCallout: 'default' }}
    ><Icon name="link" size={18} /></IconButton>
  );
}

// The mind map button of a row (a task linked to a topic, `meta.mindmap`; docs/design/mind-map-task-links.md): it opens the map at that topic. It
// follows the row link's rule, a button of its own that never opens the edit view or starts a drag; a row that already has both the link and Details has
// no room for it, and its edit view has the way.
function RowMap({ ui, target }) {
  return (
    <IconButton
      className="h5-attention-row-map" {...named(t('View in mind map'))} onClick={event => { event.stopPropagation(); void ui.actions.openMindmap(target); }}
      sx={{ flex: '0 0 auto', mt: 0.25, color: 'primary.light' }}
    ><Icon name="mindmap" size={18} /></IconButton>
  );
}

// The Details button at the end of a row from a session (a tap on that row opens the session): it opens the edit view, as a tap on any other row
// does. With a mouse it shows while the pointer is over the row or the keyboard focus is in it (its place is kept, so nothing moves); on a touch
// screen it is always there, 44px (the theme's MuiIconButton rule). Its own Tab stop.
function DetailsButton({ onClick }) {
  return (
    <IconButton className="h5-attention-details" {...named(t('Details'))} onClick={event => { event.stopPropagation(); onClick(); }} sx={{ flex: '0 0 auto', mt: 0.25, color: 'text.secondary' }}>
      <Icon name="infoCircle" size={20} />
    </IconButton>
  );
}
// The whole row is what a pointer acts on (its button opens the session, the Details button sits at its end), so the hover tint covers the row, laid
// over the mark of the shown row, instead of only the row's button.
const DETAILS_SX = theme => ({
  '& .h5-attention-details': { opacity: 0, transition: 'opacity 120ms ease-out', [REDUCED]: { transition: 'none' } },
  '&:hover .h5-attention-details, &:focus-within .h5-attention-details': { opacity: 1 },
  [`${TOUCH} .h5-attention-details`]: { opacity: 1 },
  '@media (hover: hover)': {
    '&:hover': { backgroundImage: `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})` },
    '& .h5-attention-open:hover': { bgcolor: 'transparent' },
  },
});
// The row of the session the page shows (wide layout): MD2's selected look, the primary colour at 8% and a 3px indicator at the left edge.
const SHOWN_SX = theme => ({ bgcolor: alpha(theme.palette.primary.main, 0.08), boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` });

// The schedule line of a row ("Scheduled and recurring tasks" in docs/design/page-attention.md): the icon (clock-circle once, sync recurring, send for
// a prompt), the rule, the next time, when it was last done and the session a prompt goes to, joined with " · ".
function ScheduleLine({ line }) {
  return (
    <Box className="h5-attention-schedule" data-kind={line.kind} data-icon={line.icon} sx={{ mt: 0.25, display: 'flex', alignItems: 'flex-start', gap: 0.5, typography: 'body2', color: 'text.secondary' }}>
      <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', mt: '3px', color: 'primary.light' }}><Icon name={line.icon} size={14} /></Box>
      <Box component="span" className="h5-attention-schedule-text" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        {line.parts.map((part, index) => <Fragment key={index}>{index ? ' · ' : ''}<Words tokens={part} /></Fragment>)}
      </Box>
    </Box>
  );
}

// One row. `node` (the tree, buildTree) gives its indent and, for a sub-task of a task in another group, that parent (`node.parent`, the "↳" hint);
// `fold` is the collapse button of a parent; `act` runs a row button (Confirm, Reject, Handled); `hold` are the drag props (useListDrag) or null.
// `section`: the key of the Home view section it is drawn in ('closed' in the unfolded Done list); the row has its status pill, the section's detail
// line and its time. An MD2 list item: the circle, the title in body1, the detail and result lines in body2, the meta line in caption, the row buttons.
// `session` (`sessionOf`): the row came from a T-Agent session that is still there; it has the session chip, a tap opens that session (`onJump`) and
// the Details button opens the edit view. `shown`: that session is the one the page shows (wide layout), and the row is marked.
// `ownerName`: the device of a read copy (docs/design/attention-copies.md), for the lines of a change queued for it ("Will be sent to K01") or dropped
// there; `dismiss` reads the note of a dropped one. `line`: the schedule line of a task with a schedule (`scheduleLine`). In Scheduled and Recurring
// the status pill is left out (every task there is To do until its time). `later`: the row's reminder is due and can be moved to later ("Later and
// Undo" in docs/design/page-attention.md): the row has a "Due now" label and a Later button at its right, which opens the menu of times.
// A read-only row (`readOnlyOf`) has no row button and its circle only shows the state.
function Row({ item, node, ui, onOpen, fields, fold, act, onAsk, busy, hold, tag, section, session, shown, onJump, ownerName, dismiss, line, later, dense }) {
  const done = item.status === 'done';
  const detail = homeDetail(item, section);
  const second = fields && (['review', 'done'].includes(item.status) || (item.status === 'cancelled' && item.source === 'access-log')) && item.result ? { kind: 'result', text: String(item.result) } : null;
  const updated = shortTime(item.updated_at);
  const late = overdue(item);
  const mark = done ? 'Mark as not done' : 'Mark as done';
  const toggle = () => act(item, mark); // drawn at once, one request at a time (the panel's `act`)
  const indent = node ? node.indent : 0;
  // A scheduled task that waits for the person: a prompt whose session was busy has "Send now", a failed script "Open terminal" and "Run again".
  const baseActions = item.status === 'review' ? ['Confirm', 'Reject'] : item.status === 'waiting_user' ? [...retryActions(item), 'Handled'] : [];
  // Stop waiting while a prompt waits for its session; Pause or Resume on the rows of Scheduled and Recurring, where a schedule has its next time.
  const readOnly = readOnlyOf(item);
  const actions = readOnly ? [] : [...baseActions, ...scheduleActions(item, { canPause: TIMED.has(section) && pauseOn(ui.get().sources, engineOf(item)) !== false })];
  const pending = Array.isArray(item.pending) && item.pending.length > 0;
  const dropped = Array.isArray(item.dropped) && item.dropped.length > 0;
  const linked = Boolean(safeLink(item.link_url));
  const mapTarget = linked && session ? null : mapTaskLink.cleanMapRef(item.meta && item.meta.mindmap);
  const waiting = item.wait_until ? t('Waiting for the session to be idle (up to {1})').replace('{1}', hhmm(item.wait_until)) : null;
  const openProps = {
    className: 'h5-attention-open', 'data-session': session ? 'true' : undefined, 'aria-current': shown ? 'true' : undefined,
    'aria-label': session ? `${itemWords(item, item.title, t)}, ${t(`open session ${sessionName(session)}`)}` : undefined,
    onClick: () => (session ? onJump(item, session) : onOpen(keyOf(item))),
  };
  const rowProps = {
    className: 'h5-attention-row', 'data-id': item.id, 'data-key': keyOf(item), 'data-engine': engineOf(item), 'data-status': item.status, 'data-depth': node ? node.depth : 0, ...(hold || {}),
    'data-shown': shown ? 'true' : undefined,
  };
  const actionSx = dense ? DENSE_BUTTON_SX : ACTION_SX;
  const assignee = assigneeIdOf(item);
  const unsent = !readOnly && isUnsent(item);
  const notSent = unsent ? <NotSent ui={ui} item={{ ...item, context: contextOf(item) }} itemKeyName={keyOf(item)} sx={actionSx} /> : null;
  const buttons = (actions.length && act) || (dropped && dismiss) || notSent ? (
    <>
      {notSent}
      {act ? actions.map(name => (
        <Button
          key={name} className="h5-attention-action" data-action={name.toLowerCase().replace(/ /g, '-')} size="small" variant="text" disabled={busy}
          color={name === 'Reject' ? 'inherit' : 'primary'} onClick={() => act(item, name)} sx={actionSx}
        >{t(name)}</Button>
      )) : null}
      {dropped && dismiss ? <Button className="h5-attention-action" data-action="dismiss" size="small" variant="text" color="inherit" onClick={() => dismiss(item)} sx={actionSx}>{t('Dismiss')}</Button> : null}
    </>
  ) : null;
  const laterButton = later ? (
    <Button
      className="h5-attention-later-button" size="small" variant="text" disabled={busy} onClick={later}
      sx={dense ? DENSE_BUTTON_SX : { flex: '0 0 auto', alignSelf: 'center', minWidth: 0, px: 1, minHeight: 32, [TOUCH]: { minHeight: 44, minWidth: 44 } }}
    >{t('Later')}</Button>
  ) : null;
  const icons = (
    <>
      {linked ? <RowLink item={item} /> : null}
      {mapTarget ? <RowMap ui={ui} target={mapTarget} /> : null}
      {session ? <DetailsButton onClick={() => onOpen(keyOf(item))} /> : null}
      {fold}
    </>
  );
  // In "Needs you" a row that waits for the person is an ask (AskCard.jsx, "The page" in docs/design/attention-updates.md).
  const ask = section === 'needs_you' ? pageAsk(item, { session, later: Boolean(later) }) : null;
  if (ask) {
    // What the row's own buttons had beside the ask's: a scheduled task's retry, pause and stop, and the note of a dropped change.
    const retry = act ? retryOf(actions) : null;
    const extra = actions.filter(name => !['Confirm', 'Reject', 'Handled', retry].includes(name));
    const note = (className, color, text, props) => <Box component="span" className={className} {...props} sx={{ display: 'block', mt: 0.25, typography: 'caption', color, overflowWrap: 'anywhere' }}>{text}</Box>;
    const source = !session && item.source && !['user', 'access-log', 'restart'].includes(item.source) ? item.source : null;
    const priority = item.priority && item.priority !== 'none' ? item.priority : null;
    return (
      <Box
        {...rowProps}
        sx={theme => ({ display: 'flex', alignItems: 'flex-start', borderBottom: 1, borderColor: 'divider', py: 0.25, pl: `${indent * INDENT_PX}px`, ...(hold ? ROW_SX : {}), ...(session ? DETAILS_SX(theme) : {}), ...(shown ? SHOWN_SX(theme) : {}) })}
      >
        {readOnly ? <StillCheck done={false} size={dense ? 18 : 22} sx={{ mt: dense ? '3px' : 0.25, ml: 0.5, ...(dense ? { width: DENSE.button, height: DENSE.button, p: 0 } : null) }} /> : (
          <IconButton className="h5-attention-check" {...named(t(mark))} aria-pressed={done} onClick={toggle} sx={{ flex: '0 0 auto', mt: dense ? '3px' : 0.25, ml: 0.5, color: 'text.secondary', ...(dense ? { width: DENSE.button, height: DENSE.button, p: 0 } : null) }}>
            <Icon name="attentionOpen" size={dense ? 18 : 22} />
          </IconButton>
        )}
        <Box sx={{ flex: '1 1 auto', minWidth: 0, pb: 0.5, pr: fold || linked || session || mapTarget ? 0 : 1.5 }}>
          <AskCard
            item={item} ask={ask} tag={tag} busy={busy} retry={retry} openProps={{ ...openProps, title: [itemWords(item, item.title, t), ask.text, ask.detail].filter(Boolean).join('\n') }} onAction={(id, event) => onAsk(item, id, { session, later, event })}
            notes={(
              <>
                {node && node.parent ? <Box component="span" className="h5-attention-parent-hint" translate="no" sx={{ minWidth: 0, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{'↳ '}{itemText(node.parent, node.parent.title, t)}</Box> : null}
                <FrequencyMark item={item} />
                {priority ? <Box component="span" className="h5-attention-priority" sx={{ color: PRIORITY_COLOR[priority] }}>{t(PRIORITY_LABELS[priority])}</Box> : null}
                {item.due_date ? <Box component="span" className="h5-attention-due" data-late={late || undefined} sx={{ color: late ? 'error.light' : 'text.secondary' }}>{`${t('Due')} ${item.due_date}`}</Box> : null}
                {source ? <Box component="span" className="h5-attention-source" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{source}</Box> : null}
                {assignee ? <AssigneeFact ui={ui} id={assignee} itemKeyName={keyOf(item)} /> : null}
              </>
            )}
            chip={session ? <SessionChip session={session} shown={shown} dense /> : null}
            lines={(
              <>
                {line ? <ScheduleLine line={line} /> : null}
                {item.wait_until ? note('h5-attention-waiting', 'info.light', waiting, { role: 'status' }) : null}
                {pending ? note('h5-attention-pending', 'info.light', t(`Will be sent to ${keep(ownerName)}`)) : null}
                {dropped ? note('h5-attention-dropped', 'warning.light', t(`Not sent: it was changed on ${keep(ownerName)} first`)) : null}
              </>
            )}
            extra={(
              <>
                {notSent}
                {act ? extra.map(name => <Button key={name} className="h5-attention-action" data-action={name.toLowerCase().replace(/ /g, '-')} size="small" variant="text" disabled={busy} onClick={() => act(item, name)} sx={actionSx}>{t(name)}</Button>) : null}
                {dropped && dismiss ? <Button className="h5-attention-action" data-action="dismiss" size="small" variant="text" color="inherit" onClick={() => dismiss(item)} sx={actionSx}>{t('Dismiss')}</Button> : null}
              </>
            )}
            actionClass="h5-attention-action" actionsClass="h5-attention-actions"
            classes={{ engine: 'h5-attention-engine', title: 'h5-attention-title', time: 'h5-attention-updated', text: 'h5-attention-reason', result: 'h5-attention-result' }}
          />
        </Box>
        {icons}
      </Box>
    );
  }
  if (dense) {
    const priority = item.priority && item.priority !== 'none' ? t(PRIORITY_LABELS[item.priority]) : null;
    return (
      <DenseRow
        rowProps={{ ...rowProps, sx: theme => ({ display: 'flex', alignItems: 'flex-start', minHeight: DENSE.row, boxSizing: 'border-box', borderBottom: 1, borderColor: 'divider', pl: `${indent * INDENT_PX}px`, ...(hold ? ROW_SX : {}), ...(session ? DETAILS_SX(theme) : { '@media (hover: hover)': { '&:hover': { backgroundImage: `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})` } } }), ...(shown ? SHOWN_SX(theme) : {}) }) }}
        openProps={openProps} check={{ label: mark, done, onClick: readOnly ? null : toggle }} tag={tag} status={TIMED.has(section) ? null : item.status}
        struck={done || item.status === 'cancelled'} title={{ done }}
        head={{
          hint: node && node.parent ? `↳ ${itemWords(node.parent, node.parent.title, t)}` : null, dueNow: isDueReminder(item), frequency: <FrequencyMark item={item} />,
          session: session ? <SessionChip session={session} shown={shown} dense /> : null, sessionName: session ? sessionName(session) : null,
          source: item.source && item.source !== 'user' ? item.source : null, priority, priorityColor: PRIORITY_COLOR[item.priority],
          due: item.due_date ? `${t('Due')} ${item.due_date}` : null, late, assignee: assignee ? <AssigneeFact ui={ui} id={assignee} itemKeyName={keyOf(item)} /> : null,
        }}
        second={{
          item, detail, detailColor: detail ? DETAIL_COLOR[detail.kind] || REASON_COLOR[item.status] : null, result: second ? second.text : null, line, waiting,
          pending: pending ? t(`Will be sent to ${keep(ownerName)}`) : null, dropped: dropped ? t(`Not sent: it was changed on ${keep(ownerName)} first`) : null,
        }}
        actions={buttons || laterButton ? <Box className="h5-attention-actions" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, ml: 'auto' }}>{buttons}{laterButton}</Box> : null}
        buttons={icons}
      />
    );
  }
  return (
    <Box
      {...rowProps}
      sx={theme => ({ display: 'flex', alignItems: 'flex-start', borderBottom: 1, borderColor: 'divider', pl: `${indent * INDENT_PX}px`, ...(hold ? ROW_SX : {}), ...(session ? DETAILS_SX(theme) : {}), ...(shown ? SHOWN_SX(theme) : {}) })}
    >
      {readOnly ? <StillCheck done={done} size={22} sx={{ mt: 0.25, ml: 0.5 }} /> : (
        <IconButton className="h5-attention-check" {...named(t(mark))} aria-pressed={done} onClick={toggle} sx={{ flex: '0 0 auto', mt: 0.25, ml: 0.5, color: done ? 'success.light' : 'text.secondary' }}>
          <Icon name={done ? 'attentionDone' : 'attentionOpen'} size={22} />
        </IconButton>
      )}
      <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <ListItemButton
          {...openProps} sx={{ flex: '0 0 auto', minWidth: 0, display: 'block', py: 1, pl: 0.5, pr: fold || linked || session || mapTarget ? 0.5 : 2 }}
        >
          {node && node.parent ? (
            <Box className="h5-attention-parent-hint" translate="no" sx={{ typography: 'caption', color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {'↳ '}{itemText(node.parent, node.parent.title, t)}
            </Box>
          ) : null}
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
            {tag ? <Box component="span" className="h5-attention-engine" sx={{ flex: '0 0 auto', display: 'inline-flex', mt: '0.5px' }}><DeviceTag device={tag} /></Box> : null}
            <Box className="h5-attention-title" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body1', lineHeight: 1.4, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: done || item.status === 'cancelled' ? 'text.secondary' : 'text.primary', textDecoration: done ? 'line-through' : 'none' }}>{itemText(item, item.title, t)}</Box>
          </Box>
          {detail ? (
            <Box className={detail.kind === 'progress' ? 'h5-attention-progress' : 'h5-attention-reason'} data-kind={detail.kind} translate={detail.kind === 'confirm' ? undefined : 'no'} sx={{ mt: 0.25, typography: 'body2', color: DETAIL_COLOR[detail.kind] || REASON_COLOR[item.status], overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {detail.kind === 'confirm' ? t(detail.text) : detail.text}
            </Box>
          ) : null}
          {line ? <ScheduleLine line={line} /> : null}
          {/* A prompt that waits for its session to be idle: the engine's deadline in this device's time (`wait_until`). */}
          {item.wait_until ? <Box className="h5-attention-waiting" role="status" sx={{ mt: 0.25, typography: 'body2', color: 'info.light', overflowWrap: 'anywhere' }}>{waiting}</Box> : null}
          {second ? <Box className="h5-attention-result" translate="no" sx={{ mt: 0.25, typography: 'body2', color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.source === 'access-log' ? t(second.text) : itemText(item, second.text, t)}</Box> : null}
          {/* A change made here while the item's device was offline: shown at once, sent when it is back (or not sent, when it was changed there first). */}
          {pending ? <Box className="h5-attention-pending" sx={{ mt: 0.25, typography: 'caption', color: 'info.light', overflowWrap: 'anywhere' }}>{t(`Will be sent to ${keep(ownerName)}`)}</Box> : null}
          {dropped ? <Box className="h5-attention-dropped" sx={{ mt: 0.25, typography: 'caption', color: 'warning.light', overflowWrap: 'anywhere' }}>{t(`Not sent: it was changed on ${keep(ownerName)} first`)}</Box> : null}
          {/* The meta line: the status pill, the time of the last change, the source, the priority and the due date. */}
          <Box className="h5-attention-meta" sx={{ mt: 0.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.5, typography: 'caption', color: 'text.secondary' }}>
              {TIMED.has(section) ? null : <Pill className="h5-attention-status" data-status={item.status} label={t(STATUS_LABELS[item.status] || 'To do')} tone={STATUS_TONE[item.status] || 'default'} sx={PILL_SX} />}
              {isDueReminder(item) ? <Pill className="h5-attention-due-now" label={t('Due now')} tone="warning" sx={PILL_SX} /> : null}
              <FrequencyMark item={item} />
              {session ? <SessionChip session={session} shown={shown} /> : null}
              {assignee ? <AssigneeFact ui={ui} id={assignee} itemKeyName={keyOf(item)} /> : null}
              {updated ? <Box component="span" className="h5-attention-updated" title={when(item.updated_at)} sx={{ fontVariantNumeric: 'tabular-nums' }}>{updated}</Box> : null}
              {item.source && item.source !== 'user' ? <Pill className="h5-attention-source" label={item.source} translate="no" sx={{ height: 20, typography: 'caption', px: 1 }} /> : null}
              {item.priority && item.priority !== 'none' ? <Box component="span" className="h5-attention-priority" sx={{ color: PRIORITY_COLOR[item.priority] }}>{t(PRIORITY_LABELS[item.priority])}</Box> : null}
              {item.due_date ? <Box component="span" className="h5-attention-due" data-late={late || undefined} sx={{ color: late ? 'error.light' : 'text.secondary' }}>{`${t('Due')} ${item.due_date}`}</Box> : null}
          </Box>
        </ListItemButton>
        {buttons ? <Box className="h5-attention-actions" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, pb: 1, mt: -0.5 }}>{buttons}</Box> : null}
      </Box>
      {laterButton}
      {icons}
    </Box>
  );
}

// The collapse button of a task with sub-tasks (remembered per task, `h5-attention-collapsed`).
function Fold({ id, open, count, onToggle }) {
  const label = t(open ? 'Collapse sub-tasks' : 'Expand sub-tasks');
  return (
    <IconButton className="h5-attention-fold" data-id={id} {...named(label)} aria-expanded={open} onClick={() => onToggle(id)} sx={{ flex: '0 0 auto', mt: 0.25, mr: 0.5, color: 'text.secondary', gap: 0.25, typography: 'caption' }}>
      {open ? null : <Box component="span" className="h5-attention-fold-count" aria-hidden="true">{count}</Box>}
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms', [REDUCED]: { transition: 'none' } }}><Icon name="treeChevron" size={14} /></Box>
    </IconButton>
  );
}

// A task and, under it, its sub-tasks of the same group (the whole block moves with it). The sub-tasks' level has a thin guide line under the circle of
// their parent; past MAX_INDENT the rows are drawn at that indent without more lines.
function Node({ node, group, ctx }) {
  const { item, children } = node;
  const engine = engineOf(item);
  const open = !ctx.collapsed.has(collapseId(item));
  const count = children.length;
  const fold = count ? <Fold id={collapseId(item)} open={open} count={count} onToggle={ctx.toggleCollapsed} /> : null;
  const movable = ctx.hold && ctx.movable(engine) && !TIMED.has(group);
  const session = ctx.sessionOf(item);
  return (
    <Box className="h5-attention-node" data-id={item.id} data-key={keyOf(item)} data-engine={engine} data-group={group} data-status={item.status} data-sgroup={groupOf(item)} data-movable={movable ? 'true' : undefined} role="listitem" sx={{ position: 'relative' }}>
      <Row
        item={item} node={node} ui={ctx.ui} onOpen={ctx.onOpen} fields={ctx.fields(engine)} fold={fold} act={ctx.act} onAsk={ctx.ask} busy={ctx.busy.has(keyOf(item))} hold={movable ? ctx.hold() : null}
        tag={ctx.tagOf(engine)} section={group} session={session} shown={Boolean(session) && ctx.shownOf(item)} onJump={ctx.jump}
        ownerName={ctx.nameOf(engine)} dismiss={ctx.dismiss} line={ctx.lineOf(item)} later={ctx.laterOf(item)} dense={ctx.dense}
      />
      {count && open ? (
        <Box
          className="h5-attention-level" data-level={`${group}:${collapseId(item)}`} role="list" aria-label={itemWords(item, item.title, t)}
          sx={{ position: 'relative', ...(node.depth < MAX_INDENT ? { '&::before': { content: '""', position: 'absolute', left: `${(ctx.dense ? DENSE.indent : CIRCLE_X) + node.indent * INDENT_PX}px`, top: 0, bottom: 0, borderLeft: 1, borderColor: 'divider', pointerEvents: 'none' } } : {}) }}
        >
          {children.map(child => <Node key={keyOf(child.item)} node={child} group={group} ctx={ctx} />)}
        </Box>
      ) : null}
    </Box>
  );
}

// The engine a new task goes to when more than one is listed (`h5-attention-add-on`, an engine key): the one chosen last, else the first in the one
// order of devices (never "the engine of this page", so every engine's page starts alike; docs/design/entry-symmetry.md). The person's choice on
// every device and engine (the shared page state keeps it by instance id, shared-store.mjs); this machine is kept by its key too.
export const ADD_ON_KEY = 'h5-attention-add-on';

// Keys on a computer ("Keys on a computer" in docs/design/page-attention.md): while the panel is open and no field has the focus, N new task (the quick add
// field on the List; New event on the Calendar), / search, and on the Calendar T today and 1 to 4 the views. Escape stays as it is (the sheet closes it).
// `attentionKey` is THE place that reads them, so each part only gives its own handlers: `{ add, search, calendar: { n, t, 1, 2, 3, 4 } }` (a missing
// one is not handled). Returns true when a key was handled (it is then also prevented). A key with Ctrl, Meta or Alt, one typed in a field (an input, a
// text area, a select, an editable element) and one a menu or dialog already took are left alone.
// The Calendar's own handlers are put in `attentionKeyHandlers.calendar` by the Calendar (AttentionCalendar.jsx), which owns its views and New event.
export const attentionKeyHandlers = { calendar: {} };
const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
export function attentionKey(event, { view = 'list', handlers = {} } = {}) {
  if (!event || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typeof event.key !== 'string') return false;
  const target = event.target;
  if (target && typeof target.closest === 'function' && target.closest(EDITABLE)) return false;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const calendar = handlers.calendar || {};
  // 1 to 9 open an assignee's box (AttentionAssignees.jsx); the Calendar has 1 to 4 for its views, so not there.
  // 0 is the steward's (AttentionSteward.jsx), where the digits open assignees.
  if (view !== 'calendar' && key === '0' && handlers.steward) {
    handlers.steward();
    event.preventDefault();
    return true;
  }
  if (view !== 'calendar' && /^[1-9]$/.test(key) && handlers.assignee) {
    if (!handlers.assignee(Number(key))) return false;
    event.preventDefault();
    return true;
  }
  const desk = view === 'desk' ? handlers.desk || {} : {};
  const table = view === 'updates' ? { '/': handlers.search } : view === 'calendar' ? { '/': handlers.search, n: calendar.n, t: calendar.t, 1: calendar[1], 2: calendar[2], 3: calendar[3], 4: calendar[4] } : { '/': handlers.search, n: handlers.add, j: desk.j, k: desk.k, e: desk.e, r: desk.r, s: desk.s };
  const run = table[key];
  if (typeof run !== 'function') return false;
  event.preventDefault();
  run();
  return true;
}

// The keys of the desk ("The desk on the page" in docs/design/attention-desk.md): J and K walk the rows, E is the block's contained button, R the speak
// box, S Later where the block has it.
function deskKeys(desk, speakRef) {
  const pane = () => document.getElementById('h5-desk-pane');
  const press = selector => { const node = pane() && pane().querySelector(selector); if (node && !node.disabled) node.click(); };
  const walk = step => { const next = stepKey(desk.keys.current, desk.selected, step); if (next != null) desk.setSelected(next); };
  return { j: () => walk(1), k: () => walk(-1), e: () => press('.h5-desk-block .h5-desk-main'), r: () => { if (speakRef.current) speakRef.current.focus(); }, s: () => press('.h5-desk-later') };
}

// The zone the time of "When" is meant in: this device's clock (the schedule names it, so the owner engine, which may be in another zone, keeps the wall
// time the person chose).
const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };

// The "When" chip under the quick add field ("Quick add with a time" in docs/design/page-attention.md): None, Today 18:00 (not once it is past),
// Tomorrow 09:00 and Pick… (the date and time dialog). The chosen time is sent with the task as a once schedule, so it waits in Scheduled until then.
// Only on an engine with `attention:schedule`; without it the chip is not shown. After an add the field keeps the focus and the chip is None again.
function WhenChip({ at, label, onChange, disabled }) {
  const [anchor, setAnchor] = useState(null);
  const [picking, setPicking] = useState(false);
  const choices = useMemo(() => (anchor ? whenChoices(new Date()) : []), [anchor]);
  const close = () => setAnchor(null);
  return (
    <>
      <Chip
        id="h5-attention-when" className="h5-attention-when" data-when={at ? 'set' : 'none'} variant="outlined" size="small" disabled={disabled} clickable
        label={t(`When: ${at ? label : t('None')}`)} onClick={event => setAnchor(event.currentTarget)} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
        sx={{ alignSelf: 'flex-start', minHeight: 32, [TOUCH]: { minHeight: 44 } }}
      />
      <Menu id="h5-attention-when-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={close}>
        <MenuItem className="h5-attention-when-choice" data-choice="none" selected={!at} onClick={() => { close(); onChange(null); }}>{t('None')}</MenuItem>
        {choices.map(choice => <MenuItem key={choice.id} className="h5-attention-when-choice" data-choice={choice.id} onClick={() => { close(); onChange({ at: choice.at, label: t(choice.label) }); }}>{t(choice.label)}</MenuItem>)}
        <MenuItem className="h5-attention-when-choice" data-choice="pick" onClick={() => { close(); setPicking(true); }}>{t('Pick\u2026')}</MenuItem>
      </Menu>
      <Held value={picking}>
        {(shown, held) => <PickTimeDialog title="When" confirm="Set" initial={at || new Date(Date.now() + 3600000)} onCancel={() => setPicking(false)} onPick={date => { setPicking(false); onChange({ at: date, label: whenText(date, new Date(), t) }); }} held={held} id="h5-attention-when-pick" />}
      </Held>
    </>
  );
}

// `sheet`: the add sheet of a phone ("Adding on a phone" in docs/design/page-attention.md) draws it as a form in a bottom sheet instead of a row at the
// top of the list; `draft` ({ title, setTitle, when, setWhen }) keeps what was typed while that sheet is closed, and `onAdded` closes it after an add.
function QuickAdd({ ui, engines, sources, line = false, sheet = false, draft = null, onAdded = null }) {
  const [ownTitle, setOwnTitle] = useState('');
  const [ownWhen, setOwnWhen] = useState(null); // { at: Date, label } or null (None)
  const title = draft ? draft.title : ownTitle;
  const setTitle = draft ? draft.setTitle : setOwnTitle;
  const when = draft ? draft.when : ownWhen;
  const setWhen = draft ? draft.setWhen : setOwnWhen;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // one request at a time, also for two submits before a drawing
  const inputRef = useRef(null);
  const on = useShared(ADD_ON_KEY);
  // A choice that left the list (unlinked, hidden, offline) falls back to the first engine that is left.
  const picked = engines.find(engine => engine.key === on) || engines[0];
  const engine = picked ? picked.key : 'local';
  const choose = key => writeShared(ADD_ON_KEY, key);
  const timed = engineHas(sources, engine, SCHEDULE_CAPABILITY) === true; // an engine that does not list schedules would ignore the time
  const submit = async event => {
    event.preventDefault();
    const text = title.trim();
    if (!text || sending.current) return;
    sending.current = true;
    setBusy(true);
    let added = false;
    try {
      const zone = deviceZone();
      const schedule = timed && when ? { kind: 'once', at: localStamp(when.at), ...(zone ? { tz: zone } : {}) } : null;
      const item = await ui.actions.attentionCreate({ title: text, ...(schedule ? { schedule } : {}) }, engine);
      setTitle(current => (current.trim() === text ? '' : current)); // text typed meanwhile stays
      setWhen(null);
      added = true;
      // "Added: <title>" with Edit, which opens the edit view of the new task (the panel waits for a task that is not listed yet).
      if (item && item.id != null) ui.notify(t(`Added: ${text}`), 'info', { action: { label: 'Edit', run: () => ui.actions.openAttention({ item: keyOf(item), edit: true }) } });
    } catch (error) { ui.notify(`${t('Could not add the task')}: ${errorText(error)}`, 'error'); } // the typed text stays
    finally {
      sending.current = false;
      setBusy(false);
      if (added && onAdded) onAdded(); // the add sheet closes; the capsule says what was added
      else if (inputRef.current) inputRef.current.focus(); // the input stays enabled: the keyboard of a phone stays open
    }
  };
  // With a pointer on the wide layout the field, its button and "When" are one line of the dense field's height ("Dense rows with a pointer").
  const chip = timed ? <WhenChip at={when && when.at} label={when ? when.label : ''} onChange={setWhen} disabled={busy} /> : null;
  return (
    <Box id="h5-attention-add-box" data-line={line ? 'true' : undefined} sx={sheet ? { flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 1, px: 2, pt: 0.5, pb: 2 } : { flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 0.5, pl: 2, pr: 1, py: line ? 0.5 : 1, borderBottom: 1, borderColor: 'divider' }}>
      {sheet ? <Typography id="h5-attention-add-title" variant="h6" component="h2">{t('Add a task')}</Typography> : null}
      <Box component="form" id="h5-attention-add-form" onSubmit={event => void submit(event)} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <OutlinedInput
          id="h5-attention-add-input" size="small" fullWidth value={title} onChange={event => setTitle(event.target.value)} placeholder={t('Add a task')} inputRef={inputRef} autoFocus={sheet}
          inputProps={{ 'aria-label': t('Add a task'), maxLength: 300, enterKeyHint: 'done' }} sx={{ flex: '1 1 auto', minWidth: 0, ...(line ? { height: DENSE_SIZES.field } : {}) }}
        />
        {engines.length > 1 ? (
          <NativeSelect
            value={engine} onChange={event => choose(event.target.value)} disabled={busy} disableUnderline
            inputProps={{ id: 'h5-attention-add-on', 'aria-label': t('Add on'), title: deviceText(picked) }}
            sx={{ flex: '0 0 auto', maxWidth: 120, typography: 'body2', color: 'text.secondary', '& select': { py: 0, minHeight: line ? DENSE_SIZES.field : 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center', textOverflow: 'ellipsis' } }}
          >
            {engines.map(entry => <option key={entry.key} value={entry.key}>{`${t('on')} ${entry.local && !entry.name ? deviceParts(entry).name : keep(shortName(deviceParts(entry).name, 12))}`}</option>)}
          </NativeSelect>
        ) : null}
        {sheet ? null : <IconButton id="h5-attention-add" type="submit" {...named(t('Add task'))} disabled={busy || !title.trim()} sx={line ? { width: DENSE_SIZES.field, height: DENSE_SIZES.field, p: 0 } : null}><Icon name="add" size={22} /></IconButton>}
        {line ? chip : null}
      </Box>
      {/* The sheet's row of its own: When on the left, Add at the right (a contained button: the form creates a task). */}
      {sheet ? (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          {chip || <span />}
          <Button id="h5-attention-add" type="submit" form="h5-attention-add-form" variant="contained" disabled={busy || !title.trim()} sx={{ minHeight: 44 }}>{t('Add task')}</Button>
        </Box>
      ) : line ? null : chip}
    </Box>
  );
}

// The words of a frequent prompt's warning (the engine's sentence, with its number, translated as a whole) and its small mark on a row.
function FrequencyMark({ item }) {
  const warning = itemFrequency(item);
  if (!warning) return null;
  const text = t(warning.message);
  return (
    <Tooltip title={text}>
      <Box component="span" className="h5-attention-frequent" role="img" tabIndex={0} aria-label={text} title={text} sx={{ display: 'inline-flex', alignItems: 'center', color: 'warning.light' }}>
        <Icon name="warning" size={16} />
      </Box>
    </Tooltip>
  );
}

// The ids of the parents whose sub-tasks are hidden (JSON list); default: shown. The same on every device and engine (the shared page state keeps
// them by instance id, shared-store.mjs).
const COLLAPSED_KEY = 'h5-attention-collapsed';

// The drag of a T-Attention row (useListDrag, list-drag.jsx): a row is held (a finger 400 ms; a mouse held, or moved 4px) and moves among the rows drawn
// at its own level of its group (its siblings) of its own engine and status group (the server keeps one order per status; on the phone a level can
// hold several statuses), its sub-tasks with it; the title of a group or section whose statuses do not include the row's is a drop target. `move` is
// the panel's move. The rows of another engine are no place for it: dragged over them, its slot stays at the nearest edge of its own engine's block.
function attentionDrag(moveRef) {
  return {
    rows: list => [...list.querySelectorAll('.h5-attention-node[data-key]')],
    key: el => el.dataset.key,
    group: el => (el.parentElement && el.parentElement.dataset.level) || '',
    row: handle => handle.closest('.h5-attention-node'),
    peers: (list, row) => [...row.parentElement.querySelectorAll(':scope > .h5-attention-node[data-movable="true"]')].filter(el => el.dataset.engine === row.dataset.engine && el.dataset.sgroup === row.dataset.sgroup),
    head: row => row,
    floatClass: 'h5-task-float h5-attention-float',
    clamp: false,
    hold: true,
    ignore: '.h5-attention-check, .h5-attention-fold, .h5-attention-action, .h5-attention-row-link, .h5-attention-row-map, .h5-attention-details',
    focus: () => null,
    dragging: null,
    tap: null, // a tap is the row's own click: it opens the edit view
    targets: (list, row) => [...list.querySelectorAll('.h5-attention-drop[data-group]')].filter(el => !statusesOfGroup(el.dataset.group).includes(row.dataset.status)),
    drop: (ui, s, others, say) => {
      const after = s.index >= others.length;
      const target = Number((after ? others[others.length - 1] : others[s.index]).el.dataset.id);
      moveRef.current(s.ref, after ? { after: target } : { before: target });
      say(t(`Moved to position ${s.index + 1} of ${s.rows.length}`));
    },
    dropOn: (ui, s, target) => {
      const status = statusOfGroup(target.dataset.group);
      if (status) moveRef.current(s.ref, { position: 'top', status }); // the status changes on the item's own engine
    },
  };
}
// The title of a group while a row is over it: tinted, dashed, with "→ <Status>".
const DROP_SX = theme => ({
  '& .h5-attention-drop-hint': { display: 'none' },
  '& .h5-attention-drop[data-drop-over]': { bgcolor: alpha(theme.palette.primary.main, 0.16), outline: `1.5px dashed ${alpha(theme.palette.primary.main, 0.7)}`, outlineOffset: '-3px', color: theme.palette.primary.light },
  '& .h5-attention-drop[data-drop-over] .h5-attention-drop-hint': { display: 'inline' },
});

// The list (the Home view, on both layouts): the sections with their dotted headings (MD2 list subheaders with the section's count; each a drop target;
// empty: "None"), then "Done: N", which unfolds the finished tasks (`closed`, the closed group of `groupItems`) but the ones already drawn in a section
// (a finished parent kept above an open sub-task), so no task is drawn twice. `home` is `homeGroups`. Between To do and "Done: N" come Scheduled and
// Recurring (`timed`, `timedSections`) when they have tasks: plain rows the soonest first, each with its schedule line; no drag and no drop there.
const HEAD_SX = { px: 2, gap: 1, minHeight: 44, pt: 1, boxSizing: 'border-box', display: 'flex', alignItems: 'center', typography: 'overline', fontWeight: 500, lineHeight: 1.5, color: 'text.secondary' };
const DENSE_HEAD_SX = { ...HEAD_SX, minHeight: DENSE.row, pt: 0 };
const sizeOf = nodes => nodes.reduce((count, node) => count + 1 + sizeOf(node.children), 0);
function HomeSections({ needCount, home, timed, closed, items, movable, showClosed, setShowClosed, requests, onAnswerRequest, busyOf, ctx }) {
  const headSx = ctx.dense ? DENSE_HEAD_SX : HEAD_SX;
  const hintOf = key => (movable ? <Box component="span" className="h5-attention-drop-hint" aria-hidden="true" sx={{ ml: 'auto', pl: 1, textTransform: 'none' }}>{`→ ${t(STATUS_LABELS[statusOfGroup(key)])}`}</Box> : null);
  const drawn = new Set();
  const walk = nodes => nodes.forEach(node => { drawn.add(keyOf(node.item)); walk(node.children); });
  home.sections.forEach(section => walk(section.nodes));
  const finished = closed ? closed.items.filter(item => !drawn.has(keyOf(item))) : [];
  const tree = showClosed ? buildTree(finished, items) : [];
  const count = finished.length;
  return (
    <>
      {home.sections.map(section => (
        <Box component="section" key={section.key} className="h5-attention-group" data-group={section.key} data-empty={section.nodes.length || (section.key === 'needs_you' && requests.length) ? undefined : 'true'} aria-label={t(section.label)}>
          <Box className={movable ? 'h5-attention-group-title h5-attention-drop' : 'h5-attention-group-title'} data-group={section.key} sx={headSx}>
            <Dot section={section.key} />
            <Box component="span" className="h5-attention-group-label" sx={{ minWidth: 0, color: 'text.primary' }}>{t(section.label)}</Box>
            <Box component="span" className="h5-attention-group-count" sx={{ fontVariantNumeric: 'tabular-nums' }}>{section.key === 'needs_you' ? needCount : sizeOf(section.nodes)}</Box>
            {hintOf(section.key)}
          </Box>
          {/* Browser requests come first in "Needs you", above its rows (they are not T-Attention items: no row menu, no pill, no drag). */}
          {section.key === 'needs_you' && requests.length ? (
            <Stack className="h5-attention-requests" spacing={1} sx={{ px: 2, py: 1 }}>
              {requests.map(request => (
                <BrowserRequestCard key={requestKey(request)} request={request} busy={busyOf(request)} onAnswer={answer => onAnswerRequest(request, answer)} />
              ))}
            </Stack>
          ) : null}
          {section.nodes.length ? (
            <Box className="h5-attention-level" data-level={`${section.key}:root`} role="list">
              {section.nodes.map(node => <Node key={keyOf(node.item)} node={node} group={section.key} ctx={ctx} />)}
            </Box>
          ) : section.key === 'needs_you' && requests.length ? null : (
            <Box className="h5-attention-none" sx={{ px: 2, pb: 1.5, typography: 'body2', color: 'text.secondary', borderBottom: 1, borderColor: 'divider' }}>{t('None')}</Box>
          )}
        </Box>
      ))}
      {timed.filter(section => section.items.length).map(section => (
        <Box component="section" key={section.key} className="h5-attention-group" data-group={section.key} aria-label={t(section.label)}>
          <Box className="h5-attention-group-title" data-group={section.key} sx={headSx}>
            <Dot section={section.key} />
            <Box component="span" className="h5-attention-group-label" sx={{ minWidth: 0, color: 'text.primary' }}>{t(section.label)}</Box>
            <Box component="span" className="h5-attention-group-count" sx={{ fontVariantNumeric: 'tabular-nums' }}>{section.items.length}</Box>
          </Box>
          <Box className="h5-attention-level" data-level={`${section.key}:root`} role="list">
            {section.items.map(item => <Node key={keyOf(item)} node={{ item, depth: 0, indent: 0, parent: null, children: [] }} group={section.key} ctx={ctx} />)}
          </Box>
        </Box>
      ))}
      <Box component="section" className="h5-attention-group" data-group="closed" data-empty={count ? undefined : 'true'} aria-label={t('Done & failed')}>
        <ButtonBase id="h5-attention-closed-toggle" className={movable ? 'h5-attention-drop' : undefined} data-group="closed" aria-expanded={showClosed} disabled={!count && !movable} onClick={() => setShowClosed(value => !value)} sx={{ ...headSx, pt: 0, width: '100%', justifyContent: 'flex-start', borderBottom: 1, borderColor: 'divider' }}>
          <Dot section="closed" />
          <span className="h5-attention-group-title">{t(`Done: ${home.done}`)}</span>
          {count ? <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: showClosed ? 'rotate(90deg)' : 'none', transition: 'transform 120ms', [REDUCED]: { transition: 'none' } }}><Icon name="treeChevron" size={14} /></Box> : null}
          {hintOf('closed')}
        </ButtonBase>
        {tree.length ? (
          <Box className="h5-attention-level" data-level="closed:root" role="list">
            {tree.map(node => <Node key={keyOf(node.item)} node={node} group="closed" ctx={ctx} />)}
          </Box>
        ) : null}
      </Box>
    </>
  );
}

// The kinds of a change that waits for the main engine (services/attention-main.js `pending`), as a line of the offline state.
const WAITING_KINDS = { create: 'New task', update: 'Edit', delete: 'Delete', move: 'Move', snooze: 'Later', restore: 'Undo' };

// The empty and the error state of the list: an MD2 empty state (an icon, a line in subtitle1, a hint in body2, and a button for the error).
function ListState({ id, icon, title, hint, children }) {
  return (
    <Box id={id} role="status" sx={{ px: 3, py: 6, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
      <Box aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.disabled', mb: 1 }}><Icon name={icon} size={48} /></Box>
      <Typography variant="subtitle1" component="p">{title}</Typography>
      {hint ? <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 320 }}>{hint}</Typography> : null}
      {children}
    </Box>
  );
}

// What could not be read, and what is shown as copies, above a list (the List view and the Desk).
function EngineNotices({ ui, attention }) {
  const failed = attention.status === 'ready' && Array.isArray(attention.failed) ? attention.failed : [];
  const offline = attention.status === 'ready' && Array.isArray(attention.offline) ? attention.offline : [];
  return (
    <>
      {/* The tasks are on the main engine and it cannot be reached ("Tasks on the main engine" in docs/design/attention-schedules.md): they show again when it
          is back; the changes made meanwhile wait here and are sent in order. */}
      {attention.mainOffline ? (
        <ListState id="h5-attention-main-offline" icon="attentionOpen" title={t(attention.mainOffline.message)}
          hint={attention.mainOffline.pending.length ? t(attention.mainOffline.pending.length === 1 ? '1 change is waiting to be sent' : `${attention.mainOffline.pending.length} changes are waiting to be sent`) : undefined}>
          {attention.mainOffline.pending.length ? (
            <Box component="ul" id="h5-attention-main-waiting" sx={{ m: 0, mt: 1, pl: 2, textAlign: 'left', typography: 'body2', color: 'text.secondary', maxWidth: 320 }}>
              {attention.mainOffline.pending.slice(0, 8).map((entry, index) => (
                <li key={`${entry.at}-${index}`}>{entry.title ? `${t(WAITING_KINDS[entry.kind] || 'Change')}: ${keep(entry.title)}` : t(WAITING_KINDS[entry.kind] || 'Change')}</li>
              ))}
            </Box>
          ) : null}
        </ListState>
      ) : null}
      {attention.status === 'error' && !attention.mainOffline ? (
        <ListState id="h5-attention-error" icon="attentionOpen" title={t('Could not read the tasks')}>
          <Button id="h5-attention-retry" variant="outlined" sx={{ mt: 1 }} onClick={() => ui.actions.attentionReload()}>{t('Try again')}</Button>
        </ListState>
      ) : null}
      {/* An engine whose list could not be read (the others go on); it is read again as its stream reconnects. */}
      {failed.map(entry => (
        <Box key={entry.key} className="h5-attention-failed" data-engine={entry.key} role="status" sx={{ px: 2, py: 1, typography: 'caption', color: 'text.secondary', borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
          {t(`Could not load ${keep(entry.name)}`)}
        </Box>
      ))}
      {/* An engine whose items are its read copies as of a time: it is offline (changes to them are sent when it is back), or known only through another
          device (read only). */}
      {offline.map(entry => (
        <Box key={entry.key} className="h5-attention-offline" data-engine={entry.key} role="status" sx={{ px: 2, py: 1, typography: 'caption', color: 'text.secondary', borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
          <Box component="span" sx={{ color: 'warning.light' }}>{t(entry.linked ? `${keep(entry.name)} is offline` : `${keep(entry.name)} is not linked to this device`)}</Box>
          {entry.asOf ? <Box component="span" className="h5-attention-as-of" title={when(entry.asOf)}>{` · ${t(`Its tasks as of ${shortTime(entry.asOf)}`)}`}</Box> : null}
          {` · ${t(entry.linked ? 'Changes are sent when it is back' : 'Read only here')}`}
        </Box>
      ))}
    </>
  );
}

// The scrolling list of the sections. It is drawn inside the sheet, so the drag (and its touchmove guard) is set up when the list is there.
const ATTENTION_MOTION = { rows: '.h5-attention-node[data-key]', key: el => el.dataset.key, quiet: '' };
function GroupList({ needCount, dense = false, room = false, ui, attention, groups, home, timed, lineOf, laterOf, items, fieldsOf, movable, movableOf, tagOf, nameOf, dismiss, showClosed, setShowClosed, collapsed, toggleCollapsed, onOpen, act, ask, busy, move, open, requests, onAnswerRequest, busyOf, sessionOf: sessionFor, shownOf, jump, hint }) {
  const listRef = useRef(null);
  const hostRef = useRef(null);
  const liveRef = useRef(null);
  const moveRef = useRef(move);
  moveRef.current = move;
  const spec = useMemo(() => attentionDrag(moveRef), []);
  const drag = useListDrag(listRef, hostRef, liveRef, ui, spec);
  useListMotion(listRef, ATTENTION_MOTION); // rows that come, go, move and fold ("List motion" in docs/design/page-motion.md), after the drag's own slide
  const ctx = { ui, onOpen, fields: fieldsOf, movable: movableOf, tagOf, nameOf, dismiss, act, ask, busy, collapsed, toggleCollapsed, hold: movable ? drag.hold : null, sessionOf: sessionFor, shownOf, jump, lineOf, laterOf, dense };
  return (
    <Box sx={theme => ({ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', ...DRAG_SX(theme), ...DROP_SX(theme) })}>
      <Box id="h5-attention-body" ref={listRef} sx={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', pb: room ? 11 : 2, '@media (min-width: 900px)': { '& > *': { maxWidth: PANEL_CONTENT_WIDTH } } }}>
        {/* The first-run guide (AttentionGuide.jsx): shown until its steps are done or it is closed; read each time the panel opens. */}
        <AttentionGuide ui={ui} place="panel" active={open} />
        <EngineNotices ui={ui} attention={attention} />
        {attention.status === 'ready' && !attention.mainOffline && !items.length && !requests.length ? (
          <ListState id="h5-attention-empty" icon="attentionDone" title={t('No tasks yet')} hint={t('Tasks that agents report, and the ones you add above, show up here.')} />
        ) : null}
        {items.length || requests.length ? (
          <HomeSections needCount={needCount} home={home} timed={timed} closed={groups.find(group => group.key === 'closed')} items={items} movable={movable} showClosed={showClosed} setShowClosed={setShowClosed}
            requests={requests} onAnswerRequest={onAnswerRequest} busyOf={busyOf} ctx={ctx} />
        ) : null}
        {/* The side panel (mouse): how a row of a session works, since its Details button shows only on hover and focus. */}
        {hint ? (
          <Box id="h5-attention-hint" sx={{ mx: 2, my: 1.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, typography: 'caption', color: 'text.secondary' }}>
            {t(dense ? 'Click a row with a session chip to open it' : 'Tap a row with a session chip to open it')}{' \u00b7 '}
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex' }}><Icon name="infoCircle" size={14} /></Box>{t('for details')}
          </Box>
        ) : null}
      </Box>
      {/* The floating copy of a dragged row goes in here (useListDrag); a move is announced in the live region. */}
      <Box ref={hostRef} />
      <Box ref={liveRef} role="status" aria-live="polite" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }} />
    </Box>
  );
}

export function AttentionPanel({ state, ui }) {
  const attention = state.attention || {};
  const open = Boolean(attention.open);
  const side = Boolean(state.wide);
  const dense = state.input === 'pointer'; // the dense rows (AttentionDense.jsx)
  const [showClosed, setShowClosed] = useState(false);
  const [editing, setEditing] = useState(null); // the id of the task in the edit view
  const unsaved = useRef(false); // the open edit view holds input that closing it would lose
  const [adding, setAdding] = useState(false); // a phone: the add sheet (opened by the round + of the list)
  const [draftTitle, setDraftTitle] = useState(''); // what was typed in it stays while it is closed
  const [draftWhen, setDraftWhen] = useState(null);
  const [searching, setSearching] = useState(false); // the search view is open
  // The browser requests of the listed tasks (h5.js `publishActivity`).
  const requests = Array.isArray(state.browserRequests) ? state.browserRequests : [];
  // The row buttons and the answers of browser requests, the same code as the Needs you sheet's (attention-actions.jsx). The notice of a Reject offers "Add a
  // reason": the panel opens first when it was closed meanwhile.
  const rows = useRowActions(ui, { onAddReason: () => { if (!(ui.get().attention && ui.get().attention.open)) ui.actions.openAttention(); } });
  const { busy, busyRef, begin, optimistic, reasoning, setReasoning, answerRequest, answeringOf } = rows;
  const collapsedText = useShared(COLLAPSED_KEY);
  // The view ('desk' the default, 'list' (stored as 'all'), 'calendar', 'updates'): the person's choice on every device and engine. An engine without
  // updates shows the desk; a stored 'list' is the choice of before the desk and shows the desk once.
  const chosen = useShared(VIEW_KEY);
  const updates = attention.updates || emptyUpdates();
  const view = chosen === 'calendar' ? 'calendar' : chosen === 'updates' && updates.supported !== false ? 'updates' : chosen === 'all' ? 'list' : 'desk';
  const calendar = view === 'calendar';
  const collapsed = useMemo(() => readCollapsed(collapsedText), [collapsedText]);
  const items = attention.items || [];
  // The engines of the list, by name (attention-feed.mjs); with more than one every row has its engine tag.
  const engines = useMemo(() => (Array.isArray(attention.engines) && attention.engines.length ? attention.engines : [{ key: 'local', local: true, label: 'This machine', name: '' }]), [attention.engines]);
  const tagged = engines.length > 1;
  const tags = useMemo(() => new Map(engines.map(engine => [engine.key, engine])), [engines]);
  const tagOf = engine => (tagged ? tags.get(engine) || { key: engine, label: engine, name: '' } : null);
  // An engine with sub-tasks (its items have `parent_id`) gets the tree, the new fields and the drag; one without /move (`noMove`) has no drag.
  const treeEngines = useMemo(() => new Set(engines.map(engine => engine.key).filter(key => hasTree(items.filter(item => engineOf(item) === key)))), [engines, items]);
  const noMove = Array.isArray(attention.noMove) ? attention.noMove : [];
  const fields = treeEngines.size > 0;
  const fieldsOf = engine => treeEngines.has(engine);
  // The rows of an engine whose items are copies as of a time (offline, or not linked) are not dragged: the order is kept on that engine.
  const movableOf = engine => treeEngines.has(engine) && !noMove.includes(engine) && !(tags.get(engine) && tags.get(engine).offline);
  const nameOf = engine => deviceText(tags.get(engine) || { key: engine, label: engine });
  const dismiss = entry => {
    const ids = (Array.isArray(entry.dropped) ? entry.dropped : []).map(note => note.id);
    ui.actions.attentionShow(now().map(row => (keyOf(row) === keyOf(entry) ? { ...row, dropped: [] } : row)));
    for (const id of ids) void Promise.resolve(ui.actions.attentionDismiss && ui.actions.attentionDismiss(id)).catch(() => {});
  };
  const movable = engines.some(engine => movableOf(engine.key));
  const order = useMemo(() => engines.map(engine => engine.key), [engines]);
  const groups = useMemo(() => groupItems(items, { keepEmpty: fields, engines: order }), [items, fields, order]);
  // Both layouts: the Home view of the t-attention skill (the same grouping as `t-attention list --tree`).
  const home = useMemo(() => homeGroups(items, { engines: order }), [items, order]);
  // The tasks that wait for their time: Scheduled (once) and Recurring (repeat), after To do.
  const timed = useMemo(() => timedSections(items, { engines: order }), [items, order]);
  // The schedule line of a row; a prompt names its session and a script its task as the task list (or the edit view's read) knows them, on the
  // item's own engine.
  // The Later button of a row: only for a reminder that is due, on an engine that has Later (not for the copy of a device that is offline: it acts on the owner).
  const laterOf = entry => {
    if (!isDueReminder(entry) || entry.copy || engineHas(state.sources, engineOf(entry), SNOOZE_CAPABILITY) === false) return null;
    return event => {
      const box = event.currentTarget.getBoundingClientRect();
      ui.actions.attentionLater(keyOf(entry), { x: Math.round(box.right), y: Math.round(box.bottom), align: 'right' });
    };
  };
  const lineOf = entry => rowLine(entry, { now: new Date(), targetName: then => targetName(then, (state.taskList || {}).tasks, engineOf(entry), readsOf(engineOf(entry))) });
  // The counts of the header: the tasks that need the person (`needsCount`) and the browser requests that wait for them, and the open tasks.
  const needCount = needsTotal(needsCount(items), requests); // the one count of the badge and the header: waiting for you, in review and reminders that are due
  const openCount = items.filter(entry => !['done', 'failed', 'cancelled'].includes(entry.status)).length;
  const close = () => { setEditing(null); ui.actions.closeAttention(); };
  // The session of a row (`sessionOf`): the T-Agent task and terminal its context names, when they are in the one task list and the session is
  // still there; on the host of the item's own engine ("Rows of a session" in docs/design/page-attention.md).
  const hostOf = engine => {
    const owner = (Array.isArray(attention.engines) ? attention.engines : []).find(entry => entry.key === engine);
    return owner ? owner.host : engine === 'local' ? attention.host : null;
  };
  const taskList = state.taskList || {};
  const sessionFor = entry => sessionOf(contextOf(entry), { sourceKey: engineOf(entry), groups: taskList.groups, tasks: taskList.tasks, localHost: hostOf(engineOf(entry)), localInstance: localInstanceOf(state.sources) });
  // The row of the session the page shows is marked on the wide layout only (on a phone the list is a page of its own).
  const shownOf = entry => side && isShownSession(contextOf(entry), engineOf(entry), state.shownTarget, localInstanceOf(state.sources));
  // A tap on a row of a session opens it: the same as "Open terminal" of the edit view. The task's status stays as it is. On a phone the T-Attention
  // page closes (Sessions is shown again) and a notice names the task with a Details action that shows it here again;
  // on a computer the panel stays open beside the session, whose row is then marked.
  const jump = (entry, session) => {
    if (!side) { setEditing(null); ui.actions.closeAttention(); }
    ui.actions.openRow(session.taskId, { kind: 'terminal', id: session.terminalId });
    const key = keyOf(entry);
    if (!side) ui.notify(t(`Opened from T-Attention: ${keep(entry.title)}`), 'info', { action: { label: 'Details', run: () => ui.actions.openAttention({ item: key }) } });
  };
  // The desk (AttentionDesk.jsx): the open task, a phone's tab, and what it asks of the panel.
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState('turn');
  const speakRef = useRef(null);
  const jumpBackOf = entry => jumpBack(contextOf(entry), { sourceKey: engineOf(entry), groups: taskList.groups, tasks: taskList.tasks, localHost: hostOf(engineOf(entry)), localInstance: localInstanceOf(state.sources) });
  const desk = useDesk(
    { ui, state, items, side, tagOf, sessionFor, jump, jumpBackOf, ask: (...args) => ask(...args), act: (...args) => act(...args), rows, busy, laterOf, lineOf, onEdit: setEditing, retryNames: retryActions, answerRequest, answeringOf },
    { open, active: view === 'desk', order, selected, setSelected, requests },
  );
  const addEngines = engines.filter(engine => engine.key === 'local' || engine.ready);
  useEffect(() => { if (!open) setSelected(null); }, [open]);
  // The item a key names, or a bare id (an older caller: a task of this machine).
  const find = ref => {
    if (ref == null) return null;
    const parsed = typeof ref === 'number' ? { engine: 'local', id: ref } : parseKey(ref);
    return items.find(entry => keyOf(entry) === ref) || (parsed ? items.find(entry => entry.id === parsed.id && engineOf(entry) === parsed.engine) : null) || null;
  };
  // Opened for one task: on the desk its row is selected (a sub-task: the row that holds it) and no dialog opens; an edit view that was left open closes
  // unless it holds unsaved input. In the other views, for a task that no desk row holds and with `focusEdit` (the "Edit" of an "Added" notice): its
  // edit view. This effect runs after useDesk's, so the desk's own first-row choice does not replace the row. A task that is not listed yet is shown when it comes; once its engine's list has answered (or its copies are there),
  // or after FOCUS_WAIT_MS (a connected service is listed only after its capabilities were read), nothing waits any more and the panel stays as it is
  // (the desktop window's click on a task that is gone, "Task details from the desktop window" in docs/design/page-attention.md).
  const focusSince = useRef(null); // { key, at }
  useEffect(() => {
    const wanted = attention.focus;
    if (!open || wanted == null) return undefined;
    const found = find(wanted);
    const drop = () => ui.set(s => (s.attention && s.attention.focus === wanted ? { attention: { ...s.attention, focus: null } } : null));
    if (found) {
      const row = view === 'desk' && !attention.focusEdit ? rowHolding(desk.sections, keyOf(found)) : null;
      if (row) {
        desk.setSelected(row.key);
        setSearching(false);
        if (editing != null && !unsaved.current) setEditing(null);
      } else setEditing(keyOf(found));
      drop();
      return undefined;
    }
    if (!focusSince.current || focusSince.current.key !== wanted) focusSince.current = { key: wanted, at: Date.now() };
    const parsed = parseKey(wanted);
    const owner = parsed && (Array.isArray(attention.engines) ? attention.engines : []).find(engine => engine.key === parsed.engine);
    if (owner && (owner.ready || owner.copy)) { drop(); return undefined; }
    const timer = setTimeout(drop, Math.max(0, focusSince.current.at + FOCUS_WAIT_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [open, attention.focus, items, attention.engines]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) { setEditing(null); setReasoning(null); setSearching(false); setAdding(false); } }, [open]);
  // Closing T-Attention ends a voice conversation and a reading of the steward.
  useEffect(() => { if (!open) stewardVoiceOf(ui).leave(); }, [open, ui]);
  // N and / while the panel is open and nothing else (the edit view, the search, a dialog, a menu) is in front of it.
  const keyState = useRef({});
  // The steward's tile, the key 0 and the daily brief's row: its pane is on the desk, so another view goes back to it.
  const pickSteward = shownView => {
    stewardOf(ui).show(shownView);
    if (view !== 'desk') writeShared(VIEW_KEY, 'desk');
    setSelected(STEWARD);
  };
  keyState.current = { open, covered: editing != null || searching || reasoning != null, view, desk, pickSteward };
  useEffect(() => {
    const onKey = event => {
      const current = keyState.current;
      if (!current.open || current.covered || ui.get().attentionLater || document.querySelector('.MuiModal-root:not(.MuiModal-hidden):not(#h5-attention-sheet)')) return;
      attentionKey(event, {
        view: current.view,
        handlers: {
          search: () => setSearching(true),
          add: () => { const field = document.getElementById('h5-attention-add-input') || document.getElementById('h5-desk-capture-input'); if (field) field.focus(); else setAdding(true); }, // a phone has the add sheet instead of the field
          desk: current.view === 'desk' ? deskKeys(current.desk, speakRef) : null,
          calendar: attentionKeyHandlers.calendar,
          assignee: assigneeKeys.open,
          steward: assigneeKeys.open && document.getElementById('h5-steward') ? () => current.pickSteward('chat') : null,
        },
      });
    };
    // The capture phase: a key taken here is prevented, so h5.js (typing with nothing editable focused goes to the terminal) leaves it alone.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const item = editing == null ? null : items.find(entry => keyOf(entry) === editing);
  // The task went away: deleted, or its engine left the list (then nothing is said: it was not deleted).
  useEffect(() => {
    if (editing == null || item || attention.status !== 'ready') return;
    setEditing(null);
    const parsed = parseKey(editing);
    if (!parsed || tags.has(parsed.engine)) ui.notify(t('This task was deleted'));
  }, [editing, item]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleCollapsed = id => {
    const next = readCollapsed(readShared(COLLAPSED_KEY)); // the stored list, also when two toggles come before a drawing
    if (next.has(id)) next.delete(id); else next.add(id);
    writeShared(COLLAPSED_KEY, JSON.stringify([...next]));
  };
  const now = () => (ui.get().attention && ui.get().attention.items) || [];
  const move = (key, body) => optimistic(list => moveLocal(list, key, body), () => ui.actions.attentionMove(key, body), 'Could not move the task');
  const act = (entry, name) => {
    const key = keyOf(entry);
    if (busyRef.current.has(key)) return;
    if (rows.run(entry, name)) return; // Confirm, Reject, Handled, Mark as done, Mark as not done
    if (name === 'Send now' || name === 'Run again') void rows.runNow(entry);
    else if (SCHEDULE_ROUTES[name]) void changeSchedule(entry, name);
    else if (name === 'Open terminal') openScriptTerminal(entry);
    else if (name === 'View log') viewScriptLog(entry);
  };
  // The buttons of an ask (AskCard.jsx).
  const ask = (entry, id, { session, later, event }) => {
    const leave = () => { setEditing(null); ui.actions.closeAttention(); };
    if (id === 'open_session') { if (session) jump(entry, session); }
    else if (id === 'later') { if (later) later(event); }
    else if (id === 'retry') void rows.runNow(entry);
    else if (id === 'send_back') rows.sendBack(entry);
    else if (id === 'security') void rows.notMe(entry);
    else if (id === 'sessions') {
      if (ui.actions.openRestartList) { if (!side) leave(); ui.actions.openRestartList(); } else setEditing(keyOf(entry));
    } else if (ASK_RUN[id]) act(entry, ASK_RUN[id]);
  };
  // Pause, Resume and Stop waiting of a row: one request at a time, the answer's item replaces the row.
  const changeSchedule = async (entry, name) => {
    const end = begin(keyOf(entry));
    if (!end) return;
    try { await scheduleCall(ui, entry, SCHEDULE_ROUTES[name]); ui.notify(t(SCHEDULE_DONE[name]), 'success'); }
    catch (error) { ui.notify(`${t(SCHEDULE_FAILED[name])}: ${errorText(error)}`, 'error'); }
    finally { end(); }
  };
  // "View log" of a failed script that ran in the background (no terminal): the task's edit view with the log of its newest run open in the Runs section.
  const viewScriptLog = entry => { wantLog(keyOf(entry)); setEditing(keyOf(entry)); };
  // "Open terminal" of a failed script: the terminal of that run (`context.tagent`), on the item's own engine, as "Open terminal" of the edit view
  // does (on a phone the T-Attention page closes first).
  const openScriptTerminal = entry => {
    const where = scriptTerminal(contextOf(entry), engineOf(entry), taskList.tasks);
    if (!where) { ui.notify(t('The terminal of this run is not in the task list'), 'error'); return; }
    if (!side) { setEditing(null); ui.actions.closeAttention(); }
    ui.actions.openRow(where.taskId, { kind: 'terminal', id: where.terminalId });
  };
  // The task whose Reject gets a reason ("Add a reason" of the Reject notice, attention-actions.jsx).
  const reasonItem = reasoning == null ? null : items.find(entry => keyOf(entry) === reasoning);

  // The header, the same on both layouts: the title in h6 and a body2 line with the counts (and "Not live" while the stream reconnects). Only the start and the
  // way out differ with the container: a phone's page (a destination) starts with the menu button, and is left by the drawer or the system's Back; the side
  // panel of a wide screen has a close button at its end.
  const live = attention.status !== 'ready' || attention.live;
  const counts = attention.status !== 'ready' || !(items.length || requests.length) ? ''
    : view === 'desk' ? tfill('Your turn: {1} · In progress: {2}', desk.sections.turn.length + requests.length, desk.sections.progress.length) : t(`Needs you: ${needCount} · Open: ${openCount}`);
  const countsLine = (
    <Typography variant="body2" component="div" color="text.secondary" noWrap sx={{ display: counts || !live ? 'block' : 'none', minWidth: 0, ...(side ? { mr: 1 } : {}) }}>
      <span id="h5-attention-counts">{counts}</span>
      <Box component="span" id="h5-attention-state" sx={{ color: 'warning.light' }}>{live ? '' : `${counts ? ' · ' : ''}${t('Not live: reconnecting…')}`}</Box>
    </Typography>
  );
  // Search: the same items in both views ("Search" in docs/design/page-attention-calendar.md).
  const searchButton = <IconButton id="h5-attention-search" {...named(t('Search'))} onClick={() => setSearching(true)}><Icon name="search" size={22} /></IconButton>;
  // Desk | List | Calendar | Updates: one exclusive toggle. With a pointer on the wide layout it stands in the panel's title row, else in a row of its own under the header.
  const inTitle = side && dense;
  const viewToggle = (
    <ToggleButtonGroup
      id="h5-attention-view" exclusive size="small" fullWidth={!side} value={view === 'list' ? 'all' : view} aria-label={t('View')}
      onChange={(event, value) => { if (value) writeShared(VIEW_KEY, value); }}
      sx={inTitle ? { flex: '0 0 auto', width: updates.supported ? 340 : 250, ml: 1, '& .MuiToggleButton-root': { height: DENSE_SIZES.button, py: 0 } } : side ? { width: updates.supported ? 420 : 310 } : null}
    >
      <ToggleButton value="desk" data-value="desk" sx={{ flex: '1 1 0' }}>{t('Desk')}</ToggleButton>
      <ToggleButton value="all" data-value="all" sx={{ flex: '1 1 0' }}>{t('List')}</ToggleButton>
      <ToggleButton value="calendar" data-value="calendar" sx={{ flex: '1 1 0' }}>{t('Calendar')}</ToggleButton>
      {updates.supported || view === 'updates' ? (
        <ToggleButton value="updates" data-value="updates" sx={{ flex: '1 1 0', gap: 0.75 }}>
          {t('Updates')}
          {updates.unread > 0 ? (
            <Box component="span" id="h5-attention-updates-count" sx={{ minWidth: 18, height: 18, px: 0.5, boxSizing: 'border-box', borderRadius: '9px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.selected', typography: 'caption', fontWeight: 600, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>{updates.unread > 99 ? '99+' : updates.unread}</Box>
          ) : null}
        </ToggleButton>
      ) : null}
    </ToggleButtonGroup>
  );
  const contents = (
    <>
      {side ? null : (
        <Box component="header" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 56, pl: 0.5, pr: 1, borderBottom: 1, borderColor: 'divider' }}>
          <NavMenuButton ui={ui} id="h5-attention-menu" />
          <Box sx={{ flex: '1 1 auto', minWidth: 0, pl: 0.5 }}>
            <Typography id="h5-attention-title" variant="h6" component="h2" translate="no" noWrap sx={{ lineHeight: 1.3 }}>T-Attention</Typography>
            {countsLine}
          </Box>
          {searchButton}
        </Box>
      )}
      {inTitle ? null : <Box sx={{ flex: '0 0 auto', px: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}>{viewToggle}</Box>}
      {view === 'desk' && !side ? <DeskTabs desk={desk} tab={tab} setTab={setTab} /> : null}
      {/* The column of assignees stands left of every view (AttentionAssignees.jsx). */}
      <Box id="h5-attention-columns" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
      <AssigneeColumn ui={ui} state={state} items={items} open={open} dense={dense} steward={{ picked: view === 'desk' && selected === STEWARD, onPick: pickSteward }} />
      <Box sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* A new task can go to this machine and to every engine whose list was read. */}
      {view !== 'list' || !side ? null : <Box sx={{ flex: '0 0 auto', width: '100%', maxWidth: PANEL_CONTENT_WIDTH }}><QuickAdd ui={ui} line={dense} sources={state.sources} engines={engines.filter(engine => engine.key === 'local' || engine.ready)} /></Box>}
      {attention.status === 'loading' && view !== 'updates' ? <LinearProgress id="h5-attention-loading" aria-label={t('Loading…')} sx={{ flex: '0 0 auto' }} /> : null}
      {view === 'desk' && side ? <DeskView desk={desk} open={open} engines={addEngines} notices={<EngineNotices ui={ui} attention={attention} />} speakRef={speakRef} /> : null}
      {view === 'desk' && !side ? <DeskPhone desk={desk} open={open} tab={tab} notices={<EngineNotices ui={ui} attention={attention} />} /> : null}
      {calendar ? (
        <AttentionCalendar
          ui={ui} state={state} items={items} wide={side} open={open} tagOf={tagOf} onOpen={setEditing} act={act}
          engines={engines.filter(engine => engine.key === 'local' || engine.ready)}
        />
      ) : null}
      {view === 'updates' ? <AttentionUpdates updates={updates} actions={ui.actions} dense={dense} /> : null}
      {view !== 'list' ? null : <GroupList
        needCount={needCount} dense={dense} room={!side} ui={ui} attention={attention} groups={groups} home={home} timed={timed} lineOf={lineOf} laterOf={laterOf} items={items} fieldsOf={fieldsOf} movable={movable} movableOf={movableOf} tagOf={tagOf} nameOf={nameOf} dismiss={dismiss} showClosed={showClosed} setShowClosed={setShowClosed}
        collapsed={collapsed} toggleCollapsed={toggleCollapsed} onOpen={setEditing} act={act} ask={ask} busy={busy} move={move} open={open} requests={requests} onAnswerRequest={answerRequest} busyOf={answeringOf}
        sessionOf={sessionFor} shownOf={shownOf} jump={jump} hint={side && items.some(entry => !['done', 'failed', 'cancelled'].includes(entry.status) && sessionFor(entry))}
      />}
      </Box>
      </Box>
      {/* A phone: the round + at the bottom right of the list opens the add sheet, the same form as the row of the wide layout ("Adding on a phone" in docs/design/page-attention.md). */}
      {!side && (view === 'list' || (view === 'desk' && !desk.row && desk.selected !== STEWARD)) ? <AttentionFab onClick={() => setAdding(true)} /> : null}
      {!side ? (
        <BottomSheet
          id="h5-attention-add-sheet" open={adding && (view === 'list' || view === 'desk')} onClose={() => setAdding(false)} ModalProps={{ disableScrollLock: true }} aria-labelledby="h5-attention-add-title"
          slotProps={{ paper: { sx: { bgcolor: 'background.paper', backgroundImage: 'none', bottom: 'calc(100dvh - var(--h5-height, 100dvh))' } } }} // with the system keyboard up, at its top (--h5-height: the visible height)
        >
          {view === 'desk' ? <Capture desk={desk} sheet engines={addEngines} draft={{ text: draftTitle, setText: setDraftTitle }} onAdded={() => setAdding(false)} /> : (
            <QuickAdd
              sheet ui={ui} sources={state.sources} engines={addEngines} onAdded={() => setAdding(false)}
              draft={{ title: draftTitle, setTitle: setDraftTitle, when: draftWhen, setWhen: setDraftWhen }}
            />
          )}
        </BottomSheet>
      ) : null}
      <Held value={searching}>{(shown, held) => <AttentionSearch items={items} dense={dense} wide={side} tagOf={tagOf} onOpen={key => { setSearching(false); setEditing(key); }} onClose={() => setSearching(false)} held={held} />}</Held>
      <Held value={reasonItem}>{(item, held) => <RejectDialog key={keyOf(item)} item={item} sendBack={rows.sendingBack} onCancel={() => setReasoning(null)} onReject={rows.submitReason} held={held} />}</Held>
      {/* onLeave: the user goes to a terminal or a file from the context card; the edit view closes, and on a phone the sheet too. */}
      <Held value={item}>
        {(shown, held) => (
          <EditDialog
            key={keyOf(shown)} item={shown} items={items} fields={fieldsOf(engineOf(shown))} movable={movableOf(engineOf(shown))} tag={tagOf(engineOf(shown))} owner={tags.get(engineOf(shown)) || null} state={state} wide={side} ui={ui} onClose={() => setEditing(null)} unsavedRef={unsaved}
            onLeave={() => { setEditing(null); ui.actions.closeAttention(); }} onOpen={setEditing} onMove={move} held={held}
          />
        )}
      </Held>
    </>
  );
  if (side) {
    // A wide screen: the panel every app has (TopLayer.jsx; "Panel" in docs/design/page-attention.md). It changes no layout, so nothing below refits and no PTY
    // resize is sent. Escape, the close button and a second press on the rail's Attention close it; keys inside it are never sent to the terminal (h5.js).
    return (
      <TopLayer
        id="h5-attention-sheet" surface="attention" open={open} wide onClose={close} title={<span translate="no">T-Attention</span>} titleId="h5-attention-title" closeId="h5-attention-close"
        afterTitle={inTitle ? viewToggle : null} extra={<>{countsLine}{searchButton}</>} paperClassName="h5-attention-panel" paperProps={{ 'data-view': view }}
      >
        {contents}
      </TopLayer>
    );
  }
  // A phone: a top layer of 88dvh with its own title row ("The layers" in docs/design/page-navigation.md). It is a modal: Escape, the Android back
  // button (back.mjs), a tap beside it and a swipe up on the grip close it, the edit view first.
  return (
    <TopLayer
      id="h5-attention-sheet" surface="attention" open={open} onClose={close} bar={false} paperClassName="h5-attention-panel" paperProps={{ 'aria-labelledby': 'h5-attention-title' }}
      sub={view === 'desk' ? <DeskSubPage desk={desk} /> : null} onStep={view === 'desk' && (desk.row || desk.selected === STEWARD) ? () => desk.setSelected(null) : undefined}
    >
      {contents}
    </TopLayer>
  );
}
