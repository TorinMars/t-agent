// What "English learning mode" keeps while the page is open ("English learning mode" in docs/design/claude-chat-page.md): the checks of the
// person's messages by their text, the discussions about single sentences, and which discussion is open. Nothing goes into browser storage. No
// React and no page: test/claude-chat-learn-mode.test.js runs it in Node. Nothing of this is sent to the Claude session.
import { mergeMessages, ndjsonLines } from '../learn-model.mjs';
import { NOT_SET_UP } from './chat-translate.mjs';
import { ASKED_MAX, FIND_MAX, questionCount } from './learn-mode-model.mjs';

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
const STOPPED = 'The answer stopped before it was complete.';

function emitter() {
  const listeners = new Set();
  return {
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    emit: () => { for (const listener of [...listeners]) listener(); },
  };
}

async function json(res) {
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* plain text */ }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || raw || `HTTP ${res.status}`), { status: res.status });
  return data || {};
}

// ---- The checks of the person's messages ----
// An entry: { status: 'busy' } or { status: 'done', check }. A failure leaves no entry, so it can be asked again.
export function createChecks(fetcher = (...args) => fetch(...args)) {
  const entries = new Map();
  const { subscribe, emit } = emitter();
  // The server keeps one check for strings that differ only in spacing, so this page does too.
  const keyOf = text => String(text).replace(/\s+/g, ' ').trim();
  const set = (text, entry) => { if (entry) entries.set(keyOf(text), entry); else entries.delete(keyOf(text)); emit(); };
  const post = (url, body) => fetcher(url, { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(json);
  return {
    subscribe,
    get: text => entries.get(keyOf(text)) || null,
    // Asks for the check of `text` once. Resolves to the error's words when it failed, else to ''.
    async check(text, lang) {
      if (entries.has(keyOf(text))) return '';
      set(text, { status: 'busy' });
      try {
        const check = await post('/api/learn/writing-check', { text, lang, translate: true });
        set(text, { status: 'done', check });
        return '';
      } catch (error) {
        set(text, null);
        return error.message;
      }
    },
    // The stored checks of the newest messages (no model call); a failure changes nothing.
    async find(texts) {
      const wanted = [...new Set(texts.filter(Boolean))].slice(-FIND_MAX);
      if (!wanted.length) return;
      try {
        const data = await post('/api/learn/writing-check/find', { texts: wanted, translate: true });
        for (const check of data.checks || []) if (check && check.text) entries.set(keyOf(check.text), { status: 'done', check });
        emit();
      } catch { /* nothing is shown */ }
    },
    // Questions were asked about the check `uid`: its count.
    asked(uid, count) {
      // The server keeps the last ten questions of a sentence, and counts those.
      const kept = Math.min(count, ASKED_MAX);
      for (const [text, entry] of entries) if (entry.check && entry.check.uid === uid && entry.check.asked !== kept) set(text, { ...entry, check: { ...entry.check, asked: kept } });
    },
  };
}

// ---- The discussions ----
// A target: { about: 'mine', uid, ... } or { about: 'reply', sentence, word, around, ... }.
export const threadKey = target => (target.about === 'mine' ? `mine:${target.uid}` : `reply:${target.sentence}`);
const EMPTY = Object.freeze({ status: 'idle', messages: Object.freeze([]), translator: true, pending: null, failed: null, error: '' });

export function createThreads(fetcher = (...args) => fetch(...args), { onCount = () => {} } = {}) {
  const entries = new Map();
  const { subscribe, emit } = emitter();
  const get = key => entries.get(key) || EMPTY;
  const set = (key, patch) => { entries.set(key, { ...get(key), ...patch }); emit(); };
  const add = (key, target, list) => {
    const messages = mergeMessages(get(key).messages, list);
    set(key, { messages });
    onCount(target, questionCount(messages));
  };

  async function load(target) {
    const key = threadKey(target);
    if (get(key).status === 'loading') return;
    set(key, { status: 'loading', error: '' });
    const query = target.about === 'mine' ? `about=mine&uid=${encodeURIComponent(target.uid)}` : `about=reply&sentence=${encodeURIComponent(target.sentence)}`;
    try {
      const data = await json(await fetcher(`/api/learn/sentence-ask?${query}`, { headers: HEADERS }));
      set(key, { status: 'ok', translator: data.translator !== false });
      add(key, target, data.messages || []);
    } catch (error) { set(key, { status: 'error', error: error.status ? error.message : '' }); }
  }

  // The answer arrives as NDJSON pieces, or as plain JSON.
  async function post(body, onDelta) {
    const res = await fetcher('/api/learn/sentence-ask', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const type = String((res.headers && res.headers.get('content-type')) || '');
    if (!res.ok || !type.includes('ndjson') || !res.body || typeof res.body.getReader !== 'function') return (await json(res)).messages || [];
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const { items, rest } = ndjsonLines(done ? `${buffer}\n` : buffer);
      buffer = rest;
      for (const item of items) {
        if (item && typeof item.delta === 'string') onDelta(item.delta);
        else if (item && item.error) throw Object.assign(new Error(String(item.error)), { status: Number(item.status) || 502 });
        else if (item && item.done) return item.messages || [];
      }
      if (done) throw new Error(STOPPED);
    }
  }

  // One question at a time for a discussion.
  async function ask(target, question) {
    const key = threadKey(target);
    const text = String(question || '').trim();
    if (!text || get(key).pending) return;
    set(key, { pending: { question: text, text: '' }, failed: null });
    const body = target.about === 'mine' ? { about: 'mine', uid: target.uid, question: text } : { about: 'reply', sentence: target.sentence, word: target.word, around: target.around, question: text };
    try {
      const stored = await post(body, piece => { const now = get(key).pending; if (now) set(key, { pending: { ...now, text: now.text + piece } }); });
      add(key, target, stored);
      set(key, { pending: null, translator: true });
    } catch (error) {
      if (error.message === NOT_SET_UP) set(key, { pending: null, translator: false });
      else set(key, { pending: null, failed: { question: text, message: error.message } });
    }
  }

  return { subscribe, get, load, ask };
}

// ---- The discussion that is open ----
// { target, opener } or null.
export function createDiscussion() {
  let open = null;
  const { subscribe, emit } = emitter();
  return {
    subscribe,
    get: () => open,
    open(target) { open = { target, opener: typeof document !== 'undefined' ? document.activeElement : null }; emit(); },
    close() { if (open) { open = null; emit(); } },
  };
}

export const checks = createChecks();
export const discussion = createDiscussion();
export const threads = createThreads(undefined, { onCount: (target, count) => { if (target.about === 'mine') checks.asked(target.uid, count); } });
