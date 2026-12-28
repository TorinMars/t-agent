// The view of a Claude chat session ("The view" in docs/design/claude-chat-page.md): the transcript in its reading column, what waits in the
// queue, the footer rows under the input row (drawn into the bottom area) or the classic status line, the request that waits for the person, the empty state and the side panel. The composer is the page's own input box (h5.js;
// Terminal.jsx `BottomArea`). Mounted by `createChatView` (chat/chat-mount.jsx) into the terminal area.
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import useMediaQuery from '@mui/material/useMediaQuery';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { CHAT_TEXT, TOUCH } from '../theme.mjs';
import { ChatList, column } from './ChatList.jsx';
import { ChatPanel } from './ChatPanel.jsx';
import { ChatScreen } from './ChatScreen.jsx';
import { usePanelSwipe } from './panel-swipe.mjs';
import { ChatRequest } from './ChatRequest.jsx';
import { ChatRow } from './chat-rows.jsx';
import { openApp } from '../app-open.mjs';
import { imageWords } from './SentPictures.jsx';
import { ChatFilesContext } from './ChatFiles.jsx';
import { ChatFooter } from './ChatFooter.jsx';
import { ChatStatusRow } from './ChatStatusRow.jsx';
import { DecisionStrip } from './ChatDecisions.jsx';
import { openDecisions, questionLang, quoted } from './decision-model.mjs';
import { queueHint } from './queue-hint.mjs';
import { blockEnabled, footerSlot, subscribe as subscribeBlock } from '../input-block-state.mjs';
import { isActive, queuedMessages, toRows } from './chat-state.mjs';
import { toggled } from './background-turns.mjs';
import { DIVIDER_KEY, markNew, newestTime, withDivider } from './new-since.mjs';
import { useStore } from '../use-store.mjs';
import { BrowserAsk } from '../BrowserAsk.jsx';
import { asksOfSession } from '../attention-browser-requests.mjs';
import { useLearnMode } from '../learn-mode.mjs';
import { ChatDiscuss } from './ChatDiscuss.jsx';
import { readingHelp } from './ReadingHelp.jsx';
import { translatable } from './chat-translate.mjs';
import { FIND_MAX, checkText, newestFinished } from './learn-mode-model.mjs';
import { checks, discussion } from './learn-mode-store.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// A line of the view's own with Retry: the history that could not be read, or a session that was switched to the terminal.
function Line({ name, text, retry }) {
  return (
    <Box className={name} role="status" sx={[theme => ({ ...column(theme), py: 0.5, color: 'error.main', display: 'flex', alignItems: 'center', gap: 1 }), CHAT_TEXT]}>
      <span>{t(text)}</span>
      <Button size="small" onClick={retry}>{t('Retry')}</Button>
    </Box>
  );
}

// The conversation is on its way: nothing for a moment, then three quiet bars where it will be.
export const WAIT_MS = 300;
function Waiting() {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), WAIT_MS); return () => clearTimeout(timer); }, []);
  if (!late) return null;
  return (
    <Box className="h5-chat-waiting" role="status" aria-label={t('Loading…')} sx={theme => ({ ...column(theme), py: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 })}>
      {['60%', '85%', '45%'].map(width => <Box key={width} sx={{ width, height: 12, borderRadius: 1, bgcolor: 'action.hover' }} />)}
    </Box>
  );
}

function Loading({ view, retry }) {
  if (view.loading && !view.unsupported && !view.failed) return <Waiting />;
  const text = view.unsupported ? t('This engine needs an update for chat sessions')
    : view.failed ? t(view.failed) : '';
  if (!text) return null;
  return (
    <Box className="h5-chat-empty" sx={[theme => ({ ...column(theme), py: 1.5, color: view.failed || view.unsupported ? 'error.main' : 'text.secondary', display: 'flex', alignItems: 'center', gap: 1 }), CHAT_TEXT]}>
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
function Queue({ items, takeBack, sendNowId, sendNow, hint, words = null }) {
  const [sending, setSending] = useState(false);
  const now = async id => {
    setSending(true);
    try { await sendNow(id); } finally { setSending(false); }
  };
  if (!items.length) return null;
  return (
    <Box className="h5-chat-queue" sx={theme => ({ ...column(theme), display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5, pb: 1, [TOUCH]: { ...column(theme)[TOUCH], pb: 2 }, maxHeight: '30%', overflow: 'auto' })}>
      {items.map(item => (
        <Box key={item.id} className="h5-chat-queued" sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, maxWidth: '100%', minHeight: 32, pl: 1.5, borderRadius: `${theme.chat.radius.card + 4}px`, bgcolor: theme.chat.bubble, fontSize: 12, [TOUCH]: { minHeight: 44, borderRadius: '22px' } })}>
          <Box component="span" sx={{ flex: '0 0 auto', color: 'primary.main', fontWeight: 600 }}>{t('Queued')}</Box>
          <Box component="span" translate="no" sx={ELLIPSIS}>{(words && words(item.text)?.text) || item.text || imageWords(item.images)}</Box>
          {item.id === sendNowId ? (
            <Button size="small" variant="text" className="h5-chat-send-now" disabled={sending} {...named(t('Send now: the step that runs goes to the background'))} onClick={() => { void now(item.id); }}
              sx={{ flex: '0 0 auto', minWidth: 0, px: 1, fontSize: 12, mr: -0.5, [TOUCH]: { minHeight: 44 } }}>{t('Send now')}</Button>
          ) : null}
          <IconButton size="small" className="h5-chat-take-back" {...named(t('Take back'))} onClick={() => takeBack(item.id)} sx={{ flex: '0 0 auto', color: 'text.secondary' }}><Icon name="close" size={15} /></IconButton>
        </Box>
      ))}
      {/* When they go in, while no "Send now" says it. The line keeps its room, so the chips do not move when the button comes. */}
      <Box className="h5-chat-queue-hint" sx={{ flex: '0 0 auto', minHeight: 18, lineHeight: '18px', fontSize: 12, color: 'text.secondary', visibility: hint && !sendNowId ? 'visible' : 'hidden' }}>{hint ? t(hint) : null}</Box>
    </Box>
  );
}

// `memory`: kept by chat-mount.jsx while the session is not shown (`open`, `more`, `place`). `embedded`: in another page's pane, without the page's input box
// and its footer slot (the status line is the view's own) and with the activity panel as a phone has it, which stands over that page.
export function ChatView({ ui, controller, openFile, fileSource, openChange, openLink, onStatus, edit, quote, panel, screens, memory = {}, since = null, embedded = false }) {
  const touch = useStore(ui, state => state.input === 'touch');
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const panelOpen = useSyncExternalStore(panel.subscribe, panel.get);
  const panelFocus = useSyncExternalStore(panel.subscribe, panel.focus);
  const screen = useSyncExternalStore(screens.subscribe, screens.get);
  const phone = !useMediaQuery('(min-width: 900px)', { noSsr: true });
  const { chat } = view;
  // The browser questions of the session shown (the page's chat only; another page's pane has no session of its own here).
  const askKey = useStore(ui, state => (embedded || !state.shownTarget ? '' : JSON.stringify([state.shownTarget.sourceKey, String(state.shownTarget.taskId), String(state.shownTarget.terminalId)])));
  const waitingCall = useStore(ui, state => (embedded ? '' : asksOfSession(state.browserRequests, state.shownTarget)[0]?.after || ''));
  usePanelSwipe({ ui, panel, enabled: phone && !embedded });
  const blockOn = useSyncExternalStore(subscribeBlock, blockEnabled);
  const slot = useSyncExternalStore(subscribeBlock, footerSlot);
  const inRow = blockOn && !embedded;
  const footer = embedded ? null : slot;
  const [open, setOpen] = useState(() => memory.open || new Set());
  const [more, setMore] = useState(() => memory.more || new Map());
  memory.open = open;
  memory.more = more;
  // "New since you were here": what was new when this visit began stays marked until the session is left, or until the page was hidden long enough
  // for the next visit (`view.visit`).
  const seenAt = view.seenAt || since;
  const newest = useRef({ visit: 0, until: 0 });
  if (newest.current.visit !== view.visit) newest.current = { visit: view.visit, until: 0 };
  if (view.ready && !newest.current.until) newest.current.until = newestTime(chat);
  const { until } = newest.current;
  const mark = useMemo(() => markNew(chat, seenAt, until), [chat, seenAt, until]);
  const rows = useMemo(() => withDivider(toRows(chat, open), mark), [chat, open, mark]);
  const queued = useMemo(() => queuedMessages(chat), [chat.queue]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first `next` message has the button: it sends all of them.
  const sendNowId = chat.sendNow ? (chat.queue.find(item => item.priority !== 'later') || {}).id : undefined;
  const root = useRef(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!root.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(entries => setHeight(entries[0].contentRect.height));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  // The first visit, with nothing to show yet: the waiting bars stand where the list will be, so that nothing moves when it comes.
  const first = view.loading && !view.failed && !view.unsupported && !rows.length;
  // What the header and the composer show of this session.
  const info = chat.info;
  const running = isActive(chat.state);
  const empty = !view.loading && !view.failed && !view.unsupported && !view.switched && chat.loaded && !rows.length && !chat.pending.length && !queued.length && !running && !openDecisions(chat).length;
  const request = chat.pending.length > 0;
  const waiting = useMemo(() => openDecisions(chat), [chat.decisions, chat.mine]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Chinese sentences of an answer are fetched as soon as a Chinese question is there: the quote of "Other…" goes into the box at a tap.
  const chinese = waiting.some(decision => questionLang(decision.question) === 'zh');
  useEffect(() => { if (chinese && window.I18n && window.I18n.loadZh) void window.I18n.loadZh(); }, [chinese]);
  useEffect(() => { onStatus({ running, state: chat.state, info, unsupported: view.unsupported, empty, request, panel: panelOpen }); }, [running, chat.state, info, view.unsupported, empty, request, panelOpen, onStatus]);
  // ── English learning mode (docs/design/claude-chat-page.md); not in a view that stands inside another page ──
  const learn = useLearnMode(ui).on && !embedded;
  const talk = useSyncExternalStore(discussion.subscribe, discussion.get);
  const sheet = phone || embedded || touch;
  // The newest finished reply is marked without a press, once, while the page is shown.
  const newestReply = useMemo(() => (learn ? newestFinished(rows) : null), [learn, rows]);
  const replyKey = newestReply && newestReply.key;
  useEffect(() => {
    if (!newestReply || !translatable(newestReply.source)) return undefined;
    const run = () => { if (document.visibilityState === 'visible') void readingHelp.auto(newestReply.key, newestReply.source); };
    run();
    document.addEventListener('visibilitychange', run);
    return () => document.removeEventListener('visibilitychange', run);
  }, [replyKey]); // eslint-disable-line react-hooks/exhaustive-deps -- once per reply
  // An opened conversation asks once for the stored checks of the person's newest messages.
  const found = useRef(false);
  useEffect(() => {
    if (!learn) { found.current = false; return; }
    if (found.current || !view.ready) return;
    found.current = true;
    void checks.find(chat.items.filter(item => item.kind === 'user').slice(-FIND_MAX).map(item => checkText((ui.chatUserWords && ui.chatUserWords(item.text)?.text) || item.text)));
  }, [learn, view.ready, chat.items, ui]);
  // One right panel at a time: the discussion takes the background tasks' place; a panel button pressed meanwhile gives the tasks back.
  useEffect(() => panel.subscribe(() => { if (discussion.get() && !sheet) { discussion.close(); if (!panel.get()) panel.open(); } }), [panel, sheet]);
  useEffect(() => { if (!learn) discussion.close(); }, [learn]);
  const toggle = useCallback(key => setOpen(was => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; }), []);
  const toggleResult = useCallback((key, shown) => setOpen(was => toggled(was, key, shown)), []);
  const showMore = useCallback((key, part) => setMore(was => new Map(was).set(key, new Set([...(was.get(key) || []), part]))), []);
  const cwd = (info && info.cwd) || '';
  const retry = useCallback(text => { controller.send({ text }).catch(error => controller.notify(error.message)); }, [controller]);
  // ── Decisions that wait for the person (docs/design/claude-chat-decisions.md, "The page") ──
  const [jump, setJump] = useState(null);
  const latest = useRef(chat);
  latest.current = chat;
  const decide = useMemo(() => {
    // Looked for with every background line open; the line that holds it is then opened.
    const rowOfDecision = id => toRows(controller.state, new Set([...open, '*bg'])).find(row => row.type === 'decision' && row.decisionId === id);
    return {
      answer: (decision, option) => { void controller.answerDecision(decision.id, { option }); },
      // The quote goes into the box, before what is typed already; what is sent with it answers the question (chat-api.mjs `send`).
      other: decision => {
        const build = draft => quoted(draft, decision, openDecisions(latest.current));
        if (quote) quote(build); else edit(build(''));
      },
      // Gone at once, with Undo.
      drop: decision => {
        const done = controller.dropDecision(decision.id);
        const key = `decision-drop:${decision.id}`;
        ui.notify(decision.question, 'info', { key, lead: 'Question dropped', wrap: true, action: { label: 'Undo', run: () => { void done.then(ok => ok && controller.reopenDecision(decision.id)); } } });
        void done.then(ok => { if (!ok) ui.dismissNotices?.(key); });
      },
      // The question may be in an earlier part of the conversation, which is then read.
      jump: async decision => {
        let row = rowOfDecision(decision.id);
        for (let pages = 0; !row && controller.state.historyNext && pages < 10; pages += 1) { await controller.older(); row = rowOfDecision(decision.id); }
        if (row && row.bg) setOpen(was => toggled(was, row.bg, false));
        if (row) setJump(was => ({ key: row.key, seq: (was ? was.seq : 0) + 1 }));
        else controller.notify('The question is not in this conversation any more');
      },
    };
  }, [controller, quote, edit, ui, open]);
  const canJump = useCallback(decision => Boolean(decision.tool_use_id) && (chat.items.some(item => item.id === decision.tool_use_id) || Boolean(chat.historyNext)), [chat.items, chat.historyNext]);
  const ctx = useMemo(() => ({ openTerminal: command => ui.actions.viewSwitch('terminal', command), stopShell: id => { void controller.stopShell(id); }, copy: text => ui.actions.chatCopy(text), open, more, toggle, toggleResult, showMore, cwd, openFile, pictureUrl: controller.api.picture, takeBack: id => controller.takeBack(id), edit, retry, openChange, openInPanel: panel.show, touch, waitingCall, decide, words: ui.chatUserWords, openTranslationSettings: () => ui.actions.openSettings('translation'), openLearn: ui.actions.openLearn && ui.get().learnEnabled !== false ? () => openApp(ui, { id: 'learn', opens: 'page' }) : null, learn, lang: () => (window.I18n && window.I18n.get() === 'zh' ? 'zh' : 'en'), notify: message => controller.notify(message) }), [open, more, toggle, toggleResult, showMore, cwd, openFile, controller, edit, retry, openChange, panel, touch, waitingCall, decide, ui, learn]);
  const files = useMemo(() => ({ source: fileSource, open: openFile, cwd }), [fileSource, openFile, cwd]);
  const stopTask = useCallback(id => { void controller.stopTask(id); }, [controller]);
  const output = useCallback(id => controller.api.output(id), [controller]);
  const older = useCallback(() => { void controller.older(); }, [controller]);
  const fill = useCallback(() => { void controller.fill(); }, [controller]);
  // The pill's tap: the older pages up to the divider, then it is brought to the top.
  const latestMark = useRef(mark);
  latestMark.current = mark;
  const toNew = useCallback(async () => {
    await controller.olderUntil(state => Boolean((markNew(state, seenAt, newest.current.until) || {}).key));
    setJump(was => ({ key: DIVIDER_KEY, seq: (was ? was.seq : 0) + 1 }));
  }, [controller, seenAt]);
  const renderRow = useCallback(row => <ChatRow row={row} ctx={ctx} />, [ctx]);
  // One handler for every link drawn in the chat (the request card and the side panel included): h5.js decides, as for the terminal.
  const click = event => {
    const link = event.target.closest && event.target.closest('a[href]');
    if (link && openLink) openLink(event, link.getAttribute('href'));
  };
  return (
    <ChatFilesContext.Provider value={files}>
      <Box ref={root} onClick={click} className="h5-chat-root" data-state={chat.state} data-empty={empty || undefined} sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, color: 'text.primary' }}>
        {view.loading ? null : <Loading view={view} retry={() => controller.retry()} />}
        {view.olderFailed ? <Line name="h5-chat-history-failed" text={view.olderFailed} retry={() => { void controller.retryOlder(); }} /> : null}
        {view.switched ? <Line name="h5-chat-switched" text="This session is a terminal session now" retry={() => controller.retry()} /> : null}
        {first ? <Box sx={{ flex: '1 1 0', minHeight: 48 }}><Loading view={view} retry={() => controller.retry()} /></Box> : empty ? <Hello /> : view.unsupported ? null : <ChatList rows={rows} sends={chat.sends} renderRow={renderRow} onReachTop={older} onFill={fill} memory={memory} jump={jump} drawn={view.drawn} fresh={mark} visit={view.visit} onNew={toNew}
          updating={view.updating} stale={view.stale && view.away && !view.loading && !view.failed && !view.unsupported && !view.switched} retry={() => controller.refresh()} />}
        <Queue items={queued} words={ui.chatUserWords} takeBack={id => controller.takeBack(id)} sendNowId={sendNowId} sendNow={id => controller.sendNow(id)} hint={queueHint(chat)} />
        {view.unsupported || view.failed ? null : footer ? createPortal(<ChatFooter ui={ui} chat={chat} view={view} phone={phone} onPanel={panel.toggle} onScreen={screens.open} />, footer)
          : inRow ? null : <ChatStatusRow ui={ui} chat={chat} view={view} phone={phone} onPanel={panel.toggle} />}
        {view.unsupported || view.failed ? null : <DecisionStrip open={waiting} request={request} sheet={phone || embedded} viewHeight={height} actions={decide} canJump={canJump} />}
        {askKey ? <BrowserAsk key={askKey} ui={ui} row={inRow} stacked={chat.pending.length > 0} /> : null}
        <ChatRequest row={inRow} pending={chat.pending} cwd={cwd} viewHeight={height} respond={(id, body) => controller.respond(id, body)} />
        {embedded ? null : <ChatDiscuss ui={ui} sheet={sheet} />}
        <ChatPanel open={panelOpen && !screen && !(talk && !sheet)} takeFocus={panel.takeFocus} phone={phone || embedded} chat={chat} cwd={cwd} onClose={panel.close} focus={panelFocus} stopTask={stopTask} output={output} />
        <ChatScreen screen={screen} ui={ui} controller={controller} phone={phone || embedded} cwd={cwd} openFile={openFile} onClose={screens.close} />
      </Box>
    </ChatFilesContext.Provider>
  );
}
