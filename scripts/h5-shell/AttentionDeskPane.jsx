// One task on the desk of T-Attention ("The task pane" in docs/design/attention-desk.md): the header with the More menu and the parts, the block that
// asks or reports, the thread and the speak box. On a computer it is the right part of the desk, on a phone the sub-page of the layer. The rules are
// attention-desk-model.mjs, the requests attention-desk-feed.mjs and the step 1 row actions (attention-actions.jsx); nothing here is invented: a
// part of an ask or a report that the task does not have is not drawn.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { alpha, useTheme } from '@mui/material/styles';
import { named, t, tfill, keep, deviceText } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { DeviceTag } from './TaskDrawer.jsx';
import { ActionButton } from './AskCard.jsx';
import { canLater, pageAsk, retryOf, cardButtons, isDefaultText } from './attention-ask-model.mjs';
import { StateChip } from './AttentionDense.jsx';
import { Words } from './AttentionDialogs.jsx';
import { StateSquare } from './SessionIndicator.jsx';
import { sessionLook } from './session-look.mjs';
import { copyText } from './copy-text.mjs';
import { Held } from './held-dialog.jsx';
import { PickTimeDialog } from './AttentionLater.jsx';
import { undoOn } from './undoable-delete.mjs';
import { itemText } from './keep.mjs';
import { childrenOf, contextOf, engineOf, keyOf, safeLink, thenOf, whenChoices } from './attention-model.mjs';
import { isUnsent } from './attention-assignees-model.mjs';
import { NotSent } from './AttentionAssignees.jsx';
import { canSend, deskThread, hasSession, leadOption, personName, stateWord, storedAsk, storedReport, waitedParts, WAITED_WORDS, kindOf } from './attention-desk-model.mjs';
import { DeskThread, SpeakBox } from './AttentionDeskThread.jsx';
import { canAsk } from './attention-steward-model.mjs';
import { useSteward } from './AttentionSteward.jsx';

const STATE_WORDS = {
  'waits for you': 'waits for you', reported: 'reported', working: 'working', idle: 'idle', 'not started': 'not started', mine: 'mine', scheduled: 'scheduled', done: 'finished',
};
const PLAIN = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const HEADING = theme => ({ typography: 'caption', fontSize: theme.desk.heading, fontWeight: 500, color: 'text.secondary', mb: 0.5 });
const BUTTON = { minHeight: 32, [TOUCH]: { minHeight: 44, minWidth: 44 } };

export const engineName = (ctx, item) => deviceText(ctx.tagOf(engineOf(item)) || { key: engineOf(item), label: engineOf(item) });
// Why a line, a tick or an option cannot be sent from here, or ''.
export const elsewhere = (ctx, item) => (canSend(item) ? '' : tfill('Open T-Attention on {1} to answer this task', keep(engineName(ctx, item))));

export const waitedText = (iso, now) => {
  const [kind, count] = waitedParts(iso, now);
  // Filled in before it is translated: a template this short matches numbers only.
  return kind ? t(WAITED_WORDS[kind].replace('{1}', count)) : '';
};

function Part({ title, children, className = '' }) {
  return (
    <Box className={`h5-desk-part ${className}`.trim()} sx={{ mb: 1.5 }}>
      {title ? <Box sx={HEADING}>{t(title)}</Box> : null}
      {children}
    </Box>
  );
}
const Actions = ({ children, hint = '' }) => (
  <Box className="h5-desk-actions" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 2 }}>
    {children}
    {hint ? <Box component="span" className="h5-desk-hint" sx={{ typography: 'caption', color: 'text.secondary' }}>{hint}</Box> : null}
  </Box>
);
const Bullets = ({ lines }) => (
  <Box component="ul" sx={{ m: 0, pl: 2.25 }}>{lines.map((line, index) => <Box component="li" key={index} translate="no" sx={PLAIN}>{line}</Box>)}</Box>
);

// The label of a kind, as the List's ask has it (`theme.ask`).
export function KindLabel({ kind }) {
  return (
    <Box
      component="span" className="h5-desk-kind"
      sx={theme => ({
        flex: '0 0 auto', boxSizing: 'border-box', height: theme.ask.label, px: 0.75, border: 1, borderRadius: 1, display: 'inline-flex', alignItems: 'center',
        fontSize: theme.ask.labelSize, fontWeight: 600, lineHeight: 1, color: `${kind.tone}.light`, borderColor: `${kind.tone}.main`,
      })}
    >{t(kind.label)}</Box>
  );
}

// A menu of the assignees: "Hand out" of a task of one's own or of a due reminder. With none it is disabled and says why.
function HandOut({ assignees, variant = 'text', busy, onPick }) {
  const [anchor, setAnchor] = useState(null);
  const none = !assignees.length;
  return (
    <>
      <Button
        className="h5-desk-handout" data-action="hand-out" size="small" variant={variant} disabled={busy || none} title={none ? t('Add an assignee first') : undefined}
        aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)} sx={BUTTON}
      >{t('Hand out')}</Button>
      {none ? <Box component="span" sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Add an assignee first')}</Box> : null}
      <Menu className="h5-desk-handout-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': t('Hand to\u2026') } }}>
        {assignees.map(entry => <MenuItem key={entry.id} className="h5-desk-handout-choice" data-assignee={entry.id} onClick={() => { setAnchor(null); onPick(entry); }} translate="no">{entry.name}</MenuItem>)}
      </Menu>
    </>
  );
}

// "Remind me" of a task of one's own: the times of the quick add's "When".
function RemindMe({ busy, onPick }) {
  const [anchor, setAnchor] = useState(null);
  const [picking, setPicking] = useState(false);
  const choices = useMemo(() => (anchor ? whenChoices(new Date()) : []), [anchor]);
  const close = () => setAnchor(null);
  return (
    <>
      <Button className="h5-desk-action h5-desk-remind" data-action="remind" size="small" disabled={busy} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)} sx={BUTTON}>{t('Remind me')}</Button>
      <Menu className="h5-desk-remind-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={close}>
        {choices.map(choice => <MenuItem key={choice.id} className="h5-desk-remind-choice" data-choice={choice.id} onClick={() => { close(); onPick(choice.at); }}>{t(choice.label)}</MenuItem>)}
        <MenuItem className="h5-desk-remind-choice" data-choice="pick" onClick={() => { close(); setPicking(true); }}>{t('Pick\u2026')}</MenuItem>
      </Menu>
      <Held value={picking}>
        {(shown, held) => <PickTimeDialog title="When" confirm="Set" initial={new Date(Date.now() + 3600000)} onCancel={() => setPicking(false)} onPick={at => { setPicking(false); onPick(at); }} held={held} id="h5-desk-remind-pick" />}
      </Held>
    </>
  );
}

// ---- The block ----
function AskBlock({ ctx, row, ask, onOption, busy, reason }) {
  const [plan, setPlan] = useState(false);
  const lead = leadOption(ask.options);
  return (
    <>
      <Part title="You are asked"><Box className="h5-desk-question" translate="no" sx={theme => ({ ...PLAIN, fontSize: theme.desk.question, fontWeight: 700, lineHeight: 1.47 })}>{ask.question}</Box></Part>
      {ask.why ? <Part title="Why it asks"><Box translate="no" sx={PLAIN}>{ask.why}</Box></Part> : null}
      {ask.plan ? (
        <Part>
          <Button className="h5-desk-plan" size="small" aria-expanded={plan} onClick={() => setPlan(value => !value)} startIcon={<Box component="span" sx={{ display: 'inline-flex', transform: plan ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>} sx={{ ...BUTTON, ml: -1, minHeight: 24 }}>{t('Show plan')}</Button>
          {plan ? <Box className="h5-desk-plan-text" translate="no" sx={{ ...PLAIN, color: 'text.secondary' }}>{ask.plan}</Box> : null}
        </Part>
      ) : null}
      {ask.options.length ? (
        <Part title="Options">
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            {ask.options.map((option, index) => (
              <Box key={index} className="h5-desk-option" sx={{ display: 'grid', gridTemplateColumns: ctx.side ? '168px 1fr' : '1fr', alignItems: 'center', columnGap: 1.5, rowGap: 0.25, minHeight: 36 }}>
                <Box>
                  <Button
                    className={`h5-desk-option-button${index === lead ? ' h5-desk-main' : ''}`} data-option={index} variant={index === lead ? 'contained' : 'text'} size="small" disabled={busy || Boolean(reason)} title={reason || undefined}
                    onClick={() => onOption(index, option)} translate="no" sx={{ ...BUTTON, maxWidth: '100%', textAlign: 'left' }}
                  >{option.label}</Button>
                  {!ctx.side && option.recommended ? <Recommended sx={{ ml: 1 }} /> : null}
                </Box>
                <Box sx={{ typography: 'caption', color: 'text.secondary', display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap' }}>
                  {ctx.side && option.recommended ? <Recommended /> : null}
                  {option.then ? <Box component="span" translate="no" sx={PLAIN}>{option.then}</Box> : null}
                </Box>
              </Box>
            ))}
          </Box>
        </Part>
      ) : null}
      {ask.unanswered ? <Part title="If you do not answer"><Box translate="no" sx={{ ...PLAIN, color: 'text.secondary' }}>{ask.unanswered}</Box></Part> : null}
      {!ask.options.length && !reason ? <Box sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Write your answer below.')}</Box> : null}
    </>
  );
}
const Recommended = ({ sx }) => (
  <Box component="span" className="h5-desk-recommended" sx={{ px: 0.75, borderRadius: 1, fontSize: 11, color: 'primary.light', bgcolor: theme => alpha(theme.palette.primary.main, 0.16), ...sx }}>{t('Recommended')}</Box>
);

// The ask of a task without stored parts (a session's own wait, an older command, a sign-in check, an error): the buttons AskCard gives it.
function PlainAsk({ ctx, row }) {
  const item = row.lead;
  const session = ctx.sessionFor(item);
  const later = ctx.laterOf(item);
  const found = pageAsk(item, { session, later: Boolean(later) || canLater(item, ctx.state.sources) });
  const names = ctx.retryNames(item);
  const retry = retryOf(names);
  if (!found) return null;
  const text = item.source === 'restart' ? itemText(item, found.text, t) : isDefaultText(found.text) ? t(found.text) : found.text;
  return (
    <>
      <Part title="You are asked"><Box className="h5-desk-question" translate="no" sx={{ ...PLAIN, fontSize: 15, fontWeight: 500 }}>{text}</Box></Part>
      {found.detail ? (
        <Box
          translate="no"
          sx={theme => (found.detail_kind === 'command'
            ? { px: 1, py: 0.75, borderRadius: 1, bgcolor: theme.ask.code, fontFamily: theme.ask.mono, fontSize: 12, lineHeight: 1.5, wordBreak: 'break-all', ...PLAIN }
            : { typography: 'caption', color: 'text.secondary', ...PLAIN })}
        >{itemText(item, found.detail, t)}</Box>
      ) : null}
      <Actions>
        {cardButtons(found, retry).map(button => (
          <ActionButton
            key={button.id} button={button} item={item} busy={ctx.busy.has(keyOf(item))} actionClass={`h5-desk-action${button.variant === 'contained' ? ' h5-desk-main' : ''}`}
            onAction={(id, event) => ctx.ask(item, id, { session, later, event })}
          />
        ))}
        {names.filter(name => name !== retry).map(name => <Button key={name} className="h5-desk-action" data-action={name.toLowerCase().replace(/ /g, '-')} size="small" onClick={() => ctx.act(item, name)} sx={BUTTON}>{t(name)}</Button>)}
      </Actions>
    </>
  );
}

function Needs({ ctx, item, report, onProblem }) {
  const reason = elsewhere(ctx, item);
  const locked = Boolean(reason);
  return (
    <Part title="Needs you" className="h5-desk-needs">
      {!report.needs.length ? <Box sx={{ color: 'text.secondary' }}>{t('Nothing.')}</Box> : report.needs.map((step, index) => (
        <Box key={index} className="h5-desk-step" sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 28, [TOUCH]: { minHeight: 44 } }}>
          <Checkbox
            className="h5-desk-tick" size="small" checked={Boolean(step.done)} disabled={locked} title={reason || undefined} onChange={event => ctx.feed.check(item, index, event.target.checked)}
            slotProps={{ input: { 'aria-label': step.text } }} sx={{ p: 0.25, ml: -0.25, [TOUCH]: { width: 44, height: 44 } }}
          />
          <Box component="span" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, ...PLAIN, color: step.done ? 'text.disabled' : 'text.primary' }}>{step.text}</Box>
          {!step.done && !locked && onProblem ? <Button className="h5-desk-problem" size="small" onClick={() => onProblem(index, step.text)} sx={{ ...BUTTON, minHeight: 24, flex: '0 0 auto' }}>{t('Problem')}</Button> : null}
        </Box>
      ))}
    </Part>
  );
}

function ReportBlock({ ctx, item, report, onProblem }) {
  return (
    <>
      <Part title="Conclusion"><Box className="h5-desk-conclusion" translate="no" sx={theme => ({ ...PLAIN, fontSize: theme.desk.question, fontWeight: 500 })}>{report.conclusion}</Box></Part>
      {report.did.length ? <Part title="What was done"><Bullets lines={report.did} /></Part> : null}
      {report.verified.length ? <Part title="Verified"><Bullets lines={report.verified} /></Part> : null}
      {report.unverified.length ? <Part title="Not verified"><Bullets lines={report.unverified} /></Part> : null}
      <Needs ctx={ctx} item={item} report={report} onProblem={onProblem} />
      {report.outputs.length ? (
        <Part title="Output">
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {report.outputs.map((output, index) => {
              const link = output.url ? safeLink(output.url) : null;
              return (
                <Chip
                  key={index} className="h5-desk-output" label={<span translate="no">{output.label}</span>} size="small" variant="outlined" clickable={Boolean(link)}
                  {...(link ? { component: 'a', href: link.url, ...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}) } : {})} sx={{ maxWidth: '100%', [TOUCH]: { height: 32 } }}
                />
              );
            })}
          </Box>
        </Part>
      ) : null}
    </>
  );
}

function Block({ ctx, row, mode, setMode, focusSpeak, busy, onOption }) {
  const item = row.lead;
  const ask = storedAsk(item);
  const report = storedReport(item);
  const review = item.status === 'review';
  const reason = elsewhere(ctx, item);
  const readonly = Boolean(item.copy); // a read copy: its changes go to its engine when it is back
  const later = ctx.laterOf(item);
  const run = name => ctx.act(item, name);
  const confirmLabel = report && report.needs.length ? 'All pass' : 'Got it';
  const allTicked = !report || report.needs.every(step => step.done);
  const laterButton = later ? <Button className="h5-desk-later" data-action="later" size="small" disabled={busy} onClick={later} sx={BUTTON}>{t('Later')}</Button> : null;
  const reviewActions = (
    <Actions hint={!allTicked ? (reason || t('Tick every step first')) : ''}>
      <Button className="h5-desk-main h5-desk-action" data-action="confirm" size="small" variant="contained" disabled={busy || !allTicked} onClick={() => run('Confirm')} sx={BUTTON}>{t(confirmLabel)}</Button>
      {report && report.needs.length ? laterButton : (
        <>
          <Button className="h5-desk-action" data-action="say-more" size="small" disabled={Boolean(reason) || !hasSession(item)} title={reason || undefined} onClick={() => { setMode(null); focusSpeak(); }} sx={BUTTON}>{t('Say more')}</Button>
          <Button className="h5-desk-action" data-action="send-back" size="small" disabled={busy || readonly} onClick={() => { if (hasSession(item) && !reason) { setMode({ kind: 'send_back' }); focusSpeak(); } else ctx.rows.sendBack(item); }} sx={BUTTON}>{t('Send back')}</Button>
        </>
      )}
    </Actions>
  );
  let content = null;
  if (row.section === 'turn') {
    if (ask) content = <AskBlock ctx={ctx} row={row} ask={ask} busy={busy} reason={reason} onOption={onOption} />;
    else if (review) {
      content = (
        <>
          {report ? <ReportBlock ctx={ctx} item={item} report={report} onProblem={reason || !hasSession(item) ? null : (step, text) => { setMode({ kind: 'problem', step, stepText: text }); focusSpeak(); }} /> : (
            <Part title="Conclusion"><Box className="h5-desk-conclusion" translate="no" sx={{ ...PLAIN, fontSize: 15, fontWeight: 500 }}>{item.result || item.attention_reason || t('Finished. Check it and confirm.')}</Box></Part>
          )}
          {reviewActions}
        </>
      );
    } else if (item.status === 'todo' && item.schedule_state === 'due') {
      content = (
        <>
          <Part title="It is time"><Box translate="no" sx={PLAIN}>{String(item.notes || '').split('\n').slice(0, 6).join('\n').trim()}</Box></Part>
          <Actions>
            <Button className="h5-desk-main h5-desk-action" data-action="mark-as-done" size="small" variant="contained" disabled={busy} onClick={() => run('Mark as done')} sx={BUTTON}>{t('Mark as done')}</Button>
            {laterButton}
            {reason ? null : <HandOut assignees={ctx.assignees} busy={busy} onPick={assignee => void ctx.feed.handout(item, assignee)} />}
          </Actions>
        </>
      );
    } else if (item.status === 'failed') {
      content = (
        <>
          <Part title="It stopped with an error.">{item.attention_reason ? <Box translate="no" sx={PLAIN}>{item.attention_reason}</Box> : null}</Part>
          <Actions>
            {retryOf(ctx.retryNames(item)) ? <Button className="h5-desk-main h5-desk-action" data-action="retry" size="small" variant="contained" disabled={busy} onClick={() => ctx.rows.runNow(item)} sx={BUTTON}>{t(retryOf(ctx.retryNames(item)))}</Button> : null}
            <Button className={`h5-desk-action${retryOf(ctx.retryNames(item)) ? '' : ' h5-desk-main'}`} data-action="mark-as-done" size="small" variant={retryOf(ctx.retryNames(item)) ? 'text' : 'contained'} disabled={busy} onClick={() => run('Mark as done')} sx={BUTTON}>{t('Mark as done')}</Button>
          </Actions>
        </>
      );
    } else content = <PlainAsk ctx={ctx} row={row} />;
  } else if (row.section === 'mine') {
    content = (
      <>
        {item.notes ? <Box className="h5-desk-notes" translate="no" sx={PLAIN}>{item.notes}</Box> : <Box sx={{ color: 'text.secondary' }}>{t('No notes')}</Box>}
        <Actions>
          {reason ? null : <HandOut assignees={ctx.assignees} variant="contained" busy={busy} onPick={assignee => void ctx.feed.handout(item, assignee)} />}
          <Button className="h5-desk-action" data-action="mark-as-done" size="small" disabled={busy} onClick={() => run('Mark as done')} sx={BUTTON}>{t('Mark as done')}</Button>
          {ctx.canRemind(item) ? <RemindMe busy={busy} onPick={at => void ctx.remind(item, at)} /> : null}
        </Actions>
      </>
    );
  } else if (row.section === 'scheduled') {
    const line = ctx.lineOf(item);
    content = (
      <>
        {line ? <Box className="h5-desk-schedule" sx={{ mb: 1 }}><Words tokens={line.parts} /></Box> : null}
        {item.notes ? <Box translate="no" sx={{ ...PLAIN, color: 'text.secondary' }}>{item.notes}</Box> : null}
        <Actions><Button className="h5-desk-action" data-action="edit" size="small" variant="contained" onClick={() => ctx.onEdit(keyOf(item))} sx={BUTTON}>{t('Edit details')}</Button></Actions>
      </>
    );
  } else if (row.section === 'done') {
    content = report ? <ReportBlock ctx={ctx} item={item} report={report} onProblem={null} /> : (
      <Part title="Conclusion"><Box translate="no" sx={PLAIN}>{item.result || item.attention_reason || t('Finished.')}</Box></Part>
    );
  }
  if (!content) return null;
  const time = waitedText((ask && ask.at) || (report && review && report.at) || item.updated_at);
  return (
    <Box
      className="h5-desk-block" data-section={row.section}
      sx={theme => ({ p: `${theme.desk.blockPad}px`, borderRadius: `${theme.desk.blockRadius}px`, bgcolor: 'background.paper', backgroundImage: theme.palette.mode === 'dark' ? `linear-gradient(${alpha(theme.palette.common.white, 0.05)}, ${alpha(theme.palette.common.white, 0.05)})` : 'none' })}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, typography: 'caption', color: 'text.secondary', minHeight: 18 }}>
        {row.section === 'turn' ? <KindLabel kind={kindOf(item)} /> : null}
        {row.section === 'turn' && time ? <span>{time}</span> : null}
        {keyOf(item) !== row.key ? <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</Box> : null}
      </Box>
      {content}
    </Box>
  );
}

// ---- The header ----
export function More({ ctx, row }) {
  const [anchor, setAnchor] = useState(null);
  const item = row.lead;
  const session = ctx.sessionFor(item);
  const resume = ctx.jumpBackOf(item);
  const close = () => setAnchor(null);
  const pick = fn => () => { close(); fn(); };
  const remove = async () => {
    const root = row.item;
    const key = keyOf(root);
    // What asks first (sub-tasks, a copy, a script, an engine without Undo) is deleted in the edit view, which asks.
    if (childrenOf(ctx.items, root).length || root.copy || (thenOf(root) || {}).kind === 'script' || undoOn(ctx.state.sources, engineOf(root), 'attention-task') === false) { ctx.onEdit(key); return; }
    try {
      await ctx.ui.undoableDelete.run({ text: t('Task deleted'), remove: () => ctx.ui.actions.attentionDeleteUndoable(key), restore: () => ctx.ui.actions.attentionUndoDelete(key), fallback: { open: () => ctx.onEdit(key) } });
    } catch { ctx.ui.notify(t('Could not delete'), 'error'); }
  };
  return (
    <>
      <IconButton className="h5-desk-more" {...named(t('More'))} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)} sx={{ flex: '0 0 auto' }}><Icon name="taskMore" size={20} /></IconButton>
      <Menu className="h5-desk-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={close}>
        <MenuItem className="h5-desk-edit" onClick={pick(() => ctx.onEdit(keyOf(row.item)))}>{t('Edit details')}</MenuItem>
        {session ? <MenuItem className="h5-desk-open-session" onClick={pick(() => ctx.jump(item, session))}>{t('Open session')}</MenuItem> : null}
        {resume && resume.kind === 'copy' ? <MenuItem className="h5-desk-copy-resume" onClick={pick(() => { void copyText(resume.command).then(ok => ctx.ui.notify(t(ok ? 'Resume command copied' : 'Could not copy. Select the text and copy it by hand'), 'success')); })}>{t('Copy resume command')}</MenuItem> : null}
        <MenuItem className="h5-desk-delete" onClick={pick(() => void remove())} sx={{ color: 'error.main' }}>{t('Delete')}</MenuItem>
      </Menu>
    </>
  );
}

function Parts({ ctx, row }) {
  const [open, setOpen] = useState(false);
  if (!row.parts.length) return null;
  return (
    <Box className="h5-desk-parts" sx={{ mb: 1.5 }}>
      <ButtonBase className="h5-desk-parts-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)} sx={{ gap: 0.5, typography: 'caption', color: 'text.secondary', borderRadius: 1, minHeight: 24, [TOUCH]: { minHeight: 44 } }}>
        <Box component="span" sx={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>
        {tfill('Parts: {1}', row.parts.length)}
      </ButtonBase>
      {open ? row.parts.map(({ item, depth }) => (
        <ButtonBase
          key={keyOf(item)} className="h5-desk-part-row" data-id={item.id} onClick={() => ctx.onEdit(keyOf(item))}
          sx={{ display: 'flex', width: '100%', justifyContent: 'flex-start', alignItems: 'center', gap: 1, pl: (depth - 1) * 2 + 2, pr: 1, minHeight: 32, [TOUCH]: { minHeight: 44 }, borderRadius: 1, textAlign: 'left' }}
        >
          <StateChip status={item.status} />
          <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</Box>
        </ButtonBase>
      )) : null}
    </Box>
  );
}

// Who is on a task: the assignee column's small tile with a person in it, the session's state its border.
export function PersonTile({ session }) {
  const theme = useTheme();
  return (
    <StateSquare
      className="h5-desk-tile" size={theme.desk.tile} look={session && session.status ? sessionLook(session) : null} data-state={session ? session.status || undefined : undefined}
      sx={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'text.secondary' }}
    ><Icon name="user" size={12} /></StateSquare>
  );
}

export function TaskHeader({ ctx, row, title = true, more = true }) {
  const item = row.lead;
  const session = ctx.sessionFor(item);
  const word = stateWord(row, { activity: session ? session.status : null });
  const person = personName(item, ctx.assignees, session, entry => entry.title || t('Session'));
  const tag = contextOf(item).command && contextOf(item).command.tag;
  const engine = ctx.tagOf(engineOf(row.item));
  return (
    <Box className="h5-desk-head" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 1.5 }}>
      <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
        {title ? (
          <Box component="h3" className="h5-desk-title" translate="no" title={row.item.title} sx={theme => ({ m: 0, mb: 0.5, fontSize: theme.desk.title, fontWeight: 500, lineHeight: 1.375, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' })}>
            {itemText(row.item, row.item.title, t)}
          </Box>
        ) : null}
        <Box className="h5-desk-state" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, typography: 'caption', color: 'text.secondary' }}>
          {session ? <PersonTile session={session} /> : null}
          <span>{person ? <span translate="no">{person}</span> : null}{person ? ' \u00b7 ' : ''}<span className="h5-desk-state-word">{t(STATE_WORDS[word])}</span></span>
          {tag ? <Box component="span" translate="no" sx={{ px: 0.75, borderRadius: 1, bgcolor: 'action.selected' }}>{tag}</Box> : null}
          {engine ? <DeviceTag device={engine} /> : null}
          {row.item.copy ? <Box component="span" sx={{ color: 'warning.light' }}>{tfill('{1} is offline', keep(engineName(ctx, row.item)))}</Box> : null}
          {isUnsent(item) ? <NotSent ui={ctx.ui} item={item} itemKeyName={keyOf(item)} sx={BUTTON} /> : null}
        </Box>
      </Box>
      {more ? <More ctx={ctx} row={row} /> : null}
    </Box>
  );
}

// The thread and the speak box, the block and the header of one row. `layout`: 'pane' (a computer, its own scroll and the speak box at the bottom) or
// 'page' (the phone's sub-page: the same, without the title, which is in its bar). `speakRef` is the field the keys focus.
export function DeskTask({ ctx, row, speakRef, title = true, more = true }) {
  const theme = useTheme();
  const item = row.lead;
  const key = keyOf(item);
  const feed = ctx.feed;
  const store = useSyncExternalStore(feed.subscribe, feed.get, feed.get);
  const [mode, setMode] = useState(null);
  // "Ask the steward instead": the box asks the steward about this task; a task without a session has the box only in this form.
  const [steward, stewards] = useSteward(ctx.ui);
  const [wantsSteward, setWantsSteward] = useState(false);
  useEffect(() => { setMode(null); setWantsSteward(false); }, [key]);
  useEffect(() => { if (mode) setWantsSteward(false); }, [mode]);
  const detail = store.details[key];
  // Read when it is selected and again when a change of it arrives.
  useEffect(() => { void feed.load(item); }, [key, item.updated_at, item.thread_rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const asked = steward.asked[key];
  const lines = useMemo(() => deskThread(item, detail && detail.events, asked), [item, detail, asked]);
  const pending = store.pending[key] || [];
  const session = ctx.sessionFor(item);
  const person = personName(item, ctx.assignees, session, entry => entry.title || t('Session'));
  const name = person || t('the assignee');
  const speaks = hasSession(item) && canSend(item);
  const askable = canSend(item) && canAsk(steward.steward);
  const toSteward = askable && (!hasSession(item) || wantsSteward);
  const switchedOff = canSend(item) && Boolean(steward.steward && steward.steward.set_up && !steward.steward.enabled && steward.steward.state !== 'missing');
  const reason = elsewhere(ctx, item);
  const ask = storedAsk(item);
  const busy = ctx.busy.has(key);
  const field = useRef(null);
  const focusSpeak = () => { setWantsSteward(false); const node = (speakRef || field).current; if (node) node.focus(); };
  // An ask without options is answered in words: the box takes the focus.
  useEffect(() => { if (ask && !ask.options.length && speaks && !ctx.touch) focusSpeak(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async (text, via) => {
    const sendBack = mode && (mode.kind === 'send_back' || mode.kind === 'problem');
    const problem = mode && mode.kind === 'problem' ? `${tfill('Problem with step {1}', mode.step + 1)}: ${mode.stepText}\n` : '';
    const body = { text: `${problem}${text}`, via, ...(sendBack ? { send_back: true } : {}) };
    const ok = await ctx.say(row, body, { name, shown: body.text });
    if (ok) setMode(null);
    return ok;
  };
  const askSteward = (text, via) => stewards.ask(item, key, text, via);
  const option = (index, chosen) => void ctx.say(row, { option: index, via: 'text' }, { name, shown: chosen.label });
  const placeholder = mode && mode.kind === 'problem' ? t('What is wrong with this step?') : mode && mode.kind === 'send_back' ? t('What is not right?')
    : ask ? tfill('Answer {1}\u2026', keep(name)) : row.section === 'done' ? t('Say more to open it again\u2026') : tfill('Ask {1}, or give an instruction\u2026', keep(name));
  return (
    <Box className="h5-desk-task" data-key={key} sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box className="h5-desk-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: ctx.side ? `${theme.desk.gutter}px` : 1.5, pt: 1.5, pb: 1 }}>
        <Box sx={{ maxWidth: theme.desk.reading, fontSize: 13, lineHeight: 1.5 }}>
          <TaskHeader ctx={ctx} row={row} title={title} more={more} />
          <Parts ctx={ctx} row={row} />
          <Block ctx={ctx} row={row} mode={mode} setMode={setMode} focusSpeak={focusSpeak} busy={busy} onOption={option} />
          {detail && detail.failed ? <Box sx={{ mt: 1.5, typography: 'caption', color: 'warning.light' }}>{t('Could not read the history')}</Box> : null}
          <DeskThread lines={lines} pending={pending} />
          {reason && (hasSession(item) || ask) ? (
            <Box className="h5-desk-elsewhere" sx={{ mt: 1.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, typography: 'caption', color: 'text.secondary' }}>
              <span>{reason}</span>
              {session ? <Button className="h5-desk-open-session-line" size="small" onClick={() => ctx.jump(item, session)} sx={BUTTON}>{t('Open session')}</Button> : null}
            </Box>
          ) : null}
        </Box>
      </Box>
      {speaks || toSteward || switchedOff ? (
        <Box sx={{ flex: '0 0 auto', px: ctx.side ? `${theme.desk.gutter}px` : 1.5 }}>
          <Box sx={{ maxWidth: theme.desk.reading }}>
            {toSteward ? (
              <SpeakBox
                key={`steward:${key}`} feed={feed} draftKey={`steward:${key}`} inputRef={speakRef || field} touch={ctx.touch} placeholder={t('Ask the steward about this task\u2026')} onSend={askSteward}
                chip={(
                  <Box sx={{ mb: 0.5 }}>
                    <Chip className="h5-desk-steward-chip" size="small" variant="outlined" label={t('To the steward')} onDelete={speaks ? () => setWantsSteward(false) : undefined} />
                  </Box>
                )}
              />
            ) : speaks ? (
              <SpeakBox
                key={key} feed={feed} draftKey={key} inputRef={speakRef || field} touch={ctx.touch} placeholder={placeholder} mode={mode} onClearMode={() => setMode(null)} onSend={send}
                hint={ctx.touch ? '' : tfill('Enter sends \u00b7 {1} reads it at the next step', keep(name))}
              />
            ) : null}
            {switchedOff ? (
              <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, typography: 'caption', color: 'text.secondary' }}>
                <Button className="h5-desk-ask-steward" size="small" disabled sx={{ ml: -0.5, minHeight: 24, typography: 'caption', fontWeight: 500, [TOUCH]: { minHeight: 44 } }}>{t('Ask the steward instead')}</Button>
                <span className="h5-desk-steward-off">{t('The steward is switched off (\u201cStop waking it\u201d).')}</span>
              </Box>
            ) : null}
            {speaks && askable && !toSteward ? (
              <Button className="h5-desk-ask-steward" size="small" onClick={() => { setMode(null); setWantsSteward(true); }} sx={{ ml: -0.5, minHeight: 24, typography: 'caption', fontWeight: 500, [TOUCH]: { minHeight: 44 } }}>{t('Ask the steward instead')}</Button>
            ) : null}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
