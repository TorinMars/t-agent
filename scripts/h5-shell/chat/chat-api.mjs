// The requests of one chat session and its controller: the state of the view (chat-state.mjs), the loading, the event stream with its reconnects,
// and the actions ("Loading and the stream" in docs/design/claude-chat-page.md). `base` is `<tasksBase>/<task>/terminals/<terminal>/chat`, the same
// for this machine and a linked engine. No React and no DOM here but `fetch`, which a test replaces.
import { createChat, reduce } from './chat-state.mjs';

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
};
// The sentence of a refusal: the page's own where it says more, else the server's message (its Chinese text is in the server dictionary).
const OWN = new Set(['CHAT_UNSUPPORTED', 'CHAT_SIGNED_OUT']);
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
    interrupt: () => call('POST', '/interrupt', {}),
    commands: () => call('GET', '/commands'),
    stopTask: id => call('POST', `/tasks/${encodeURIComponent(id)}/stop`, {}),
    output: id => call('GET', `/tasks/${encodeURIComponent(id)}/output`),
    respond: (id, body) => call('POST', `/requests/${encodeURIComponent(id)}`, body),
    settings: body => call('POST', '/settings', body),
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

// `onGone`: the row is no longer there (or is a terminal now). `onSwitched`: the server is moving it to a terminal. `notify(message)`: a notice.
export function createChatController({ base, fetcher, client, onGone = () => {}, onSwitched = () => {}, notify = () => {}, now = () => Date.now(), retryMin = RETRY_MIN }) {
  const api = createChatApi(base, fetcher);
  let state = createChat();
  let view = { connected: true, loading: true, unsupported: false, failed: '', older: false, olderFailed: '', switched: false };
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
  const dispatch = action => { const next = reduce(state, action); if (next !== state) { state = next; emit(); } };
  const patch = next => { view = { ...view, ...next }; emit(); };
  const stop = () => { run += 1; clearTimeout(timer); timer = 0; if (abort) abort.abort(); abort = null; };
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
      const snap = await api.snapshot(abort.signal);
      if (mine !== run) return;
      dispatch({ type: 'snapshot', snapshot: snap });
      // A transcript too large to read in time does not hold the live conversation back: it gets a line with Retry.
      const page = await api.history(null, abort.signal).catch(error => { if (error.status !== 504) throw error; patch({ olderFailed: errorSentence(error) }); return null; });
      if (mine !== run) return;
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
    start() { void load(); },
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
    async takeBack(id) {
      try { await api.takeBack(id); dispatch({ type: 'takenBack', id }); }
      catch (error) {
        if (error.code !== 'MESSAGE_NOT_QUEUED') { notify(errorSentence(error)); return; }
        // Too late: Claude has it. The queue is read again; the `user` event shows the message.
        try { dispatch({ type: 'event', event: { type: 'queue', items: (await api.snapshot()).queue } }); } catch { /* the stream brings it */ }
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
