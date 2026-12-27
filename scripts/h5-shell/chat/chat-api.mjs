// The requests of one chat session and its controller: the state of the view (chat-state.mjs), the loading, the event stream with its reconnects,
// and the actions ("Loading and the stream" in docs/design/claude-chat-page.md). `base` is `<tasksBase>/<task>/terminals/<terminal>/chat`, the same
// for this machine and a linked engine. No React and no DOM here but `fetch`, which a test replaces.
import { createChat, reduce } from './chat-state.mjs';
import { answerText, decisionsOf, matchQuote, openDecisions, questionLang } from './decision-model.mjs';

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
export const RETRY_MIN = 1000;
export const RETRY_MAX = 30000;
export const IMAGES_MAX = 10;
export const IMAGE_BYTES = 5 * 1024 * 1024;
export const TEXT_MAX = 200000;

// The server's codes as sentences for the person.
export const ERROR_TEXT = {
  CHAT_UNSUPPORTED: 'This engine needs an update for chat sessions',
  CHAT_NOT_CHAT: 'This session is a terminal session now',
  CHAT_LIMIT: 'Too many chat sessions are running on this engine. Close one and try again',
  CHAT_SIGNED_OUT: 'Claude is signed out. Open a Claude terminal session and run /login',
  CHAT_START_FAILED: 'Claude could not be started',
  CHAT_QUEUE_FULL: 'Too many messages are waiting',
  CHAT_MESSAGE_TOO_LARGE: 'The message is too long',
  REQUEST_GONE: 'The request was already answered',
  CHAT_HISTORY_TIMEOUT: 'The conversation is too long to read in time',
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
    history: (before, signal) => call('GET', `/history?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`, undefined, { signal }),
    send: body => call('POST', '/messages', body),
    takeBack: id => call('DELETE', `/queue/${encodeURIComponent(id)}`),
    sendNow: id => call('POST', `/queue/${encodeURIComponent(id)}/now`, {}),
    interrupt: () => call('POST', '/interrupt', {}),
    commands: () => call('GET', '/commands'),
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
export async function readChat(api, signal) {
  const snap = await api.snapshot(signal);
  let olderFailed = '';
  const page = await api.history(null, signal).catch(error => { if (error.status !== 504) throw error; olderFailed = errorSentence(error); return null; });
  return { snap, page, olderFailed };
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
  return other.items.every(item => { const name = signature(item); return !name || have.has(name); });
}
// The state worth keeping for the next visit: without the messages whose send has no answer yet (the replay brings those the server took).
export const keptState = state => ({ ...state, held: state.held.filter(item => !item.pending) });

// `onOpenLink(event, answer)`: a program of the session opened a web link; `answer(shown)` tells the server and resolves whether this page took it.
// `onGone`: the row is no longer there (or is a terminal now). `onSwitched`: the server is moving it to a terminal. `notify(message)`: a notice.
// `cached`: the state this page kept of the session: it is drawn at once and brought up to date. `ahead`: a `readChat` asked before the view was
// made (a promise).
export function createChatController({ base, fetcher, client, onGone = () => {}, onSwitched = () => {}, notify = () => {}, onOpenLink = () => {}, now = () => Date.now(), retryMin = RETRY_MIN, cached = null, ahead = null }) {
  const api = createChatApi(base, fetcher);
  let state = cached || createChat();
  let view = { connected: true, loading: !cached, unsupported: false, failed: '', older: false, olderFailed: '', switched: false };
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
  const publish = () => {
    snapshot = { chat: state, ...view };
    for (const listener of [...listeners]) listener();
  };
  // Events come in bursts: one redraw per burst.
  const emit = () => {
    if (emitting) return;
    emitting = true;
    queueMicrotask(() => { emitting = false; if (!dead) publish(); });
  };
  const dispatch = action => { const next = reduce(state, action); if (next !== state) { state = next; emit(); compare(); } };
  // The server's conversation in place of the kept one; what the person sent from here and still waits for an answer stays.
  const replace = fresh => {
    const known = new Set([...fresh.items, ...fresh.held].map(item => item.id));
    state = { ...fresh, mine: state.mine, sends: state.sends, gone: state.gone, held: [...fresh.held, ...state.held.filter(item => item.pending && !known.has(item.id))] };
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
    return readChat(api, signal);
  }
  const patch = next => { view = { ...view, ...next }; emit(); };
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
        await api.events(state.lastSeq, event => {
          if (mine !== run || view.switched) return;
          // The session is a terminal from now on: this stream ends for good, and the page follows when the list says so.
          if (event.type === 'switched' && event.ui === 'terminal') { patch({ switched: true, connected: true }); abort.abort(); onSwitched(); return; }
          // Not part of the conversation and not replayed (no `seq`): the page's own link handling takes it.
          if (event.type === 'open-link') {
            onOpenLink(event, shown => api.linkResult(event.id, shown).then(answer => Boolean(answer && answer.taken), () => false));
            return;
          }
          dispatch({ type: 'event', event });
          if (event.type === 'reset') { restart = true; abort.abort(); }
        }, abort.signal, () => { delay = retryMin; patch({ connected: true }); });
      } catch (error) {
        if (mine !== run || dead || view.switched) return;
        if (!restart && fatal(error)) return;
      }
      if (mine !== run || dead || view.switched) return;
      if (restart) { void load(); return; }
      patch({ connected: false });
      await new Promise(resolve => later(resolve));
    }
  }
  async function load() {
    stop();
    const mine = run;
    patch({ loading: true, failed: '', olderFailed: '', switched: false });
    try {
      abort = new AbortController();
      const { snap, page, olderFailed } = await read(abort.signal);
      if (mine !== run) return;
      if (olderFailed) patch({ olderFailed });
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
    patch({ loading: false, connected: true });
    void stream(mine);
  }
  // A kept conversation: the events since then are replayed onto it, so it changes in place. It is read again beside that, for what the events
  // cannot say (the server started again, or something else wrote into the conversation).
  async function revalidate() {
    stop();
    const mine = run;
    expected = null;
    try {
      abort = new AbortController();
      const answer = await read(abort.signal);
      if (mine !== run) return;
      if (continues(state, answer.snap)) { expected = stateOf(answer); compare(); }
      else replace(stateOf(answer));
      if (answer.olderFailed) patch({ olderFailed: answer.olderFailed });
    } catch (error) {
      if (mine !== run || dead) return;
      if (fatal(error)) return;
      // What is kept stays on the screen; the stream below tries again.
    }
    delay = retryMin;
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
  return {
    api,
    get state() { return state; },
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start() { void (cached ? revalidate() : load()); },
    // What to keep for the next visit, or null when there is nothing to show at once then.
    kept: () => (view.loading || view.unsupported || view.failed || view.switched || !state.loaded ? null : keptState(state)),
    retry() { delay = retryMin; void load(); },
    // While the page is hidden no stream is kept; shown again, it continues after the last event.
    pause() { if (paused) return; paused = true; if (!view.loading) stop(); },
    resume() { if (!paused) return; paused = false; if (dead || view.unsupported || view.loading || view.switched) return; stop(); delay = retryMin; void stream(run); },
    // Scrolling asks for the older page; after a failure only Retry does, so a slow transcript is not read again and again.
    async older() { if (!view.older && !view.olderFailed && state.historyNext) await readOlder(); },
    async retryOlder() { if (!view.older) await readOlder(); },
    // Resolves when the server took the message; rejects with the sentence for the person (the box then keeps the text).
    async send({ text, images = [], priority = 'next' }) {
      if (text.length > TEXT_MAX) throw new Error('The message is too long');
      // A message that starts with the quote of an open question ("Other…") answers it, so that the question closes.
      const hit = images.length ? null : matchQuote(text, openDecisions(state));
      if (hit) return answer(hit.decision.id, { text: hit.rest, message: text });
      const id = createId();
      dispatch({ type: 'send', id, text, images: images.length, at: now() });
      try {
        const answer = await api.send({ id, text, images: images.map(image => ({ media_type: image.media_type, data: image.data })), priority });
        dispatch({ type: 'sent', id, queued: Boolean(answer && answer.queued) });
        return id;
      } catch (error) {
        dispatch({ type: 'sendFailed', id });
        throw new Error(errorSentence(error));
      }
    },
    async answerDecision(id, choice) {
      try { await answer(id, choice); return true; } catch (error) { notify(error.message); return false; }
    },
    dropDecision: id => change(id, 'dropped', api.dropDecision),
    reopenDecision: id => change(id, 'open', api.reopenDecision),
    async takeBack(id) {
      try { await api.takeBack(id); dispatch({ type: 'takenBack', id }); }
      catch (error) {
        if (error.code !== 'MESSAGE_NOT_QUEUED') { notify(errorSentence(error)); return; }
        // Too late: Claude has it.
        await readQueue();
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
    async interrupt() {
      try { await api.interrupt(); } catch (error) { notify(errorSentence(error)); }
    },
    async stopTask(id) {
      try { await api.stopTask(id); } catch (error) { notify(errorSentence(error)); }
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
    destroy() { dead = true; stop(); listeners.clear(); },
  };
}
