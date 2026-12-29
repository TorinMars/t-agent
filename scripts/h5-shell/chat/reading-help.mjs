// "Reading help" of a reply ("Reading help" in docs/design/claude-chat-page.md): what is sent for marking, where a mark goes, where the popover stands,
// and what is kept while the page is open. No React and no page (the DOM side is reading-help-dom.mjs): test/claude-chat-reading-help.test.js runs it in Node.
import { NOT_SET_UP, requestChinese, segmentsOf, splitText } from './chat-translate.mjs';

export const MARK_MAX = 8000; // what POST /api/learn/reading-help takes in one request
export const MARK_PIECE = 1500; // what the page sends at once: a small piece is answered soon
export const MARK_PARALLEL = 3; // pieces asked at a time
export const REPLY_MARKS = 40; // marks of a whole reply, shared by its pieces
export const CONTEXT_MAX = 300; // the sentence a word card keeps
const LATIN = /[A-Za-z]/;
export const WORD = /[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g;

// What is sent: the text outside the fenced code blocks, in pieces of at most `max`, cut as the translation is.
export function markPieces(source, max = MARK_PIECE) {
  const text = segmentsOf(source).filter(part => part.type === 'text').map(part => part.text).join('\n\n');
  return splitText(text, max).map(piece => piece.text).filter(piece => LATIN.test(piece));
}

// The marks of the pieces answered so far (null: not yet): each word once, at its first piece, and each piece at most its share of the reply's marks,
// so that what is drawn stays when another piece arrives.
export function mergeMarks(parts, limit = REPLY_MARKS) {
  const share = Math.max(1, Math.floor(limit / (parts.length || 1)));
  const seen = new Set();
  return parts.flatMap(part => (part || []).filter(word => {
    const name = word.word.toLowerCase();
    return !seen.has(name) && seen.add(name);
  }).slice(0, share));
}

// Letters and digits only, lower case, with the place of each in the text: the drawn text and the Markdown it came from meet here.
export function skeleton(text) {
  let out = '';
  const at = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/[\p{L}\p{N}]/u.test(text[i])) { const low = text[i].toLowerCase()[0]; out += low; at.push(i); }
  }
  return { out, at };
}
// A sentence of the Markdown source without what is not drawn: link addresses, tags, list and heading markers.
export const plainSentence = sentence => String(sentence || '')
  .replace(/\]\((?:[^()]|\([^()]*\))*\)/g, ']')
  .replace(/<[^>\n]*>/g, ' ')
  .replace(/^[ \t]*(?:>[ \t]*)*(?:(?:\d+[.)]|[-*+]|#{1,6})[ \t]+)?/gm, '');

const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function wordMatches(text, word, from = 0, to = text.length) {
  const pattern = new RegExp(`(?<![A-Za-z0-9])${escape(word)}(?![A-Za-z0-9])`, 'g');
  let found = [...text.slice(from, to).matchAll(pattern)];
  if (!found.length) found = [...text.slice(from, to).matchAll(new RegExp(pattern.source, 'gi'))];
  return found.map(match => from + match.index);
}

// Where each item ({ word, sentence, nth? }) stands in the drawn `text`: at the `nth` occurrence of the word inside its sentence, else the first
// one that no other item took. `skipped(offset)`: a place that takes no mark (code, a link). -> [{ item, start, end, from, to }] (`from` / `to`: the
// sentence). An item whose sentence or word is not there is left out.
export function placeItems(text, items, skipped = () => false) {
  const hay = skeleton(text);
  const taken = new Set();
  const placed = [];
  for (const item of items) {
    const needle = skeleton(plainSentence(item.sentence)).out;
    if (!needle || !item.word) continue;
    const found = hay.out.indexOf(needle);
    if (found < 0) continue;
    const from = hay.at[found];
    let to = hay.at[found + needle.length - 1] + 1;
    while (to < text.length && /[.!?:;,)\]"'\u2019\u201d]/.test(text[to])) to += 1;
    const all = wordMatches(text, item.word, from, to);
    const free = all.filter(start => !taken.has(start) && !skipped(start));
    const start = item.nth === undefined ? free[0] : (free.includes(all[item.nth]) ? all[item.nth] : undefined);
    if (start === undefined) continue;
    taken.add(start);
    placed.push({ item, start, end: start + item.word.length, from, to });
  }
  return placed;
}

// Where the sentence of `text` around the place `offset` stands: cut at sentence ends and line ends.
export function sentenceRange(text, offset) {
  const ends = /[.!?\u3002\uff01\uff1f]+["'\u201d\u2019)\]]*(?=\s|$)|\n+/g;
  let from = 0;
  let to = text.length;
  for (const match of text.matchAll(ends)) {
    const end = match.index + (match[0].startsWith('\n') ? 0 : match[0].length);
    if (end <= offset) from = match.index + match[0].length;
    else { to = end; break; }
  }
  return { from, to };
}
// That sentence as one line. `nth`: how often the word stood before it in that sentence.
export function sentenceAt(text, offset, word) {
  const { from, to } = sentenceRange(text, offset);
  const nth = Math.max(0, wordMatches(text, word, from, offset).length);
  return { sentence: text.slice(from, to).replace(/\s+/g, ' ').trim(), nth };
}

// The sentence cut to `max` characters with the word kept in it.
export function clipContext(sentence, word, max = CONTEXT_MAX) {
  if (sentence.length <= max) return sentence;
  const at = Math.max(0, sentence.toLowerCase().indexOf(word.toLowerCase()));
  const from = Math.max(0, Math.min(sentence.length - max, at - Math.floor((max - word.length) / 2)));
  return sentence.slice(from, from + max);
}

// Where the popover stands: centred over the word, `edge` from the screen's sides, `gap` above `clear` (the word's line, or the whole sentence);
// below it only when there is no room above. `view`: what is seen of the conversation and the screen's width.
export function placePopover({ word, clear, size, view, gap = 8, edge = 8 }) {
  const left = Math.max(view.left + edge, Math.min((word.left + word.right) / 2 - size.width / 2, view.right - edge - size.width));
  const above = clear.top - gap - size.height;
  if (above >= view.top + 4) return { left, top: above, side: 'above' };
  const below = clear.bottom + gap;
  return { left, top: Math.max(view.top + 4, Math.min(below, view.bottom - 4 - size.height)), side: 'below' };
}

// Whether the server kept the word card: only then the page says so.
export const saveOutcome = (status, data) => ((status === 200 && data && data.card) || (status === 202 && data && data.queued) ? 'saved' : 'none');

async function post(url, body, fetcher) {
  const res = await fetcher(url, { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* plain-text error */ }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
  return { status: res.status, data };
}
export function requests(fetcher = (...args) => fetch(...args)) {
  return {
    mark: async text => {
      const { data, status } = await post('/api/learn/reading-help', { text }, fetcher);
      if (!data || !Array.isArray(data.words)) throw Object.assign(new Error('Translation result is empty'), { status });
      return data;
    },
    word: async (word, context) => {
      const { data, status } = await post('/api/translate/word', { word, context }, fetcher);
      if (!data || !data.meaning) throw Object.assign(new Error('Translation result is empty'), { status });
      return data;
    },
    sentence: text => requestChinese(text, fetcher),
    save: async card => {
      const { data, status } = await post('/api/learn/cards', card, fetcher);
      return saveOutcome(status, data);
    },
  };
}

// A request that got no answer has the browser's own words: nothing is said of them.
const said = error => (error.status ? error.message : '');
export const sameItem = (a, b) => a.word.toLowerCase() === b.word.toLowerCase() && skeleton(plainSentence(a.sentence)).out === skeleton(plainSentence(b.sentence)).out;
const EMPTY_TURN = Object.freeze({ on: false, status: 'idle', words: Object.freeze([]), level: '', message: '', looked: Object.freeze([]), saved: 0, dismissed: false });

// One turn: { on, status: 'idle'|'busy'|'done'|'failed'|'setup', words, level, message, looked, saved, dismissed }; `pop`: the one popover of the page.
// `api`: requests(). Every value handed out is replaced, never changed.
export function createReadingHelp(api = requests()) {
  const turns = new Map();
  const meanings = new Map(); // turn, word, sentence -> { status, data, message }
  const chinese = new Map(); // turn, sentence -> { status, text, message }
  const cards = new Map(); // word -> promise of 'saved' | 'none'
  const kept = new Map(); // turn -> Set of saved words
  const answered = new Map(); // turn -> { source, parts }: the words of each piece, null while it has none
  const listeners = new Set();
  let pop = null;
  let ids = 0;
  const emit = () => { for (const listener of listeners) listener(); };
  const turn = key => turns.get(key) || EMPTY_TURN;
  const set = (key, patch) => { turns.set(key, { ...turn(key), ...patch }); emit(); };
  const setPop = next => { pop = next; emit(); };
  const update = (id, patch) => { if (pop && pop.id === id) setPop({ ...pop, ...patch }); };

  // Up to MARK_PARALLEL pieces at a time, each drawn as it is answered; after a failure only the pieces without an answer are asked again.
  async function run(key, source) {
    const pieces = markPieces(source);
    let done = answered.get(key);
    if (!done || done.source !== source) { done = { source, parts: pieces.map(() => null) }; answered.set(key, done); }
    set(key, { status: 'busy', message: '', dismissed: false, words: mergeMarks(done.parts) });
    const waiting = pieces.map((piece, index) => index).filter(index => !done.parts[index]);
    let failure = null;
    const worker = async () => {
      while (waiting.length && !(failure && failure.message === NOT_SET_UP)) {
        const index = waiting.shift();
        try {
          const data = await api.mark(pieces[index]);
          done.parts[index] = data.words.filter(word => word && word.word && word.sentence);
          set(key, { words: mergeMarks(done.parts), level: data.level || turn(key).level });
        } catch (error) {
          if (!failure || error.message === NOT_SET_UP) failure = error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MARK_PARALLEL, waiting.length) }, worker));
    if (!failure) set(key, { status: 'done' });
    else set(key, failure.message === NOT_SET_UP ? { status: 'setup' } : { status: 'failed', message: said(failure) });
  }

  // A meaning was on the screen: the word stays underlined, and its card is posted once a page load. -> true when the server has the card.
  async function keep(key, hit, data) {
    const entry = { word: hit.word, sentence: hit.sentence, nth: hit.nth, looked: true };
    if (!turn(key).looked.some(known => sameItem(known, entry))) set(key, { looked: [...turn(key).looked, entry] });
    const en = String(data.base || hit.word);
    const zh = String(data.meaning || '');
    if (!zh) return false;
    const name = en.toLowerCase();
    if (!cards.has(name)) {
      cards.set(name, Promise.resolve().then(() => api.save({ kind: 'word', en, zh, source: 'lookup', ...(data.phonetic ? { phonetic: data.phonetic } : {}), context: clipContext(hit.sentence, hit.word) })).catch(() => 'none'));
    }
    if (await cards.get(name) !== 'saved') return false;
    const words = kept.get(key) || new Set();
    words.add(name);
    kept.set(key, words);
    if (turn(key).saved !== words.size) set(key, { saved: words.size });
    return true;
  }
  async function shown(id, key, hit, data) { if (await keep(key, hit, data)) update(id, { kept: true }); }

  // The meaning of a word of a turn: the mark's own, else asked once. `onLoading()` before a request. -> { status: 'done', data } | { status: 'failed', message }.
  async function meaning(key, hit, mark = null, onLoading = () => {}) {
    const known = mark && !mark.looked ? mark : turn(key).words.find(word => sameItem(word, hit));
    if (known) return { status: 'done', data: { meaning: known.zh, phonetic: known.phonetic } };
    const cache = `${key}\n${hit.word.toLowerCase()}\n${hit.sentence}`;
    let entry = meanings.get(cache);
    if (!entry || entry.status === 'failed') {
      entry = { status: 'loading', request: api.word(hit.word, clipContext(hit.sentence, hit.word, 500)).then(data => ({ status: 'done', data }), error => ({ status: 'failed', message: said(error) })) };
      meanings.set(cache, entry);
    }
    if (entry.status !== 'loading') return entry;
    onLoading();
    entry = await entry.request;
    meanings.set(cache, entry);
    return entry;
  }
  async function lookUp(id, key, hit) {
    const entry = await meaning(key, hit, null, () => update(id, { meaning: { status: 'loading' } }));
    update(id, { meaning: entry });
    // Saved only when it was shown: the popover may have gone while the answer was on its way.
    if (entry.status === 'done' && pop && pop.id === id) await shown(id, key, hit, entry.data);
  }

  return {
    turn,
    pop: () => pop,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    // The button: on (marks asked for once; again after a failure) or off.
    toggle(key, source) {
      const now = turn(key);
      if (now.on) {
        set(key, { on: false });
        if (pop && pop.turn === key) setPop(null);
        return Promise.resolve();
      }
      set(key, { on: true, dismissed: false });
      return now.status === 'done' || now.status === 'busy' ? Promise.resolve() : run(key, source);
    },
    retry: (key, source) => (turn(key).status === 'busy' ? Promise.resolve() : run(key, source)),
    // On by itself (English learning mode): only a turn the person has not touched, so one they turned off stays off while the page is open.
    auto(key, source) {
      if (turns.has(key)) return Promise.resolve();
      set(key, { on: true });
      return run(key, source);
    },
    dismiss: key => set(key, { dismissed: true }),
    // A word was tapped. `hit`: { root, start, end, word, sentence, nth }; `mark`: the marked word it is, when it is one.
    open(key, hit, mark = null) {
      const id = ++ids;
      const known = mark && !mark.looked ? mark : turn(key).words.find(word => sameItem(word, hit));
      const data = known ? { meaning: known.zh, phonetic: known.phonetic } : null;
      const zh = chinese.get(`${key}\n${hit.sentence}`);
      setPop({ id, turn: key, ...hit, meaning: data ? { status: 'done', data } : { status: 'loading' }, zh: zh || null, zhShown: false, kept: false });
      return data ? shown(id, key, hit, data) : lookUp(id, key, hit);
    },
    close: () => { if (pop) setPop(null); },
    meaning,
    keep,
    // "Sentence in Chinese": shows it, asking once; again after a failure.
    async chinese() {
      if (!pop) return;
      const { id, turn: key, sentence } = pop;
      const cache = `${key}\n${sentence}`;
      let entry = chinese.get(cache);
      if (entry && entry.status !== 'failed') { update(id, { zh: entry, zhShown: true }); return; }
      entry = { status: 'loading' };
      chinese.set(cache, entry);
      update(id, { zh: entry, zhShown: true });
      try { entry = { status: 'done', text: await api.sentence(sentence) }; }
      catch (error) { entry = { status: 'failed', message: error.message === NOT_SET_UP ? NOT_SET_UP : said(error) }; }
      chinese.set(cache, entry);
      if (pop && pop.sentence === sentence && pop.turn === key) update(pop.id, { zh: entry });
    },
  };
}
