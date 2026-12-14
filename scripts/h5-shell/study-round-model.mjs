// The study round of the mouse handle's study bubble ("The round" and "How an answer counts" in docs/design/study-spelling.md). Pure: no React, no DOM, no
// network, so it is tested with node (test/study-round-model.test.js) and a later step can pause a round and bring it back (the whole state is plain data).
// Two levels:
//   - a WORD (`newWord`, `pressTile`, `hint`, `undo`, `giveUp`, `resultOf`): the slots of one word, its tiles in random order, the wrong tiles, the hint and the
//     grade it earns (again, hard or good: the Spell practice of the Learn page, no Easy);
//   - a ROUND (`newRound`, `skipCurrent`, `backCurrent`, `advance`, `progress`, `roundResult`): up to five words, the counter and the dots, the skip rules.
// Every function returns a new state and never changes the one it was given.

export const ROUND_SIZE = 5;
export const MAX_LETTERS = 15; // longer words are left out of a round (they stay due for the Learn page's own practice)
export const MAX_WRONG = 3; // the third wrong tile on a word shows the answer
export const MAX_SKIPS = 2; // a word skipped this many times leaves the round without an answer

// A character is a letter slot (it gets a tile) when it is a letter or a digit; a hyphen, an apostrophe or a space is filled in by itself.
const LETTER = /[\p{L}\p{N}]/u;
const lower = ch => String(ch).toLowerCase();

// The characters of a word as slots: { ch, fixed } (a fixed slot is shown filled and counts as a slot but has no tile).
export function slotsOf(word) {
  return [...String(word || '').trim()].map(ch => ({ ch, fixed: !LETTER.test(ch) }));
}

// The tiles of a word: one per letter (a repeated letter is its own tile), lower case, in a random order, no decoy letters. `random` is a function giving a
// number in [0, 1) (the tests hand in a seeded one).
export function tilesOf(word, random = Math.random) {
  const tiles = slotsOf(word).filter(slot => !slot.fixed).map((slot, index) => ({ id: index, ch: lower(slot.ch) }));
  for (let i = tiles.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles;
}

// A word card the round can use: a word of at most MAX_LETTERS characters that has its meaning (a Spell card shows it).
export const eligible = card => Boolean(card) && card.kind !== 'sentence' && typeof card.en === 'string' && card.en.trim().length > 0
  && [...card.en.trim()].length <= MAX_LETTERS && typeof card.zh === 'string' && card.zh.trim().length > 0 && !card.suspended;

// A card's meaning split into the part of speech and the text: "n. <Chinese text>" gives { pos: 'n.', text: '<Chinese text>' }; a meaning that does not start with one has none.
export function meaningOf(zh) {
  const text = String(zh || '').trim();
  const match = /^((?:adj|adv|n|v|vt|vi|prep|pron|conj|int|interj|num|art|aux|abbr)\.)\s*(.*)$/i.exec(text);
  return match && match[2] ? { pos: match[1].toLowerCase(), text: match[2] } : { pos: '', text };
}

// ── One word ──
// { card, word, slots, tiles, placed: [{ tile, hinted }] (the letters in the slots, in order), wrong (wrong tiles so far), firstWrong ({ index, ch } of the first
//   wrong tile: the letter slot it was tried in and the letter), shake (counts the rejected tiles: a change makes the bubble shake that tile), rejected (the
//   tile id of the last rejected tile, until the next accepted one), hinted, gaveUp, status: 'playing' | 'done' | 'revealed',
//   isNew (a new word: the card was never answered, `reps` 0 or missing; the same rule as `is_new` of the Learn practice cards; a review word otherwise),
//   sentence ({ before, word, after } when the word is spelled inside its example sentence, `study-sentence.mjs`; null when it is spelled alone: the bubble's setting is off or
//   the card has no usable sentence; it is fixed when the word is made, so the answer's mode says what the bubble showed) }
export function newWord(card, random = Math.random, sentence = null) {
  const word = String(card.en).trim();
  const slots = slotsOf(word);
  return {
    card, word, slots, tiles: tilesOf(word, random), placed: [], wrong: 0, firstWrong: null, shake: 0, rejected: null, hinted: false, gaveUp: false, status: 'playing', isNew: !(Number(card.reps) > 0),
    sentence: sentence || null,
  };
}

const letterSlots = state => state.slots.filter(slot => !slot.fixed);
export const lettersLeft = state => letterSlots(state).length - state.placed.length;
export const isFinished = state => state.status !== 'playing';
export const usedTiles = state => new Set(state.placed.map(item => item.tile));
// The letter the next slot needs, or '' when the word is complete.
export const nextLetter = state => (lettersLeft(state) > 0 ? lower(letterSlots(state)[state.placed.length].ch) : '');

const finishIfComplete = state => (lettersLeft(state) === 0 ? { ...state, status: 'done', rejected: null } : state);

// A tile tapped: the right letter fills the next slot (any unused tile of that letter does), a wrong one is refused at once (it does not fill; `shake` and
// `rejected` tell the bubble to shake it), and the MAX_WRONG-th wrong tile shows the answer.
export function pressTile(state, tileId) {
  if (state.status !== 'playing') return state;
  const tile = state.tiles.find(item => item.id === tileId);
  if (!tile || usedTiles(state).has(tile.id)) return state;
  if (tile.ch === nextLetter(state)) return finishIfComplete({ ...state, placed: [...state.placed, { tile: tile.id, hinted: false }], rejected: null });
  const wrong = state.wrong + 1;
  const next = {
    ...state, wrong, shake: state.shake + 1, rejected: tile.id, firstWrong: state.firstWrong || { index: state.placed.length, ch: tile.ch },
  };
  return wrong >= MAX_WRONG ? { ...next, status: 'revealed' } : next;
}

// The physical keyboard ("The physical keyboard" in docs/design/study-spelling.md): a typed character is the tap on the first unused tile that holds it (case
// ignored), so it is graded exactly like that tap. A character with no unused tile (not in the word, or all of them used) is a wrong try just like a refused tile,
// only there is no tile to shake. Returns the same state for a finished word or an empty character.
const sameChar = (a, b) => String(a).normalize('NFC').toLowerCase() === String(b).normalize('NFC').toLowerCase();
export function tileForChar(state, ch) {
  const used = usedTiles(state);
  return state.tiles.find(item => !used.has(item.id) && sameChar(item.ch, ch)) || null;
}
export function pressChar(state, ch) {
  if (state.status !== 'playing' || !ch) return state;
  const tile = tileForChar(state, ch);
  if (tile) return pressTile(state, tile.id);
  const wrong = state.wrong + 1;
  const next = { ...state, wrong, shake: state.shake + 1, rejected: null, firstWrong: state.firstWrong || { index: state.placed.length, ch: lower(ch).normalize('NFC') } };
  return wrong >= MAX_WRONG ? { ...next, status: 'revealed' } : next;
}

// The hint (the lightbulb, a tap on the ball): the next letter goes into its slot, taken from an unused tile of that letter; it counts as help.
export function hint(state) {
  if (state.status !== 'playing' || lettersLeft(state) === 0) return state;
  const used = usedTiles(state);
  const tile = state.tiles.find(item => !used.has(item.id) && item.ch === nextLetter(state));
  if (!tile) return state;
  return finishIfComplete({ ...state, placed: [...state.placed, { tile: tile.id, hinted: true }], hinted: true, rejected: null });
}

// Takes the last letter back (the dashed backspace tile, or a tap on the last filled slot). It never counts as a mistake. A letter the hint gave stays.
export function undo(state) {
  if (state.status !== 'playing' || !state.placed.length || state.placed[state.placed.length - 1].hinted) return state;
  return { ...state, placed: state.placed.slice(0, -1), rejected: null };
}
export const canUndo = state => state.status === 'playing' && state.placed.length > 0 && !state.placed[state.placed.length - 1].hinted;

// "I don't know": the answer is shown and the word counts as wrong.
export function giveUp(state) {
  if (state.status !== 'playing') return state;
  return { ...state, status: 'revealed', gaveUp: true, rejected: null };
}

// The grade a finished word earns (the table of "How an answer counts"): good with no wrong tile and no hint; hard with a hint and no wrong tile, or done after
// one or two wrong tiles (also with a hint: a hint after a wrong tile is hard too); again for the third wrong tile and for "I don't know". null while playing.
export function gradeOf(state) {
  if (state.status === 'revealed') return 'again';
  if (state.status !== 'done') return null;
  return state.wrong > 0 || state.hinted ? 'hard' : 'good';
}
export const firstTry = state => state.status === 'done' && state.wrong === 0 && !state.hinted;
// A word that waits for the person's tap before the next one comes: the answer was shown (the third wrong tile, "I don't know"), so it can be read in peace
// ("The round" in docs/design/study-spelling.md). A word finished right (also after one or two wrong tiles) moves on by itself after ADVANCE_MS.
export const needsTap = state => Boolean(state) && state.status === 'revealed';

// What the person typed, for the answer record of a word that went wrong: the word with its first wrong tile in the place it was tried ("" after
// "I don't know"). A word with no wrong tile is the word itself.
export function typedText(state) {
  if (state.gaveUp) return '';
  if (!state.firstWrong) return state.word;
  let letter = -1;
  return [...state.word].map(ch => {
    if (!LETTER.test(ch)) return ch;
    letter += 1;
    return letter === state.firstWrong.index ? state.firstWrong.ch : ch;
  }).join('');
}

// The result of a finished word as the answer endpoint wants it (POST /api/learn/cards/:id/answer, graded like the Learn page's Spell practice:
// a word done after wrong tiles is hard but counted as a mistake, like "Almost"), or null while it is being played. The mode is `spell` for a word spelled alone and `fill`
// (the Learn page's Fill the gap, which sends the same for a word asked inside its sentence) for a word spelled inside a sentence; a wrong answer's `expected` is then the gap
// word as written in the sentence, as Fill the gap sends it. `tag` is the first mistake tag of the Learn page's checker (learn-grade.mjs mistakeTag), handed in so this
// module stays free of it.
export function resultOf(state, tagFor = () => 'spelling') {
  const grade = gradeOf(state);
  if (!grade) return null;
  const correct = grade === 'good' || (state.status === 'done' && state.wrong === 0);
  const answer = typedText(state);
  const mode = state.sentence ? 'fill' : 'spell';
  const body = { mode, grade, correct, answer };
  if (!correct) {
    body.expected = state.sentence ? state.sentence.word : state.word;
    body.tag = tagFor({ mode, expected: body.expected, answer, gaveUp: state.gaveUp });
    body.hinted = Boolean(state.hinted && !state.gaveUp);
  }
  return { grade, correct, first: firstTry(state), wrong: state.wrong, hinted: state.hinted, gaveUp: state.gaveUp, body };
}

// ── The round ──
// { entries: [{ card, word (a word state), skips, left (it left the round unanswered), answer ({ grade, first, hinted, wrong, ... } once finished), due (the
//   card's next due time in ms, once the answer came back) }], order: [entry index...] (the order the words come in: a skipped word goes to the end),
//   cursor (index into `order` of the word shown), over (no word is left to play) }
// Up to ROUND_SIZE eligible cards of `cards`, in the order given (due first, then new). `sentenceOf(card)`: the sentence a word is spelled inside (study-sentence.mjs
// `sentenceFor`), or null; without it every word is spelled alone.
export function newRound(cards, random = Math.random, size = ROUND_SIZE, sentenceOf = null) {
  const picked = (Array.isArray(cards) ? cards : []).filter(eligible).slice(0, size);
  const entries = picked.map(card => ({ card, word: newWord(card, random, sentenceOf ? sentenceOf(card) : null), skips: 0, left: false, answer: null, due: null }));
  return { entries, order: entries.map((_, index) => index), cursor: 0, over: entries.length === 0 };
}

const settled = entry => entry.left || entry.word.status !== 'playing';
const pending = entry => !settled(entry);
export const current = round => (round.over ? null : round.entries[round.order[round.cursor]] || null);
export const currentIndex = round => (round.over ? -1 : round.order[round.cursor]);

// The first position in `order`, starting at `from` and wrapping, whose word is still to be played; -1 when none is.
function pickNext(round, from) {
  const count = round.order.length;
  for (let step = 0; step < count; step += 1) {
    const at = (from + step) % count;
    if (pending(round.entries[round.order[at]])) return at;
  }
  return -1;
}
const moveTo = (round, at) => (at < 0 ? { ...round, over: true } : { ...round, cursor: at });

// Replaces the shown word by `change(word)`; the round is the same when nothing changed.
export function updateCurrent(round, change) {
  const index = currentIndex(round);
  if (index < 0) return round;
  const entry = round.entries[index];
  const word = change(entry.word);
  if (word === entry.word) return round;
  const entries = round.entries.slice();
  entries[index] = { ...entry, word };
  return { ...round, entries };
}

// Records what the answer endpoint said (the card's next due time, ms) and the result on the entry at `index`.
export function setAnswer(round, index, answer, due = null) {
  const entry = round.entries[index];
  if (!entry) return round;
  const entries = round.entries.slice();
  entries[index] = { ...entry, answer, due: Number.isFinite(due) ? due : entry.due };
  return { ...round, entries };
}

// The wheel spun down. A word still to be played is skipped: it goes to the end of the round, nothing is sent, the counter and the dots do not change; skipped
// MAX_SKIPS times it leaves the round unanswered (it stays due). A finished word (a right one shown while the next is about to come, or a revealed one that waits
// for the tap) is never skipped: spinning down is the same as "Next word" and just gives way to the next.
export function skipCurrent(round) {
  const index = currentIndex(round);
  if (index < 0) return round;
  const entry = round.entries[index];
  if (settled(entry)) return advance(round);
  const skips = entry.skips + 1;
  const entries = round.entries.slice();
  entries[index] = { ...entry, skips, left: skips >= MAX_SKIPS };
  const order = round.order.filter(item => item !== index).concat(index);
  return moveTo({ ...round, entries, order }, pickNext({ ...round, entries, order }, round.cursor));
}

// The wheel spun up: the previous word of this round, to look at it or to carry on with one that is not finished (a finished word is shown as it ended and is
// never answered again). A word that left the round is passed over. Nothing before the first.
export function backCurrent(round) {
  if (round.over) return round;
  for (let at = round.cursor - 1; at >= 0; at -= 1) {
    if (!round.entries[round.order[at]].left) return { ...round, cursor: at };
  }
  return round;
}

// After a finished word: the next word still to be played (after this one, then from the start), or the end of the round.
export function advance(round) {
  if (round.over) return round;
  return moveTo(round, pickNext(round, round.cursor + 1));
}

// The counter and the dots: `position` is the word on the screen (the words finished or left, plus one; while a finished word is still shown, a right one in its pause
// or a revealed one waiting for the "Next word" tap, its own number: the next one counts only after it moved on), `total` the words the round had at the start; one dot
// per word in the order the words were given: 'done' (finished; with its grade and `first`), 'left', 'current' or 'pending' (the next word is not 'current' before the tap).
export function progress(round) {
  const total = round.entries.length;
  const done = round.entries.filter(settled).length;
  const here = currentIndex(round);
  const shown = here >= 0 ? round.entries[here] : null;
  const holding = Boolean(shown && !shown.left && settled(shown)); // a finished word is still on the screen
  return {
    position: Math.max(1, Math.min(total, holding ? done : done + 1)), total, done,
    dots: round.entries.map((entry, index) => {
      if (entry.left) return { state: 'left', grade: null };
      if (entry.word.status !== 'playing') return { state: 'done', grade: gradeOf(entry.word), first: firstTry(entry.word) };
      return { state: index === here ? 'current' : 'pending', grade: null };
    }),
  };
}

// The end of the round: how many were right on the first try, one record per word in the order given, the words to practise again (a grade other than good, or
// a word that was skipped) and the skipped ones. `size` is how many words there were.
export function roundResult(round) {
  const entries = round.entries.map(entry => ({
    id: entry.card.id, en: entry.word.word, zh: entry.card.zh, status: entry.left ? 'left' : entry.word.status, grade: entry.left ? null : gradeOf(entry.word),
    first: firstTry(entry.word), hinted: entry.word.hinted, wrong: entry.word.wrong, due: entry.due,
  }));
  const answered = entries.filter(entry => entry.grade);
  return {
    size: entries.length, answered: answered.length, first: entries.filter(entry => entry.first).length, entries,
    practise: entries.filter(entry => entry.grade !== 'good'), skipped: entries.filter(entry => entry.status === 'left').length,
    nextDue: answered.map(entry => entry.due).filter(Number.isFinite).reduce((low, due) => (low === null || due < low ? due : low), null),
  };
}
