// The side panel of a chat ("The side panel" in docs/design/claude-chat-page.md): the to-do list, and the sub-agents and background commands, running
// ones first with their time and Stop, finished ones under them. A computer has it beside the session area (which gets narrower: html[data-chat-panel]
// in public/css/h5.css); a phone has the same in a bottom sheet.
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Portal from '@mui/material/Portal';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { confirmAsk, named, t, tfill, keep } from '../common.jsx';
import { openSurfaces } from '../layer-subs.mjs';
import { BottomSheet } from '../BottomSheet.jsx';
import { Icon } from '../Icons.jsx';
import { CHAT_TEXT, TOUCH } from '../theme.mjs';
import { Since } from './Since.jsx';
import { agentReport, duration, panelGroups, taskList, taskType, tokenCount, toolKind, toolLabel, toolSummary } from './chat-format.mjs';
import { Output, Spinner, TodoItem } from './chat-rows.jsx';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const NOTE = { p: 2, fontSize: 12, color: 'text.disabled' };
const HEAD = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minHeight: 36, px: 2, pt: 0.5, fontSize: 12, color: 'text.secondary' };
const STATES = { done: ['check', 'success.light', 'Done'], failed: ['close', 'error.light', 'Failed'], stopped: ['close', 'text.disabled', 'Stopped'] };

const nameOf = (entry, cwd) => (entry.kind === 'agent' && entry.item ? toolSummary(entry.item.name, entry.item.input, cwd).text || toolLabel(entry.item.name) : (entry.task && entry.task.description) || (entry.task && entry.task.id) || '');

const OUTPUT_EVERY_MS = 3000;

// The last lines of a command's output, '' while there are none: of a running one, read again every few seconds while it is shown (not while the page
// is hidden; it stops after three failures, e.g. an engine that has none before the end); of an ended one, read once when its file is known.
function useOutput(entry, output) {
  const [text, setText] = useState(null);
  const command = entry.kind === 'command' && entry.task;
  const live = Boolean(command && entry.state === 'running' && entry.taskId);
  const file = command && entry.task.output_file;
  useEffect(() => {
    if (!live && !file) return undefined;
    let alive = true;
    let timer = 0;
    let failed = 0;
    const read = () => {
      if (live && document.hidden) { timer = setTimeout(read, OUTPUT_EVERY_MS); return; }
      output(entry.taskId).then(answer => { failed = 0; if (alive) setText((answer && answer.output) || ''); }, () => { failed += 1; if (alive && !live) setText(''); })
        .then(() => { if (alive && live && failed < 3) timer = setTimeout(read, OUTPUT_EVERY_MS); });
    };
    read();
    return () => { alive = false; clearTimeout(timer); };
  }, [live, file, entry.taskId, output]);
  return text ? text.replace(/\n$/, '').split('\n').slice(-12).join('\n') : '';
}

// What a task has done: a sub-agent's type, tokens and calls; a command's line and its last output lines.
function Done({ entry, steps, cwd, output }) {
  const tail = useOutput(entry, output);
  const task = entry.task || {};
  const summary = task.summary && (entry.kind === 'agent' ? agentReport(task.summary) : task.summary);
  const command = entry.kind === 'command' && entry.item && typeof entry.item.input?.command === 'string' ? entry.item.input.command : '';
  const about = entry.kind === 'agent' ? [task.agent_type, task.tokens ? `\u2193 ${tokenCount(task.tokens)} tokens` : ''].filter(Boolean).join(' \u00b7 ') : '';
  return (
    <Box className="h5-chat-panel-done" sx={{ px: 1.5, pb: 1 }}>
      {about ? <Box className="h5-chat-panel-about" translate="no" sx={{ minHeight: 24, fontSize: 12, color: 'text.secondary' }}>{about}</Box> : null}
      {command ? <Box className="h5-chat-panel-command" translate="no" sx={{ typography: 'chatMono', color: 'text.primary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mb: 0.5 }}>{`$ ${command}`}</Box> : null}
      {steps.map(step => (
        <Box key={step.key} sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 24, fontSize: 12, color: 'text.secondary' }}>
          <Box component="span" sx={{ flex: '0 0 auto' }}>{toolKind(step.name).verb ? t(toolKind(step.name).verb) : keep(toolLabel(step.name))}</Box>
          <Box component="code" translate="no" sx={{ typography: 'chatMono', ...ELLIPSIS }}>{toolSummary(step.name, step.input, cwd).text}</Box>
        </Box>
      ))}
      {summary ? <Box translate="no" sx={{ typography: 'chatMono', color: 'text.secondary', overflowWrap: 'anywhere' }}>{summary}</Box> : null}
      {tail ? <Output text={tail} expanded /> : null}
      {!steps.length && !summary && !tail ? <Box sx={{ fontSize: 12, color: 'text.disabled' }}>{t('No output yet')}</Box> : null}
    </Box>
  );
}

function TaskRow({ entry, steps, cwd, open, onToggle, stop, output, focus }) {
  const node = useRef(null);
  useEffect(() => { if (focus && node.current) node.current.scrollIntoView({ block: 'nearest' }); }, [focus]);
  const running = entry.state === 'running';
  const [icon, color, label] = STATES[entry.state] || [];
  const name = nameOf(entry, cwd);
  const took = !running && entry.startedAt && entry.endedAt ? duration(entry.endedAt - entry.startedAt, t) : '';
  return (
    <Box ref={node} className="h5-chat-panel-card" data-state={entry.state} data-kind={entry.kind} sx={theme => ({ mx: 1.5, mt: 1, borderRadius: `${theme.chat.radius.card}px`, bgcolor: running ? theme.chat.card : 'transparent' })}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: running ? 40 : 32, pr: running ? 0.5 : 1.5, [TOUCH]: { minHeight: 44 } }}>
        <ButtonBase className="h5-chat-panel-name" aria-expanded={open} title={keep(name)} onClick={onToggle} sx={{ flex: '1 1 auto', minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start', gap: 1, pl: 1.5, textAlign: 'left', ...CHAT_TEXT, borderRadius: 'inherit' }}>
          {running ? <Spinner /> : <Box component="span" role="img" aria-label={t(label)} title={t(label)} sx={{ display: 'inline-flex', flex: '0 0 auto', color }}><Icon name={icon} size={14} /></Box>}
          {entry.kind === 'command' ? <Box component="span" className="h5-chat-panel-kind" translate="no" sx={{ flex: '0 0 auto', color: 'text.disabled' }}>{taskType(entry)}</Box> : null}
          <Box component="span" translate="no" sx={{ fontWeight: running ? 500 : 400, color: running ? 'text.primary' : 'text.secondary', ...ELLIPSIS }}>{name}</Box>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'text.disabled', transform: open ? 'none' : 'rotate(-90deg)' }}><Icon name="down" size={14} /></Box>
        </ButtonBase>
        {running ? <Since at={entry.startedAt} /> : took ? <Box component="span" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.disabled' }}>{took}</Box> : null}
        {running && stop ? (
          <IconButton className="h5-chat-task-stop" {...named(t('Stop'))} onClick={() => stop(entry.taskId)} sx={{ flex: '0 0 auto', width: 32, height: 32, color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}>
            <Box component="span" aria-hidden="true" sx={{ width: '10px', height: '10px', borderRadius: '2px', bgcolor: 'currentColor' }} />
          </IconButton>
        ) : null}
      </Box>
      {open ? <Done entry={entry} steps={steps} cwd={cwd} output={output} /> : null}
    </Box>
  );
}

function Body({ chat, cwd, stopTask, output, focus }) {
  const all = taskList(chat.items, chat.tasks);
  const running = all.filter(entry => entry.state === 'running');
  const { beside, turn } = panelGroups(all);
  const finished = all.filter(entry => entry.state !== 'running').reverse();
  const done = chat.todos.filter(todo => todo.status === 'completed').length;
  const [tab, setTab] = useState(() => (focus || running.length || !chat.todos.length ? 1 : 0));
  const [opened, setOpened] = useState(() => new Set(focus ? [focus.key] : []));
  useEffect(() => { if (focus) { setTab(1); setOpened(was => new Set(was).add(focus.key)); } }, [focus]);
  const stoppable = chat.info && chat.info.stop_task ? running.filter(entry => entry.taskId) : [];
  const stop = stoppable.length ? stopTask : null;
  const askStopAll = async () => {
    const sure = await confirmAsk({
      title: stoppable.length === 1 ? t('Stop the running task?') : tfill('Stop all {1} tasks?', stoppable.length), confirmLabel: t('Stop'), destructive: true,
      ids: { className: 'h5-chat-stop-all-dialog' },
    });
    if (sure) for (const entry of stoppable) stopTask(entry.taskId);
  };
  const toggle = key => setOpened(was => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; });
  const row = entry => (
    <TaskRow key={entry.key} entry={entry} cwd={cwd} open={opened.has(entry.key)} onToggle={() => toggle(entry.key)} stop={entry.taskId ? stop : null} output={output} focus={focus && focus.key === entry.key ? focus : null}
      steps={entry.item ? chat.items.filter(step => step.kind === 'tool' && step.parent === entry.item.id) : []} />
  );
  const label = (words, count) => (count ? `${t(words)} ${count}` : t(words));
  // "Stop all tasks" stops both groups; it stands in the first heading shown.
  const head = (key, words, first) => (
    <Box key={key} className="h5-chat-panel-head" data-group={key} sx={HEAD}>
      <span>{words}</span>
      {first && stoppable.length ? <Button size="small" className="h5-chat-stop-all" onClick={() => void askStopAll()} sx={{ minWidth: 0, [TOUCH]: { minHeight: 44 } }}>{t('Stop all tasks')}</Button> : null}
    </Box>
  );
  // One list, so a card keeps its place in the page when its task moves to the background.
  const runningList = [
    beside.length ? head('beside', tfill('Running {1}', beside.length), true) : null,
    ...beside.map(row),
    turn.length ? head('turn', t('In this turn'), !beside.length) : null,
    ...turn.map(row),
  ];
  return (
    <>
      <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="fullWidth" sx={{ flex: '0 0 auto', borderBottom: 1, borderColor: 'divider' }}>
        <Tab label={label('To-dos', chat.todos.length ? `${done}/${chat.todos.length}` : '')} sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} />
        <Tab label={label('Background tasks', beside.length)} sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} />
      </Tabs>
      <Box className="h5-chat-panel-body" data-tab={tab} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1.5 }}>
        {tab === 0 ? (chat.todos.length ? <Box sx={{ px: 2, pt: 1.5 }}>{chat.todos.map(todo => <TodoItem key={todo.id} status={todo.status} text={todo.content} />)}</Box> : <Box sx={NOTE}>{t('No to-do list')}</Box>) : null}
        {tab === 1 ? (
          <>
            {runningList}
            {finished.length ? (
              <Box className="h5-chat-panel-finished">
                <Box className="h5-chat-panel-head" sx={HEAD}><span>{t('Finished')}</span></Box>
                {finished.map(row)}
              </Box>
            ) : null}
            {!all.length ? <Box sx={NOTE}>{t('No background task')}</Box> : null}
          </>
        ) : null}
      </Box>
    </>
  );
}

// Escape on a computer closes the side panel when the focus is in it, or when nothing else takes the key: no dialog, menu or small surface is open and
// no field (the box, the terminal) has the focus.
function useSidePanelEscape(active, onClose) {
  useEffect(() => {
    if (!active) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]')) return;
      const side = document.querySelector('aside#h5-chat-panel');
      const at = document.activeElement;
      if (!(side && side.contains(at)) && (openSurfaces().length || (at && at.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')))) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });
}

export function ChatPanel({ open, phone, onClose, takeFocus, ...props }) {
  useSidePanelEscape(open && !phone, onClose);
  useEffect(() => {
    if (!open || phone) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [open, phone]);
  if (phone) {
    return (
      <BottomSheet open={open} onClose={onClose} slotProps={{ paper: { id: 'h5-chat-panel', className: 'h5-chat-panel', 'aria-label': t('Activity'), sx: { height: '70dvh', display: 'flex', flexDirection: 'column', backgroundImage: 'none' } } }}>
        <Body {...props} />
      </BottomSheet>
    );
  }
  if (!open) return null;
  return (
    <Portal>
      <Box component="aside" id="h5-chat-panel" className="h5-chat-panel" aria-label={t('Activity')}
        ref={node => { if (node && takeFocus()) node.querySelector('button')?.focus({ preventScroll: true }); }}
        sx={theme => ({ position: 'fixed', top: 0, right: 0, bottom: 0, width: theme.chat.side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary' })}>
        <Box data-window-drag sx={{ flex: '0 0 auto', height: 48, display: 'flex', alignItems: 'center', pl: 2, pr: 1, borderBottom: 1, borderColor: 'divider' }}>
          <Box component="b" sx={{ flex: '1 1 auto', fontSize: 16, fontWeight: 500 }}>{t('Activity')}</Box>
          <IconButton id="h5-chat-panel-close" {...named(t('Close'))} onClick={onClose} sx={{ color: 'text.secondary' }}><Icon name="close" size={20} /></IconButton>
        </Box>
        <Body {...props} />
      </Box>
    </Portal>
  );
}
