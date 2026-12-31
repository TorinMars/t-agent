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
import { blockEnabled, footerSlot, phraseSlot, subscribe as subscribeBlock } from '../input-block-state.mjs';
import { phraseEditor, usePhraseEditor } from '../quick-phrases-state.mjs';
import { PhraseEditor, PhraseRow } from './QuickPhrases.jsx';
import { isActive, queuedMessages, toRows } from './chat-state.mjs';
import { itemOfMatch, rowOfItem } from './history-model.mjs';
import { RewindDialog, RewindPicker } from './ChatRewind.jsx';
import { picturesOf, withMessage } from './chat-edit.mjs';
import { countsFrom } from './history-model.mjs';
import { ChatExport } from './ChatExport.jsx';
import { ChatFind } from './ChatFind.jsx';
import { ChatSuggestionLine } from './ChatSuggestionLine.jsx';
import { openSurfaces } from '../layer-subs.mjs';
import { ofVisit, toggled, toggledGroup } from './background-turns.mjs';
import { DIVIDER_KEY, markNew, newestTime, withDivider } from './new-since.mjs';
import { useStore } from '../use-store.mjs';
import { BrowserAsk } from '../BrowserAsk.jsx';
import { asksOfSession } from '../attention-browser-requests.mjs';
import { useLearnMode } from '../learn-mode.mjs';
import { ChatDiscuss } from './ChatDiscuss.jsx';
import { readingHelp } from './ReadingHelp.jsx';
import { TapCardHost } from './TapTranslate.jsx';
import { SelectionTranslate } from './SelectionTranslate.jsx';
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
function Queue({ items, takeBack, edit, sendNowId, sendNow, hint, words = null }) {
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
          {edit ? <IconButton size="small" className="h5-chat-edit-queued" {...named(t('Edit'))} onClick={() => edit(item)} sx={{ flex: '0 0 auto', color: 'text.secondary' }}><Icon name="edit" size={15} /></IconButton> : null}
          <IconButton size="small" className="h5-chat-take-back" {...named(t('Take back'))} onClick={() => takeBack(item.id)} sx={{ flex: '0 0 auto', color: 'text.secondary' }}><Icon name="close" size={15} /></IconButton>
        </Box>
      ))}
      {/* When they go in, while no "Send now" says it. The line keeps its room, so the chips do not move when the button comes. */}
      <Box className="h5-chat-queue-hint" sx={{ flex: '0 0 auto', minHeight: 18, lineHeight: '18px', fontSize: 12, color: 'text.secondary', visibility: hint && !sendNowId ? 'visible' : 'hidden' }}>{hint ? t(hint) : null}</Box>
    </Box>
  );
}

// The messages this page edited after which Claude had changed files: their "Rewound" line says that the files stay.
const keptFiles = new Set();
// `memory`: kept by chat-mount.jsx while the session is not shown (`open`, `more`, `place`). `embedded`: in another page's pane, without the page's input box
// and its footer slot (the status line is the view's own) and with the activity panel as a phone has it, which stands over that page.
export function ChatView({ ui, controller, openFile, fileSource, openChange, openLink, onStatus, edit, quote, attach, panel, screens, tools, can, memory = {}, since = null, embedded = false }) {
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
  const overBox = useSyncExternalStore(subscribeBlock, phraseSlot);
  const editingPhrases = Boolean(usePhraseEditor()) && !embedded;
  // Opening a session groups its background results again, except a reply the person left in the middle of, which stays as it was. `kept`: the
  // results seen on this visit (ChatList.jsx says so): they never fold into a group, and what was open stays open.
  const [visitStart] = useState(() => {
    const kept = new Map();
    const { place, kept: before } = memory;
    if (place && !place.follow && before) {
      const row = toRows(controller.state, new Set(['*bg']), before).find(entry => entry.key === place.key);
      const was = row && row.bg && before.get(row.bg);
      if (was && was.open) kept.set(row.bg, was);
    }
    return { kept, open: new Set([...(memory.open || [])].filter(key => !ofVisit(key))) };
  });
  const kept = visitStart.kept;
  memory.kept = kept;
  const onSeen = useCallback((key, was) => { kept.set(key, was); }, [kept]);
  const [open, setOpen] = useState(() => visitStart.open);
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
  const forkedFrom = chat.info && chat.info.forked_from;
  const rewound = chat.info && chat.info.rewound;
  const rows = useMemo(() => {
    const list = withDivider(toRows(chat, open, kept), mark);
    // Over the whole conversation where this chat was forked from, under it what a rewind took away (until the next send).
    if (forkedFrom && !chat.historyNext) list.unshift({ type: 'forked', key: 'forked', from: forkedFrom.terminal_id, title: forkedFrom.title, depth: 0 });
    if (rewound) list.push({ type: 'rewound', key: 'rewound', count: rewound.count, files: rewound.files, kept: !rewound.files && keptFiles.has(rewound.message_id), depth: 0 });
    return list;
  }, [chat, open, mark, forkedFrom, rewound]);
  const queued = useMemo(() => queuedMessages(chat), [chat.queue]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first `next` message has the button: it sends all of them.
  const sendNowId = chat.sendNow ? (chat.queue.find(item => item.priority !== 'later') || {}).id : undefined;
  const root = useRef(null);
  const [area, setArea] = useState(null); // the same box, for what listens inside it
  const holdRoot = useCallback(node => { root.current = node; setArea(node); }, []);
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
  const finding = useSyncExternalStore(tools.subscribe, tools.get)?.name === 'find';
  // The quick phrases' editor takes the side panel's place: a command's screen and the discussion give way.
  useEffect(() => { if (editingPhrases) { screens.close(); discussion.close(); } }, [editingPhrases, screens]);
  useEffect(() => { if (screen) phraseEditor.close(); }, [screen]);
  // The suggestion line over the input box; not while anything else waits for the person or holds the box.
  const asking = useStore(ui, state => !embedded && asksOfSession(state.browserRequests, state.shownTarget).length > 0);
  const boxBusy = useStore(ui, state => !embedded && Boolean(state.draftHeld || (state.chatImages && state.chatImages.length)));
  const suggestion = !running && !request && !asking && !boxBusy && !view.switched && !(finding && phone) ? (info && info.suggestion) || '' : '';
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
  const toggleGroup = useCallback((members, shown) => setOpen(was => toggledGroup(was, members, shown)), []);
  const showMore = useCallback((key, part) => setMore(was => new Map(was).set(key, new Set([...(was.get(key) || []), part]))), []);
  const cwd = (info && info.cwd) || '';
  const retry = useCallback(text => { controller.send({ text }).catch(error => controller.notify(error.message)); }, [controller]);
  // ── Decisions that wait for the person (docs/design/claude-chat-decisions.md, "The page") ──
  const [jump, setJump] = useState(null);
  const latest = useRef(chat);
  latest.current = chat;
  const decide = useMemo(() => {
    // Looked for with every background line open; the line that holds it is then opened.
    const rowOfDecision = id => toRows(controller.state, new Set([...open, '*bg']), kept).find(row => row.type === 'decision' && row.decisionId === id);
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
        if (row && row.bg) setOpen(was => { const next = toggled(was, row.bg, false); return row.grouped ? toggledGroup(next, [row.bg], false) : next; });
        if (row) setJump(was => ({ key: row.key, seq: (was ? was.seq : 0) + 1 }));
        else controller.notify('The question is not in this conversation any more');
      },
    };
  }, [controller, quote, edit, ui, open]);
  const canJump = useCallback(decision => Boolean(decision.tool_use_id) && (chat.items.some(item => item.id === decision.tool_use_id) || Boolean(chat.historyNext)), [chat.items, chat.historyNext]);
  // ── Rewind, fork, find and export (docs/design/claude-chat-history.md) ──
  const tool = useSyncExternalStore(tools.subscribe, tools.get);
  const canRewind = !embedded && can('rewind');
  const canFork = !embedded && can('fork');
  // The text a rewind put into the box, taken out again by Undo while nothing was changed in it.
  const returned = useRef('');
  const rewindTo = useCallback(async (mode, message) => {
    try { await controller.rewind(message.id, mode); } catch (error) { controller.notify(error.message); throw error; }
    if (mode !== 'files') {
      const text = (ui.chatUserWords && ui.chatUserWords(message.text)?.text) || message.text;
      returned.current = text;
      if (text) quote(draft => (draft.trim() && draft !== text ? `${text}\n\n${draft}` : text));
    }
    ui.notify(mode === 'files' ? 'Files restored. The conversation is as before.' : mode === 'both' ? 'Conversation rewound and files restored' : 'Conversation rewound', 'success');
  }, [controller, quote, ui]);
  const undoRewind = useCallback(() => {
    void controller.undoRewind().then(() => {
      const text = returned.current;
      returned.current = '';
      // The pictures that "Edit" put beside the box leave it with the text.
      removeReturned.current?.();
      removeReturned.current = null;
      if (text) quote(draft => (draft === text ? '' : draft.startsWith(`${text}\n\n`) ? draft.slice(text.length + 2) : draft));
    }, error => controller.notify(error.message));
  }, [controller, quote]);
  // ── Edit ("Edit" in docs/design/claude-chat-history.md) ──
  const removeReturned = useRef(null); // takes out the pictures "Edit" put beside the box
  const editing = useRef(false);
  const putBack = useCallback(async (text, files) => {
    quote(draft => withMessage(draft, text)); // also focuses the box
    return files.length && attach ? attach(files) : null;
  }, [quote, attach]);
  const editMessage = useCallback(async (item, words) => {
    if (editing.current) return;
    editing.current = true;
    // In the tap itself, so that a phone opens its keyboard.
    quote(draft => draft);
    // Nothing is removed: why, and a copy of the text to send as a correction.
    const refuse = why => {
      void putBack(words, []);
      // An error stays until it is closed and shows its whole text: why matters here.
      ui.notify(`${t(why)} ${t('A copy is in the input box to send as a correction.')}`, 'error');
    };
    try {
      if (!canRewind) { refuse('This engine needs an update to edit a sent message.'); return; }
      const changed = countsFrom(latest.current, item.id).size > 0;
      // Before the cut: the pictures of a message the conversation no longer holds are harder to get.
      const files = item.images ? await picturesOf(item.id, item.images, controller.api.picture) : [];
      try {
        if (can('edit')) await controller.editMessage(item.id);
        else if (runningNow.current) { refuse('Stop Claude first, then edit the message.'); return; }
        else await controller.rewind(item.id, 'conversation');
      } catch (error) { refuse(error.message); return; }
      if (changed) keptFiles.add(item.id);
      returned.current = words;
      removeReturned.current = await putBack(words, files || []);
      if (!files) ui.notify('The pictures could not be put back. Add them again.', 'info', { wrap: true });
      else if (item.documents) ui.notify('Attached files are not put back. Add them again.', 'info', { wrap: true });
    } finally { editing.current = false; }
  }, [controller, can, canRewind, quote, putBack, ui]);
  // A waiting message is taken back and put into the box. One that cannot be put back whole stays queued.
  const editQueued = useCallback(async item => {
    if (editing.current) return;
    editing.current = true;
    quote(draft => draft);
    try {
      if (item.documents) { ui.notify('This message has attached files, which cannot be put back. It stays queued.', 'info', { wrap: true }); return; }
      const files = item.images ? await picturesOf(item.id, item.images, controller.api.picture) : [];
      if (!files) { ui.notify('The pictures of this message cannot be put back. It stays queued.', 'info', { wrap: true }); return; }
      const done = await controller.takeBack(item.id);
      if (done === 'late') ui.notify('Claude already has this message.', 'info', { wrap: true });
      if (done !== 'taken') return;
      await putBack((ui.chatUserWords && ui.chatUserWords(item.text)?.text) || item.text, files);
    } finally { editing.current = false; }
  }, [controller, quote, putBack, ui]);
  // A new session with the conversation up to before the message (`draft`: its text, for the new box), or with all of it.
  const forkFrom = useCallback((id, draft = '') => {
    void controller.fork(id).then(row => ui.actions.chatForked(row, draft), error => controller.notify(error.message));
  }, [controller, ui]);
  useEffect(() => {
    if (!tool || tool.name !== 'fork') return;
    tools.close();
    forkFrom();
  }, [tool, tools, forkFrom]);
  const openSet = useRef(open);
  openSet.current = open;
  // A search result: the older pages up to it, what folds it away opened, and the row brought into view.
  const jumpToMatch = useCallback(async match => {
    let item = itemOfMatch(controller.state, match);
    if (!item && controller.state.historyNext) { await controller.through(match.anchor || match.uuid); item = itemOfMatch(controller.state, match); }
    const at = rowOfItem(controller.state, keys => toRows(controller.state, new Set([...openSet.current, '*bg', ...keys]), kept), item);
    if (!at) return null;
    setOpen(was => { let next = new Set([...was, ...at.open]); if (at.bg) next = toggled(next, at.bg, false); return at.grouped ? toggledGroup(next, [at.bg], false) : next; });
    if (item.kind === 'tool') for (const part of ['in', 'out', 'diff', 'prompt']) showMore(at.key, part);
    setJump(was => ({ key: at.key, seq: (was ? was.seq : 0) + 1 }));
    return at.key;
  }, [controller, showMore]);
  const search = useCallback((q, kind) => controller.search(q, kind), [controller]);
  const exportFile = useCallback((format, thinking) => controller.exportFile(format, thinking), [controller]);
  const runningNow = useRef(running);
  runningNow.current = running;
  // Cmd or Ctrl+F finds in the chat; Escape twice, while Claude does nothing, opens the list of messages to rewind to.
  useEffect(() => {
    if (embedded) return undefined;
    let escaped = 0;
    const covered = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'));
    const onKey = event => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        if (covered()) return;
        event.preventDefault();
        if (tools.get()?.name === 'find') document.querySelector('.h5-chat-find-input input')?.focus();
        else tools.open('find');
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || !canRewind || runningNow.current || tools.get() || covered() || openSurfaces().length) { escaped = 0; return; }
      if (Date.now() - escaped < 600) { escaped = 0; tools.open('pick'); } else escaped = Date.now();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [embedded, canRewind, tools]);
  const rewindId = tool && tool.name === 'rewind' ? tool.id : null;
  const rewindItem = rewindId ? chat.items.find(item => item.kind === 'user' && item.id === rewindId) : null;
  const openRewind = useCallback(id => tools.open('rewind', { id }), [tools]);
  const ctx = useMemo(() => ({ editMessage: embedded ? null : editMessage, rewind: canRewind ? openRewind : null, fork: canFork ? forkFrom : null, undoRewind, openSession: id => ui.actions.chatOpenSession(id), openTerminal: command => ui.actions.viewSwitch('terminal', command), stopShell: id => { void controller.stopShell(id); }, copy: text => ui.actions.chatCopy(text), open, more, toggle, toggleResult, toggleGroup, showMore, cwd, openFile, pictureUrl: controller.api.picture, takeBack: id => controller.takeBack(id), edit, retry, openChange, openInPanel: panel.show, touch, waitingCall, decide, words: ui.chatUserWords, openTranslationSettings: () => ui.actions.openSettings('translation'), openLearn: ui.actions.openLearn && ui.get().learnEnabled !== false ? () => openApp(ui, { id: 'learn', opens: 'page' }) : null, learn, lang: () => (window.I18n && window.I18n.get() === 'zh' ? 'zh' : 'en'), notify: message => controller.notify(message) }), [canRewind, canFork, openRewind, forkFrom, undoRewind, open, more, toggle, toggleResult, toggleGroup, showMore, cwd, openFile, controller, edit, retry, openChange, panel, touch, waitingCall, decide, ui, learn, embedded, editMessage]);
  const files = useMemo(() => ({ source: fileSource, open: openFile, cwd }), [fileSource, openFile, cwd]);
  const offered = info && info.suggestion ? info.suggestion : '';
  const canDismiss = !embedded && can('suggestion');
  const foot = useCallback(covered => (
    <ChatSuggestionLine ui={ui} controller={controller} text={covered ? '' : suggestion} offered={offered} touch={touch} canDismiss={canDismiss} />
  ), [ui, controller, suggestion, offered, touch, canDismiss]);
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
      <Box ref={holdRoot} onClick={click} className="h5-chat-root" data-state={chat.state} data-empty={empty || undefined} sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, color: 'text.primary' }}>
        {view.loading ? null : <Loading view={view} retry={() => controller.retry()} />}
        {tool && tool.name === 'find' ? <ChatFind root={root} phone={phone || embedded} search={search} jump={jumpToMatch} onClose={tools.close} /> : null}
        {view.olderFailed ? <Line name="h5-chat-history-failed" text={view.olderFailed} retry={() => { void controller.retryOlder(); }} /> : null}
        {view.switched ? <Line name="h5-chat-switched" text="This session is a terminal session now" retry={() => controller.retry()} /> : null}
        {first ? <Box sx={{ flex: '1 1 0', minHeight: 48 }}><Loading view={view} retry={() => controller.retry()} /></Box> : empty ? <Hello /> : view.unsupported ? null : <ChatList rows={rows} sends={chat.sends} renderRow={renderRow} onSeen={onSeen} onReachTop={older} onFill={fill} memory={memory} jump={jump} drawn={view.drawn} fresh={mark} visit={view.visit} onNew={toNew} foot={embedded ? null : foot}
          updating={view.updating} stale={view.stale && view.away && !view.loading && !view.failed && !view.unsupported && !view.switched} retry={() => controller.refresh()} />}
        <Queue items={queued} words={ui.chatUserWords} takeBack={id => controller.takeBack(id)} edit={embedded ? null : item => { void editQueued(item); }} sendNowId={sendNowId} sendNow={id => controller.sendNow(id)} hint={queueHint(chat)} />
        {view.unsupported || view.failed ? null : footer ? createPortal(<ChatFooter ui={ui} chat={chat} view={view} phone={phone} onPanel={panel.toggle} onScreen={screens.open} />, footer)
          : inRow ? null : <ChatStatusRow ui={ui} chat={chat} view={view} phone={phone} onPanel={panel.toggle} />}
        {view.unsupported || view.failed ? null : <DecisionStrip open={waiting} request={request} sheet={phone || embedded} viewHeight={height} actions={decide} canJump={canJump} />}
        {askKey ? <BrowserAsk key={askKey} ui={ui} row={inRow} stacked={chat.pending.length > 0} /> : null}
        <ChatRequest row={inRow} pending={chat.pending} cwd={cwd} viewHeight={height} respond={(id, body) => controller.respond(id, body)} />
        {embedded || view.unsupported || view.failed || !overBox ? null : createPortal(<PhraseRow ui={ui} hidden={request || asking || (finding && phone)} touch={touch} block={inRow} />, overBox)}
        {embedded ? null : <PhraseEditor ui={ui} phone={phone} />}
        <TapCardHost area={area} onSetup={ctx.openTranslationSettings} ask={ctx.learn} />
        <SelectionTranslate area={area} />
        {embedded ? null : <ChatDiscuss ui={ui} sheet={sheet} />}
        <ChatPanel open={panelOpen && !screen && !(editingPhrases && !phone) && !(talk && !sheet) && !(tool && tool.name === 'find' && !phone)} takeFocus={panel.takeFocus} phone={phone || embedded} chat={chat} cwd={cwd} onClose={panel.close} focus={panelFocus} stopTask={stopTask} output={output} />
        {tool && tool.name === 'pick' ? <RewindPicker chat={chat} sheet={phone || touch} more={chat.historyNext ? older : null} onPick={openRewind} onClose={tools.close} /> : null}
        {rewindItem ? (
          <RewindDialog chat={chat} message={{ id: rewindItem.id, text: (ui.chatUserWords && ui.chatUserWords(rewindItem.text)?.text) || rewindItem.text }} sheet={phone || touch} cwd={cwd}
            preview={controller.rewindPreview} run={rewindTo} fork={canFork ? message => forkFrom(message.id, message.text) : null} onClose={tools.close} />
        ) : null}
        {tool && tool.name === 'export' ? <ChatExport sheet={phone || touch} phone={phone} load={exportFile} copy={ctx.copy} onClose={tools.close} /> : null}
        <ChatScreen screen={screen} ui={ui} controller={controller} phone={phone || embedded} cwd={cwd} openFile={openFile} onClose={screens.close} />
      </Box>
    </ChatFilesContext.Provider>
  );
}
