// The view of a Claude chat session ("The view" in docs/design/claude-chat-page.md): the transcript, the request that waits for the person and the
// status line. The composer is the page's own input box (h5.js). Mounted by `mountChat` (chat/chat-mount.jsx) into the terminal area.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { ChatList } from './ChatList.jsx';
import { ChatRequest } from './ChatRequest.jsx';
import { ChatRow } from './chat-rows.jsx';
import { currentTool, isActive, toRows } from './chat-state.mjs';
import { elapsed, toolLabel } from './chat-format.mjs';
import { errorSentence } from './chat-api.mjs';

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return since ? <span>{` · ${elapsed(now - since)}`}</span> : null;
}

const STATUS = { display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 20, px: { xs: 1, sm: 1.5 }, typography: 'caption', color: 'text.secondary', flex: '0 0 auto', whiteSpace: 'nowrap', overflow: 'hidden' };
// One 20px line above the composer: what Claude does now, or why it stopped.
function StatusLine({ chat, view, controller }) {
  if (view.unsupported || view.failed) return null;
  let body = null;
  if (!view.loading && !view.connected) body = <span>{t('Reconnecting…')}</span>;
  else if (chat.state === 'starting') body = <span>{t('Starting…')}</span>;
  else if (chat.state === 'running') body = <><span>{t('Running')}</span><Elapsed since={chat.turnStartedAt} />{currentTool(chat) ? <span translate="no">{` · ${toolLabel(currentTool(chat))}`}</span> : null}</>;
  else if (chat.state === 'waiting') body = <span>{t('Waiting for you')}</span>;
  else if (chat.state === 'stopped') {
    body = <><span>{t('Stopped')}</span><Button size="small" className="h5-chat-continue" onClick={() => document.getElementById('h5-translate-input')?.focus()} sx={{ minHeight: 20, py: 0, px: 0.5, typography: 'caption', [TOUCH]: { minHeight: 44 } }}>{t('Continue')}</Button></>;
  }
  if (chat.state === 'error' && chat.error) {
    const signedOut = chat.error.code === 'CHAT_SIGNED_OUT';
    return (
      <Box className="h5-chat-status" role="status" data-state="error" sx={{ ...STATUS, color: 'error.main', whiteSpace: 'normal' }}>
        <span>{signedOut ? t('Claude is signed out. Open a Claude terminal session and run /login') : t(chat.error.message || errorSentence(chat.error))}{chat.error.detail ? <span translate="no">{` · ${chat.error.detail}`}</span> : null}</span>
      </Box>
    );
  }
  return body ? <Box className="h5-chat-status" role="status" data-state={chat.state} sx={STATUS}>{body}</Box> : null;
}

// A line of the view's own with Retry: the history that could not be read, or a session that was switched to the terminal.
function Line({ name, text, retry }) {
  return (
    <Box className={name} role="status" sx={{ px: 1.5, py: 0.5, typography: 'chat', color: 'error.main', display: 'flex', alignItems: 'center', gap: 1 }}>
      <span>{t(text)}</span>
      <Button size="small" onClick={retry}>{t('Retry')}</Button>
    </Box>
  );
}

function Empty({ view, retry }) {
  const text = view.unsupported ? t('This engine needs an update for chat sessions')
    : view.failed ? t(view.failed) : view.loading ? t('Loading…') : '';
  if (!text) return null;
  return (
    <Box className="h5-chat-empty" sx={{ p: 1.5, typography: 'chat', color: view.failed || view.unsupported ? 'error.main' : 'text.secondary', display: 'flex', alignItems: 'center', gap: 1 }}>
      <span>{text}</span>
      {view.failed ? <Button size="small" onClick={retry}>{t('Retry')}</Button> : null}
    </Box>
  );
}

export function ChatView({ controller, openFile, onStatus }) {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { chat } = view;
  const [open, setOpen] = useState(() => new Set());
  const [more, setMore] = useState(() => new Map());
  const rows = useMemo(() => toRows(chat, open), [chat, open]);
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
  useEffect(() => { onStatus({ running, state: chat.state, info, unsupported: view.unsupported }); }, [running, chat.state, info, view.unsupported, onStatus]);
  const toggle = useCallback(key => setOpen(was => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; }), []);
  const showMore = useCallback((key, part) => setMore(was => new Map(was).set(key, new Set([...(was.get(key) || []), part]))), []);
  const cwd = (info && info.cwd) || '';
  const ctx = useMemo(() => ({ open, more, toggle, showMore, cwd, openFile, takeBack: id => controller.takeBack(id) }), [open, more, toggle, showMore, cwd, openFile, controller]);
  const older = useCallback(() => { void controller.older(); }, [controller]);
  const renderRow = useCallback(row => <ChatRow row={row} ctx={ctx} />, [ctx]);
  return (
    <Box ref={root} className="h5-chat-root" data-state={chat.state} sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, color: 'text.primary' }}>
      <Empty view={view} retry={() => controller.retry()} />
      {view.olderFailed ? <Line name="h5-chat-history-failed" text={view.olderFailed} retry={() => { void controller.retryOlder(); }} /> : null}
      {view.switched ? <Line name="h5-chat-switched" text="This session is a terminal session now" retry={() => controller.retry()} /> : null}
      {view.unsupported ? null : <ChatList rows={rows} sends={chat.sends} renderRow={renderRow} onReachTop={older} footer={<Box sx={{ height: 8 }} />} />}
      <ChatRequest pending={chat.pending} cwd={cwd} viewHeight={height} respond={(id, body) => controller.respond(id, body)} />
      <StatusLine chat={chat} view={view} controller={controller} />
    </Box>
  );
}
