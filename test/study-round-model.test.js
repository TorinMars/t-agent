// The study round of the mouse handle's study bubble (scripts/h5-shell/study-round-model.mjs, study-layout.mjs; "The round" and "How an answer counts" in
// docs/design/study-spelling.md): the tiles of a word (hyphen, apostrophe, space, repeated letters, unicode), accepting and refusing tiles, the third wrong tile,
// the hint, the grading table, skipping and going back, the backspace, the counter and the end result, the slot sizes and the place of the bubble. The real page
// is scripts/test-h5-study-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ZH = '\u9650\u6d41'; // a Chinese meaning
const card = (en, id = en, extra = {}) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', suspended: false, ...extra });
// A seeded generator, so the tiles are the same on every run.
const seeded = seed => { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; };
// Presses the tiles that spell `text` in order (the first unused tile of each letter).
function spell(model, word, text) {
  let state = word;
  for (const ch of text) {
    const used = new Set(state.placed.map(item => item.tile));
    state = model.pressTile(state, state.tiles.find(tile => !used.has(tile.id) && tile.ch === ch.toLowerCase()).id);
  }
  return state;
}
const wrongTile = (word, ch) => word.tiles.find(tile => tile.ch !== ch && !word.placed.some(item => item.tile === tile.id));

test('the tiles of a word: its own letters, repeated letters as separate tiles, hyphen, apostrophe and space filled in, in a random order', async () => {
  const model = await load('study-round-model.mjs');
  const tiles = model.tilesOf('throttle', seeded(1));
  assert.deepEqual(tiles.map(tile => tile.ch).sort(), [...'throttle'].sort(), 'no decoy letters, every letter once per occurrence');
  assert.equal(tiles.filter(tile => tile.ch === 't').length, 3);
  assert.notDeepEqual(tiles.map(tile => tile.ch).join(''), 'throttle', 'a random order');
  assert.deepEqual(new Set(tiles.map(tile => tile.id)).size, 8, 'each tile has its own id');
  const hyphen = model.slotsOf("read-only don't");
  assert.deepEqual(hyphen.filter(slot => slot.fixed).map(slot => slot.ch), ['-', ' ', "'"], 'hyphen, space and apostrophe are slots that are filled in');
  assert.equal(hyphen.length, 15);
  assert.equal(model.tilesOf("read-only don't", seeded(2)).length, 12, 'and have no tile');
  assert.deepEqual(model.tilesOf('Café', seeded(3)).map(tile => tile.ch).sort(), ['a', 'c', 'f', 'é'], 'unicode letters count as letters, case is ignored');
  assert.deepEqual(model.slotsOf('  go  ').map(slot => slot.ch), ['g', 'o'], 'trimmed');
  assert.deepEqual(model.tilesOf('', seeded(1)), []);
});

test('which cards a round takes: words of at most 15 characters with a meaning, at most five', async () => {
  const model = await load('study-round-model.mjs');
  assert.equal(model.eligible(card('throttle')), true);
  assert.equal(model.eligible(card('internationalis')), true, '15 characters');
  assert.equal(model.eligible(card('internationalisa')), false, '16 characters stay due for the Learn page');
  assert.equal(model.eligible(card('throttle', 1, { zh: '' })), false, 'no meaning: left out');
  assert.equal(model.eligible(card('throttle', 1, { suspended: true })), false);
  assert.equal(model.eligible({ id: 3, kind: 'sentence', en: 'Fix it', zh: ZH }), false);
  const round = model.newRound(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(word => card(`${word}ee`)), seeded(1));
  assert.equal(round.entries.length, 5, 'five words');
  assert.equal(model.newRound([card('one')], seeded(1)).entries.length, 1, 'fewer when fewer are due');
  assert.equal(model.newRound([], seeded(1)).over, true, 'nothing due: no round');
  assert.deepEqual(model.meaningOf(`v. ${ZH}`), { pos: 'v.', text: ZH });
  assert.deepEqual(model.meaningOf(ZH), { pos: '', text: ZH });
});

test('a right tile fills the next slot (any unused tile of that letter), a wrong one is refused and shakes, the third shows the answer', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('throttle'), seeded(4));
  word = spell(model, word, 'thr');
  assert.deepEqual([word.placed.length, model.nextLetter(word)], [3, 'o']);
  const bad = wrongTile(word, 'o');
  const refused = model.pressTile(word, bad.id);
  assert.equal(refused.placed.length, 3, 'a wrong tile does not fill');
  assert.deepEqual([refused.wrong, refused.rejected, refused.shake, refused.status], [1, bad.id, 1, 'playing']);
  assert.deepEqual(refused.firstWrong, { index: 3, ch: bad.ch }, 'the place and the letter of the first wrong tile');
  const again = model.pressTile(refused, wrongTile(refused, 'o').id);
  assert.deepEqual([again.wrong, again.shake, again.firstWrong.ch], [2, 2, bad.ch], 'the first wrong tile is the one kept');
  const third = model.pressTile(again, wrongTile(again, 'o').id);
  assert.deepEqual([third.wrong, third.status, model.gradeOf(third)], [3, 'revealed', 'again'], 'the third wrong tile shows the answer: again');
  assert.equal(model.pressTile(third, third.tiles[0].id), third, 'nothing more after the answer is shown');
  // A right tile after a wrong one clears the refusal; a used tile and an unknown tile do nothing.
  const right = model.pressTile(refused, refused.tiles.find(tile => tile.ch === 'o').id);
  assert.deepEqual([right.rejected, right.placed.length, right.wrong], [null, 4, 1]);
  assert.equal(model.pressTile(right, right.placed[0].tile), right, 'a used tile does nothing');
  assert.equal(model.pressTile(right, 999), right, 'an unknown tile does nothing');
  // Repeated letters: the two t of "tt" are two tiles; either one is right when a t is needed.
  let tt = model.newWord(card('tt'), seeded(5));
  tt = model.pressTile(tt, tt.tiles[1].id);
  tt = model.pressTile(tt, tt.tiles[0].id);
  assert.deepEqual([tt.status, model.gradeOf(tt)], ['done', 'good']);
  // The apostrophe and the hyphen are not asked for: "it's" is done with its three letters.
  const its = spell(model, model.newWord(card("it's"), seeded(6)), 'its');
  assert.deepEqual([its.status, its.placed.length], ['done', 3]);
});

test('the grading table: good, hard with a hint, hard after one or two wrong tiles, again for the third, for "I don\'t know"; a hint after a wrong tile is hard', async () => {
  const model = await load('study-round-model.mjs');
  const fresh = () => model.newWord(card('cat'), seeded(7));
  const good = spell(model, fresh(), 'cat');
  assert.deepEqual([model.gradeOf(good), model.firstTry(good)], ['good', true]);
  const goodResult = model.resultOf(good);
  assert.deepEqual(goodResult.body, { mode: 'spell', grade: 'good', correct: true, answer: 'cat' }, 'a right answer sends no mistake detail');
  // A hint, no wrong tile: right with help.
  let hinted = model.hint(fresh());
  hinted = spell(model, hinted, 'at');
  const hintedResult = model.resultOf(hinted);
  assert.deepEqual([model.gradeOf(hinted), model.firstTry(hinted), hintedResult.correct, hintedResult.body.grade], ['hard', false, true, 'hard']);
  // One wrong tile, then done: hard, counted as a mistake like "Almost" (correct false, with the expected word, a tag and the typed text).
  let one = model.pressTile(fresh(), wrongTile(fresh(), 'c').id);
  assert.equal(one.wrong, 1);
  one = spell(model, one, 'cat');
  const oneResult = model.resultOf(one, info => `tag:${info.mode}:${info.expected}:${info.answer}:${info.gaveUp}`);
  assert.equal(model.gradeOf(one), 'hard');
  assert.equal(oneResult.correct, false);
  assert.deepEqual([oneResult.body.expected, oneResult.body.hinted], ['cat', false]);
  assert.match(oneResult.body.tag, /^tag:spell:cat:[a-z]at:false$/, 'the typed text has the first wrong tile where it was tried');
  assert.notEqual(oneResult.body.answer, 'cat');
  // A hint after a wrong tile is hard too, not again.
  let both = model.pressTile(fresh(), wrongTile(fresh(), 'c').id);
  both = model.hint(both);
  both = spell(model, both, 'at');
  assert.equal(model.gradeOf(both), 'hard');
  assert.equal(model.resultOf(both).body.hinted, true);
  // Two wrong tiles then done is still hard; the third wrong tile is again, and "I don't know" is again with no typed text.
  let two = fresh();
  two = model.pressTile(two, wrongTile(two, 'c').id);
  two = model.pressTile(two, wrongTile(two, 'c').id);
  assert.equal(model.gradeOf(spell(model, two, 'cat')), 'hard');
  const idk = model.giveUp(model.hint(fresh()));
  const idkResult = model.resultOf(idk, info => (info.gaveUp ? 'unknown' : 'x'));
  assert.deepEqual([idk.status, idkResult.grade, idkResult.correct, idkResult.body.answer, idkResult.body.tag, idkResult.body.hinted], ['revealed', 'again', false, '', 'unknown', false]);
  assert.equal(model.gradeOf(fresh()), null, 'a word still being played has no grade');
  assert.equal(model.resultOf(fresh()), null);
});

test('the hint fills the next letter and counts as help; a hint cannot be taken back, a typed letter can (the backspace is no mistake)', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('cat'), seeded(8));
  word = model.hint(word);
  assert.deepEqual([word.placed.length, word.hinted, word.placed[0].hinted, word.wrong], [1, true, true, 0]);
  assert.equal(model.canUndo(word), false);
  assert.equal(model.undo(word), word, 'a hinted letter stays');
  word = spell(model, word, 'a');
  assert.equal(model.canUndo(word), true);
  const back = model.undo(word);
  assert.deepEqual([back.placed.length, back.wrong, back.status], [1, 0, 'playing'], 'a letter taken back is no mistake');
  const done = model.hint(model.hint(model.hint(model.newWord(card('go'), seeded(9)))));
  assert.deepEqual([done.status, done.placed.length], ['done', 2], 'hints stop at the end of the word');
  assert.equal(model.undo(model.newWord(card('go'), seeded(9))).placed.length, 0, 'nothing to take back');
});

test('a round: the counter and dots, five words in order, answers recorded, the end result with first tries, missed words and the next due time', async () => {
  const model = await load('study-round-model.mjs');
  let round = model.newRound(['cat', 'dog', 'fox', 'owl', 'ape'].map(word => card(word)), seeded(10));
  assert.deepEqual([model.progress(round).position, model.progress(round).total], [1, 5]);
  assert.deepEqual(model.progress(round).dots.map(dot => dot.state), ['current', 'pending', 'pending', 'pending', 'pending']);
  const play = (fn) => { round = model.updateCurrent(round, fn); };
  // 1: good.
  play(word => spell(model, word, 'cat'));
  round = model.setAnswer(round, 0, model.resultOf(round.entries[0].word), 1000);
  round = model.advance(round);
  assert.deepEqual([model.progress(round).position, model.currentIndex ? model.currentIndex(round) : 1], [2, 1]);
  // 2: a wrong tile, then done: hard.
  play(word => model.pressTile(word, wrongTile(word, 'd').id));
  play(word => spell(model, word, 'dog'));
  round = model.setAnswer(round, 1, model.resultOf(round.entries[1].word), 500);
  round = model.advance(round);
  // 3: I don't know.
  play(model.giveUp);
  round = model.setAnswer(round, 2, model.resultOf(round.entries[2].word), 2000);
  round = model.advance(round);
  // 4: a hint, done: hard. 5: good.
  play(model.hint);
  play(word => spell(model, word, 'wl'));
  round = model.setAnswer(round, 3, model.resultOf(round.entries[3].word), 700);
  round = model.advance(round);
  play(word => spell(model, word, 'ape'));
  round = model.setAnswer(round, 4, model.resultOf(round.entries[4].word), 900);
  assert.deepEqual(model.progress(round).dots.map(dot => `${dot.state}:${dot.grade}`), ['done:good', 'done:hard', 'done:again', 'done:hard', 'done:good']);
  round = model.advance(round);
  assert.equal(round.over, true, 'no word left: the round is over');
  const result = model.roundResult(round);
  assert.deepEqual([result.size, result.answered, result.first, result.skipped], [5, 5, 2, 0], 'two right on the first try');
  assert.deepEqual(result.practise.map(entry => `${entry.en}:${entry.grade}`), ['dog:hard', 'fox:again', 'owl:hard'], 'the words to practise again, with their grades');
  assert.equal(result.nextDue, 500, 'the soonest next due time');
  assert.equal(result.entries[2].status, 'revealed');
});

test('skipping: the word goes to the end, nothing changes in the counter, the second skip leaves it unanswered; going back only to a word of this round', async () => {
  const model = await load('study-round-model.mjs');
  let round = model.newRound(['cat', 'dog', 'fox'].map(word => card(word)), seeded(11));
  const ids = () => model.current(round) && model.current(round).card.id;
  assert.equal(ids(), 'cat');
  round = model.skipCurrent(round);
  assert.deepEqual([ids(), model.progress(round).position, model.progress(round).dots.map(dot => dot.state)], ['dog', 1, ['pending', 'current', 'pending']], 'the next word, the counter and the dots do not change');
  assert.deepEqual(round.order, [1, 2, 0], 'the skipped word is last');
  // Finish dog and fox; cat comes back at the end.
  round = model.updateCurrent(round, word => spell(model, word, 'dog'));
  round = model.advance(round);
  assert.equal(ids(), 'fox');
  round = model.updateCurrent(round, word => spell(model, word, 'fox'));
  round = model.advance(round);
  assert.equal(ids(), 'cat', 'the skipped word returns at the end of the round');
  assert.equal(model.progress(round).position, 3);
  // Going back shows the previous word as it ended; it is not answered again.
  round = model.backCurrent(round);
  assert.equal(ids(), 'fox');
  assert.equal(model.updateCurrent(round, word => model.pressTile(word, word.tiles[0].id)), round, 'a finished word cannot change');
  assert.equal(model.backCurrent(model.backCurrent(round)).cursor, 0, 'back stops at the first word of the round');
  round = model.skipCurrent(round); // a finished word just gives way to the next
  assert.equal(ids(), 'cat');
  round = model.skipCurrent(round); // the second skip of cat: it leaves the round
  assert.deepEqual([round.over, round.entries[0].left], [true, true]);
  const result = model.roundResult(round);
  assert.deepEqual([result.answered, result.skipped, result.entries[0].status, result.entries[0].grade], [2, 1, 'left', null]);
  assert.deepEqual(result.practise.map(entry => entry.en), ['cat'], 'a skipped word is listed to practise again');
  assert.equal(model.progress(round).dots[0].state, 'left');
  // A round with one word: spinning down twice ends it.
  let single = model.newRound([card('cat')], seeded(12));
  single = model.skipCurrent(single);
  assert.deepEqual([single.over, model.current(single).card.id, model.progress(single).position], [false, 'cat', 1], 'the only word stays, skipped once');
  assert.equal(model.skipCurrent(single).over, true);
  // A word with letters already placed keeps them when it comes back.
  let kept = model.newRound(['cat', 'dog'].map(word => card(word)), seeded(13));
  kept = model.updateCurrent(kept, word => spell(model, word, 'c'));
  kept = model.skipCurrent(kept);
  assert.equal(model.current(kept).card.id, 'dog');
  kept = model.skipCurrent(kept);
  assert.equal(model.current(kept).card.id, 'cat');
  assert.equal(model.current(kept).word.placed.length, 1);
});

test('the slot sizes: the gap shrinks first (4, 2, 1), then 24 / 19 up to 11 characters, 22 / 18, 21 / 17 and 20 / 16 at 14; at 15 two balanced lines at full size', async () => {
  const { slotLayout, tileRows, TILE } = await load('study-layout.mjs');
  const shape = count => { const l = slotLayout(count); return [l.slot, l.font, l.gap, l.rows.join('+')].join(' '); };
  assert.equal(shape(5), '24 19 4 5');
  assert.equal(shape(8), '24 19 4 8');
  assert.equal(shape(10), '24 19 4 10');
  assert.equal(shape(11), '24 19 2 11');
  assert.equal(shape(12), '22 18 2 12');
  assert.equal(shape(13), '21 17 1 13');
  assert.equal(shape(14), '20 16 1 14');
  assert.equal(shape(15), '24 19 4 8+7', 'two balanced lines at full size');
  assert.equal(shape(20), '24 19 4 10+10');
  for (let count = 1; count <= 14; count += 1) {
    const l = slotLayout(count);
    assert.ok(count * l.slot + (count - 1) * l.gap <= 298, `${count} characters fit one line of 298 px`);
  }
  // The tiles keep 44 px and wrap in rows of at most six, balanced; the backspace tile is one of them.
  assert.deepEqual(tileRows(9), { rows: [5, 4], tile: 54 });
  assert.deepEqual(tileRows(6).rows, [6]);
  assert.equal(tileRows(6).tile, 44);
  assert.deepEqual(tileRows(12).rows, [6, 6], 'eleven letters and the backspace tile: two rows');
  assert.deepEqual(tileRows(15).rows, [5, 5, 5], 'fourteen letters and the backspace tile: three rows');
  assert.deepEqual(tileRows(21).rows, [6, 6, 6, 3], 'twenty letters and the backspace tile: four rows');
  for (const count of [1, 6, 7, 12, 13, 21]) assert.ok(tileRows(count).tile >= TILE.HEIGHT && Math.max(...tileRows(count).rows) <= 6, `${count} tiles`);
});

test('the place of the bubble: beside the handle on the free side, inside the visible terminal, above or below it where the area is too narrow', async () => {
  const { placeBubble, bubbleHeight, BUBBLE } = await load('study-layout.mjs');
  const AREA = { left: 0, top: 88, right: 390, bottom: 692 };
  const size = { width: BUBBLE.WIDTH, height: bubbleHeight({ letters: 8 }) };
  assert.ok(size.height >= 250 && size.height <= 275, `about 260 px for a short word: ${size.height}`);
  const right = placeBubble({ handle: { x: 370, y: 624 }, area: AREA, size });
  assert.ok(right.left >= 8 && right.left + right.width <= 354 - 6, 'left of the handle at the right edge');
  assert.ok(right.top + right.height <= 692 - 8 && right.top >= 88 + 8, 'inside the visible terminal');
  assert.equal(right.tail.side, 'right');
  assert.ok(right.top + right.tail.at >= 624 - 24 && right.top + right.tail.at <= 624 + 24, 'the pointer is at the handle\'s height');
  const left = placeBubble({ handle: { x: 20, y: 300 }, area: AREA, size });
  assert.equal(left.tail.side, 'left');
  assert.ok(left.left >= 20 + 16, 'right of a handle at the left edge');
  // The on-screen keyboard open: the area ends higher and the bubble follows it.
  const keyboard = { left: 0, top: 88, right: 390, bottom: 420 };
  const raised = placeBubble({ handle: { x: 370, y: 352 }, area: keyboard, size });
  assert.ok(raised.top + raised.height <= 420 - 8, `above the keyboard: ${raised.top + raised.height}`);
  // A handle in the middle: no room at either side, so the bubble is above it (or below, with no room above).
  const middle = placeBubble({ handle: { x: 200, y: 600 }, area: AREA, size });
  assert.equal(middle.tail.side, 'bottom');
  assert.ok(middle.top + middle.height <= 600 - 20, 'above the handle');
  const low = placeBubble({ handle: { x: 200, y: 120 }, area: AREA, size });
  assert.equal(low.tail.side, 'top');
  assert.ok(low.top >= 120 + 20, 'below the handle where there is no room above');
  // A tall bubble (a long word) in a short area is cut to the area.
  const tall = placeBubble({ handle: { x: 370, y: 300 }, area: keyboard, size: { width: 322, height: 700 } });
  assert.ok(tall.height <= 420 - 88 - 16 && tall.top >= 96);
});

test('needsTap: only a word whose answer was shown waits for the person; a right word (also after wrong tiles) and a word in play do not; skipping never skips an answered word', async () => {
  const model = await load('study-round-model.mjs');
  const fresh = () => model.newWord(card('throttle'), seeded(4));
  assert.equal(model.needsTap(null), false, 'no word, no wait');
  assert.equal(model.needsTap(fresh()), false, 'a word in play');
  assert.equal(model.needsTap(model.giveUp(fresh())), true, '"I don\'t know" shows the answer');
  let wrong = fresh();
  for (let i = 0; i < model.MAX_WRONG; i += 1) { assert.equal(model.needsTap(wrong), false); wrong = model.pressTile(wrong, wrongTile(wrong, 't').id); }
  assert.deepEqual([wrong.status, model.needsTap(wrong)], ['revealed', true], 'the third wrong tile shows the answer');
  assert.equal(model.needsTap(spell(model, fresh(), 'throttle')), false, 'a word finished right moves on by itself');
  let rough = model.pressTile(fresh(), wrongTile(fresh(), 't').id);
  rough = spell(model, rough, 'throttle');
  assert.deepEqual([rough.status, rough.wrong, model.needsTap(rough)], ['done', 1, false], 'done after a wrong tile stays automatic');
  // The wheel down on a revealed word is "next", never a skip.
  let round = model.newRound(['cat', 'dog'].map(word => card(word)), seeded(21));
  round = model.updateCurrent(round, model.giveUp);
  const skipped = model.skipCurrent(round);
  assert.deepEqual([model.current(skipped).card.id, skipped.entries[0].skips, skipped.entries[0].left, skipped.order], ['dog', 0, false, [0, 1]], 'moved on: no skip counted, order kept');
});

test('isNew: a word never answered (reps 0 or missing) is new, an answered one (reps above 0) is a review word; the tag stays with the word through the round', async () => {
  const model = await load('study-round-model.mjs');
  const make = extra => model.newWord({ ...card('cat'), ...extra }, seeded(5));
  assert.equal(make({ reps: 0 }).isNew, true, 'reps 0');
  assert.equal(make({}).isNew, true, 'no reps field');
  assert.equal(make({ reps: null }).isNew, true, 'reps null');
  assert.equal(make({ reps: 1 }).isNew, false, 'reps 1');
  assert.equal(make({ reps: 7 }).isNew, false, 'reps 7');
  // The flag is part of the word's state: playing, finishing and putting the round aside keep it.
  let round = model.newRound([{ ...card('cat'), reps: 0 }, { ...card('dog'), reps: 3 }], seeded(6));
  assert.deepEqual(round.entries.map(entry => entry.word.isNew), [true, false]);
  round = model.updateCurrent(round, model.giveUp);
  assert.equal(model.current(round).word.isNew, true, 'kept after the answer is shown');
  assert.deepEqual(JSON.parse(JSON.stringify(round)).entries.map(entry => entry.word.isNew), [true, false], 'plain data');
});

test('the counter says the number of the word on the screen while a finished word is still shown; the next one counts after it moved on', async () => {
  const model = await load('study-round-model.mjs');
  let round = model.newRound(['cat', 'dog', 'fox'].map(word => card(word)), seeded(10));
  const position = () => model.progress(round).position;
  assert.equal(position(), 1);
  round = model.updateCurrent(round, model.giveUp);
  assert.equal(position(), 1, 'a revealed word waiting for the tap still says 1');
  assert.deepEqual(model.progress(round).dots.map(dot => dot.state), ['done', 'pending', 'pending'], 'its dot has its result; the next one is not current yet');
  assert.equal(model.progress(round).dots[0].grade, 'again');
  round = model.advance(round);
  assert.equal(position(), 2);
  assert.deepEqual(model.progress(round).dots.map(dot => dot.state), ['done', 'current', 'pending']);
  round = model.updateCurrent(round, word => spell(model, word, model.current(round).word.word));
  assert.equal(position(), 2, 'a right word in its pause says its own number');
  round = model.advance(round);
  round = model.updateCurrent(round, model.giveUp);
  assert.equal(position(), 3, 'the last word, revealed: 3 of 3');
  round = model.advance(round);
  assert.equal(round.over, true);
  assert.equal(position(), 3, 'the end of the round never counts past the total');
});
