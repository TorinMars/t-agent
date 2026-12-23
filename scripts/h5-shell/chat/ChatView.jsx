// The view of a Claude chat session ("The view" in docs/design/claude-chat-page.md): the transcript in its reading column, the running line, what
// waits in the queue, the request that waits for the person, the empty state and the side panel. The composer is the page's own input box (h5.js;
// Terminal.jsx `BottomArea`). Mounted by `createChatView` (chat/chat-mount.jsx) into the terminal area.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import useMediaQuery from '@mui/material/useMediaQuery';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { ChatList, column } from './ChatList.jsx';
import { ChatPanel } from './ChatPanel.jsx';
import { ChatRequest } from './ChatRequest.jsx';
import { ChatRow, Spinner } from './chat-rows.jsx';
import { Since } from './Since.jsx';
import { currentTool, isActive, queuedMessages, toRows } from './chat-state.mjs';
import { AGENT_TOOLS, taskList, toolLabel, toolSummary, workingWords } from './chat-format.mjs';
import { errorSentence } from './chat-api.mjs';

const LINE = { display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1, width: '100%', minWidth: 0, minHeight: 32, textAlign: 'left', fontSize: 14, lineHeight: '20px', color: 'text.secondary', borderRadius: 1, [TOUCH]: { minHeight: 44 } };
const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const DOING = { Bash: 'Running {1}', Read: 'Reading {1}', Edit: 'Editing {1}', MultiEdit: 'Editing {1}', Write: 'Writing {1}', NotebookEdit: 'Editing {1}', Grep: 'Searching {1}', Glob: 'Searching {1}', WebFetch: 'Reading {1}', WebSearch: 'Searching {1}', Agent: 'Sub-agent: {1}', Task: 'Sub-agent: {1}' };
const WAITING = { permission: 'Waiting for your permission', question: 'Waiting for your answer', plan: 'Waiting for you to approve the plan' };
const Waiting = () => <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', width: 10, height: 10, mx: '3px', borderRadius: '50%', bgcolor: 'notice.main' }} />;

// The one line above the composer: what goes on now (the running step, the sub-agents and background tasks at work), or why it stopped. A tap opens
// the panel while such tasks run; on a phone at any time.
function RunningLine({ chat, view, cwd, phone, onPanel }) {
  if (view.unsupported || view.failed) return null;
  if (chat.state === 'error' && chat.error) {
    const signedOut = chat.error.code === 'CHAT_SIGNED_OUT';
    return (
      <Box className="h5-chat-status" role="status" data-state="error" sx={{ ...LINE, color: 'error.main' }}>
        <span>{signedOut ? t('Claude is signed out. Open a Claude terminal session and run /login') : t(chat.error.message || errorSentence(chat.error))}{chat.error.detail ? <span translate="no">{` · ${chat.error.detail}`}</span> : null}</span>
      </Box>
    );
  }
  const running = taskList(chat.items, chat.tasks).filter(entry => entry.state === 'running');
  const working = workingWords(running).map(([words, count]) => tfill(words, count)).join(' \u00B7 ');
  const current = currentTool(chat);
  // A sub-agent is said by the count of the ones at work.
  const tool = current && !AGENT_TOOLS.has(current.name) ? current : null;
  let body = null;
  let state = chat.state;
  if (!view.loading && !view.connected) body = <span>{t('Reconnecting…')}</span>;
  else if (chat.state === 'starting') body = <><Spinner /><span>{t('Starting…')}</span></>;
  else if (chat.state === 'running') {
    const subject = tool ? toolSummary(tool.name, tool.input, cwd).text : '';
    const words = [tool ? tfill(DOING[tool.name] || 'Using {1}', subject || toolLabel(tool.name)) : '', working].filter(Boolean).join(' \u00B7 ');
    body = (
      <>
        <Spinner />
        <Box component="span" sx={ELLIPSIS}>{words ? <span translate="no">{words}</span> : t('Working…')}</Box>
        <Since at={(tool && tool.startedAt) || (working ? running[0].startedAt : chat.turnStartedAt)} />
      </>
    );
  } else if (chat.state === 'waiting') body = <><Waiting /><span>{t(WAITING[chat.pending[0] && chat.pending[0].kind] || 'Waiting for you')}</span></>;
  else if (chat.state === 'stopped') {
    body = <><span>{t('Stopped')}</span><Button size="small" className="h5-chat-continue" onClick={() => document.getElementById('h5-translate-input')?.focus()} sx={{ minHeight: 24, py: 0, px: 0.5, [TOUCH]: { minHeight: 44 } }}>{t('Continue')}</Button></>;
  } else if (working) { body = <><Spinner /><Box component="span" translate="no" sx={ELLIPSIS}>{working}</Box></>; state = 'background'; }
  if (!body) return null;
  const tap = (phone || running.length > 0) && chat.state !== 'stopped';
  return (
    <Box component={tap ? ButtonBase : 'div'} className="h5-chat-status" role="status" data-state={state} {...(tap ? { component: ButtonBase, onClick: onPanel, 'aria-haspopup': 'dialog' } : {})} sx={LINE}>
      {body}
    </Box>
  );
}

// A line of the view's own with Retry: the history that could not be read, or a session that was switched to the terminal.
function Line({ name, text, retry }) {
  return (
    <Box className={name} role="status" sx={theme => ({ ...column(theme), py: 0.5, fontSize: 14, color: 'error.main', display: 'flex', alignItems: 'center', gap: 1 })}>
      <span>{t(text)}</span>
      <Button size="small" onClick={retry}>{t('Retry')}</Button>
    </Box>
  );
}

function Loading({ view, retry }) {
  const text = view.unsupported ? t('This engine needs an update for chat sessions')
    : view.failed ? t(view.failed) : view.loading ? t('Loading…') : '';
  if (!text) return null;
  return (
    <Box className="h5-chat-empty" sx={theme => ({ ...column(theme), py: 1.5, fontSize: 14, color: view.failed || view.unsupported ? 'error.main' : 'text.secondary', display: 'flex', alignItems: 'center', gap: 1 })}>
      <span>{text}</span>
      {view.failed ? <Button size="small" onClick={retry}>{t('Retry')}</Button> : null}
    </Box>
  );
}

const greeting = hour => (hour < 12 ? 'Good morning. What would you like to do today?' : hour < 18 ? 'Good afternoon. What would you like to do today?' : 'Good evening. What would you like to do today?');
// Nothing said yet: the greeting over the composer (which the page moves to the middle; Terminal.jsx).
const Hello = () => (
  <Box className="h5-chat-hello" sx={{ flex: '1 1 0', minHeight: 0, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', px: 2, pb: 3, textAlign: 'center' }}>
    <Box component="h2" sx={{ m: 0, fontWeight: 400, fontSize: { xs: 24, sm: 28 }, lineHeight: 1.3, textWrap: 'balance' }}>{t(greeting(new Date().getHours()))}</Box>
  </Box>
);

// What waits in the server's queue: a chip per message, above the composer.
function Queue({ items, takeBack }) {
  if (!items.length) return null;
  return (
    <Box className="h5-chat-queue" sx={theme => ({ ...column(theme), display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5, pb: 1, maxHeight: '30%', overflow: 'auto' })}>
      {items.map(item => (
        <Box key={item.id} className="h5-chat-queued" sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, maxWidth: '100%', minHeight: 32, pl: 1.5, borderRadius: `${theme.chat.radius.card + 4}px`, bgcolor: theme.chat.bubble, fontSize: 13, [TOUCH]: { minHeight: 44, borderRadius: '22px' } })}>
          <Box component="span" sx={{ flex: '0 0 auto', color: 'primary.main', fontWeight: 600 }}>{t('Queued')}</Box>
          <Box component="span" translate="no" sx={ELLIPSIS}>{item.text || tfill('{1} images', item.images)}</Box>
          <IconButton size="small" className="h5-chat-take-back" {...named(t('Take back'))} onClick={() => takeBack(item.id)} sx={{ flex: '0 0 auto', color: 'text.secondary' }}><Icon name="close" size={15} /></IconButton>
        </Box>
      ))}
    </Box>
  );
}

export function ChatView({ controller, openFile, openChange, openLink, onStatus, edit, panel }) {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const panelOpen = useSyncExternalStore(panel.subscribe, panel.get);
  const panelFocus = useSyncExternalStore(panel.subscribe, panel.focus);
  const phone = !useMediaQuery('(min-width: 900px)', { noSsr: true });
  const { chat } = view;
  const [open, setOpen] = useState(() => new Set());
  const [more, setMore] = useState(() => new Map());
  const rows = useMemo(() => toRows(chat, open), [chat, open]);
  const queued = useMemo(() => queuedMessages(chat), [chat.queue]); // eslint-disable-line react-hooks/exhaustive-deps
  const root = useRef(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!root.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(entries => setHeight(entries[0].contentRect.height));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  // What the header and the composer show of this session.
  const info = chat.info;
  const running = isActive(chat.state);
  const empty = !view.loading && !view.failed && !view.unsupported && !view.switched && chat.loaded && !rows.length && !chat.pending.length && !queued.length && !running;
  const request = chat.pending.length > 0;
  useEffect(() => { onStatus({ running, state: chat.state, info, unsupported: view.unsupported, empty, request, panel: panelOpen }); }, [running, chat.state, info, view.unsupported, empty, request, panelOpen, onStatus]);
  const toggle = useCallback(key => setOpen(was => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; }), []);
  const showMore = useCallback((key, part) => setMore(was => new Map(was).set(key, new Set([...(was.get(key) || []), part]))), []);
  const cwd = (info && info.cwd) || '';
  const retry = useCallback(text => { controller.send({ text }).catch(error => controller.notify(error.message)); }, [controller]);
  const ctx = useMemo(() => ({ open, more, toggle, showMore, cwd, openFile, takeBack: id => controller.takeBack(id), edit, retry, openChange, openInPanel: panel.show }), [open, more, toggle, showMore, cwd, openFile, controller, edit, retry, openChange, panel]);
  const stopTask = useCallback(id => { void controller.stopTask(id); }, [controller]);
  const output = useCallback(id => controller.api.output(id), [controller]);
  const older = useCallback(() => { void controller.older(); }, [controller]);
  const renderRow = useCallback(row => <ChatRow row={row} ctx={ctx} />, [ctx]);
  const footer = <Box sx={{ pb: 1.5 }}><RunningLine chat={chat} view={view} cwd={cwd} phone={phone} onPanel={panel.toggle} /></Box>;
  // One handler for every link drawn in the chat (the request card and the side panel included): h5.js decides, as for the terminal.
  const click = event => {
    const link = event.target.closest && event.target.closest('a[href]');
    if (link && openLink) openLink(event, link.getAttribute('href'));
  };
  return (
    <Box ref={root} onClick={click} className="h5-chat-root" data-state={chat.state} data-empty={empty || undefined} sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, color: 'text.primary' }}>
      <Loading view={view} retry={() => controller.retry()} />
      {view.olderFailed ? <Line name="h5-chat-history-failed" text={view.olderFailed} retry={() => { void controller.retryOlder(); }} /> : null}
      {view.switched ? <Line name="h5-chat-switched" text="This session is a terminal session now" retry={() => controller.retry()} /> : null}
      {empty ? <Hello /> : view.unsupported ? null : <ChatList rows={rows} sends={chat.sends} renderRow={renderRow} onReachTop={older} footer={footer} />}
      <Queue items={queued} takeBack={id => controller.takeBack(id)} />
      <ChatRequest pending={chat.pending} cwd={cwd} viewHeight={height} respond={(id, body) => controller.respond(id, body)} />
      <ChatPanel open={panelOpen} phone={phone} chat={chat} cwd={cwd} onClose={panel.close} focus={panelFocus} stopTask={stopTask} output={output} />
    </Box>
  );
}
