// The sentence of the study bubble (scripts/h5-shell/study-sentence.mjs and its parts in study-round-model.mjs, study-session.mjs, study-layout.mjs; "Spelling inside a
// sentence" in docs/design/study-spelling.md): which cards have a usable sentence (the rule of the Learn page's Fill the gap), the cut of a long sentence around its gap, the
// mode of the answer (`fill` when the bubble showed a sentence, `spell` when it did not) and the Learn setting `study_sentence`. The real page is
// scripts/test-h5-study-sentence-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ZH = '\u9650\u6d41';
const card = (id, en, context = '', extra = {}) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', suspended: false, context, context_zh: '', ...extra });
const seeded = seed => { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; };

test('sentenceFor: the word exactly once in the card context, as a whole word, whatever the case; the rule of Fill the gap', async () => {
  const { sentenceFor } = await load('study-sentence.mjs');
  assert.deepEqual(sentenceFor(card(1, 'expire', 'The session cookie will expire in an hour.')), { before: 'The session cookie will ', word: 'expire', after: ' in an hour.' });
  // Punctuation around the word stays outside it.
  assert.deepEqual(sentenceFor(card(2, 'cache', 'Clear the "cache", then reload.')), { before: 'Clear the "', word: 'cache', after: '", then reload.' });
  // A capital at the start of the sentence: the word as written in the sentence is kept, the card's word may be lower case.
  assert.deepEqual(sentenceFor(card(3, 'expire', 'Expire the old tokens first.')), { before: '', word: 'Expire', after: ' the old tokens first.' });
  // At the end, and a hyphenated word.
  assert.deepEqual(sentenceFor(card(4, 'retry', 'Please retry')), { before: 'Please ', word: 'retry', after: '' });
  assert.deepEqual(sentenceFor(card(5, 'e-mail', 'Send an e-mail today.')), { before: 'Send an ', word: 'e-mail', after: ' today.' });
  // The word twice: not usable (a gap would show the other one).
  assert.equal(sentenceFor(card(6, 'cache', 'The cache is not the cache you wanted.')), null);
  // None: no context, a context without the word, a context that has the word only inside another word or in another form.
  assert.equal(sentenceFor(card(7, 'cache', '')), null);
  assert.equal(sentenceFor(card(8, 'cache', 'Nothing here.')), null);
  assert.equal(sentenceFor(card(9, 'expire', 'The token expires soon.')), null, 'another form of the word is not the word');
  assert.equal(sentenceFor(card(10, 'session', "The session's cookie and the sessions list.")), null);
  // A sentence card, or a missing card, has none.
  assert.equal(sentenceFor(card(11, 'cache', 'Clear the cache.', { kind: 'sentence' })), null);
  assert.equal(sentenceFor(null), null);
  // The same answer as the Learn page's own rule.
  const { contextGap } = await load('learn-model.mjs');
  for (const item of [card(1, 'expire', 'The session cookie will expire in an hour.'), card(6, 'cache', 'The cache is not the cache you wanted.'), card(9, 'expire', 'The token expires soon.')]) {
    assert.equal(Boolean(sentenceFor(item)), Boolean(contextGap(item)));
  }
});

test('sentenceView: the punctuation next to the gap sticks to it, a short sentence is whole, the pieces join back to the sentence', async () => {
  const { sentenceFor, sentenceView, sentenceText } = await load('study-sentence.mjs');
  const view = sentenceView(sentenceFor(card(1, 'cache', 'Clear the "cache", then reload.')));
  assert.deepEqual(view, { head: 'Clear the ', tail: '"', lead: '",', rest: ' then reload.', cut: { start: false, end: false } });
  assert.equal(sentenceText(view, '___'), 'Clear the "___", then reload.');
  const plain = sentenceView(sentenceFor(card(2, 'expire', 'The session cookie will expire in an hour.')));
  assert.deepEqual([plain.head, plain.tail, plain.lead, plain.rest], ['The session cookie will ', '', '', ' in an hour.']);
  const start = sentenceView(sentenceFor(card(3, 'expire', 'Expire it.')));
  assert.deepEqual([start.head, start.tail, start.lead, start.rest], ['', '', '', ' it.']);
  const end = sentenceView(sentenceFor(card(4, 'retry', 'Please retry.')));
  assert.deepEqual([end.head, end.tail, end.lead, end.rest], ['Please ', '', '.', '']);
  assert.equal(sentenceView(null), null);
});

test('sentenceView: a long sentence is cut around the gap at word boundaries with an ellipsis, the gap is always kept, the text stays within the limit', async () => {
  const { sentenceFor, sentenceView, sentenceText, SENTENCE_MAX } = await load('study-sentence.mjs');
  const words = n => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const longBoth = `${words(40)} expire ${words(40)}.`;
  const both = sentenceView(sentenceFor(card(1, 'expire', longBoth)));
  assert.equal(both.cut.start && both.cut.end, true);
  const shown = sentenceText(both);
  assert.ok([...shown].length <= SENTENCE_MAX + 2, `at most ${SENTENCE_MAX} characters and two ellipses: ${[...shown].length}`);
  assert.ok(both.head.startsWith('\u2026'), 'an ellipsis in front');
  assert.ok(both.rest.endsWith('\u2026'), 'an ellipsis behind');
  assert.match(both.head, /^\u2026word\d+ /, 'cut at the start of a word, no half word');
  assert.match(both.rest, / word\d+\u2026$/, 'cut at the end of a word, no half word');
  // Both sides share the room about equally.
  assert.ok(Math.abs([...both.head].length - [...both.rest].length) <= 12);
  // A long text before the gap and a short one after it: the short side stays whole, the long side takes the rest.
  const before = sentenceView(sentenceFor(card(2, 'expire', `${words(60)} expire soon.`)));
  assert.equal(before.cut.start, true);
  assert.equal(before.cut.end, false);
  assert.equal(`${before.lead}${before.rest}`, ' soon.');
  assert.ok([...sentenceText(before)].length <= SENTENCE_MAX + 1);
  // A long text after the gap and a short one before it.
  const after = sentenceView(sentenceFor(card(3, 'expire', `Do expire ${words(60)}.`)));
  assert.equal(after.cut.start, false);
  assert.equal(after.cut.end, true);
  assert.equal(after.head, 'Do ');
  assert.ok([...sentenceText(after)].length <= SENTENCE_MAX + 1);
  // A sentence at the limit is whole; one character more is cut.
  const exact = 'a'.repeat(30);
  const whole = sentenceView({ before: `${exact} `, word: 'x', after: ` ${exact}` }, { max: 62 });
  assert.equal(whole.cut.start || whole.cut.end, false);
  // A limit of the caller's own; words with no space at all (a very long token) are cut inside it, never lost; the gap stays.
  const token = sentenceView({ before: 'x'.repeat(200), word: 'cache', after: 'y'.repeat(200) }, { max: 40 });
  assert.equal(token.cut.start && token.cut.end, true);
  assert.ok([...sentenceText(token)].length <= 42);
  // Non-ASCII text counts by character, not by code unit.
  const wide = sentenceView({ before: '\u{1F600}'.repeat(100), word: 'cache', after: '.' }, { max: 20 });
  assert.ok([...wide.head].length <= 21);
});

test('the layout: lines of sentence text and the bubble height estimate', async () => {
  const { textLines, bubbleHeight, SENTENCE_LINE } = await load('study-layout.mjs');
  assert.deepEqual([0, 1, 38, 39, 76, 110].map(textLines), [0, 1, 1, 2, 2, 3]);
  assert.equal(bubbleHeight({ letters: 6, text: 2 }) - bubbleHeight({ letters: 6 }), 2 * SENTENCE_LINE.HEIGHT);
});

test('a word made with a sentence keeps it; the answer mode is fill with the gap word as written in the sentence, spell without', async () => {
  const model = await load('study-round-model.mjs');
  const { sentenceFor } = await load('study-sentence.mjs');
  const withSentence = card(1, 'expire', 'Expire the old tokens first.');
  const alone = card(2, 'cache');
  const round = model.newRound([withSentence, alone], seeded(5), 5, sentenceFor);
  assert.deepEqual(round.entries.map(entry => Boolean(entry.word.sentence)), [true, false]);
  assert.equal(model.newRound([withSentence], seeded(5)).entries[0].word.sentence, null, 'no sentence function: every word alone');
  const tag = info => `${info.mode}:${info.expected}:${info.answer}`;
  const spellWord = (word, text) => {
    let state = word;
    for (const ch of text) {
      const used = new Set(state.placed.map(item => item.tile));
      state = model.pressTile(state, state.tiles.find(tile => !used.has(tile.id) && tile.ch === ch).id);
    }
    return state;
  };
  // Right: the mode only.
  const right = model.resultOf(spellWord(round.entries[0].word, 'expire'), tag);
  assert.deepEqual([right.grade, right.correct, right.body.mode, 'expected' in right.body], ['good', true, 'fill', false]);
  assert.equal(model.resultOf(spellWord(round.entries[1].word, 'cache'), tag).body.mode, 'spell');
  // Wrong (I don't know): expected is the word as the sentence writes it, the tag is made for the fill mode.
  const gaveUp = model.resultOf(model.giveUp(round.entries[0].word), tag);
  assert.deepEqual([gaveUp.grade, gaveUp.body.mode, gaveUp.body.expected, gaveUp.body.tag, gaveUp.body.answer], ['again', 'fill', 'Expire', 'fill:Expire:', '']);
  const gaveUpAlone = model.resultOf(model.giveUp(round.entries[1].word), tag);
  assert.deepEqual([gaveUpAlone.body.mode, gaveUpAlone.body.expected, gaveUpAlone.body.tag], ['spell', 'cache', 'spell:cache:']);
  // The grades do not depend on the mode.
  let hinted = model.hint(round.entries[0].word);
  hinted = spellWord(hinted, 'xpire');
  assert.deepEqual([model.resultOf(hinted, tag).grade, model.resultOf(hinted, tag).correct], ['hard', true]);
});

// A session over fake parts, like test/study-session.test.js.
async function make(deck, values) {
  const { createStudySession } = await load('study-session.mjs');
  const calls = [];
  const answered = new Set();
  const api = async (method, url, body) => {
    calls.push([method, url, body]);
    if (url.startsWith('/api/learn/queue')) return { cards: deck.filter(item => !answered.has(item.id)) };
    if (url === '/api/learn/summary') return { next_due_at: null, new_left: 0, words: 12 };
    const match = /^\/api\/learn\/cards\/(\d+)\/answer$/.exec(url);
    if (match) { answered.add(Number(match[1])); return { card: { id: Number(match[1]), due_at: new Date(Date.UTC(2030, 0, 1)).toISOString() } }; }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const timers = [];
  const session = createStudySession({ api, random: seeded(3), tag: info => `${info.mode}-tag`, setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  if (values) session.setSettings({ study_with_handle: true, ...values });
  const settle = () => new Promise(done => setImmediate(done));
  const shown = () => { const state = session.getState(); return state.round.entries[state.round.order[state.round.cursor]]; };
  const spell = word => { for (const ch of word) { const entry = shown(); const used = new Set(entry.word.placed.map(item => item.tile)); session.press(entry.word.tiles.find(tile => !used.has(tile.id) && tile.ch === ch.toLowerCase()).id); } };
  return { session, calls, settle, shown, spell, timers, answers: () => calls.filter(call => call[0] === 'POST' && /answer$/.test(call[1])).map(call => call[2]) };
}

test('the session: the queue is the spell queue; a word with a sentence is spelled inside it and answered as fill, a word without as spell; nothing is skipped', async () => {
  const deck = [card(1, 'expire', 'The session cookie will expire in an hour.'), card(2, 'cache', ''), card(3, 'token', 'The token is not the token you need.')];
  const { session, calls, settle, shown, spell, answers } = await make(deck, {});
  session.open();
  await settle();
  assert.ok(calls.some(call => call[1] === '/api/learn/queue?mode=spell&limit=15'), 'the same queue as before');
  const round = session.getState().round;
  assert.deepEqual(round.entries.map(entry => entry.card.en), ['expire', 'cache', 'token'], 'no card is left out for lacking a sentence');
  assert.deepEqual(round.entries.map(entry => Boolean(entry.word.sentence)), [true, false, false], 'the word twice has none');
  spell('expire');
  await settle();
  session.nextWord();
  spell('cache');
  await settle();
  session.nextWord();
  assert.deepEqual(answers().map(body => body.mode), ['fill', 'spell']);
  assert.equal(shown().card.en, 'token');
});

test('the session: study_sentence off is today\'s look (every word alone, mode spell); on by default, also before the settings are read', async () => {
  const deck = [card(1, 'expire', 'The session cookie will expire in an hour.')];
  const off = await make(deck, { study_sentence: false });
  off.session.open();
  await off.settle();
  assert.equal(off.shown().word.sentence, null);
  off.spell('expire');
  await off.settle();
  assert.equal(off.answers()[0].mode, 'spell');
  const unknown = await make(deck, null);
  unknown.session.open();
  await unknown.settle();
  assert.ok(unknown.shown().word.sentence, 'on while the settings are not read');
  const older = await make(deck, { voice_engine: 'system' });
  older.session.open();
  await older.settle();
  assert.ok(older.shown().word.sentence, 'a server that does not know the field: on');
  // The setting is read when a round is made: a round in progress keeps its look, the next round follows the setting.
  const mid = await make(deck, { study_sentence: true });
  mid.session.open();
  await mid.settle();
  mid.session.setSettings({ study_with_handle: true, study_sentence: false });
  assert.ok(mid.shown().word.sentence, 'the round in progress is unchanged');
  await mid.session.load();
  await mid.settle();
  assert.equal(mid.shown().word.sentence, null, 'the next round follows the setting');
});

test('the wrong answer of a word in a sentence is sent as fill with the gap word and a tag made for the fill mode', async () => {
  const deck = [card(1, 'expire', 'Expire the old tokens first.')];
  const { session, settle, answers } = await make(deck, {});
  session.open();
  await settle();
  session.giveUp();
  await settle();
  assert.deepEqual(answers(), [{ mode: 'fill', grade: 'again', correct: false, answer: '', expected: 'Expire', tag: 'fill-tag', hinted: false }]);
});
