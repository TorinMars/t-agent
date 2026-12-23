// The side panel of a chat ("The side panel" in docs/design/claude-chat-page.md): the to-do list, the sub-agents and the background tasks, each a
// short list with its state. A computer has it beside the session area (which gets narrower: html[data-chat-panel] in public/css/h5.css); a phone
// has the same in a bottom sheet.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Portal from '@mui/material/Portal';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { named, t, tfill } from '../common.jsx';
import { BottomSheet } from '../BottomSheet.jsx';
import { Icon } from '../Icons.jsx';
import { subAgents } from './chat-state.mjs';
import { duration, toolKind, toolLabel, toolSummary } from './chat-format.mjs';
import { Spinner, TodoItem } from './chat-rows.jsx';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const NOTE = { p: 2, fontSize: 12, color: 'text.disabled' };

function useNow(on) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

// A card: its mark (running, done, failed), its name and its time, and what is under it.
function Card({ running, failed, name, time, children }) {
  return (
    <Box className="h5-chat-panel-card" sx={theme => ({ mx: 1.5, mt: 1.5, px: 1.5, py: 1, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.card}px` })}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 28, fontSize: 14 }}>
        {running ? <Spinner /> : <Box component="span" sx={{ display: 'inline-flex', color: failed ? 'error.light' : 'success.light' }}><Icon name={failed ? 'close' : 'check'} size={14} /></Box>}
        <Box component="b" translate="no" sx={{ flex: '1 1 auto', fontWeight: 500, ...ELLIPSIS }}>{name}</Box>
        <Box component="span" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.disabled' }}>{time}</Box>
      </Box>
      {children}
    </Box>
  );
}

function Body({ chat, cwd }) {
  const agents = subAgents(chat);
  const active = agents.filter(entry => entry.item.status === 'running');
  const background = chat.tasks.filter(task => task.background || !/agent/i.test(task.type || ''));
  const done = chat.todos.filter(todo => todo.status === 'completed').length;
  const running = active.length || background.some(task => task.status === 'running');
  const now = useNow(running);
  const [tab, setTab] = useState(() => (active.length ? 1 : chat.todos.length ? 0 : background.length ? 2 : 0));
  const label = (words, count) => (count ? `${t(words)} ${count}` : t(words));
  return (
    <>
      <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="fullWidth" sx={{ flex: '0 0 auto', borderBottom: 1, borderColor: 'divider' }}>
        <Tab label={label('To-dos', chat.todos.length ? `${done}/${chat.todos.length}` : '')} sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} />
        <Tab label={label('Sub-agents', active.length)} sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} />
        <Tab label={label('Background tasks', background.filter(task => task.status === 'running').length)} sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} />
      </Tabs>
      <Box className="h5-chat-panel-body" data-tab={tab} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1.5 }}>
        {tab === 0 ? (chat.todos.length ? <Box sx={{ px: 2, pt: 1.5 }}>{chat.todos.map(todo => <TodoItem key={todo.id} status={todo.status} text={todo.content} />)}</Box> : <Box sx={NOTE}>{t('No to-do list')}</Box>) : null}
        {tab === 1 ? (
          <>
            {active.map(({ item, steps }) => (
              <Card key={item.key} running name={toolSummary(item.name, item.input, cwd).text || toolLabel(item.name)} time={item.startedAt ? duration(Math.max(0, now - item.startedAt), t) : ''}>
                {steps.slice(-3).map(step => (
                  <Box key={step.key} sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 26, fontSize: 13, color: 'text.secondary' }}>
                    <Box component="span">{toolKind(step.name).verb ? t(toolKind(step.name).verb) : toolLabel(step.name)}</Box>
                    <Box component="code" translate="no" sx={{ typography: 'chatMono', ...ELLIPSIS }}>{toolSummary(step.name, step.input, cwd).text}</Box>
                  </Box>
                ))}
              </Card>
            ))}
            {!active.length ? <Box sx={NOTE}>{t('No sub-agent is running')}</Box> : null}
            {agents.length > active.length ? <Box className="h5-chat-panel-finished" sx={NOTE}>{tfill('{1} finished sub-agents in this conversation', agents.length - active.length)}</Box> : null}
          </>
        ) : null}
        {tab === 2 ? (background.length ? background.map(task => (
          <Card key={task.id} running={task.status === 'running'} failed={task.status === 'failed' || task.status === 'stopped'} name={task.description || task.id}
            time={task.status === 'running' ? duration(Math.max(0, now - task.started_at), t) : task.ended_at ? duration(task.ended_at - task.started_at, t) : ''}>
            {task.summary ? <Box translate="no" sx={{ typography: 'chatMono', color: 'text.secondary', overflowWrap: 'anywhere' }}>{task.summary}</Box> : null}
          </Card>
        )) : <Box sx={NOTE}>{t('No background task')}</Box>) : null}
      </Box>
    </>
  );
}

export function ChatPanel({ open, phone, chat, cwd, onClose }) {
  useEffect(() => {
    if (!open || phone) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [open, phone]);
  if (phone) {
    return (
      <BottomSheet open={open} onClose={onClose} slotProps={{ paper: { id: 'h5-chat-panel', className: 'h5-chat-panel', 'aria-label': t('Activity'), sx: { height: '70dvh', display: 'flex', flexDirection: 'column', backgroundImage: 'none' } } }}>
        <Body chat={chat} cwd={cwd} />
      </BottomSheet>
    );
  }
  if (!open) return null;
  return (
    <Portal>
      <Box component="aside" id="h5-chat-panel" className="h5-chat-panel" aria-label={t('Activity')}
        sx={theme => ({ position: 'fixed', top: 0, right: 0, bottom: 0, width: theme.chat.side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary' })}>
        <Box sx={{ flex: '0 0 auto', height: 48, display: 'flex', alignItems: 'center', pl: 2, pr: 1, borderBottom: 1, borderColor: 'divider' }}>
          <Box component="b" sx={{ flex: '1 1 auto', fontSize: 16, fontWeight: 500 }}>{t('Activity')}</Box>
          <IconButton id="h5-chat-panel-close" {...named(t('Close'))} onClick={onClose} sx={{ color: 'text.secondary' }}><Icon name="close" size={20} /></IconButton>
        </Box>
        <Body chat={chat} cwd={cwd} />
      </Box>
    </Portal>
  );
}
