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

// What one request takes, and how many run at a time: a small piece is answered soon.
export const LINE_PIECE = 1500;
export const LINE_PARALLEL = 3;
// Before these a block starts: a list item or a heading (a blank line ends one too).
const STARTS = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]|#{1,6}[ \t])/;

// One text segment cut at block ends into pieces of at most `max`; a block longer than that is a piece of its own, and only a block that no request
// takes is cut inside (splitText).
export function blockPieces(text, max = LINE_PIECE) {
  const blocks = [];
  let lines = [];
  const flush = () => { if (lines.some(line => line.trim())) blocks.push(lines.join('\n').replace(/\s+$/, '')); lines = []; };
  for (const line of String(text).split('\n')) {
    if (!line.trim()) { flush(); continue; }
    if (STARTS.test(line)) flush();
    lines.push(line);
  }
  flush();
  const pieces = [];
  let now = '';
  for (const block of blocks.flatMap(block => (block.length > TRANSLATE_MAX ? splitText(block).map(piece => piece.text) : [block]))) {
    // A blank line between blocks changes nothing for a list, and keeps paragraphs apart.
    if (now && now.length + 2 + block.length > max) { pieces.push(now); now = ''; }
    now += now ? `\n\n${block}` : block;
  }
  if (now) pieces.push(now);
  return pieces;
}

// The reply as its parts in order: { type: 'code', lang } | { type: 'piece', text, blocks }, `blocks` null until the piece is translated. A piece
// without a Latin letter stays as it is and is not sent.
export function partsOf(source, max = LINE_PIECE) {
  return segmentsOf(source).flatMap(part => (part.type === 'code' ? [part] : blockPieces(part.text, max).map(text => ({
    type: 'piece', text, blocks: LATIN.test(text) ? null : [{ kind: 'paragraph', sentences: [{ en: text, zh: text, pair: false }] }],
  }))));
}

export const NOT_SET_UP = 'Translation service not configured yet';

async function postText(url, text, fetcher) {
  const res = await fetcher(url, { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* plain-text error */ }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
  return { data, status: res.status };
}
const empty = status => Object.assign(new Error('Translation result is empty'), { status });

// One sentence or a paragraph into Chinese (the popover of reading help).
export async function requestChinese(text, fetcher = (...args) => fetch(...args)) {
  const { data, status } = await postText('/api/translate/zh', text, fetcher);
  if (!data || typeof data.text !== 'string' || !data.text.trim()) throw empty(status);
  return data.text;
}
// One piece of a reply, sentence by sentence: the blocks of services/translate-lines.js.
export async function requestLines(text, fetcher = (...args) => fetch(...args)) {
  const { data, status } = await postText('/api/translate/zh-lines', text, fetcher);
  if (!data || !Array.isArray(data.blocks) || !data.blocks.length) throw empty(status);
  return data.blocks;
}

// Whether any of the Chinese is there to show.
export const hasLines = entry => Boolean(entry && entry.parts && entry.parts.some(part => part.type === 'piece' && part.blocks));

// One entry a reply: { status: 'busy' | 'done' | 'failed' | 'setup', shown, parts, message }. Up to LINE_PARALLEL pieces are asked at a time and each is
// drawn when it is answered; a failed one does not hide the others, and asking again asks only for what is missing. What is translated is kept, so that
// hiding and showing it asks nothing again.
export function createTranslations(send = requestLines) {
  const entries = new Map();
  const listeners = new Set();
  const set = (key, entry) => {
    if (entry) entries.set(key, entry); else entries.delete(key);
    for (const listener of listeners) listener();
  };
  const patch = (key, change) => { const entry = entries.get(key); if (entry) set(key, { ...entry, ...change }); };
  const run = async (key, source) => {
    const before = entries.get(key);
    const parts = before && before.parts ? before.parts.slice() : partsOf(source);
    set(key, { status: 'busy', shown: true, parts });
    const waiting = parts.map((part, index) => index).filter(index => parts[index].type === 'piece' && !parts[index].blocks);
    let failure = null;
    const worker = async () => {
      while (waiting.length && !(failure && failure.message === NOT_SET_UP)) {
        const index = waiting.shift();
        try {
          const blocks = await send(parts[index].text);
          parts[index] = { ...parts[index], blocks };
          patch(key, { parts: parts.slice() });
        } catch (error) {
          if (!failure || error.message === NOT_SET_UP) failure = error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(LINE_PARALLEL, waiting.length) }, worker));
    if (!failure) patch(key, { status: 'done' });
    // A request that got no answer has the browser's own words: the line says only that it failed.
    else if (failure.message === NOT_SET_UP) set(key, { status: 'setup' });
    else patch(key, { status: 'failed', message: failure.status ? failure.message : '' });
  };
  const get = key => entries.get(key) || null;
  return {
    get,
    // The whole translation of this reply stands on the page.
    showing: key => { const entry = get(key); return Boolean(entry && entry.shown && hasLines(entry)); },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    // The button: asks, hides, shows again, or asks again after a failure. Nothing while it runs.
    toggle(key, source) {
      const entry = entries.get(key);
      if (entry && entry.status === 'busy') { if (!entry.shown) patch(key, { shown: true }); return Promise.resolve(); }
      if (entry && entry.status === 'done') { patch(key, { shown: !entry.shown }); return Promise.resolve(); }
      return run(key, source);
    },
    dismiss: key => set(key, null),
    // Puts it away without losing it: what runs finishes unseen, what is translated is hidden, a bare failure line goes.
    hide(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (entry.status === 'busy' || entry.status === 'done' || hasLines(entry)) patch(key, { shown: false });
      else set(key, null);
    },
  };
}

export const translations = createTranslations();
