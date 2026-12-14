// The physical keyboard of the study bubble (scripts/h5-shell/study-keys.mjs, `pressChar` of study-round-model.mjs, `type` of study-session.mjs; "The physical keyboard" in
// docs/design/study-spelling.md): which keys the bubble takes and what each one does. Pure parts and the session over fake parts; the real page is
// scripts/test-h5-study-keys-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ZH = '\u9650\u6d41';
const card = (en, id = en) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', suspended: false });
const seeded = seed => { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; };
const key = (name, extra = {}) => ({ key: name, keyCode: name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0, ...extra });

test('pressChar: a typed letter is the tap on the first unused tile that holds it, case ignored, repeated letters one by one', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('Cache'), seeded(1));
  for (const ch of ['C', 'a', 'C', 'H', 'e']) word = model.pressChar(word, ch);
  assert.equal(word.status, 'done');
  assert.equal(word.wrong, 0);
  assert.deepEqual(word.placed.map(item => word.tiles.find(tile => tile.id === item.tile).ch).join(''), 'cache');
  assert.equal(new Set(word.placed.map(item => item.tile)).size, 5, 'each letter took its own tile (the two c are two tiles)');
  assert.equal(model.firstTry(word), true);
});

test('pressChar: the wrong letter that has a tile is a refused tile (shake, that tile, one try); one without a tile is a wrong try with nothing to shake', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('cache'), seeded(2));
  word = model.pressChar(word, 'e'); // a tile exists, but the next letter is c
  assert.equal(word.wrong, 1);
  assert.equal(word.shake, 1);
  assert.equal(word.rejected, word.tiles.find(tile => tile.ch === 'e').id, 'the refused tile is the one that shakes');
  assert.deepEqual(word.firstWrong, { index: 0, ch: 'e' });
  assert.equal(word.placed.length, 0);
  word = model.pressChar(word, 'z'); // not in the word
  assert.equal(word.wrong, 2);
  assert.equal(word.shake, 2);
  assert.equal(word.rejected, null, 'no tile to shake');
  assert.equal(word.status, 'playing');
  word = model.pressChar(word, 'q');
  assert.equal(word.wrong, 3);
  assert.equal(word.status, 'revealed', 'the third wrong try shows the answer');
  assert.equal(model.needsTap(word), true);
  assert.equal(model.gradeOf(word), 'again');
  assert.equal(model.pressChar(word, 'c'), word, 'a revealed word takes no more letters');
});

test('pressChar: a letter whose tiles are all used is a wrong try (the same as a refused tile)', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('tot'), seeded(1));
  for (const ch of ['t', 'o']) word = model.pressChar(word, ch);
  assert.equal(word.wrong, 0);
  word = model.pressChar(word, 'o'); // the only o is used
  assert.equal(word.wrong, 1);
  assert.equal(word.placed.length, 2);
  word = model.pressChar(word, 't');
  assert.equal(word.status, 'done');
  assert.equal(model.gradeOf(word), 'hard', 'done after a wrong try is hard, as for a refused tile');
});

test('pressChar: hyphen and apostrophe words, unicode letters and digits', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card("read-only don't"), seeded(1));
  for (const ch of 'readonlydont') word = model.pressChar(word, ch);
  assert.equal(word.status, 'done', 'the hyphen, the space and the apostrophe are filled in, nothing is typed for them');
  assert.equal(word.wrong, 0);
  let cafe = model.newWord(card('Café'), seeded(4));
  for (const ch of ['c', 'a', 'f', 'É']) cafe = model.pressChar(cafe, ch);
  assert.equal(cafe.status, 'done', 'a unicode letter, in either case');
  // A decomposed letter (e + combining acute) typed by another layout is the same letter.
  let again = model.newWord(card('café'), seeded(4));
  for (const ch of ['c', 'a', 'f', 'é']) again = model.pressChar(again, ch);
  assert.equal(again.status, 'done');
  let digits = model.newWord(card('b2b'), seeded(1));
  for (const ch of 'b2b') digits = model.pressChar(digits, ch);
  assert.equal(digits.status, 'done');
});

test('Backspace is the dashed tile: it takes the last letter back, never counts, does nothing with nothing filled and leaves a hinted letter', async () => {
  const model = await load('study-round-model.mjs');
  let word = model.newWord(card('token'), seeded(1));
  assert.equal(model.undo(word), word, 'nothing filled: nothing happens');
  word = model.pressChar(model.pressChar(word, 't'), 'o');
  word = model.undo(word);
  assert.equal(word.placed.length, 1);
  assert.equal(word.wrong, 0);
  word = model.hint(model.undo(word));
  assert.equal(model.undo(word), word, 'the hint\'s letter stays');
});

test('keyAction: letters and digits are the bubble\'s while a word is played, in both cases', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('cache'), seeded(1));
  const ctx = { phase: 'round', word, target: 'container' };
  assert.deepEqual(keyAction(key('c'), ctx), { type: 'char', ch: 'c' });
  assert.deepEqual(keyAction(key('C', { shiftKey: true }), ctx), { type: 'char', ch: 'C' });
  assert.deepEqual(keyAction(key('é'), ctx), { type: 'char', ch: 'é' }, 'a unicode letter');
  assert.deepEqual(keyAction(key('7'), ctx), { type: 'char', ch: '7' });
  assert.deepEqual(keyAction(key('z'), { ...ctx, target: 'control' }), { type: 'char', ch: 'z' }, 'a letter typed while a tile has the focus');
});

test('keyAction: a hyphen, an apostrophe, other signs and Space are swallowed (they must not reach the terminal) and do nothing', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card("don't"), seeded(1));
  const ctx = { phase: 'round', word, target: 'container' };
  for (const sign of ['-', "'", ' ', '.', '!']) assert.deepEqual(keyAction(key(sign), ctx), { type: 'swallow' }, JSON.stringify(sign));
  assert.equal(keyAction(key(' '), { ...ctx, target: 'control' }), null, 'Space on a button presses the button');
});

test('keyAction: Backspace takes a letter back while a word is played; the end screen and the empty state leave it to the browser', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('token'), seeded(1));
  assert.deepEqual(keyAction(key('Backspace'), { phase: 'round', word, target: 'container' }), { type: 'undo' });
  assert.deepEqual(keyAction(key('Backspace'), { phase: 'round', word, target: 'control' }), { type: 'undo' }, 'also with a tile focused');
  assert.equal(keyAction(key('Backspace'), { phase: 'end', word: null }), null);
  assert.equal(keyAction(key('Backspace'), { phase: 'empty', word: null }), null);
});

test('keyAction: Enter in each state', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const playing = model.newWord(card('go'), seeded(1));
  const done = model.pressChar(model.pressChar(playing, 'g'), 'o');
  const revealed = model.giveUp(playing);
  assert.equal(done.status, 'done');
  assert.equal(keyAction(key('Enter'), { phase: 'round', word: playing, target: 'container' }), null, 'while the word is spelled, Enter does nothing');
  assert.deepEqual(keyAction(key('Enter'), { phase: 'round', word: done, target: 'container' }), { type: 'next' }, 'a right word waiting for its timer: on at once');
  assert.deepEqual(keyAction(key('Enter'), { phase: 'round', word: revealed, target: 'container' }), { type: 'next' }, 'a revealed word: Next word');
  assert.deepEqual(keyAction(key('Enter'), { phase: 'round', word: revealed, target: 'next' }), { type: 'next' }, 'on the Next word button it is the same action');
  assert.equal(keyAction(key('Enter'), { phase: 'round', word: revealed, target: 'control' }), null, 'on another button Enter presses that button');
  assert.equal(keyAction(key('Enter'), { phase: 'end', word: null, target: 'container' }), null);
  assert.equal(keyAction(key('Enter'), { phase: 'loading', word: null, target: 'container' }), null);
});

test('keyAction: Escape collapses the bubble in every phase and on any part of it', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('go'), seeded(1));
  for (const phase of ['round', 'end', 'empty', 'loading', 'error']) assert.deepEqual(keyAction(key('Escape'), { phase, word: phase === 'round' ? word : null, target: 'container' }), { type: 'close' }, phase);
  assert.deepEqual(keyAction(key('Escape'), { phase: 'round', word, target: 'control' }), { type: 'close' });
});

test('keyAction: never taken: Ctrl, Meta and Alt chords, input-method composition, other arrows, function keys, Shift on its own', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('cache'), seeded(1));
  const ctx = { phase: 'round', word, target: 'container' };
  assert.equal(keyAction(key('r', { ctrlKey: true }), ctx), null);
  assert.equal(keyAction(key('r', { metaKey: true }), ctx), null);
  assert.equal(keyAction(key('c', { altKey: true }), ctx), null);
  assert.equal(keyAction(key('Backspace', { ctrlKey: true }), ctx), null);
  assert.equal(keyAction(key('Enter', { metaKey: true }), { ...ctx, word: model.giveUp(word) }), null);
  assert.equal(keyAction(key('Escape', { altKey: true }), ctx), null);
  assert.equal(keyAction(key('Tab', { ctrlKey: true }), ctx), null, 'Ctrl+Tab is the browser\'s tab switch');
  assert.equal(keyAction(key('Tab', { altKey: true }), ctx), null);
  assert.equal(keyAction(key('Tab', { metaKey: true }), ctx), null);
  assert.equal(keyAction(key('ArrowRight', { ctrlKey: true }), ctx), null);
  assert.equal(keyAction(key('ArrowLeft', { metaKey: true }), ctx), null, 'Cmd+Left is the browser\'s back');
  assert.equal(keyAction(key('ArrowLeft', { altKey: true }), ctx), null);
  assert.equal(keyAction(key('ArrowRight', { shiftKey: true }), ctx), null, 'Shift+Arrow selects');
  assert.equal(keyAction(key('Tab', { isComposing: true }), ctx), null);
  assert.equal(keyAction(key('ArrowRight', { isComposing: true }), ctx), null, 'the arrows choose a candidate while an input method composes');
  assert.equal(keyAction({ key: 'ArrowLeft', keyCode: 229 }, ctx), null);
  assert.equal(keyAction(key('c', { isComposing: true }), ctx), null, 'a composition is running');
  assert.equal(keyAction({ key: 'Process', keyCode: 229 }, ctx), null);
  assert.equal(keyAction({ key: 'c', keyCode: 229 }, ctx), null, 'keyCode 229 is the input method');
  for (const name of ['ArrowDown', 'ArrowUp', 'Home', 'PageUp', 'F5', 'F12', 'Shift', 'Control', 'CapsLock', 'Dead', 'Delete']) assert.equal(keyAction(key(name), ctx), null, name);
});

test('keyAction: Tab and Shift+Tab move the focus in every phase and on every part (a held Tab keeps moving)', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('cache'), seeded(1));
  for (const [phase, w] of [['round', word], ['round', model.giveUp(word)], ['end', null], ['empty', null], ['loading', null], ['error', null]]) {
    for (const target of ['container', 'control', 'next']) {
      assert.deepEqual(keyAction(key('Tab'), { phase, word: w, target }), { type: 'tab', back: false }, `${phase} ${target}`);
      assert.deepEqual(keyAction(key('Tab', { shiftKey: true }), { phase, word: w, target }), { type: 'tab', back: true }, `${phase} ${target} shift`);
    }
  }
  assert.deepEqual(keyAction(key('Tab', { repeat: true }), { phase: 'end', word: null, target: 'control' }), { type: 'tab', back: false });
});

test('keyAction: ArrowRight skips and ArrowLeft goes back while a word is shown, on the bubble and on any button, never in the other phases', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const playing = model.newWord(card('cache'), seeded(1));
  const revealed = model.giveUp(playing);
  for (const word of [playing, revealed]) {
    for (const target of ['container', 'control', 'next']) {
      assert.deepEqual(keyAction(key('ArrowRight'), { phase: 'round', word, target }), { type: 'skip' }, `right ${target}`);
      assert.deepEqual(keyAction(key('ArrowLeft'), { phase: 'round', word, target }), { type: 'back' }, `left ${target}`);
    }
  }
  assert.deepEqual(keyAction(key('ArrowRight', { repeat: true }), { phase: 'round', word: playing }), { type: 'swallow' }, 'a held arrow skips once');
  assert.deepEqual(keyAction(key('ArrowLeft', { repeat: true }), { phase: 'round', word: playing }), { type: 'swallow' });
  for (const phase of ['end', 'empty', 'loading', 'error']) {
    assert.equal(keyAction(key('ArrowRight'), { phase, word: null }), null, phase);
    assert.equal(keyAction(key('ArrowLeft'), { phase, word: null }), null, phase);
  }
});

test('keyAction: a held Enter or Space on a button does nothing (it must not press the button that the focus just moved to)', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const playing = model.newWord(card('cache'), seeded(1));
  for (const target of ['control', 'next']) {
    assert.deepEqual(keyAction(key('Enter', { repeat: true }), { phase: 'end', word: null, target }), { type: 'swallow' }, target);
    assert.deepEqual(keyAction(key(' ', { repeat: true }), { phase: 'round', word: playing, target }), { type: 'swallow' }, target);
  }
  assert.equal(keyAction(key('Enter'), { phase: 'end', word: null, target: 'control' }), null, 'a single Enter is the button\'s own');
  assert.equal(keyAction(key(' '), { phase: 'end', word: null, target: 'control' }), null);
  assert.equal(keyAction(key(' '), { phase: 'round', word: model.giveUp(playing), target: 'next' }), null, 'Space on Next word presses the button once, by itself');
});

test('orderStops and tabTarget: the order of the tab stops, wrapping at both ends', async () => {
  const { orderStops, tabTarget } = await load('study-keys.mjs');
  // The DOM order while spelling: the header (hint, close) comes first.
  assert.deepEqual(orderStops(['h5-study-hint', 'h5-study-close', 'h5-study-idk', 'h5-study-speak']), ['h5-study-hint', 'h5-study-idk', 'h5-study-speak', 'h5-study-close']);
  assert.deepEqual(orderStops(['h5-study-close', 'h5-study-speak', 'h5-study-next-word']), ['h5-study-speak', 'h5-study-close', 'h5-study-next-word'], 'Next word after the close button');
  assert.deepEqual(orderStops(['h5-study-close', 'h5-study-done', 'h5-study-another']), ['h5-study-done', 'h5-study-another', 'h5-study-close'], 'the end screen');
  assert.deepEqual(orderStops(['h5-study-close', 'h5-study-more', 'h5-study-close-empty']), ['h5-study-more', 'h5-study-close-empty', 'h5-study-close']);
  assert.deepEqual(orderStops(['h5-study-close', 'x2', 'x1']), ['x2', 'x1', 'h5-study-close'], 'unknown stops keep their DOM order, before the close button');
  assert.deepEqual(orderStops([]), []);
  const spelling = ['h5-study-hint', 'h5-study-close', 'h5-study-idk', 'h5-study-speak'];
  assert.equal(tabTarget(spelling, null, false), 'h5-study-hint', 'from the bubble itself: the first');
  assert.equal(tabTarget(spelling, null, true), 'h5-study-close', 'Shift+Tab from the bubble: the last');
  assert.equal(tabTarget(spelling, 'h5-study-hint', false), 'h5-study-idk');
  assert.equal(tabTarget(spelling, 'h5-study-speak', false), 'h5-study-close');
  assert.equal(tabTarget(spelling, 'h5-study-close', false), 'h5-study-hint', 'wraps at the end');
  assert.equal(tabTarget(spelling, 'h5-study-hint', true), 'h5-study-close', 'wraps at the start');
  assert.equal(tabTarget(spelling, 'h5-study-close', true), 'h5-study-speak');
  assert.equal(tabTarget(spelling, 'a-tile-that-is-no-stop', false), 'h5-study-hint');
  assert.equal(tabTarget(['h5-study-close'], 'h5-study-close', false), 'h5-study-close', 'one stop keeps the focus');
  assert.equal(tabTarget([], null, false), null);
});

test('isOpenShortcut: Ctrl+Shift+S and nothing else (no Meta, no Alt, no composition, case and layout of the letter ignored)', async () => {
  const { isOpenShortcut, OPEN_SHORTCUT } = await load('study-keys.mjs');
  assert.equal(OPEN_SHORTCUT, 'Ctrl+Shift+S');
  assert.equal(isOpenShortcut(key('S', { ctrlKey: true, shiftKey: true })), true);
  assert.equal(isOpenShortcut(key('s', { ctrlKey: true, shiftKey: true })), true, 'Caps Lock');
  assert.equal(isOpenShortcut(key('s', { ctrlKey: true })), false, 'Ctrl+S is the terminal\'s (Claude Code stashes the prompt with it)');
  assert.equal(isOpenShortcut(key('S', { shiftKey: true })), false);
  assert.equal(isOpenShortcut(key('S', { ctrlKey: true, shiftKey: true, metaKey: true })), false);
  assert.equal(isOpenShortcut(key('S', { ctrlKey: true, shiftKey: true, altKey: true })), false);
  assert.equal(isOpenShortcut(key('D', { ctrlKey: true, shiftKey: true })), false);
  assert.equal(isOpenShortcut(key('S', { ctrlKey: true, shiftKey: true, isComposing: true })), false);
  assert.equal(isOpenShortcut({ key: 'Process', keyCode: 229, ctrlKey: true, shiftKey: true }), false);
  assert.equal(isOpenShortcut(null), false);
});

test('keyAction: a held key repeats and does nothing more (it is still the bubble\'s: it must not reach the terminal)', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const word = model.newWord(card('cache'), seeded(1));
  const ctx = { phase: 'round', word, target: 'container' };
  assert.deepEqual(keyAction(key('z', { repeat: true }), ctx), { type: 'swallow' });
  assert.deepEqual(keyAction(key('Backspace', { repeat: true }), ctx), { type: 'swallow' });
  assert.deepEqual(keyAction(key('Escape', { repeat: true }), ctx), { type: 'swallow' });
  assert.deepEqual(keyAction(key('Enter', { repeat: true }), { ...ctx, word: model.giveUp(word) }), { type: 'swallow' }, 'a held Enter moves on once, not through the whole round');
  assert.equal(keyAction(key('Enter', { repeat: true }), ctx), null, 'Enter does nothing while the word is spelled');
});

test('keyAction: a finished word swallows letters (nothing leaks to the terminal), the end screen does not take them', async () => {
  const { keyAction } = await load('study-keys.mjs');
  const model = await load('study-round-model.mjs');
  const revealed = model.giveUp(model.newWord(card('cache'), seeded(1)));
  assert.deepEqual(keyAction(key('c'), { phase: 'round', word: revealed, target: 'container' }), { type: 'swallow' });
  assert.equal(keyAction(key('c'), { phase: 'end', word: null, target: 'container' }), null);
  assert.equal(keyAction(key('c'), { phase: 'loading', word: null, target: 'container' }), null);
  assert.equal(keyAction(null, {}), null);
});

test('targetKind: the bubble itself and plain parts are the container, the Next word button is its own kind, any other button is a control', async () => {
  const { targetKind } = await load('study-keys.mjs');
  const root = { id: 'bubble' };
  const plain = { id: '', closest: () => null };
  const tile = { id: '', closest: () => tile };
  const next = { id: 'h5-study-next-word', closest: () => next };
  const inner = { id: '', closest: () => tile }; // an icon inside a button
  assert.equal(targetKind(root, root), 'container');
  assert.equal(targetKind(plain, root), 'container');
  assert.equal(targetKind(tile, root), 'control');
  assert.equal(targetKind(inner, root), 'control');
  assert.equal(targetKind(next, root), 'next');
  assert.equal(targetKind(null, root), 'container');
});

test('the session: `type` presses like a tile (one tick, the buzz for a wrong one, the grade, the answer sent once) and Enter\'s `nextWord` cancels the pause timer', async () => {
  const { createStudySession, ADVANCE_MS } = await load('study-session.mjs');
  const calls = [];
  const haptics = [];
  const timers = [];
  const session = createStudySession({
    api: async (method, url, body) => {
      calls.push([method, url, body]);
      if (url.startsWith('/api/learn/queue')) return { cards: ['go', 'no', 'to'].map((en, index) => card(en, index + 1)) };
      if (url === '/api/learn/summary') return { due: 0, goal: 20, done_today: 0 };
      return { card: { id: 1, due_at: new Date(Date.UTC(2030, 0, 1)).toISOString() } };
    },
    random: seeded(3), haptic: name => haptics.push(name), tag: () => 'spelling', setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: id => { timers[id - 1] = null; },
    readMode: () => true, writeMode: () => {},
  });
  session.setAnchor({ x: 0, y: 0, area: { left: 0, top: 0, right: 400, bottom: 800 } });
  session.open();
  await new Promise(done => setImmediate(done));
  const current = () => { const state = session.getState(); return state.round.entries[state.round.order[state.round.cursor]]; };
  assert.equal(current().word.word, 'go');
  assert.equal(session.type('G'), true);
  assert.deepEqual(haptics, ['tile']);
  assert.equal(session.type('x'), true, 'a wrong try with no tile');
  assert.equal(haptics.at(-1), 'reject');
  assert.equal(current().word.wrong, 1);
  assert.equal(session.type('o'), true);
  assert.equal(current().word.status, 'done');
  assert.equal(haptics.at(-1), 'word');
  await new Promise(done => setImmediate(done));
  assert.equal(calls.filter(call => call[0] === 'POST' && /answer$/.test(call[1])).length, 1, 'the answer was sent once');
  assert.equal(timers.filter(Boolean).length, 1, 'the pause timer runs');
  assert.equal(session.type('n'), false, 'a finished word takes no more letters');
  // Enter: on at once, and the timer is cancelled so the next word is not skipped a second time.
  assert.equal(session.nextWord(), true);
  assert.equal(current().word.word, 'no');
  assert.equal(timers.filter(Boolean).length, 0, 'the pause timer was cancelled');
  assert.ok(ADVANCE_MS > 0);
});

test('the session: the end of the round never sends an answer again that is still on its way (Enter right after the last letter)', async () => {
  const { createStudySession } = await load('study-session.mjs');
  const posts = [];
  const gates = [];
  const session = createStudySession({
    api: async (method, url, body) => {
      if (url.startsWith('/api/learn/queue')) return { cards: ['go', 'to'].map((en, index) => card(en, index + 1)) };
      if (url === '/api/learn/summary') return { due: 0, goal: 20, done_today: 0 };
      posts.push(url);
      await new Promise(done => gates.push(done)); // the answer takes its time
      return { card: { id: 1, due_at: new Date(Date.UTC(2030, 0, 1)).toISOString() } };
    },
    random: seeded(3), haptic: () => {}, tag: () => 'spelling', setTimer: () => 1, clearTimer: () => {}, readMode: () => true, writeMode: () => {},
  });
  session.setAnchor({ x: 0, y: 0, area: { left: 0, top: 0, right: 400, bottom: 800 } });
  session.open();
  const tick = () => new Promise(done => setImmediate(done));
  await tick();
  for (const ch of 'go') session.type(ch);
  assert.equal(session.nextWord(), true);
  for (const ch of 'to') session.type(ch);
  assert.equal(session.nextWord(), true, 'the round is over: the end screen');
  assert.equal(session.getState().phase, 'end');
  await tick();
  for (let i = 0; i < 6; i += 1) { gates.splice(0).forEach(done => done()); await tick(); }
  assert.deepEqual(posts.slice().sort(), ['/api/learn/cards/1/answer', '/api/learn/cards/2/answer'], 'each word was sent once');
});
