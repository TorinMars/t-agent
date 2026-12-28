// The whole translation of a reply into Chinese ("Reading help" in docs/design/claude-chat-page.md): what is sent, and the state of each translated reply
// for as long as the page is open. No React and no page: test/claude-chat-translate.test.js runs it in Node.

// What POST /api/translate/zh takes in one request (MAX_TO_CHINESE_CHARS of services/translator.js; the test keeps them equal).
export const TRANSLATE_MAX = 20000;
const FENCE = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})[ \t]*(.*)$/;
const LATIN = /[A-Za-z]/;

// A reply cut at its fenced code blocks: [{ type: 'text', text } | { type: 'code', lang }]. A fence that is not closed runs to the end.
export function segmentsOf(source) {
  const parts = [];
  let lines = [];
  let fence = '';
  const flush = () => {
    const text = lines.join('\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '');
    if (text) parts.push({ type: 'text', text });
    lines = [];
  };
  for (const line of String(source || '').split('\n')) {
    if (fence) {
      const end = line.trim();
      if (end.length >= fence.length && end === fence[0].repeat(end.length)) fence = '';
      continue;
    }
    const open = FENCE.exec(line);
    if (!open) { lines.push(line); continue; }
    flush();
    fence = open[1];
    parts.push({ type: 'code', lang: open[2].trim().split(/\s+/)[0] || '' });
  }
  flush();
  return parts;
}

// Whether there is anything to translate outside the code blocks.
export const translatable = source => segmentsOf(source).some(part => part.type === 'text' && LATIN.test(part.text));

// Where an oversize text is cut, best first: a paragraph end, a line end, a sentence end, a space.
const CUTS = [/\n[ \t]*\n\s*/g, /\n/g, /[.!?\u3002\uff01\uff1f]\s+/g, /\s+/g];
// Pieces of at most `max` characters, in order: [{ text, joint }], `joint` being what stood before the piece.
export function splitText(text, max = TRANSLATE_MAX) {
  const pieces = [];
  let rest = String(text);
  let joint = '';
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    let cut = null;
    for (const pattern of CUTS) {
      for (const match of head.matchAll(pattern)) {
        // The punctuation of a sentence end stays with the sentence.
        const end = match.index + (/^\s/.test(match[0]) ? 0 : 1);
        if (end > 0 && end <= max) cut = { end, next: match.index + match[0].length };
      }
      if (cut) break;
    }
    if (!cut) cut = { end: max, next: max };
    pieces.push({ text: rest.slice(0, cut.end), joint });
    joint = rest.slice(cut.end, cut.next);
    rest = rest.slice(cut.next);
  }
  if (rest) pieces.push({ text: rest, joint });
  return pieces;
}

// The reply in Chinese, as segments: the code blocks are not sent, text without a Latin letter stays, the pieces go one after another.
export async function translateReply(source, send, max = TRANSLATE_MAX) {
  const done = [];
  for (const part of segmentsOf(source)) {
    if (part.type !== 'text' || !LATIN.test(part.text)) { done.push(part); continue; }
    let out = '';
    for (const piece of splitText(part.text, max)) out += piece.joint + (LATIN.test(piece.text) ? await send(piece.text) : piece.text);
    done.push({ type: 'text', text: out });
  }
  return done;
}

export const NOT_SET_UP = 'Translation service not configured yet';

export async function requestChinese(text, fetcher = (...args) => fetch(...args)) {
  const res = await fetcher('/api/translate/zh', { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* plain-text error */ }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
  if (!data || typeof data.text !== 'string' || !data.text.trim()) throw Object.assign(new Error('Translation result is empty'), { status: res.status });
  return data.text;
}

// One entry a reply: { status: 'busy' | 'done' | 'failed' | 'setup', shown, parts, message }. A finished translation is kept, so that hiding and
// showing it asks nothing again.
export function createTranslations(send = requestChinese) {
  const entries = new Map();
  const listeners = new Set();
  const set = (key, entry) => {
    if (entry) entries.set(key, entry); else entries.delete(key);
    for (const listener of listeners) listener();
  };
  const run = async (key, source) => {
    set(key, { status: 'busy' });
    try {
      const parts = await translateReply(source, send);
      set(key, { status: 'done', shown: !(entries.get(key) || {}).hidden, parts });
    }
    catch (error) {
      // A request that got no answer has the browser's own words: the line says only that it failed.
      set(key, error.message === NOT_SET_UP ? { status: 'setup' } : { status: 'failed', message: error.status ? error.message : '' });
    }
  };
  return {
    get: key => entries.get(key) || null,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    // The button: asks, hides, shows again, or asks again after a failure. Nothing while it runs.
    toggle(key, source) {
      const entry = entries.get(key);
      if (entry && entry.status === 'busy') { if (entry.hidden) set(key, { status: 'busy' }); return Promise.resolve(); }
      if (entry && entry.status === 'done') { set(key, { ...entry, shown: !entry.shown }); return Promise.resolve(); }
      return run(key, source);
    },
    dismiss: key => set(key, null),
    // Puts it away without losing it: what runs finishes unseen, a finished one is hidden, a failure line goes.
    hide(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (entry.status === 'busy') set(key, { ...entry, hidden: true });
      else if (entry.status === 'done') set(key, { ...entry, shown: false });
      else set(key, null);
    },
  };
}

export const translations = createTranslations();
