// The requests of one chat session and its controller: the state of the view (chat-state.mjs), the loading, the event stream with its reconnects,
// and the actions ("Loading and the stream" in docs/design/claude-chat-page.md). `base` is `<tasksBase>/<task>/terminals/<terminal>/chat`, the same
// for this machine and a linked engine. No React and no DOM here but `fetch`, which a test replaces.
import places from '../../../lib/chat-command-places.js';
import picture from '../../../lib/picture-size.js';
import { createChat, reduce, toRows } from './chat-state.mjs';
import { dropSent, keepSent } from './sent-pictures.mjs';
import { answerText, decisionsOf, matchQuote, openDecisions, questionLang } from './decision-model.mjs';

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
export const RETRY_MIN = 1000;
export const RETRY_MAX = 30000;
export const AWAY_MS = 3000; // a connection lost for less than this is not said
// ── Catching up ("Loading and the stream" in docs/design/claude-chat-page.md) ──
export const CATCH_GUARD_MS = 5000; // what is there is drawn after this, caught up or not
export const UPDATING_MS = 300; // a kept conversation says "Updating…" after this
export const SHORT_HIDE_MS = 3000; // hidden for less than this: the stream just goes on, nothing is asked
export const NEW_VISIT_MS = 60000; // hidden for this long: coming back is a new visit, with its own divider of what is new
export const FAR_BEHIND = 300; // more missed events than this, at the end: the fresh conversation, no replay
export const FILL_ROWS = 30; // a first screen with fewer rows and little text reads older pages before it is drawn
export const FILL_CHARS = 3000;
export const FILL_PAGES = 3;
export const FILL_MS = 2500;
export const PREPARE_MS = 2500; // the longest a first draw waits for the code that draws the answers
export const IMAGES_MAX = 10;
export const IMAGE_BYTES = 5 * 1024 * 1024;
export const TEXT_MAX = 200000;

// The server's codes as sentences for the person.
export const ERROR_TEXT = {
  CHAT_SHELL_INVALID: 'This command cannot be run',
  CHAT_SHELL_BUSY: 'Several commands are running already. Wait for one or stop it.',
  CHAT_SHELL_GONE: 'The command has ended already',
  CHAT_SCREEN_INVALID: 'This request is not valid',
  CHAT_SCREEN_FAILED: 'Claude Code could not do that',
  CHAT_SCREEN_UNSUPPORTED: 'This Claude Code version cannot show this here.',
  CHAT_LOGIN_OTHER: 'This session uses another provider: there is nothing to sign in to here.',
  CHAT_MCP_INVALID: 'This request is not valid',
  CHAT_MCP_FAILED: 'Claude Code could not do that',
  CHAT_MCP_UNSUPPORTED: 'This Claude Code version cannot do that here.',
  CHAT_UNSUPPORTED: 'This engine needs an update for chat sessions',
  CHAT_NOT_CHAT: 'This session is a terminal session now',
  CHAT_LIMIT: 'Too many chat sessions are running on this engine. Close one and try again',
  CHAT_SIGNED_OUT: 'Claude is signed out. Type /login to sign in',
  CHAT_START_FAILED: 'Claude could not be started',
  CHAT_QUEUE_FULL: 'Too many messages are waiting',
  CHAT_MESSAGE_TOO_LARGE: 'The message is too long',
  REQUEST_GONE: 'The request was already answered',
  CHAT_HISTORY_TIMEOUT: 'The conversation is too long to read in time',
  CHAT_SEARCH_TIMEOUT: 'The conversation is too long to read in time',
  DECISION_NOT_OPEN: 'This question was already answered or dropped',
  DECISION_NOT_DROPPED: 'This question was already answered or closed',
  DECISION_NOT_FOUND: 'This question is not there any more',
  INVALID_DECISION_ANSWER: 'The answer could not be sent',
};
// The sentence of a refusal: the page's own where it says more, else the server's message (its Chinese text is in the server dictionary).
const OWN = new Set(['CHAT_UNSUPPORTED', 'CHAT_SIGNED_OUT', 'DECISION_NOT_OPEN', 'DECISION_NOT_DROPPED', 'DECISION_NOT_FOUND', 'INVALID_DECISION_ANSWER']);
export const errorSentence = error => {
  const code = error && error.code;
  const said = error && error.data && error.data.message;
  return (OWN.has(code) ? ERROR_TEXT[code] : said || ERROR_TEXT[code]) || (error && error.message) || 'The request failed';
};
export const PRESENCE_MS = 15000;

export function createChatApi(base, fetcher = (...args) => fetch(...args)) {
  async function call(method, path, body, options = {}) {
    const res = await fetcher(`${base}${path}`, { method, headers: body === undefined ? HEADERS : { ...HEADERS, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), ...options });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || text || `HTTP ${res.status}`), { status: res.status, code: data && data.error, data });
    return data;
  }
  return {
    base,
    snapshot: signal => call('GET', '', undefined, { signal }),
    history: (before, signal, fill = false, around = null) => call('GET', `/history?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}${fill ? '&fill=1' : ''}${around ? `&around=${encodeURIComponent(around)}` : ''}`, undefined, { signal }),
    rewindPreview: id => call('POST', '/rewind/preview', { message_id: id }),
    rewind: (id, mode) => call('POST', '/rewind', { message_id: id, mode }),
    undoRewind: () => call('DELETE', '/rewind'),
    editMessage: id => call('POST', '/rewind/edit', { message_id: id }),
    fork: id => call('POST', '/fork', id ? { message_id: id } : {}),
    search: (q, kind) => call('GET', `/search?limit=100&q=${encodeURIComponent(q)}${kind ? `&kind=${kind}` : ''}`),
    async exportFile(format, thinking) {
      const res = await fetcher(`${base}/export?format=${format}${thinking ? '&thinking=1' : ''}`, { headers: HEADERS });
      if (!res.ok) { const data = await res.json().catch(() => null); throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status, code: data && data.error, data }); }
      const named = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') || '');
      const name = named ? decodeURIComponent(named[1]) : `conversation.${format}`;
      return new File([await res.blob()], name, { type: format === 'md' ? 'text/markdown' : 'application/json' });
    },
    send: body => call('POST', '/messages', body),
    // The address of a picture of the person's message, for an <img>.
    picture: (id, index) => `${base}/pictures/${encodeURIComponent(id)}/${index}`,
    takeBack: id => call('DELETE', `/queue/${encodeURIComponent(id)}`),
    sendNow: id => call('POST', `/queue/${encodeURIComponent(id)}/now`, {}),
    interrupt: () => call('POST', '/interrupt', {}),
    dismissSuggestion: text => call('POST', '/suggestion/dismiss', { text }),
    shell: (id, command) => call('POST', '/shell', { id, command }),
    stopShell: id => call('POST', `/shell/${encodeURIComponent(id)}/stop`, {}),
    commands: () => call('GET', '/commands'),
    screen: name => call('GET', `/screen/${name}`),
    permission: body => call('POST', '/permissions', body),
    config: (key, value) => call('POST', '/config', { key, value }),
    loginStart: () => call('POST', '/login', {}),
    loginCode: code => call('POST', '/login/code', { code }),
    mcp: () => call('GET', '/mcp'),
    mcpDo: (name, action, body = {}) => call('POST', `/mcp/${encodeURIComponent(name)}/${action}`, body),
    stopTask: id => call('POST', `/tasks/${encodeURIComponent(id)}/stop`, {}),
    output: id => call('GET', `/tasks/${encodeURIComponent(id)}/output`),
    respond: (id, body) => call('POST', `/requests/${encodeURIComponent(id)}`, body),
    settings: body => call('POST', '/settings', body),
    answerDecision: (id, body) => call('POST', `/decisions/${encodeURIComponent(id)}/answer`, body),
    dropDecision: id => call('POST', `/decisions/${encodeURIComponent(id)}/drop`, {}),
    reopenDecision: id => call('POST', `/decisions/${encodeURIComponent(id)}/reopen`, {}),
    linkResult: (id, shown) => call('POST', '/open-link-result', { id, shown }),
    presence: (visible, client, keepalive = false) => call('POST', '/presence', client ? { visible, client } : { visible }, keepalive ? { keepalive: true } : {}),
    // Reads the event stream until it ends; `onEvent` per event. Resolves when the server closes it.
    async events(after, onEvent, signal, onOpen) {
      const res = await fetcher(`${base}/events?after=${after}`, { headers: HEADERS, signal });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null);
        throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status, code: data && data.error });
      }
      if (onOpen) onOpen();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut).replace(/\r/g, '');
          buffer = buffer.slice(cut + 2);
          const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
          if (!data) continue;
          try { onEvent(JSON.parse(data)); } catch { /* not an event of ours */ }
        }
      }
    },
  };
}

export function createId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// The snapshot and then the newest history page. In this order: the history is then at least as new as the snapshot, and the events after the
// snapshot's last one are replayed. A transcript too large to read in time does not hold the live conversation back: `olderFailed` says so.
export async function readChat(api, signal, now = () => Date.now()) {
  const snap = await api.snapshot(signal);
  let olderFailed = '';
  const began = now();
  const first = await api.history(null, signal, true).catch(error => { if (error.status !== 504) throw error; olderFailed = errorSentence(error); return null; });
  const page = first && await fillScreen(api, snap, first, signal, began, now);
  return { snap, page, olderFailed };
}

// Whether the rows of a conversation would leave room on the screen.
function short(state) {
  if (toRows(state).length >= FILL_ROWS) return false;
  return state.items.reduce((total, item) => total + (item.kind === 'text' || item.kind === 'user' ? String(item.text || '').length : 0), 0) < FILL_CHARS;
}
// Older pages are put in front of the first one until the screen is full: at most FILL_PAGES, and no longer than FILL_MS since the first was asked.
// A page that fails or is too slow ends it: what is there is drawn.
async function fillScreen(api, snap, first, signal, began, now) {
  let page = first;
  for (let pages = 0; pages < FILL_PAGES && page.next && short(stateOf({ snap, page })); pages += 1) {
    const left = FILL_MS - (now() - began);
    if (left <= 0) break;
    let timer = 0;
    const older = await Promise.race([api.history(page.next, signal).catch(() => null), new Promise(resolve => { timer = setTimeout(resolve, left, null); })]);
    clearTimeout(timer);
    if (!older) break;
    page = { messages: [...older.messages, ...page.messages], next: older.next };
  }
  return page;
}

// What is asked for a session before it is opened (the press or the hover on its row). One at a time: the next one, or time, drops it unused.
export const AHEAD_MS = 10000;
export function createAhead({ fetcher, now = () => Date.now() } = {}) {
  let kept = null; // { base, at, abort, promise }
  const fresh = base => Boolean(kept) && kept.base === base && now() - kept.at < AHEAD_MS;
  return {
    ask(base) {
      if (fresh(base)) return;
      if (kept) kept.abort.abort();
      const abort = new AbortController();
      const promise = readChat(createChatApi(base, fetcher), abort.signal);
      promise.catch(() => {}); // the view that takes it reads again after a failure
      kept = { base, at: now(), abort, promise };
    },
    take(base) {
      if (!fresh(base)) return null;
      const { promise } = kept;
      kept = null;
      return promise;
    },
  };
}

// The conversation the server holds, as a state of its own.
const stateOf = ({ snap, page }) => {
  const state = reduce(createChat(), { type: 'snapshot', snapshot: snap });
  return page ? reduce(state, { type: 'history', messages: page.messages, next: page.next }) : state;
};
// Whether the events after `state` are still all there for a replay: the same conversation, and the server's log reaches back to what `state` has.
const continues = (state, snap) => (!state.sessionId || !snap.session_id || state.sessionId === snap.session_id)
  && state.lastSeq <= (Number(snap.last_seq) || 0) && state.lastSeq >= (Number(snap.first_seq) || 0) - 1;
// Whether `state` shows every message, answer and call of `other`. What the host did is in its events; this finds what something else wrote into the
// conversation (a terminal that continued it).
const signature = item => (item.kind === 'tool' ? `tool ${item.id}` : item.kind === 'user' || item.kind === 'text' ? `${item.kind} ${String(item.text || '').trim()}` : '');
export function covers(state, other) {
  const have = new Set([...state.items, ...state.held].map(signature));
  const names = other.items.map(signature).filter(Boolean);
  // What `other` read further back than `state` holds is not missing from it: the comparison starts at the first thing both have.
  const from = names.findIndex(name => have.has(name));
  return names.slice(Math.max(0, from)).every(name => have.has(name));
}
// The state worth keeping for the next visit: without the messages whose send has no answer yet (the replay brings those the server took).
export const keptState = state => ({ ...state, held: state.held.filter(item => !item.pending) });

// `onOpenLink(event, answer)`: a program of the session opened a web link; `answer(shown)` tells the server and resolves whether this page took it.
// `onGone`: the row is no longer there (or is a terminal now). `onSwitched`: the server is moving it to a terminal. `notify(message)`: a notice.
// `cached`: the state this page kept of the session: it is drawn at once and brought up to date. `ahead`: a `readChat` asked before the view was
// made (a promise). `atEnd()`: whether the person is at the newest message. `prepare()`: what the first draw waits for (the code of the answers).
export function createChatController({ base, fetcher, client, onGone = () => {}, onSwitched = () => {}, notify = () => {}, onOpenLink = () => {}, onCopy = () => {}, now = () => Date.now(), retryMin = RETRY_MIN, awayMs = AWAY_MS, cached = null, ahead = null, atEnd = () => true, prepare = null }) {
  const api = createChatApi(base, fetcher);
  let state = cached || createChat();
  // `updating`: a kept conversation waits for what it missed. `stale`: it could not be brought up to date. `drawn`: how many times a whole
  // conversation was put on the screen at once. `ready`: the first complete draw of this visit is done; `seenAt`: the server's `seen_at` of then.
  // `visit`: how often this view began a new visit by coming back after a long hiding. `away`: the connection has been lost for long enough to say so.
  let view = { connected: true, loading: !cached, unsupported: false, failed: '', older: false, olderFailed: '', switched: false, updating: false, stale: false, drawn: 0, ready: false, seenAt: null, visit: 0, away: false };
  let expected = null; // the server's conversation a kept one is compared with, once the replay has reached it
  const listeners = new Set();
  let snapshot = { chat: state, ...view };
  let dead = false;
  let abort = null;
  let timer = 0;
  let delay = retryMin;
  let run = 0;
  let paused = false;
  let emitting = false;
  // While it is set, the stream's events change `state` but not what is shown (`shown`), so that the screen changes once.
  let catching = null; // { shown, target, asked, guard, slow }
  let hidden = 0; // when the page was hidden
  let failures = 0; // connections that failed one after the other
  // A new visit that is not drawn yet: { hiddenAt, read, seenAt }. It begins with the draw that brings what was missed, in the same change.
  let coming = null;
  const publish = () => {
    snapshot = { chat: catching ? catching.shown : state, ...view };
    for (const listener of [...listeners]) listener();
  };
  // Events come in bursts: one redraw per burst.
  const emit = () => {
    if (emitting) return;
    emitting = true;
    queueMicrotask(() => { emitting = false; if (!dead) publish(); });
  };
  // What the person does, and what an answer of the server says to it: shown at once, also while the conversation waits for what it missed.
  const dispatch = action => {
    if (catching) catching.shown = reduce(catching.shown, action);
    const next = reduce(state, action);
    if (next !== state) { state = next; emit(); compare(); } else if (catching) emit();
  };
  // An event of the stream.
  const receive = event => {
    const next = reduce(state, { type: 'event', event });
    if (next === state) return;
    state = next;
    if (!catching) emit();
    compare();
    check();
  };
  const patch = next => { view = { ...view, ...next }; if ('connected' in next || 'stale' in next) watchAway(); emit(); };
  // `away`: the connection has been lost (or the conversation not up to date) for `awayMs`, which is when the page says so. It counts from the loss,
  // whatever the attempts do meanwhile; while the page is hidden it does not count, and it starts again when the page is shown.
  let awayTimer = 0;
  function watchAway() {
    if (paused || (view.connected && !view.stale)) {
      clearTimeout(awayTimer);
      awayTimer = 0;
      if (view.away) { view = { ...view, away: false }; emit(); }
    } else if (!awayTimer && !view.away) awayTimer = setTimeout(() => { awayTimer = 0; patch({ away: true }); }, awayMs);
  }
  // The draw waits from here on for the events that were missed, at most CATCH_GUARD_MS.
  function hold({ guard = true } = {}) {
    if (!catching) catching = { shown: state, target: null, asked: false, guard: 0, slow: 0 };
    catching.target = null;
    catching.asked = false;
    clearTimeout(catching.guard);
    if (guard) catching.guard = setTimeout(() => finish(), CATCH_GUARD_MS);
    if (!catching.slow && catching.shown.loaded && catching.shown.items.length) catching.slow = setTimeout(() => patch({ updating: true }), UPDATING_MS);
  }
  // Everything is drawn now, in one change.
  function finish() {
    if (!catching) return;
    clearTimeout(catching.guard);
    clearTimeout(catching.slow);
    catching = null;
    view = { ...view, updating: false, drawn: view.drawn + 1, ready: true };
    if (coming && (coming.read || coming.caughtUp)) {
      // Null or absent `seen_at` (an older engine, or a page of another device shows it now): the time this page was hidden.
      view = { ...view, visit: view.visit + 1, seenAt: coming.seenAt || coming.hiddenAt };
      coming = null;
    }
    emit();
  }
  function check() {
    if (catching && catching.target !== null && state.lastSeq >= catching.target) { compare(); finish(); }
  }
  // The number of the last event the server has now: what the replay has to reach. Far behind, the replay is given up for a fresh read.
  async function measure(mine) {
    const from = state.lastSeq;
    catching.asked = true;
    try {
      const snap = await api.snapshot();
      if (mine !== run || dead || !catching) return;
      if (coming && !coming.read) { coming.read = true; coming.seenAt = snap.seen_at || null; }
      if (view.seenAt === null && !view.ready) view = { ...view, seenAt: snap.seen_at || null };
      if (!continues({ ...state, lastSeq: from }, snap) || ((Number(snap.last_seq) || 0) - from > FAR_BEHIND && atEnd())) { void revalidate({ from }); return; }
      catching.target = Number(snap.last_seq) || 0;
      check();
    } catch {
      if (!catching || mine !== run) return;
      catching.asked = false; // the next connection asks again, the guard draws
      if (coming && coming.caughtUp) finish();
    }
  }
  // The server's conversation in place of the kept one; what the person sent from here and still waits for an answer stays.
  const replace = fresh => {
    const known = new Set([...fresh.items, ...fresh.held].map(item => item.id));
    state = { ...fresh, mine: state.mine, sends: state.sends, gone: state.gone, held: [...fresh.held, ...state.held.filter(item => item.pending && !known.has(item.id))] };
    view = { ...view, drawn: view.drawn + 1 };
    emit();
  };
  function compare() {
    if (!expected || state.lastSeq < expected.lastSeq) return;
    const fresh = expected;
    expected = null;
    if (!covers(state, fresh)) replace({ ...fresh, lastSeq: state.lastSeq });
    else if (JSON.stringify(state.decisions) !== JSON.stringify(fresh.decisions)) { state = { ...state, decisions: fresh.decisions }; emit(); }
  }
  // What was asked ahead, once; else (and after its failure) a read of its own.
  async function read(signal) {
    const asked = ahead;
    ahead = null;
    if (asked) { try { return await asked; } catch { /* read it here */ } }
    return readChat(api, signal, now);
  }
  const stop = () => { run += 1; clearTimeout(timer); timer = 0; if (abort) abort.abort(); abort = null; };
  // A message that could not be taken back or sent is with Claude: the queue is read again; the `user` event shows the message.
  const readQueue = async () => {
    try { const snap = await api.snapshot(); dispatch({ type: 'event', event: { type: 'queue', items: snap.queue, send_now: snap.send_now } }); } catch { /* the stream brings it */ }
  };
  // ── Decisions that wait for the person (docs/design/claude-chat-decisions.md) ──
  // What a refusal of a decision route says about the decision itself: the list is put right at once.
  const settled = (id, error) => {
    dispatch({ type: 'decisionMine', id, patch: null });
    if (error.code === 'DECISION_NOT_FOUND') dispatch({ type: 'decisionGot', id, decision: null });
    else if (error.data && error.data.decision) dispatch({ type: 'decisionGot', id, decision: error.data.decision });
  };
  // Answers an open decision with an option or a text; the person's message is shown at once. `message`: the finished words, when the box had them.
  // Rejects with the sentence for the person; the decision is then as the server has it.
  async function answer(id, { option = null, text = null, message }) {
    const decision = decisionsOf(state).find(entry => entry.id === id);
    if (!decision || decision.state !== 'open') throw new Error(ERROR_TEXT.DECISION_NOT_OPEN);
    dispatch({ type: 'decisionMine', id, patch: { state: 'answered', answer: { option, text, by: 'page' } } });
    const chinese = questionLang(decision.question) === 'zh';
    if (chinese && !message && globalThis.I18n && globalThis.I18n.loadZh) await globalThis.I18n.loadZh();
    const said = message || answerText(decision.question, option === null ? { text } : { label: decision.options[option].label });
    const messageId = createId();
    dispatch({ type: 'send', id: messageId, text: said, images: 0, at: now() });
    try {
      // The server writes the English sentence itself; other words are sent along.
      const result = await api.answerDecision(id, { id: messageId, ...(option === null ? { text } : { option }), ...(message || chinese ? { message: said } : {}) });
      dispatch({ type: 'sent', id: messageId, queued: Boolean(result && result.queued) });
      dispatch({ type: 'decisionGot', id, decision: (result && result.decision) || decision });
      return messageId;
    } catch (error) {
      dispatch({ type: 'sendFailed', id: messageId });
      settled(id, error);
      throw new Error(errorSentence(error));
    }
  }
  // Drop and its Undo -> whether it was done.
  async function change(id, to, route) {
    dispatch({ type: 'decisionMine', id, patch: { state: to } });
    try {
      const result = await route(id);
      dispatch({ type: 'decisionGot', id, decision: result.decision });
      return true;
    } catch (error) {
      settled(id, error);
      notify(errorSentence(error));
      return false;
    }
  }
  const said = promise => promise.catch(error => { throw new Error(errorSentence(error)); });
  const fatal = error => {
    if (error.code === 'CHAT_UNSUPPORTED' || error.status === 501) { patch({ unsupported: true, loading: false }); return true; }
    if (error.code === 'CHAT_NOT_CHAT' || error.status === 404) { onGone(); return true; }
    return false;
  };
  function later(work) {
    clearTimeout(timer);
    timer = setTimeout(work, delay);
    delay = Math.min(delay * 2, RETRY_MAX);
  }
  async function stream(mine) {
    while (mine === run && !dead && !paused) {
      let restart = false;
      try {
        abort = new AbortController();
        if (catching && catching.target === null && !catching.asked) void measure(mine);
        await api.events(state.lastSeq, event => {
          if (mine !== run || view.switched) return;
          // The session is a terminal from now on: this stream ends for good, and the page follows when the list says so.
          if (event.type === 'switched' && event.ui === 'terminal') { patch({ switched: true, connected: true }); abort.abort(); onSwitched(); return; }
          // A copy by a program of the session: not replayed either; the page's copy bar offers it.
          if (event.type === 'copy') { if (typeof event.text === 'string') onCopy(event.text); return; }
          // Not part of the conversation and not replayed (no `seq`): the page's own link handling takes it.
          if (event.type === 'open-link') {
            onOpenLink(event, shown => api.linkResult(event.id, shown).then(answer => Boolean(answer && answer.taken), () => false));
            return;
          }
          // The server has sent what it had when the stream opened (a newer engine; no `seq`).
          if (event.type === 'caught-up') {
            // A new visit is drawn with the snapshot's `seen_at`: that read finishes it (`measure`).
            if (coming && !coming.read) coming.caughtUp = true;
            else if (catching) { compare(); finish(); }
            return;
          }
          // The old conversation stays on the screen until the new one is read.
          if (event.type === 'reset') { hold({ guard: false }); receive(event); restart = true; abort.abort(); return; }
          receive(event);
        }, abort.signal, () => { delay = retryMin; failures = 0; patch({ connected: true, stale: false }); });
      } catch (error) {
        if (mine !== run || dead || view.switched) return;
        if (!restart && fatal(error)) return;
      }
      if (mine !== run || dead || view.switched) return;
      if (restart) { expected = null; void revalidate({ force: true }); return; }
      failures += 1;
      patch({ connected: false, ...(failures > 1 ? { stale: true } : {}) });
      await new Promise(resolve => later(resolve));
      if (mine !== run || dead || paused) return;
      hold(); // what was missed meanwhile is drawn in one change
    }
  }
  async function load() {
    stop();
    finish();
    const mine = run;
    patch({ loading: true, failed: '', olderFailed: '', switched: false });
    try {
      abort = new AbortController();
      const prepared = prepare && new Promise(resolve => {
        const timer = setTimeout(resolve, PREPARE_MS);
        const done = () => { clearTimeout(timer); resolve(); };
        Promise.resolve(prepare()).then(done, done);
      });
      const [{ snap, page, olderFailed }] = await Promise.all([read(abort.signal), prepared]);
      if (mine !== run) return;
      if (olderFailed) patch({ olderFailed });
      if (!view.ready) view = { ...view, seenAt: snap.seen_at || null, ready: true };
      dispatch({ type: 'snapshot', snapshot: snap });
      if (page) dispatch({ type: 'history', messages: page.messages, next: page.next });
    } catch (error) {
      if (mine !== run || dead) return;
      if (fatal(error)) return;
      patch({ failed: errorSentence(error), loading: false, connected: false });
      later(() => { void load(); });
      return;
    }
    delay = retryMin;
    failures = 0;
    patch({ loading: false, connected: true, stale: false });
    void stream(mine);
  }
  // A kept conversation: the events since then are replayed onto it, without a draw until they are all there. It is read again beside that, for what
  // the events cannot say (the server started again, or something else wrote into the conversation). `from`: the last event the screen has.
  // `force`: the conversation was reset, so the one that is read replaces it.
  async function revalidate({ from = null, force = false } = {}) {
    stop();
    const mine = run;
    expected = null;
    hold({ guard: !force });
    let failed = false;
    try {
      abort = new AbortController();
      const answer = await read(abort.signal);
      if (mine !== run) return;
      if (coming && !coming.read) { coming.read = true; coming.seenAt = answer.snap.seen_at || null; }
      if (view.seenAt === null && !view.ready) view = { ...view, seenAt: answer.snap.seen_at || null };
      if (answer.olderFailed) patch({ olderFailed: answer.olderFailed });
      const behind = (Number(answer.snap.last_seq) || 0) - (from === null ? state.lastSeq : from);
      if (!force && continues(state, answer.snap) && !(behind > FAR_BEHIND && atEnd())) {
        expected = stateOf(answer);
        if (catching) { catching.target = expected.lastSeq; catching.asked = true; }
        compare();
        check();
      } else {
        const fresh = stateOf(answer);
        replace(force ? { ...fresh, reset: state.reset } : fresh);
        finish();
      }
    } catch (error) {
      if (mine !== run || dead) return;
      if (fatal(error)) { finish(); return; }
      failed = true;
      // What is kept stays on the screen; the stream below tries again.
      patch({ stale: true });
      if (force) { later(() => { void revalidate({ force: true }); }); return; }
    }
    if (!failed) delay = retryMin;
    void stream(mine);
  }
  async function readOlder() {
    patch({ older: true, olderFailed: '' });
    const mine = run;
    try {
      const page = await api.history(state.historyNext);
      if (mine === run) dispatch({ type: 'history', messages: page.messages, next: page.next });
    } catch (error) { if (mine === run) patch({ olderFailed: errorSentence(error) }); }
    patch({ older: false });
  }
  // Older pages until `done(state with them)`, at most `limit`, put in front in one change.
  async function collect(done, limit) {
    if (view.older || view.olderFailed || !state.historyNext) return;
    patch({ older: true });
    const mine = run;
    let next = state.historyNext;
    let messages = [];
    let failed = '';
    for (let pages = 0; pages < limit && next; pages += 1) {
      try {
        const page = await api.history(next);
        messages = [...page.messages, ...messages];
        next = page.next;
      } catch (error) { failed = errorSentence(error); break; }
      if (mine !== run || done(reduce(state, { type: 'history', messages, next }))) break;
    }
    if (mine === run && messages.length) dispatch({ type: 'history', messages, next });
    patch({ older: false, ...(mine === run && failed ? { olderFailed: failed } : {}) });
  }
  return {
    api,
    get state() { return state; },
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start() { void (cached ? revalidate() : load()); },
    // "Not up to date": read it again.
    refresh() { delay = retryMin; failures = 0; patch({ stale: false }); void revalidate(); },
    // What to keep for the next visit, or null when there is nothing to show at once then.
    kept: () => (view.loading || view.unsupported || view.failed || view.switched || !state.loaded ? null : keptState(state)),
    retry() { delay = retryMin; void load(); },
    // While the page is hidden no stream is kept; shown again, it continues after the last event, and what it missed is drawn in one change.
    pause() { if (paused) return; paused = true; hidden = now(); watchAway(); if (!view.loading) stop(); },
    resume() {
      if (!paused) return;
      paused = false;
      watchAway();
      if (dead || view.unsupported || view.loading || view.switched) return;
      stop();
      delay = retryMin;
      const away = now() - hidden;
      if (away >= NEW_VISIT_MS) coming = { hiddenAt: hidden, read: false, caughtUp: false, seenAt: null };
      if (away >= SHORT_HIDE_MS || catching) hold();
      void stream(run);
    },
    // Scrolling asks for the older page; after a failure only Retry does, so a slow transcript is not read again and again.
    async older() { if (!view.older && !view.olderFailed && state.historyNext) await readOlder(); },
    // The view is not filled: older pages, collected into one change.
    fill: () => { const rows = toRows(state).length; return collect(next => toRows(next).length >= rows + 20, FILL_PAGES); },
    // Older pages until `done(state)`, at most 10, in one change.
    olderUntil: done => (done(state) ? Promise.resolve() : collect(done, 10)),
    async retryOlder() { if (!view.older) await readOlder(); },
    // Resolves when the server took the message; rejects with the sentence for the person (the box then keeps the text).
    // `renamed`: given when the engine answers `/rename <name>` itself; it is called with the new title, and no message row is shown.
    async send({ text, images = [], priority = 'next', renamed = null }) {
      if (text.length > TEXT_MAX) throw new Error('The message is too long');
      // A message that starts with the quote of an open question ("Other…") answers it, so that the question closes.
      const hit = images.length ? null : matchQuote(text, openDecisions(state));
      if (hit) return answer(hit.decision.id, { text: hit.rest, message: text });
      const id = createId();
      if (renamed && !images.length && places.renameCommand(text)?.name) {
        let answered;
        try { answered = await api.send({ id, text, images: [], priority }); } catch (error) { throw new Error(errorSentence(error)); }
        if (typeof answered?.renamed === 'string') renamed(answered.renamed);
        return id;
      }
      // An engine that serves sent pictures: they are on the screen at once, from the data here.
      const shown = state.pictures && images.length > 0;
      if (shown) keepSent(id, images);
      dispatch({ type: 'send', id, text, images: images.length, ...(shown ? { pictures: images.map(image => picture.pictureSize(image.data)) } : {}), at: now() });
      try {
        const answer = await api.send({ id, text, images: images.map(image => ({ media_type: image.media_type, data: image.data })), priority });
        dispatch({ type: 'sent', id, queued: Boolean(answer && answer.queued) });
        return id;
      } catch (error) {
        dispatch({ type: 'sendFailed', id });
        dropSent(id);
        throw new Error(errorSentence(error));
      }
    },
    // A `!` command: the server runs it and its `shell` events draw it. Rejects with the sentence for the person.
    async runShell(command) {
      try { await api.shell(createId(), command); } catch (error) { throw new Error(errorSentence(error)); }
    },
    // A command that needs the terminal screen: said in the conversation, with the way there.
    terminalOnly(command) { dispatch({ type: 'terminalOnly', command, at: now() }); },
    async stopShell(id) {
      try { await api.stopShell(id); } catch (error) { notify(errorSentence(error)); }
    },
    async answerDecision(id, choice) {
      try { await answer(id, choice); return true; } catch (error) { notify(error.message); return false; }
    },
    dropDecision: id => change(id, 'dropped', api.dropDecision),
    reopenDecision: id => change(id, 'open', api.reopenDecision),
    // -> 'taken', 'late' (Claude has it already) or 'failed' (said here).
    async takeBack(id) {
      try { await api.takeBack(id); dispatch({ type: 'takenBack', id }); dropSent(id); return 'taken'; }
      catch (error) {
        if (error.code !== 'MESSAGE_NOT_QUEUED') { notify(errorSentence(error)); return 'failed'; }
        // Too late: Claude has it.
        await readQueue();
        return 'late';
      }
    },
    // The step that runs goes to the background and the waiting messages go to Claude; the stream says what came of it.
    async sendNow(id) {
      try { await api.sendNow(id); }
      catch (error) {
        if (error.code === 'MESSAGE_NOT_QUEUED') await readQueue();
        else notify(errorSentence(error));
      }
    },
    // The close button of the suggestion line. Resolves false when the server did not take it.
    async dismissSuggestion(text) {
      try { await api.dismissSuggestion(text); return true; } catch (error) { notify(errorSentence(error)); return false; }
    },
    async interrupt() {
      try { await api.interrupt(); } catch (error) { notify(errorSentence(error)); }
    },
    async stopTask(id) {
      try { await api.stopTask(id); } catch (error) { notify(errorSentence(error)); }
    },
    // Rewind, fork, find and export (ChatRewind.jsx, ChatFind.jsx, ChatExport.jsx). Each rejects with the sentence for the person.
    rewindPreview: id => said(api.rewindPreview(id)),
    rewind: (id, mode) => said(api.rewind(id, mode)),
    undoRewind: () => said(api.undoRewind()),
    editMessage: id => said(api.editMessage(id)),
    fork: id => said(api.fork(id)),
    search: (q, kind) => said(api.search(q, kind)),
    exportFile: (format, thinking) => said(api.exportFile(format, thinking)),
    // Older pages in one request until the message `uuid` of a search result is among them.
    async through(uuid) {
      if (view.older || !state.historyNext) return;
      patch({ older: true });
      const mine = run;
      try {
        const page = await api.history(state.historyNext, undefined, false, uuid);
        if (mine === run) dispatch({ type: 'history', messages: page.messages, next: page.next });
      } catch (error) { if (mine === run) notify(errorSentence(error)); }
      patch({ older: false });
    },
    async respond(id, body) {
      try { await api.respond(id, body); dispatch({ type: 'resolved', id }); }
      catch (error) {
        if (error.code === 'REQUEST_GONE') dispatch({ type: 'resolved', id });
        notify(errorSentence(error));
      }
    },
    async settings(change) {
      try {
        const answer = await api.settings(change);
        dispatch({ type: 'event', event: { type: 'info', info: (answer && answer.info) || change } });
      } catch (error) { notify(errorSentence(error)); }
    },
    presence(visible, keepalive) { return api.presence(visible, client, keepalive).catch(() => { /* an offline or older engine */ }); },
    destroy() { dead = true; stop(); clearTimeout(awayTimer); if (catching) { clearTimeout(catching.guard); clearTimeout(catching.slow); } listeners.clear(); },
  };
}
