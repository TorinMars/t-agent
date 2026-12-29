// Tap or Option+click translation in a Claude reply (docs/design/claude-chat-tap-translate.md): the three levels and their steps, what counts as a
// tap, where the card stands, the state of the one card and its requests, and the pieces of a translated selection. No React and no page (the DOM side
// is reading-help-dom.mjs): test/claude-chat-tap-translate.test.js runs it in Node.
import { NOT_SET_UP, TRANSLATE_MAX, splitText } from './chat-translate.mjs';
import { plainSentence, skeleton } from './reading-help.mjs';

export const LEVELS = ['word', 'sentence', 'paragraph'];
export const PRESS_MS = 600; // a longer press is the person selecting text
export const PRESS_MOVE = 8;
export const SCROLL_GRACE = 150; // a press this soon after a scroll event stops the scroll
export const KEEP_MS = 1000; // a word is saved to Learn once its card has shown this long
export const SELECTION_PIECE = 1500;
export const SELECTION_PARALLEL = 3;
export const USES_HINT = 3; // the dim hint goes away after this many Option+clicks
export const HINT_KEY = 'h5-chat-translate-used';
const ONE_WORD = /^[A-Za-z]+(?:['\u2019-][A-Za-z]+)*$/;

export const oneWord = text => ONE_WORD.test(String(text).trim());

// The next level above `level` whose text differs from the one shown, or -1: the card closes.
export function nextLevel(level, texts) {
  for (let next = level + 1; next < LEVELS.length; next += 1) if (texts[next] !== texts[level]) return next;
  return -1;
}

// Whether a press is a tap: `down` as the pointer went down ({ at, x, y, scrolled: the time of the last scroll }), `up` where and when it ended.
export function isTap(down, up) {
  if (!down) return true;
  if (up.at - down.at > PRESS_MS || Math.hypot(up.x - down.x, up.y - down.y) > PRESS_MOVE) return false;
  return !(down.scrolled && down.at - down.scrolled < SCROLL_GRACE);
}

// The rectangles of a range as one box a line, so that a tint is not doubled where the rectangles of nested elements overlap.
export function mergeLines(rects) {
  const lines = [];
  for (const rect of [...rects].filter(rect => rect.width).sort((a, b) => a.top - b.top)) {
    const line = lines.find(line => Math.abs(line.top - rect.top) < 8);
    if (line) {
      line.left = Math.min(line.left, rect.left);
      line.right = Math.max(line.right, rect.right);
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else lines.push({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom });
  }
  return lines.map(line => ({ ...line, width: line.right - line.left, height: line.bottom - line.top }));
}
export const insideLines = (lines, x, y, slack = 4) => lines.some(rect => x >= rect.left - slack && x <= rect.right + slack && y >= rect.top - slack && y <= rect.bottom + slack);

// Above the selection, else below it, else docked (`dock`: at the end of the view that hides less of it). `box`: the selection; `view`: what is seen.
export function placeCard({ box, size, view, gap = 8, edge = 8 }) {
  const mid = (box.left + box.right) / 2;
  const left = Math.max(view.left + edge, Math.min(mid - size.width / 2, view.right - edge - size.width));
  if (box.top - gap - size.height >= view.top + 4) return { left, top: box.top - gap - size.height, side: 'above' };
  if (box.bottom + gap + size.height <= view.bottom - 4) return { left, top: box.bottom + gap, side: 'below' };
  return { left, side: 'dock', end: box.top - view.top > view.bottom - box.bottom ? 'top' : 'bottom' };
}

// The Chinese of a level that the whole translation on the page already has: `lines` are its pairs ({ en, zh }) in order. Null unless the sentences
// make up exactly this text.
export function zhFrom(lines, text) {
  const want = skeleton(text).out;
  if (!want) return null;
  const has = lines.map(line => skeleton(plainSentence(line.en)).out);
  for (let from = 0; from < lines.length; from += 1) {
    let got = '';
    for (let to = from; to < lines.length && want.startsWith(got + has[to]); to += 1) {
      got += has[to];
      if (got === want) return lines.slice(from, to + 1).map(line => line.zh).join('');
    }
  }
  return null;
}

export const selectionPieces = paragraphs => splitText(paragraphs.join('\n'), SELECTION_PIECE);
export const joinTranslated = pieces => pieces.reduce((out, piece, index) => (piece.zh ? `${out}${index ? piece.joint : ''}${piece.zh}` : out), '');
export const usedCount = text => {
  try { return Object.values(JSON.parse(text) || {}).filter(at => at > 0).length; } catch { return 0; }
};
// The map with one more use.
export const withUse = (text, now = Date.now()) => {
  let map = null;
  try { map = JSON.parse(text); } catch { /* none yet */ }
  return JSON.stringify({ ...(map || {}), [`u${now.toString(36)}`]: now });
};

// ---- The one card of the page ----
// `api`: { meaning(key, hit, mark, onLoading), keep(key, hit, data), sentence(text), whole(key, text), mark? }.
// A tapped card: { mode: 'tap', id, root, key, level, word, sentence, nth, mark, texts: [3], spans: [3], via, status, data, zh, message, kept }.
// A selection: { mode: 'selection', id, root, range, left, length, pieces, status, message, via }.
export function createTapCard(api, { keepMs = KEEP_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const listeners = new Set();
  const sentences = new Map(); // key, text -> { status, zh, message }
  let card = null;
  let ids = 0;
  let timer = null;
  const set = next => { card = next; for (const listener of listeners) listener(); };
  const update = (id, patch) => { if (card && card.id === id) set({ ...card, ...patch }); };
  const stopTimer = () => { if (timer !== null) clearTimer(timer); timer = null; };
  const said = error => (error.message === NOT_SET_UP ? NOT_SET_UP : error.status ? error.message : '');
  const failure = message => (message === NOT_SET_UP ? { status: 'setup', message } : { status: 'failed', message });

  // Shows the level of the card: a word's meaning, else the Chinese of the sentence or paragraph.
  async function fill(id) {
    stopTimer();
    if (!card || card.id !== id) return;
    const { key, level } = card;
    const text = card.texts[level];
    const same = () => card && card.id === id && card.level === level;
    if (level === 0) {
      const hit = { word: card.word, sentence: card.sentence, nth: card.nth };
      const entry = await api.meaning(key, hit, card.mark, () => update(id, { status: 'loading' }));
      if (!same()) return;
      if (entry.status !== 'done') { update(id, failure(entry.message)); return; }
      update(id, { status: 'done', data: entry.data });
      timer = setTimer(() => {
        timer = null;
        if (same()) void Promise.resolve(api.keep(key, hit, entry.data)).then(kept => { if (kept && card && card.id === id && card.level === 0) update(id, { kept: true }); });
      }, keepMs);
      return;
    }
    const whole = api.whole(key, text);
    const cache = `${key}\n${text}`;
    let entry = whole ? { status: 'done', zh: whole } : sentences.get(cache);
    if (!entry || entry.status !== 'done') {
      update(id, { status: 'loading' });
      entry = entry && entry.status === 'loading' ? entry : { status: 'loading', request: api.sentence(text).then(zh => ({ status: 'done', zh }), error => ({ status: 'failed', message: said(error) })) };
      sentences.set(cache, entry);
      entry = await entry.request;
      sentences.set(cache, entry);
      if (!same()) return;
    }
    update(id, entry.status === 'done' ? { status: 'done', zh: entry.zh } : failure(entry.message));
  }

  // A selection, its pieces SELECTION_PARALLEL at a time, each shown as it comes; a failed one is asked again alone.
  async function translate(id) {
    if (!card || card.id !== id) return;
    const pieces = card.pieces.map(piece => ({ ...piece }));
    const waiting = pieces.map((piece, index) => index).filter(index => !pieces[index].zh);
    update(id, { status: 'loading', message: '' });
    let broke = null;
    const worker = async () => {
      while (waiting.length && !broke && card && card.id === id) {
        const index = waiting.shift();
        try {
          pieces[index].zh = await api.sentence(pieces[index].text);
          update(id, { pieces: pieces.map(piece => ({ ...piece })) });
        } catch (error) { broke = said(error); if (broke !== NOT_SET_UP) broke = broke || ''; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SELECTION_PARALLEL, waiting.length) }, worker));
    update(id, broke === null ? { status: 'done' } : failure(broke));
  }

  return {
    get: () => card,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    open(spot) {
      const id = ++ids;
      set({ mode: 'tap', level: 0, status: 'loading', kept: false, data: null, zh: '', message: '', ...spot, id });
      return fill(id);
    },
    // A tap inside the highlight: the next level, else the card closes.
    widen() {
      if (!card || card.mode !== 'tap') return Promise.resolve();
      const level = nextLevel(card.level, card.texts);
      if (level < 0) { this.close(); return Promise.resolve(); }
      set({ ...card, level, status: 'loading', zh: '', message: '', kept: false });
      return fill(card.id);
    },
    openSelection({ root, range, paragraphs, left, via = 'mouse' }) {
      const id = ++ids;
      const length = paragraphs.join('\n').length;
      const long = length > TRANSLATE_MAX;
      stopTimer();
      set({ mode: 'selection', id, root, range, left, length, via, pieces: long ? [] : selectionPieces(paragraphs), status: long ? 'long' : 'loading', message: '' });
      return long ? Promise.resolve() : translate(id);
    },
    retry() {
      if (!card) return Promise.resolve();
      if (card.mode === 'selection') return translate(card.id);
      sentences.delete(`${card.key}\n${card.texts[card.level]}`);
      set({ ...card, status: 'loading' });
      return fill(card.id);
    },
    close() {
      stopTimer();
      if (card) set(null);
    },
  };
}
